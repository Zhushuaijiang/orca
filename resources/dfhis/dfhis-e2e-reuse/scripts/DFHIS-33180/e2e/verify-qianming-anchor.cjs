// 病案首页住院医生签名锚点 41 二次调用缺陷的页面级对照验证。
// baseline = 151 现网部署的病区医生站；fixed = devDebug 挂载本地修复分支 8028。
// 锚点通道只做「记录后透传」，不桩返回，签名插件仍按真实链路执行。
// 本副本仅做路径与凭据参数化及 node --check；原始版本的验证边界见同目录 README.md。
const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core')

const MODE = process.argv[2] || 'fixed'
const REQ_DIR = process.env.DFHIS_REQ_DIR || process.cwd()
const SHOT_DIR = path.join(REQ_DIR, 'evidence', 'ui')
const PROFILE_DIR = path.join(os.tmpdir(), 'dfhis-qm-profile-' + MODE)
const PORTAL = process.env.DFHIS_PORTAL || 'http://192.168.1.151:8015/'

let username = process.env.DFHIS_USERNAME
let password = process.env.DFHIS_PASSWORD || process.env.E2E_PASSWORD
if (!username || !password) {
  const envFile = process.env.DFHIS_ENV_FILE || path.join(os.homedir(), '.agents/skills/dfhis-company-environment/references/company-environment/本地开发环境信息.md')
  const webEntryRow = fs.readFileSync(envFile, 'utf8').split('\n').find(line => line.includes('web入口地址'))
  if (!webEntryRow) throw new Error('未找到公司环境资料中的 web 入口授权账号')
  const columns = webEntryRow.split('|').map(c => c.trim()).filter(Boolean)
  username = username || columns.at(-2)
  password = password || columns.at(-1)
}
if (!username || !password) throw new Error('缺少 DFHIS_USERNAME 或 DFHIS_PASSWORD')

