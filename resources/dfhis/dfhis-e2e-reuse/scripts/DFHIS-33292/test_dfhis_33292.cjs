const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-33292'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportDir = path.join(workRoot, 'reports')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const staticRoot = path.join(workRoot, 'static-dist')
const staticPort = 8042
const expectedIds = ['4781073', '3797090', '3795618', '3795617', '4781437']
const caseIds = ['UI-001', 'UI-002', 'UI-003', 'UI-004', 'UI-005', 'UI-006', 'UI-007']
const outcomes = []
const plusCalls = []
const orderCalls = []
const localAssets = []
const consoleErrors = []
const blockingDialogs = []
const observedStates = {}
const departmentProbe = {}
let failure = null

function addOutcome (id, status, reason) {
  outcomes.push({ id, status, reason })
}

function redact (value) {
  let result = String(value || '')
  for (const key of ['DFHIS_USERNAME', 'DFHIS_PASSWORD']) {
    const secret = process.env[key]
    if (secret) result = result.replaceAll(secret, '<redacted>')
  }
  return result.slice(0, 1200)
}

function xml (value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

async function firstVisible (locators) {
  for (const locator of locators) {
    const count = Math.min(await locator.count().catch(() => 0), 40)
    for (let index = 0; index < count; index += 1) {
      const candidate = locator.nth(index)
      if (await candidate.isVisible().catch(() => false)) return candidate
    }
  }
  return null
}

async function acrossFrames (page, factories) {
  for (const frame of page.frames()) {
    if (frame.url().startsWith('chrome-error://')) continue
    const hit = await firstVisible(factories.map(factory => factory(frame)))
    if (hit) return hit
  }
  return null
}

function contentType (file) {
  if (file.endsWith('.js')) return 'application/javascript'
  if (file.endsWith('.css')) return 'text/css'
  if (file.endsWith('.html')) return 'text/html'
  if (file.endsWith('.json')) return 'application/json'
  if (file.endsWith('.png')) return 'image/png'
  if (file.endsWith('.svg')) return 'image/svg+xml'
  if (file.endsWith('.woff2')) return 'font/woff2'
  if (file.endsWith('.woff')) return 'font/woff'
  return 'application/octet-stream'
}

function startStaticServer () {
  const server = http.createServer((request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)
      const relative = pathname.startsWith('/apps/00/') ? pathname.slice('/apps/00/'.length) : pathname.replace(/^\/+/, '')
      let file = path.resolve(staticRoot, relative || 'index.html')
      if (file !== staticRoot && !file.startsWith(staticRoot + path.sep)) {
        response.writeHead(403)
        response.end('forbidden')
        return
      }
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        response.writeHead(404)
        response.end('not found')
        return
      }
      response.writeHead(200, {
        'Content-Type': contentType(file),
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store'
      })
      fs.createReadStream(file).pipe(response)
    } catch (error) {
      response.writeHead(500)
      response.end('static error')
    }
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(staticPort, '127.0.0.1', () => resolve(server))
  })
}

async function handleDepartmentDialog (page) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const departmentDialog = await acrossFrames(page, [
      frame => frame.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: /选择开单科室|选择科室|选择病区/ })
    ])
    if (!departmentDialog) return false
    const option = await firstVisible([
      departmentDialog.getByText('综合内一病区(当前登录科室)', { exact: false }),
      departmentDialog.getByText('胸外科(患者所属科室)', { exact: false }),
      departmentDialog.getByText(/当前登录科室|患者所属科室/),
      departmentDialog.getByText('综合外科', { exact: false }),
      departmentDialog.getByText('综合内一病区', { exact: false }),
      departmentDialog.getByText('测试住院科室', { exact: false }),
      departmentDialog.getByText('测试病区', { exact: false })
    ])
    if (!option) throw new Error('开单科室弹窗内无可见科室选项')
    await option.click()
    const confirm = await firstVisible([
      departmentDialog.getByRole('button', { name: /确\s*定/ }),
      departmentDialog.getByRole('button', { name: /进\s*入/ })
    ])
    if (!confirm) throw new Error('开单科室弹窗无可用确认按钮')
    await confirm.click()
    await page.waitForTimeout(3000)
  }
  const remaining = await acrossFrames(page, [
    frame => frame.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: /选择开单科室|选择科室|选择病区/ })
  ])
  if (remaining) throw new Error('开单科室弹窗连续两次未正常关闭')
  return true
}

