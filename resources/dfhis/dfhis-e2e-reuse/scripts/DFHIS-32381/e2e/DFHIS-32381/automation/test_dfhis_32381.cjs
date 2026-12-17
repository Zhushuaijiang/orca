const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32381'
const root = path.join(process.env.TEST_ARTIFACT_ROOT || '/artifacts', workItem)
const screenshots = path.join(root, 'evidence/screenshots')
const networkDir = path.join(root, 'evidence/network')
const reports = path.join(root, 'reports')
for (const directory of [screenshots, networkDir, reports]) fs.mkdirSync(directory, { recursive: true })

const baseUrl = (process.env.DFHIS_BASE_URL || 'http://host.docker.internal:9000').replace(/\/$/, '')
const devHost = new URL(baseUrl).hostname
const username = process.env.DFHIS_USERNAME
const password = process.env.DFHIS_PASSWORD
if (!username || !password) throw new Error('缺少 DFHIS_USERNAME/DFHIS_PASSWORD')

const cases = []
const requests = []
const network = []
const pageErrors = []
const consoleErrors = []
const failedRequests = []
const pass = (id, name, detail) => cases.push({ id, name, status: 'passed', detail })
const fail = (id, name, error) => cases.push({ id, name, status: 'failed', detail: String(error && error.message || error) })
const assert = (condition, message) => { if (!condition) throw new Error(message) }
const envelope = returnData => JSON.stringify({ returnCode: 1, returnData, returnMessage: '请求成功' })
const pageData = (list, totalRows, pageIndex) => ({ pageIndex, pageSize: 20, totalRows, pageCount: Math.ceil(totalRows / 20), list })

function application (kind, suffix, overrides = {}) {
  return {
    bingRenXm: `分页患者${suffix}`, xingBie: '1', nianLing: '36岁', jiuZhenKh: `CARD-${suffix}`,
    bingRenId: `PATIENT-${suffix}`, jiuZhenId: `VISIT-${suffix}`, bingRenZyId: `ADMISSION-${suffix}`,
    bingRenCw: `B${suffix}`, bingRenKsMc: '测试科室', kaiDanKsMc: '测试科室', zhuYuanHao: `ZY-${suffix}`,
    jianChaSqdId: kind === 'inspection' ? `JC-${suffix}` : undefined,
    jianYanSqdId: kind === 'lab' ? `JY-${suffix}` : undefined,
    zhiXingZt: 0, keZhiXbZ: 0, ...overrides
  }
}

function findVmSource (name) {
  return `(() => {
    const seen = new Set();
    function walk(vm) {
      if (!vm || seen.has(vm)) return null;
      seen.add(vm);
      if (vm.$options && vm.$options.name === ${JSON.stringify(name)}) return vm;
      for (const child of (vm.$children || [])) { const hit = walk(child); if (hit) return hit; }
      return null;
    }
    for (const element of document.querySelectorAll('*')) {
      if (element.__vue__) { const hit = walk(element.__vue__); if (hit) return hit; }
    }
    return null;
  })()`
}

async function login (page) {
  await page.addInitScript(host => {
    window.chrome = window.chrome || {}
    window.chrome.isDfHisLauncherStart = false
    sessionStorage.setItem('devDebug', 'test')
    sessionStorage.setItem('df-web-yijigl', `//${host}:8020`)
    sessionStorage.setItem('df-web-bui', `//${host}:8034`)
  }, devHost)
  await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  // BUI 的 development app.js 约 52 MB，经远程沙箱实测下载约 38 秒。
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 120000 })
  await page.fill('input[placeholder="请输入账户/账号"]', username)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(3000)
  await page.click('input[placeholder="请选择系统"]')
  await page.waitForSelector('.applicationPop', { timeout: 15000 })
  const selected = await page.evaluate(() => {
    const target = [...document.querySelectorAll('.applicationPop li.app-item')]
      .find(element => (element.innerText || '').includes('医技管理'))
    if (target) { target.click(); return true }
    return false
  })
  assert(selected, '登录应用列表中未找到医技管理')
  await page.fill('input[type="password"]', password)
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('button')]
      .find(element => (element.innerText || '').replace(/\s/g, '') === '登录')
    if (button) button.click()
  })
  await page.waitForTimeout(10000)
  if ((await page.locator('body').innerText()).includes('选择科室')) {
    await page.evaluate(() => {
      const card = [...document.querySelectorAll('.df-dialog__wrapper .df-card')]
        .find(element => element.offsetParent !== null)
      if (card) card.click()
      const button = [...document.querySelectorAll('button')]
        .find(element => element.offsetParent !== null && (element.innerText || '').trim() === '确定')
      if (button) button.click()
    })
    await page.waitForTimeout(8000)
  }
}