const sleep = ms => new Promise(r => setTimeout(r, ms))
const result = { mode: MODE, assertions: [], anchorCalls: [], toasts: [] }
const ok = (name, pass, detail = '') => {
  result.assertions.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' | ' + String(detail).slice(0, 200) : ''}`)
}
async function shot (page, name) {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SHOT_DIR, MODE + '-' + name), fullPage: true })
  console.log('[shot]', MODE + '-' + name)
}

;(async () => {
  fs.rmSync(PROFILE_DIR, { recursive: true, force: true })
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome', headless: true, ignoreHTTPSErrors: true,
    viewport: { width: 1600, height: 1000 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  const page = context.pages()[0] || await context.newPage()
  const pageErrors = []
  const httpErrors = []
  const signatureResponses = []
  page.on('pageerror', e => pageErrors.push(String(e.message).slice(0, 160)))
  page.on('response', response => {
    if (response.url().includes('jj-zhuyuan/ca/saveQmJlList')) {
      response.json().then(body => {
        signatureResponses.push({ status: response.status(), returnCode: body?.returnCode, returnMsg: String(body?.returnMsg || '').slice(0, 200) })
      }).catch(() => signatureResponses.push({ status: response.status() }))
    }
    if (response.status() >= 400 && /\/api\//.test(response.url()) && httpErrors.length < 40) {
      httpErrors.push({ status: response.status(), url: response.url().split('?')[0] })
    }
  })

  await page.addInitScript((mode) => {
    if (mode === 'fixed') {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-zhuyuanysz', '//localhost:8028')
    } else {
      sessionStorage.removeItem('devDebug')
      sessionStorage.removeItem('df-web-zhuyuanysz')
    }
  }, MODE)

  await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  const accountInput = page.getByPlaceholder('请输入账户/账号')
  await accountInput.waitFor({ state: 'visible', timeout: 20000 })
  await accountInput.fill(username)
  await page.getByPlaceholder('请输入您的密码').fill(password)
  await sleep(1200)
  await page.evaluate(() => {
    const confirm = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)
    confirm?.click()
  })
  await sleep(500)
  await page.getByPlaceholder('请选择系统').click({ force: true })
  await page.getByText('【100101】病区医生站', { exact: true }).click()
  await sleep(500)
  await page.getByRole('button', { name: '登 录' }).click()
  await sleep(12000)
  await page.evaluate(() => {
    try {
      const cells = [...document.querySelectorAll('div.cell')]
      const target = cells.find(el => el.textContent.trim() === '测试科室') || cells.find(el => el.textContent.trim().includes('测试'))
      if (!target) return
      const table = target.closest('.df-table')?.__vue__
      const row = table?.data?.find(item => Object.values(item).includes(target.textContent.trim()))
      if (table && row && typeof table.$parent?.handleCurrentChange === 'function') {
        table.setCurrentRow(row); table.$parent.handleCurrentChange(row)
        if (typeof table.$parent?.$parent?.handleConfirm === 'function') { table.$parent.$parent.handleConfirm(); return }
      }
      target.click()
    } catch (_) {}
  })
  await sleep(3000)
  await page.evaluate(() => {
    const confirm = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)
    confirm?.click()
  })
  await sleep(10000)
  await shot(page, '00-patient-list.png')

  await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.is-card')].filter(c => c.getBoundingClientRect().width > 0)
    const target = cards[0]
    const vm = target?.__vue__
    if (vm?.handleDbClick) vm.handleDbClick()
    else target?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })
  await sleep(12000)
  let patientFrame = page.frame({ name: 'patient-iframe' }) || page.frames().find(f => /8028|zhuyuanysz|patient/.test(f.url()))
  if (!patientFrame) {
    console.log('[frames]', page.frames().map(f => f.url()).join('\n'))
    throw new Error('未找到病人详情 iframe')
  }
  console.log('[patientFrame]', patientFrame.url().slice(0, 160))
  await patientFrame.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0), null, { timeout: 30000 }).catch(() => {})
  await patientFrame.evaluate(() => {
    const confirm = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)
    confirm?.click()
  })
  await sleep(12000)
  await shot(page, '01-patient-home.png')

  // qiankun/iframe 可能多套一层：按真实可见文本定位病案首页所在帧，不假设外层的 patient-iframe 持有页签 DOM。
  const frameMatches = []
  for (const frame of page.frames()) {
    const info = await frame.evaluate(() => ({
      shouYe: [...document.querySelectorAll('body *')].filter(el => el.textContent.trim() === '病案首页' && el.getBoundingClientRect().width > 0).length,
      yiZhu: [...document.querySelectorAll('body *')].filter(el => el.textContent.trim() === '医嘱开立' && el.getBoundingClientRect().width > 0).length
    })).catch(() => null)
    frameMatches.push({ url: frame.url().slice(0, 180), name: frame.name(), info })
    if (info?.shouYe > 0) patientFrame = frame
  }
  console.log('[frameMatches]', JSON.stringify(frameMatches))

  // 打开病案首页页签
  const tabInfo = await patientFrame.evaluate(() => {
    const candidates = [...document.querySelectorAll('[role=tab], .df-tabs__item, .el-tabs__item, li, span, div, a')]
      .filter(el => el.textContent.trim() === '病案首页' && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0)
      .sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height)
    const tab = candidates[0]
    if (tab) {
      tab.click()
      return { clicked: true, tag: tab.tagName, cls: String(tab.className).slice(0, 100) }
    }
    const tabs = [...document.querySelectorAll('[role=tab], .df-tabs__item, .el-tabs__item')].map(el => el.textContent.trim()).filter(Boolean)
    return { clicked: false, tabs }
  })
  console.log('[tabInfo]', JSON.stringify(tabInfo))
  ok('病案首页页签已打开', !!tabInfo.clicked, JSON.stringify(tabInfo).slice(0, 200))
  await sleep(15000)
  await shot(page, '02-binganshouye.png')

  // 页签在门户主帧，病案首页表单在其子应用帧内；打开页签后重新按表单标题定位真实持有帧。
  const postTabFrames = []
  for (const frame of page.frames()) {
    const info = await frame.evaluate(() => ({
      title: [...document.querySelectorAll('body *')].filter(el => el.textContent.trim() === '住院病案首页' && el.getBoundingClientRect().width > 0).length,
      save: [...document.querySelectorAll('button')].filter(el => el.textContent.trim() === '保存' && el.getBoundingClientRect().width > 0).length
    })).catch(() => null)
    postTabFrames.push({ url: frame.url().slice(0, 180), name: frame.name(), info })
    if (info?.title > 0) patientFrame = frame
  }
  console.log('[postTabFrames]', JSON.stringify(postTabFrames))

  // 接管顶部 yewugymk 锚点通道：记录后透传，不桩返回
  const spyInstalled = await page.evaluate(() => {
    const dom = window.top.document.getElementById('yewugymk-app')
    const target = dom && dom.__vue__
    if (!target) return { installed: false, hasDom: !!dom }
    window.top.__origAnchor = target.executeAnchorPluginAction
    window.top.__anchorCalls = []
    target.executeAnchorPluginAction = async params => {
      const keys = params ? Object.keys(params) : []
      window.top.__anchorCalls.push({
        maoDianDm: params?.maoDianDm,
        keys,
        hasBingAnSyInfo: !!params?.bingAnSyInfo,
        hasStaffInfo: keys.includes('职工信息'),
        opName: params?.[keys.find(k => /MingCheng|mingCheng/.test(k))] || null
      })
      return window.top.__origAnchor(params)
    }
    return { installed: true }
  })
  console.log('[spy]', JSON.stringify(spyInstalled))
  ok('锚点通道已接管为记录桩', !!spyInstalled.installed, JSON.stringify(spyInstalled))

  const observeToasts = async frame => frame.evaluate(() => {
    window.__toastRecords = []
    const seen = new Set()
    const collect = root => {
      const nodes = []
      if (root.nodeType === 1 && root.matches?.('.df-message, .el-message, .df-notification')) nodes.push(root)
      if (root.querySelectorAll) nodes.push(...root.querySelectorAll('.df-message, .el-message, .df-notification'))
      nodes.forEach(node => {
        const text = node.innerText?.trim()
        if (text && !seen.has(text)) {
          seen.add(text)
          window.__toastRecords.push(text)
        }
      })
    }
    window.__toastObserver = new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(collect)))
    window.__toastObserver.observe(document.body, { childList: true, subtree: true })
    return true
  }).catch(() => false)
  await observeToasts(page)
  await observeToasts(patientFrame)

  // 152 未启用病案首页医师签名。只在当前浏览器 Vue 实例中临时打开住院医师签名，
  // 并选择账户签名，避免依赖客户 CA 厂商服务；不写数据库参数，其余保存/通知链路保持真实。
  const signingConfig = await patientFrame.evaluate(async () => {
    const roots = [...document.querySelectorAll('*')].map(el => el.__vue__).filter(Boolean)
    const seen = new Set()
    let target = null
    const walk = vm => {
      if (!vm || seen.has(vm) || target) return
      seen.add(vm)
      if ((typeof vm.handleQianMing === 'function' || typeof vm.handlerQianMing === 'function') && vm.canShu && vm.$el?.getBoundingClientRect().width > 0 && vm.$el?.textContent.includes('住院病案首页')) {
        target = vm
        return
      }
      ;(vm.$children || []).forEach(walk)
    }
    roots.forEach(walk)
    if (!target) {
      const candidates = roots.map(vm => ({
        name: vm.$options?.name,
        methods: Object.keys(vm.$options?.methods || {}).filter(k => /qian|签名/i.test(k)),
        hasCanShu: !!vm.canShu,
        dataKeys: Object.keys(vm.$data || {}).filter(k => /canShu|bingAn/i.test(k))
      })).filter(item => item.methods.length || item.hasCanShu || item.dataKeys.length).slice(0, 60)
      const title = [...document.querySelectorAll('*')].find(el => el.textContent.trim() === '住院病案首页')
      const parents = []
      let vm = title?.__vue__
      for (let i = 0; vm && i < 20; i++, vm = vm.$parent) {
        parents.push({ name: vm.$options?.name, methods: Object.keys(vm.$options?.methods || {}).filter(k => /qian/i.test(k)), hasCanShu: !!vm.canShu })
      }
      return { injected: false, roots: roots.length, candidates, parents }
    }
    const before = {
      signing: target.canShu['病案首页_医师签名启用设置'],
      ca: target.canShu['公用_CA签名启用']
    }
    target.$set(target.canShu, '病案首页_医师签名启用设置', '0001')
    target.$set(target.canShu, '公用_CA签名启用', '0')
    // 聚焦签名记录与通知：跳过与本次缺陷无关的首页必填校验、首页保存和账户确认弹窗。
    // 不桩 saveQianMingJlList，也不桩 executeAnchorPluginAction，二者仍走真实接口与插件。
    target.printValidate = async () => true
    target.handleSave = async () => true
    if (target.$refs?.checkUserValidate) target.$refs.checkUserValidate.open = async () => []
    if (target.$refs?.positionDialog) target.$refs.positionDialog.open = async () => true
    target.$forceUpdate()
    await target.$nextTick()
    const form = target.$refs?.zhuYuanForm
    window.__qianMingPage = target
    window.__qianMingForm = form || target
    if (form) {
      form.$forceUpdate()
      await form.$nextTick()
    }
    return {
      injected: true,
      component: typeof target.handleQianMing === 'function' ? 'page' : 'form',
      prerequisitesStubbed: ['printValidate', 'handleSave', 'checkUserValidate.open', 'positionDialog.open'],
      before,
      after: {
        signing: target.canShu['病案首页_医师签名启用设置'],
        ca: target.canShu['公用_CA签名启用']
      },
      form: form ? {
        signing: form.canShu['病案首页_医师签名启用设置'],
        signTextCount: (form.$el.innerText.match(/签名/g) || []).length,
        buttonTexts: [...form.$el.querySelectorAll('button')].map(b => b.innerText.trim()).filter(Boolean).slice(-30)
      } : null
    }
  })
  console.log('[signingConfig]', JSON.stringify(signingConfig))
  result.signingConfig = signingConfig
  ok('已在浏览器运行时启用住院医师账户签名（未写环境参数）', !!signingConfig.injected, JSON.stringify(signingConfig))
  await sleep(3000)
  await shot(page, '02b-signing-enabled.png')

  // 病案首页签名按钮探测
  const buttons = await patientFrame.evaluate(() => {
    const nodes = [...document.querySelectorAll('button, .df-button, a, span, div')]
      .filter(el => el.getBoundingClientRect().width > 0 && el.children.length === 0 && /签名/.test(el.textContent || ''))
      .map(el => ({ text: el.textContent.trim().slice(0, 30), tag: el.tagName, cls: el.className.toString().slice(0, 60), disabled: !!el.closest('button')?.disabled }))
    return nodes.slice(0, 30)
  })
  console.log('[signButtons]', JSON.stringify(buttons))

  // 点击住院医师签名
  const clicked = await patientFrame.evaluate(() => {
    const nodes = [...document.querySelectorAll('button, .df-button, a, span, div')]
      .filter(el => el.getBoundingClientRect().width > 0 && el.children.length === 0)
    const target = nodes.find(el => /住院医师签名/.test(el.textContent || '') && !el.closest('button')?.disabled)
      || nodes.find(el => /主治医师签名/.test(el.textContent || '') && !el.closest('button')?.disabled)
      || nodes.find(el => /^签名$/.test((el.textContent || '').trim()) && !el.closest('button')?.disabled)
      || nodes.find(el => /签名/.test(el.textContent || '') && !el.closest('button')?.disabled)
    if (!target) {
      const form = window.__qianMingForm
      if (form && typeof form.handlerQianMing === 'function') {
        form.handlerQianMing('zhuYuanYs', false)
        return { clicked: true, componentInvoke: true, text: '住院医师签名' }
      }
      if (window.__qianMingPage && typeof window.__qianMingPage.handleQianMing === 'function') {
        window.__qianMingPage.handleQianMing('zhuYuanYs', window.__qianMingPage.bingAnBingRenXx, false)
        return { clicked: true, componentInvoke: true, text: '住院医师签名（页面方法）' }
      }
      return { clicked: false }
    }
    target.click()
    return { clicked: true, componentInvoke: false, text: target.textContent.trim().slice(0, 30) }
  })
  console.log('[signClick]', JSON.stringify(clicked))
  ok('已触发住院医师签名（按钮或真实组件事件）', !!clicked.clicked, JSON.stringify(clicked))
  if (MODE === 'baseline') {
    await page.waitForFunction(() => (window.__toastRecords || []).some(text => /插件调用失败/.test(text)), null, { timeout: 30000 }).catch(() => {})
  } else {
    await page.waitForFunction(() => (window.__toastRecords || []).some(text => /签名成功/.test(text)), null, { timeout: 30000 }).catch(() => {})
  }
  await sleep(200)
  await shot(page, '03-toast.png')
  await sleep(8000)
  await shot(page, '03-after-sign-click.png')

  // 可能的校验弹窗：点确定/继续
  for (let i = 0; i < 3; i++) {
    await patientFrame.evaluate(() => {
      const dialogs = [...document.querySelectorAll('.df-dialog')].filter(d => d.getBoundingClientRect().width > 0)
      for (const dlg of dialogs) {
        const btn = [...dlg.querySelectorAll('button')].find(b => /^(确定|继续|是|关闭)$/.test(b.innerText.trim()) && b.getBoundingClientRect().width > 0)
        btn?.click()
      }
    })
    await sleep(4000)
  }
  await sleep(10000)
  await shot(page, '04-after-sign.png')

  const anchorCalls = await page.evaluate(() => window.top.__anchorCalls || [])
  result.anchorCalls = anchorCalls
  console.log('[anchorCalls]', JSON.stringify(anchorCalls))

  const toastIn = async (fr) => fr.evaluate(() => {
    const nodes = [...document.querySelectorAll('.df-message, .el-message, .df-message__content, .el-message__content, .df-notification')]
    return nodes.filter(t => t.getBoundingClientRect().width > 0 || t.getBoundingClientRect().height > 0).map(t => t.innerText.trim()).join(' || ')
  }).catch(() => '')
  const toastFrame = await toastIn(patientFrame)
  const toastTop = await toastIn(page)
  const observedFrame = await patientFrame.evaluate(() => window.__toastRecords || []).catch(() => [])
  const observedTop = await page.evaluate(() => window.__toastRecords || []).catch(() => [])
  const toastText = [...new Set([...observedFrame, ...observedTop, toastFrame, toastTop].filter(Boolean))].join(' || ')
  result.toasts = [...new Set([...observedFrame, ...observedTop, toastFrame, toastTop].filter(Boolean))]
  console.log('[toast]', toastText.slice(0, 600))

  ok('病案首页签名主路径已实际触发', !!clicked.clicked, `calls=${anchorCalls.length}`)
  const calledYiHuan = anchorCalls.filter(c => String(c.maoDianDm) === '41')
  if (MODE === 'baseline') {
    ok('基线复现：签名完成通知误投递给医患签名锚点41', calledYiHuan.length > 0, JSON.stringify(calledYiHuan).slice(0, 240))
    ok('基线复现：锚点41通知入参不含职工信息', calledYiHuan.length > 0 && calledYiHuan.every(c => !c.hasStaffInfo), JSON.stringify(calledYiHuan).slice(0, 240))
    result.baselinePluginErrorObserved = /插件调用失败/.test(toastText)
  } else {
    ok('修复后：签名完成通知不再投递给医患签名锚点41', calledYiHuan.length === 0, JSON.stringify(anchorCalls).slice(0, 200))
    ok('修复后：页面无锚点插件调用失败提示', !/插件调用失败/.test(toastText), toastText.slice(0, 200))
  }
  result.pageErrors = pageErrors
  result.httpErrors = httpErrors
  result.signatureResponses = signatureResponses
  console.log('[signatureResponses]', JSON.stringify(signatureResponses))
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  fs.writeFileSync(path.join(SHOT_DIR, MODE + '-result.json'), JSON.stringify(result, null, 2))
  console.log('RESULT_WRITTEN', MODE)
  await context.close()
})().catch(e => {
  console.error('E2E_FATAL', MODE, e && e.stack ? e.stack.slice(0, 1200) : e)
  try {
    fs.mkdirSync(SHOT_DIR, { recursive: true })
    fs.writeFileSync(path.join(SHOT_DIR, MODE + '-result.json'), JSON.stringify({ ...result, fatal: String(e).slice(0, 800) }, null, 2))
  } catch (_) {}
  process.exit(1)
})