async function login (page) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(15000)
  const user = await acrossFrames(page, [
    frame => frame.getByPlaceholder('请输入账户/账号'),
    frame => frame.getByPlaceholder('请输入账号'),
    frame => frame.locator('input[placeholder*="账户"]')
  ])
  const pass = await acrossFrames(page, [
    frame => frame.getByPlaceholder('请输入您的密码'),
    frame => frame.getByPlaceholder('请输入密码'),
    frame => frame.locator('input[type="password"]')
  ])
  if (!user || !pass) throw new Error('登录输入框不可见')
  await user.fill(process.env.DFHIS_USERNAME || 'DBA')
  await user.press('Tab')
  await page.waitForTimeout(1500)
  await pass.fill(process.env.DFHIS_PASSWORD || '')
  const system = await acrossFrames(page, [
    frame => frame.getByPlaceholder('请选择系统'),
    frame => frame.locator('input[placeholder*="系统"]')
  ])
  if (system) {
    await system.click()
    await page.waitForTimeout(2000)
    const station = await acrossFrames(page, [
      frame => frame.locator('li.app-item', { hasText: '病区医生站' }).first(),
      frame => frame.getByText('病区医生站', { exact: true })
    ])
    if (!station) throw new Error('系统列表无病区医生站')
    await station.click()
  }
  const loginButton = await acrossFrames(page, [
    frame => frame.getByRole('button', { name: /登\s*录/ }),
    frame => frame.getByText(/登\s*录/, { exact: true })
  ])
  if (!loginButton) throw new Error('登录按钮不可见')
  await loginButton.click()
  await page.waitForTimeout(4000)
  await handleDepartmentDialog(page)
  await page.waitForTimeout(7000)
}

async function recordBlockingDialogs (page) {
  for (const frame of page.frames()) {
    const items = await frame.evaluate(() => {
      return [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')].filter(element => {
        const style = getComputedStyle(element)
        return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length
      }).map(element => ({
        title: (element.querySelector('.df-dialog__title, .el-dialog__title, [class*="dialog-title"]')?.innerText || '').trim(),
        buttons: [...element.querySelectorAll('button')].map(button => button.innerText.trim()).filter(Boolean),
        labels: [...element.querySelectorAll('.df-form-item__label, .el-form-item__label, label')].map(label => label.innerText.trim()).filter(Boolean).slice(0, 20)
      }))
    }).catch(() => [])
    blockingDialogs.push(...items)
  }
}

async function readOrderState (page) {
  for (const frame of page.frames()) {
    if (frame.url().startsWith('chrome-error://')) continue
    const state = await Promise.race([
      frame.evaluate(() => {
        for (const element of document.querySelectorAll('*')) {
          const vm = element.__vue__
          if (!vm || !vm.huiZhenForm || !Array.isArray(vm.canShuIdlist) || !Array.isArray(vm.yiZhuXmXxOptions)) continue
          return {
            selectedId: vm.huiZhenForm.yiZhuXmId || '',
            options: vm.yiZhuXmXxOptions.map(item => ({ id: item.yiZhuXmId, name: item.yiZhuXmMc })),
            disabled: Boolean(vm.huiZhenYiZhuDisabled),
            departmentConfigured: Boolean(vm.departmentYiZhuConfigured),
            type: vm.huiZhenForm.huiZhenLx,
            deptId: vm.huiZhenForm.huiZhenDanMxList?.[0]?.yaoQingKsId || ''
          }
        }
        return null
      }).catch(() => null),
      new Promise(resolve => setTimeout(() => resolve(null), 5000))
    ])
    if (state) return state
  }
  return null
}

async function screenshotDialog (page, name) {
  for (const frame of page.frames()) {
    await frame.evaluate(() => {
      document.querySelectorAll('.patient-info').forEach(element => {
        element.style.visibility = 'hidden'
      })
    }).catch(() => {})
  }
  const dialog = await acrossFrames(page, [
    frame => frame.locator('.df-dialog:visible'),
    frame => frame.locator('.el-dialog:visible')
  ])
  if (!dialog) throw new Error('目标会诊弹窗不可见，未截取证据')
  await dialog.screenshot({ path: path.join(screenshotDir, name) })
}