async function openRoute (page, route, expectedComponent) {
  const result = await page.evaluate(({ route, expectedComponent }) => {
    const seen = new Set()
    function walk(vm) {
      if (!vm || seen.has(vm)) return null
      seen.add(vm)
      if (vm.$router && vm.$options && /df-web-yijigl|App/i.test(vm.$options.name || '')) return vm
      for (const child of (vm.$children || [])) { const hit = walk(child); if (hit) return hit }
      return null
    }
    for (const element of document.querySelectorAll('#apps-37 *, #apps-37')) {
      if (element.__vue__) { const app = walk(element.__vue__); if (app) { app.$router.push(route).catch(() => {}); return 'pushed' } }
    }
    return 'app-not-found'
  }, { route, expectedComponent })
  assert(result === 'pushed', `无法进入子应用路由 ${route}：${result}`)
  await page.waitForFunction(source => Boolean(eval(source)), findVmSource(expectedComponent), { timeout: 30000 })
}

async function openMenuPage (page, menuName, expectedComponent) {
  const menuOpened = await page.evaluate(() => {
    const target = [...document.querySelectorAll('*')]
      .find(element => element.children.length === 0 && element.offsetParent !== null && (element.innerText || '').trim() === '菜单')
    if (target) { target.click(); return true }
    return false
  })
  assert(menuOpened, '未找到门户“菜单”入口')
  await page.waitForTimeout(1800)
  const menuClicked = await page.evaluate(menuName => {
    const candidates = [...document.querySelectorAll('*')]
      .filter(element => element.offsetParent !== null && (element.innerText || '').trim() === menuName)
    const target = candidates.find(element => element.children.length === 0) || candidates[candidates.length - 1]
    if (target) { target.click(); return { clicked: true, count: candidates.length } }
    return { clicked: false, count: 0, body: (document.body.innerText || '').slice(0, 2000) }
  }, menuName)
  assert(menuClicked.clicked, `菜单中未找到“${menuName}”：${JSON.stringify(menuClicked)}`)
  await page.waitForSelector('#apps-37', { timeout: 30000 })
  await page.waitForFunction(source => Boolean(eval(source)), findVmSource(expectedComponent), { timeout: 30000 })
}

async function runQuery (page, component, method) {
  await page.evaluate(({ source, method }) => {
    const vm = eval(source)
    vm.isChaXunKsEmpty = true
    vm[method](null, true)
  }, { source: findVmSource(component), method })
  await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && vm.pageTotal === 21 && vm.bingRenList.length > 0
  }, findVmSource(component), { timeout: 20000 })
}