async function selectDepartment (page) {
  const input = await acrossFrames(page, [frame => frame.locator('input[placeholder="请选择科室"]')])
  if (!input) throw new Error('邀请科室输入框不可见')
  await input.click()
  await input.press('Control+A')
  await input.pressSequentially('TTKMZ', { delay: 100 })
  departmentProbe.afterType = await input.inputValue().catch(() => '')
  await page.waitForTimeout(2500)
  const option = await acrossFrames(page, [frame => frame.getByText('疼痛科门诊', { exact: false })])
  departmentProbe.optionFound = Boolean(option)
  if (option) {
    await option.click()
  } else {
    await input.press('ArrowDown')
  }
  await input.press('Enter')
  departmentProbe.afterEnter = await input.inputValue().catch(() => '')
  await page.waitForTimeout(4000)
}

async function changeToUrgent (page) {
  const urgent = await acrossFrames(page, [frame => frame.getByText('急诊', { exact: true })])
  if (!urgent) throw new Error('急诊类型不可见')
  await urgent.click()
  await page.waitForTimeout(4000)
  await selectDepartment(page)
}

function writeArtifacts (server, browser, started) {
  for (const id of caseIds) {
    if (!outcomes.some(item => item.id === id)) addOutcome(id, 'blocked', failure ? redact(failure.message) : '未执行')
  }
  const result = {
    workItem,
    verdict: failure ? 'failed' : 'passed',
    baseUrl,
    executionSurface: 'remote-docker-chromium',
    mutation: 'none: no submit, accept, save, charge, dispense or refund',
    outcomes,
    plusCalls,
    orderCalls,
    observedStates,
    departmentProbe,
    localAssets: { count: localAssets.length, samples: localAssets.slice(0, 12) },
    consoleErrors,
    blockingDialogs,
    failure: failure ? redact(failure.stack || failure.message) : null,
    durationMs: Date.now() - started
  }
  fs.mkdirSync(networkDir, { recursive: true })
  fs.mkdirSync(reportDir, { recursive: true })
  fs.writeFileSync(path.join(networkDir, 'case-outcomes.json'), JSON.stringify(result, null, 2))
  const failures = outcomes.filter(item => item.status === 'failed').length
  const skipped = outcomes.filter(item => item.status === 'blocked').length
  const tests = outcomes.map(item => `<testcase classname="dfhis.ui" name="${item.id}">${item.status === 'failed' ? `<failure message="${xml(item.reason)}"/>` : item.status === 'blocked' ? `<skipped message="${xml(item.reason)}"/>` : ''}</testcase>`).join('')
  fs.writeFileSync(path.join(reportDir, 'results.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="${outcomes.length}" failures="${failures}" errors="0" skipped="${skipped}">${tests}</testsuite>\n`)
  if (server) server.close()
  if (browser) browser.close().catch(() => {})
  console.log(JSON.stringify(result, null, 2))
}

;(async () => {
  const started = Date.now()
  for (const directory of [screenshotDir, networkDir, reportDir]) fs.mkdirSync(directory, { recursive: true })
  let browser
  let server
  try {
    if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('Run through run_container_ui_test.py')
    server = await startStaticServer()
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.HIS_CHROME_PATH || '/usr/bin/google-chrome',
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    })
    const context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
    await context.addInitScript(entry => {
      window.chrome = { ...window.chrome, isDfHisLauncherStart: false }
      sessionStorage.setItem('buiDebuggerUrl', entry)
    }, `http://127.0.0.1:${staticPort}/apps/00/`)
    const page = await context.newPage()
    await page.route('**/apps/00/**', async route => {
      const url = new URL(route.request().url())
      const localUrl = `http://127.0.0.1:${staticPort}${url.pathname}${url.search}`
      try {
        const response = await route.fetch({ url: localUrl })
        await route.fulfill({ response })
      } catch (error) {
        await route.continue()
      }
    })
    page.on('request', request => {
      const url = request.url()
      if (url.includes(`127.0.0.1:${staticPort}`) && /\.(js|css|json)(\?|$)/.test(url)) localAssets.push(url)
      if (url.includes('getZuZhiPlusByConditions')) {
        try {
          const body = JSON.parse(request.postData() || '{}')
          if (['1017748', '1017749'].includes(String(body.plusId))) plusCalls.push({ plusId: String(body.plusId), zuZhiId: String(body.zuZhiId) })
        } catch (error) {}
      }
      if (url.includes('getListYzXmByIdList')) {
        try { orderCalls.push(JSON.parse(request.postData() || '[]')) } catch (error) {}
      }
    })
    page.on('pageerror', error => consoleErrors.push(redact(error.message)))
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(redact(message.text()))
    })

    await login(page)
    addOutcome('UI-001', 'passed', '151 真实登录并进入病区医生站')
    const card = await acrossFrames(page, [frame => frame.locator('.card-item-header')])
    if (!card) throw new Error('当前病区无可用患者卡，无法打开只读会诊申请')
    await card.dblclick()
    await page.waitForTimeout(8000)
    await handleDepartmentDialog(page)
    await recordBlockingDialogs(page)
    if (blockingDialogs.length) throw new Error(`患者入口存在未处理弹窗: ${JSON.stringify(blockingDialogs)}`)
    const f8 = await acrossFrames(page, [frame => frame.getByText('F8会诊', { exact: true })])
    if (!f8) throw new Error('F8会诊入口不可见')
    await f8.click()
    await page.waitForTimeout(6000)
    const dialogTitle = await acrossFrames(page, [frame => frame.getByText('会诊申请', { exact: true })])
    if (!dialogTitle) throw new Error('新建会诊申请未打开')
    if (!localAssets.some(url => /\.js(\?|$)/.test(url))) throw new Error('本地 BUI JS 未加载')
    addOutcome('UI-002', 'passed', `真实患者入口 F8 打开新建会诊，本地 BUI 资源 ${localAssets.length} 个`)

    await selectDepartment(page)
    const normal = await readOrderState(page)
    observedStates.normal = normal
    if (!normal) throw new Error('未读取到普通会诊组件状态')
    if (normal.deptId !== '26383') throw new Error(`邀请科室未正确选中: ${normal.deptId}`)
    if (!plusCalls.some(call => call.plusId === '1017748' && call.zuZhiId === '26383')) throw new Error('普通会诊未按 1017748+26383 查询科室属性')
    if (!orderCalls.some(ids => JSON.stringify(ids) === JSON.stringify(expectedIds))) throw new Error('普通会诊未使用科室配置的项目 ID 顺序')
    addOutcome('UI-003', 'passed', '普通会诊真实 API 使用 1017748 和科室配置项目列表')
    if (normal.selectedId !== expectedIds[0] || !normal.disabled || !normal.departmentConfigured) throw new Error(`普通会诊默认/锁定不正确: ${JSON.stringify(normal)}`)
    addOutcome('UI-004', 'passed', `普通会诊默认 ${normal.options[0]?.name}，下拉禁止手改`)
    await screenshotDialog(page, '01-normal-department-order.png')

    await changeToUrgent(page)
    const urgent = await readOrderState(page)
    observedStates.urgent = urgent
    if (!urgent || Number(urgent.type) !== 2) throw new Error('未切换到急诊组件状态')
    if (!plusCalls.some(call => call.plusId === '1017749' && call.zuZhiId === '26383')) throw new Error('急诊会诊未按 1017749+26383 查询科室属性')
    if (!orderCalls.some(ids => JSON.stringify(ids) === JSON.stringify(expectedIds))) throw new Error('急诊会诊未使用科室急诊项目列表')
    addOutcome('UI-005', 'passed', '急诊会诊真实 API 使用 1017749 和科室急诊项目列表')
    if (urgent.selectedId !== expectedIds[0] || !urgent.disabled || !urgent.departmentConfigured) throw new Error(`急诊默认/锁定不正确: ${JSON.stringify(urgent)}`)
    addOutcome('UI-006', 'passed', `急诊默认 ${urgent.options[0]?.name}，下拉禁止手改`)
    await screenshotDialog(page, '02-urgent-department-order.png')
    addOutcome('UI-007', 'passed', '普通/急诊截图均已隐藏患者信息，且未执行业务写入')
  } catch (error) {
    failure = error
    const current = caseIds.find(id => !outcomes.some(item => item.id === id))
    if (current) addOutcome(current, 'failed', redact(error.message))
  } finally {
    writeArtifacts(server, browser, started)
    process.exitCode = failure ? 1 : 0
  }
})()