async function main () {
  const launchOptions = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-web-security', '--disable-site-isolation-trials'] }
  if (process.env.DFHIS_UI_SANDBOX === '1') launchOptions.executablePath = '/usr/bin/google-chrome'
  else launchOptions.channel = 'chrome'
  const browser = await chromium.launch(launchOptions)
  const context = await browser.newContext({ viewport: { width: 1680, height: 980 }, recordVideo: { dir: path.join(root, 'evidence/videos') } })
  const page = await context.newPage()
  page.on('dialog', dialog => dialog.dismiss().catch(() => {}))
  page.on('pageerror', error => { pageErrors.push(error.message); console.error('[pageerror]', error.message) })
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('requestfailed', request => failedRequests.push({ url: request.url().replace(/[?].*$/, ''), error: request.failure()?.errorText }))
  page.on('response', response => {
    const url = response.url()
    if (url.includes(`${devHost}:8020`) || url.includes(`${devHost}:8034`) || url.includes('localhost:8034')) {
      network.push({ url: url.replace(/[?].*$/, ''), status: response.status() })
    }
  })

  await page.route('http://localhost:8034/**', async route => {
    try {
      if (route.request().resourceType() === 'websocket') return route.abort()
      const response = await route.fetch({ url: route.request().url().replace('localhost:8034', `${devHost}:8034`) })
      await route.fulfill({ response })
    } catch (_) { await route.abort().catch(() => {}) }
  })
  for (const port of ['8020', '8034']) {
    await page.route(`http://${devHost}:${port}/api/**`, async route => {
      const response = await route.fetch({ url: route.request().url().replace(`${devHost}:${port}`, `${devHost}:9000`) })
      await route.fulfill({ response })
    })
  }
  await page.route('**/winbff-linchuanggy/jianCha/getListBingRenXxBySqd**', route => {
    const body = JSON.parse(route.request().postData() || '{}')
    requests.push({ kind: 'inspection', pageIndex: body.pageIndex, pageSize: body.pageSize, menZhenBz: body.menZhenBz })
    const inpatient = String(body.menZhenBz) === '2'
    const list = body.pageIndex === 2
      ? [application('inspection', inpatient ? 'ZY-21' : 'MZ-21')]
      : inpatient
        ? [application('inspection', 'ZY-A', { bingRenId: 'PATIENT-SAME', bingRenZyId: 'ADMISSION-A' }), application('inspection', 'ZY-B', { bingRenId: 'PATIENT-SAME', bingRenZyId: 'ADMISSION-B' })]
        : [application('inspection', 'MZ-A', { bingRenId: 'PATIENT-MZ', jiuZhenId: 'VISIT-A' }), application('inspection', 'MZ-B', { bingRenId: 'PATIENT-MZ', jiuZhenId: 'VISIT-B' })]
    return route.fulfill({ status: 200, contentType: 'application/json', body: envelope(pageData(list, 21, body.pageIndex || 1)) })
  })
  await page.route('**/winbff-linchuanggy/jianYangl/getJianYanSqdList**', route => {
    const body = JSON.parse(route.request().postData() || '{}')
    requests.push({ kind: 'lab', pageIndex: body.pageIndex, pageSize: body.pageSize, menZhenZyBz: body.menZhenZyBz })
    const inpatient = String(body.menZhenZyBz) === '2'
    const list = body.pageIndex === 2
      ? [application('lab', inpatient ? 'JY-ZY-21' : 'JY-MZ-21')]
      : inpatient
        ? [application('lab', 'JY-A', { bingRenXm: '同名患者', bingRenId: 'PATIENT-SAME', bingRenZyId: 'ADMISSION-JY-A' }), application('lab', 'JY-B', { bingRenXm: '同名患者', bingRenId: 'PATIENT-SAME', bingRenZyId: 'ADMISSION-JY-B' })]
        : [application('lab', 'JY-MZ-A')]
    return route.fulfill({ status: 200, contentType: 'application/json', body: envelope(pageData(list, 21, body.pageIndex || 1)) })
  })

  try {
    await login(page)
    await openMenuPage(page, '检查划价', 'MenZhenHuaJia')
    pageErrors.length = 0
    consoleErrors.length = 0
    failedRequests.length = 0
    const mount = await page.evaluate(() => ({ container: Boolean(document.querySelector('#apps-37')), root: Boolean(document.querySelector('#apps-37 #micro-app, #apps-37 #app')), text: document.querySelector('#apps-37')?.innerText || '' }))
    assert(mount.container && mount.root && mount.text.includes('门诊划价') && mount.text.includes('住院划价'), `医技子应用未完整挂载：${JSON.stringify(mount)}`)
    pass('UI-01', '真实门户挂载隔离医技子应用', JSON.stringify({ container: mount.container, root: mount.root }))

    await runQuery(page, 'MenZhenHuaJia', 'chaXun')
    const inspectionFirst = await page.evaluate(source => {
      const vm = eval(source)
      return { pageIndex: vm.pageIndex, pageSize: vm.pageSize, total: vm.pageTotal, patients: vm.bingRenList.map(x => x.bingRenId), visits: vm.jianChaSqdList.map(x => x.jiuZhenId) }
    }, findVmSource('MenZhenHuaJia'))
    assert(inspectionFirst.patients.length === 1 && inspectionFirst.total === 21 && inspectionFirst.visits.join(',') === 'VISIT-A,VISIT-B', `门诊检查患者组不完整：${JSON.stringify(inspectionFirst)}`)
    pass('UI-02', '门诊检查患者组保留全部就诊申请', JSON.stringify(inspectionFirst))
    await page.screenshot({ path: path.join(screenshots, '01-inspection-outpatient-page1.png'), fullPage: true })

    await page.evaluate(source => eval(source).handlePatientPaginationChange({ currentPage: 2, pageSize: 20 }), findVmSource('MenZhenHuaJia'))
    await page.waitForFunction(source => eval(source)?.pageIndex === 2 && eval(source)?.bingRenList?.[0]?.bingRenId === 'PATIENT-MZ-21', findVmSource('MenZhenHuaJia'), { timeout: 20000 })
    pass('UI-03', '门诊检查患者分页到第2页', JSON.stringify(requests.filter(x => x.kind === 'inspection')))

    await openMenuPage(page, '检验执行', 'MenZhenZhiXing')
    const clicked = await page.evaluate(() => {
      const tab = [...document.querySelectorAll('#apps-37 *')].find(element => element.children.length === 0 && element.offsetParent !== null && (element.innerText || '').trim() === '住院执行')
      if (tab) { tab.click(); return true }
      return false
    })
    assert(clicked, '未找到住院执行标签')
    await page.waitForFunction(source => Boolean(eval(source)), findVmSource('ZhuYuanZhiXing'), { timeout: 15000 })
    await runQuery(page, 'ZhuYuanZhiXing', 'getListJianYanSqd')
    const labFirst = await page.evaluate(source => {
      const vm = eval(source)
      return { pageIndex: vm.pageIndex, pageSize: vm.pageSize, total: vm.pageTotal, names: vm.bingRenList.map(x => x.bingRenXm), admissions: vm.bingRenList.map(x => x.bingRenZyId) }
    }, findVmSource('ZhuYuanZhiXing'))
    assert(labFirst.names.length === 2 && new Set(labFirst.admissions).size === 2 && labFirst.total === 21, `住院检验分组键错误：${JSON.stringify(labFirst)}`)
    pass('UI-04', '住院检验按住院记录区分同名患者', JSON.stringify(labFirst))

    await page.evaluate(source => eval(source).handlePatientPaginationChange({ currentPage: 2, pageSize: 20 }), findVmSource('ZhuYuanZhiXing'))
    await page.waitForFunction(source => eval(source)?.pageIndex === 2 && eval(source)?.bingRenList?.[0]?.bingRenZyId === 'ADMISSION-JY-ZY-21', findVmSource('ZhuYuanZhiXing'), { timeout: 20000 })
    pass('UI-05', '住院检验患者分页到第2页', JSON.stringify(requests.filter(x => x.kind === 'lab')))
    await page.screenshot({ path: path.join(screenshots, '02-lab-inpatient-page2.png'), fullPage: true })

    assert(requests.length >= 4 && requests.every(item => item.pageSize === 20 && ![999, 9999].includes(item.pageSize)), `分页请求不符合约束：${JSON.stringify(requests)}`)
    assert(network.some(item => item.url.includes(':8020') && item.status < 400) && network.some(item => item.url.includes(':8034') && item.status < 400), `本地资源链不完整：${JSON.stringify(network.slice(0, 20))}`)
    assert(pageErrors.length === 0, `变更子应用存在 pageerror：${JSON.stringify(pageErrors)}`)
    assert(!consoleErrors.some(message => message.includes('df-web-yijigl')), `医技子应用控制台错误：${JSON.stringify(consoleErrors)}`)
    pass('UI-06', '最终业务页、控制台与资源链通过', JSON.stringify({ requests: requests.length, resources: network.length, pageErrors, consoleErrors: consoleErrors.length }))
  } catch (error) {
    fail(`UI-${String(cases.length + 1).padStart(2, '0')}`, '浏览器验证中断', error)
    await page.screenshot({ path: path.join(screenshots, '99-failure.png'), fullPage: true }).catch(() => {})
    throw error
  } finally {
    fs.writeFileSync(path.join(networkDir, 'requests.json'), JSON.stringify({ requests, network, pageErrors, consoleErrors, failedRequests }, null, 2))
    fs.writeFileSync(path.join(reports, 'cases.json'), JSON.stringify(cases, null, 2))
    await context.close().catch(() => {})
    await browser.close().catch(() => {})
  }
}

main().catch(error => { console.error(error.stack || error); process.exitCode = 1 })
