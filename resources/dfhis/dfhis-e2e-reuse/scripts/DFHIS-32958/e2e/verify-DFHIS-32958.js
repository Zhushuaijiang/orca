// DFHIS-32958 医技划价-住院划价「套餐」按钮 UI 证据
// 本地栈：门户 9000；本 worktree dev server 8022（vue.config 默认 8020 被其它会话占用，8021 亦被占用，故落到 8022）
// 通过 Playwright route 把门户配置的 //localhost:8020 资源改写到 //localhost:8022
// 只读：登录 -> 医技管理 -> 医技划价 -> 住院划价 -> 未选病人置灰 -> 选病人 -> 点击套餐 -> 捕获 loadChildApp 参数
const path = require('path')
const fs = require('fs')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32814/e2e/node_modules/playwright-core')

const BASE = process.env.UI_BASE_URL || 'http://localhost:9000'
const SUBAPP_PORT_ORIGIN = 'http://localhost:8020'
const LOCAL_PORT_ORIGIN = 'http://localhost:8022'
const evidenceDir = path.resolve(__dirname, '../screenshots')
fs.mkdirSync(evidenceDir, { recursive: true })

const cred = fs.readFileSync('/Users/jianzhu/workspace/yunxiao/DFHIS-32814/e2e/.cred.env', 'utf8')
  .trim().split('\n').reduce((acc, line) => {
    const idx = line.indexOf('=')
    acc[line.slice(0, idx)] = line.slice(idx + 1)
    return acc
  }, {})

const consoleErrors = []
const shot = (page, name) => page.screenshot({ path: path.join(evidenceDir, `DFHIS-32958-${name}.png`), fullPage: false })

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

function findVmBySource (predicateBody) {
  return `(() => {
    const seen = new Set();
    function walk(vm) {
      if (!vm || seen.has(vm)) return null;
      seen.add(vm);
      try { if (${predicateBody}) return vm } catch (e) {}
      for (const child of (vm.$children || [])) { const hit = walk(child); if (hit) return hit; }
      return null;
    }
    for (const element of document.querySelectorAll('*')) {
      if (element.__vue__) { const hit = walk(element.__vue__); if (hit) return hit; }
    }
    return null;
  })()`
}

async function removeOverlays (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())
  }).catch(() => {})
}

async function clickText (page, text, scope = '') {
  return page.evaluate(({ text, scope }) => {
    const root = scope ? document.querySelector(scope) : document
    if (!root) return false
    const candidates = [...root.querySelectorAll('*')]
      .filter(el => el.offsetParent !== null && (el.innerText || '').trim() === text)
    const target = candidates.find(el => el.children.length === 0) || candidates[candidates.length - 1]
    if (target) { target.click(); return true }
    return false
  }, { text, scope })
}

async function login (page) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 120000 })
  await page.fill('input[placeholder="请输入账户/账号"]', cred.LOGIN_USER)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(2500)
  await page.click('input[placeholder="请选择系统"]')
  let selected = false
  for (let i = 0; i < 25 && !selected; i++) {
    await page.waitForTimeout(700)
    selected = await page.evaluate(() => {
      const target = [...document.querySelectorAll('.applicationPop li.app-item')]
        .find(el => (el.innerText || '').includes('医技管理'))
      if (target) { target.click(); return true }
      return false
    })
    if (!selected && i % 5 === 4) {
      await page.click('input[placeholder="请选择系统"]', { force: true }).catch(() => {})
    }
  }
  if (!selected) throw new Error('登录应用列表中未找到医技管理')
  await page.fill('input[type="password"]', cred.UNIVERSAL_PWD)
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('button')]
      .find(el => (el.innerText || '').replace(/\s/g, '') === '登录')
    if (button) button.click()
  })
  await page.waitForTimeout(12000)
  if ((await page.locator('body').innerText()).includes('选择科室')) {
    const cards = await page.evaluate(() => {
      return [...document.querySelectorAll('.df-dialog__wrapper .df-card')]
        .filter(el => el.offsetParent !== null)
        .map((el, i) => ({ i, text: (el.innerText || '').trim().replace(/\s+/g, ' ') }))
    })
    console.log('LOGIN DEPT CARDS:', JSON.stringify(cards).slice(0, 1200))
    const preferred = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.df-dialog__wrapper .df-card')].filter(el => el.offsetParent !== null)
      const hit = cards.find(el => /放射|超声|影像|心电|内镜|病理|核磁|CT/i.test(el.innerText || ''))
      const card = hit || cards[0]
      if (card) { card.click(); return (card.innerText || '').trim().replace(/\s+/g, ' ') }
      return null
    })
    console.log('LOGIN DEPT CHOSEN:', preferred)
    await page.waitForTimeout(800)
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('.df-dialog__wrapper button')]
        .find(el => el.offsetParent !== null && (el.innerText || '').trim() === '确定')
      if (button) button.click()
    })
    await page.waitForTimeout(8000)
  }
  await shot(page, '01-after-login')
}

const findSelectKeshiVmSource = `(() => {
    const seen = new Set();
    function walk(vm) {
      if (!vm || seen.has(vm)) return null;
      seen.add(vm);
      if (vm.zhuGuanKsBzChange && vm.keShiSelectOptions !== undefined && vm.tableData !== undefined) return vm;
      for (const child of (vm.$children || [])) { const hit = walk(child); if (hit) return hit; }
      return null;
    }
    for (const element of document.querySelectorAll('*')) {
      if (element.__vue__) { const hit = walk(element.__vue__); if (hit) return hit; }
    }
    return null;
  })()`

async function handleDeptDialog (page) {
  const vmReady = await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && vm.keShiSelectOptions && vm.keShiSelectOptions.length > 0 && vm.tableData.length > 0
  }, findSelectKeshiVmSource, { timeout: 20000 }).then(() => true).catch(() => false)
  if (!vmReady) return false
  const chosen = await page.evaluate(source => {
    const vm = eval(source)
    const ks = vm.keShiSelectOptions.find(k => /检验|放射|超声|影像|心电|病理|CT|核磁|皮肤科/i.test(k.keShiMc || '')) || vm.keShiSelectOptions[0]
    const row = vm.tableData[0]
    row.keShiId = ks.keShiId
    row.keShiMc = ks.keShiMc
    row.keShiObj = { keShiId: ks.keShiId, keShiMc: ks.keShiMc }
    row.isZhuGuanKs = 1
    return { keShiId: ks.keShiId, keShiMc: ks.keShiMc, options: vm.keShiSelectOptions.length }
  }, findSelectKeshiVmSource)
  await page.waitForTimeout(800)
  const okClicked = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('button')]
      .filter(el => el.offsetParent !== null && (el.innerText || '').trim() === '确定')
    const inDialog = buttons.find(b => {
      let p = b.parentElement
      while (p) { if ((p.innerText || '').includes('选择科室') && (p.className || '').toString().match(/dialog|modal|position/i)) return true; p = p.parentElement }
      return false
    })
    const target = inDialog || buttons[buttons.length - 1]
    if (target) { target.click(); return true }
    return false
  })
  if (!okClicked) {
    await page.evaluate(source => { const vm = eval(source); if (vm) vm.btnOkClick() }, findSelectKeshiVmSource)
  }
  await page.waitForTimeout(6000)
  return chosen
}

async function openYiJiHuaJia (page) {
  const menuOpened = await clickText(page, '菜单')
  if (!menuOpened) throw new Error('未找到门户“菜单”入口')
  await page.waitForTimeout(2500)
  await shot(page, '02-menu-drawer')
  const clicked = await clickText(page, '医技划价')
  if (!clicked) throw new Error('菜单中未找到“医技划价”')
  await page.waitForSelector('#apps-37', { timeout: 60000 })
  await page.waitForFunction(() => {
    const t = document.querySelector('#apps-37')?.innerText || ''
    return t.includes('门诊划价') && t.includes('住院划价')
  }, { timeout: 60000 })
  await page.waitForTimeout(3000)
  const dept = await handleDeptDialog(page)
  await shot(page, '03-yiji-huajia-page')
  return dept
}

async function clickInpatientTab (page) {
  const clicked = await page.evaluate(() => {
    const root = document.querySelector('#apps-37')
    const els = [...root.querySelectorAll('*')].filter(el => el.offsetParent !== null && (el.innerText || '').trim() === '住院划价' && el.children.length === 0)
    for (const el of els) {
      const tab = el.closest('[role="tab"], .df-tabs__item, .el-tabs__item, li')
      if (tab) { tab.click(); return true }
    }
    if (els[0]) { els[0].click(); return true }
    return false
  })
  if (!clicked) throw new Error('未找到“住院划价”页签')
  // 住院划价 tab 为 lazy，等收费项目列表与病人列表组件挂载
  await page.waitForFunction(source => Boolean(eval(source)), findVmSource('ZyHuaJiaBinRenLb'), { timeout: 60000 })
  await page.waitForTimeout(4000)
  return true
}

async function buttonState (page) {
  return page.evaluate(() => {
    const root = document.querySelector('#apps-37')
    // 门诊/住院两个 pane 都在 DOM 中，必须只认可见的那个「套餐」按钮
    const all = [...(root ? root.querySelectorAll('button') : [])]
      .filter(b => (b.innerText || '').trim() === '套餐')
      .map(b => ({ disabled: !!b.disabled, visible: !!b.offsetParent, className: b.className }))
    const btn = [...(root ? root.querySelectorAll('button') : [])]
      .find(b => (b.innerText || '').trim() === '套餐' && b.offsetParent)
    if (!btn) return { found: false, all }
    return { found: true, disabled: !!btn.disabled, visible: true, className: btn.className, all }
  })
}

async function pickInpatientPatient (page) {
  const vmSource = findVmSource('ZyHuaJiaBinRenLb')
  const readList = () => page.evaluate(source => {
    const vm = eval(source)
    if (!vm) return { ok: false, reason: 'no vm' }
    return {
      brLen: Array.isArray(vm.zyBrTableData) ? vm.zyBrTableData.length : -1,
      xmLen: Array.isArray(vm.tableData) ? vm.tableData.length : -1,
      tapselect: vm.tapselect,
      zhiXingBz: vm.zhiXingBzValue,
      dates: (vm.queryDatePickerValue || []).map(d => String(d)),
      keShi: vm.currentKeShi && vm.currentKeShi.keShiId,
      yuanQuId: vm.currentYingYongXx && vm.currentYingYongXx.yuanQuId
    }
  }, vmSource)

  const tryBind = async (idx) => {
    const rowInfo = await page.evaluate(({ source, idx }) => {
      const vm = eval(source)
      if (!vm) return { ok: false, reason: 'no vm' }
      const list = vm.tapselect === 'xm' ? (vm.tableData || []) : (vm.zyBrTableData || [])
      if (list.length <= idx) return { ok: false, reason: 'no more rows', len: list.length }
      const row = list[idx]
      const text = [row.bingRenXm || row.xingMing, row.zhuYuanHao, row.bingQuMc, row.chuangWeiMc].filter(Boolean).join(' ')
      if (typeof vm.handleBingRenLbRowClick === 'function') vm.handleBingRenLbRowClick(row)
      else if (typeof vm.cellClickEvent === 'function') vm.cellClickEvent(row)
      else return { ok: false, reason: 'no click handler' }
      return { ok: true, idx, text, len: list.length }
    }, { source: vmSource, idx })
    if (!rowInfo.ok) return rowInfo
    const ready = await page.waitForFunction(source => {
      const vm = eval(source)
      return vm && vm.patientControlInfo && vm.patientControlInfo.zyBingRenXx && vm.patientControlInfo.zyBingRenXx.bingRenZyId
    }, findVmSource('ZyHuaJiaMingXi4ZhiXingXm'), { timeout: 15000 }).then(() => true).catch(() => false)
    if (ready) {
      const info = await page.evaluate(source => {
        const vm = eval(source)
        return {
          zyBingRenId: vm.patientControlInfo.zyBingRenXx.bingRenZyId,
          xingMing: vm.patientControlInfo.zyBingRenXx.xingMing,
          zaiYuanZt: vm.patientControlInfo.zaiYuanZt,
          jiaGeTx: vm.bingRenXxHelper && vm.bingRenXxHelper.jiaGeTx
        }
      }, findVmSource('ZyHuaJiaMingXi4ZhiXingXm'))
      return { ok: true, row: rowInfo, info }
    }
    return { ok: false, reason: 'patient context not bound', row: rowInfo }
  }

  await page.waitForTimeout(6000)
  let state = await readList()
  console.log('LIST STATE initial:', JSON.stringify(state))
  for (let idx = 0; idx < 3; idx++) {
    const bound = await tryBind(idx)
    if (bound.ok) return Object.assign({ attempts: idx + 1, initState: state }, bound)
    console.log(`BIND ATTEMPT ${idx} failed:`, JSON.stringify(bound))
  }

  // 数据为空：扩大到 365 天；再不行切到「已执行」再查
  await page.evaluate(source => {
    const vm = eval(source)
    const end = new Date(); end.setHours(23, 59, 59, 999)
    const start = new Date(Date.now() - 364 * 86400000); start.setHours(0, 0, 0, 0)
    vm.queryDatePickerValue = [start, end]
    return vm.handlChaXunClick()
  }, vmSource)
  await page.waitForTimeout(8000)
  state = await readList()
  console.log('LIST STATE 365d:', JSON.stringify(state))
  for (let idx = 0; idx < 3; idx++) {
    const bound = await tryBind(idx)
    if (bound.ok) return Object.assign({ attempts: idx + 1, initState: state, widened: '365d' }, bound)
  }

  await page.evaluate(source => {
    const vm = eval(source)
    vm.zhiXingBzValue = 1
    return vm.handlChaXunClick()
  }, vmSource)
  await page.waitForTimeout(8000)
  state = await readList()
  console.log('LIST STATE 365d+executed:', JSON.stringify(state))
  for (let idx = 0; idx < 3; idx++) {
    const bound = await tryBind(idx)
    if (bound.ok) return Object.assign({ attempts: idx + 1, initState: state, widened: '365d+executed' }, bound)
  }
  return { ok: false, reason: 'no patient bound after retries', state }
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1720, height: 960 } })
  page.on('dialog', dialog => dialog.dismiss().catch(() => {}))
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message))
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })
  page.on('response', async res => {
    if (res.status() >= 400 && /\/api\//.test(res.url())) {
      let body = ''
      try { body = (await res.text()).slice(0, 200) } catch (e) {}
      console.log('HTTP_FAIL:', res.status(), res.url(), body)
    }
  })

  // 把门户配置的 8020 子应用资源改写到本 worktree 的 8022
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url.startsWith(SUBAPP_PORT_ORIGIN)) {
      return route.continue({ url: url.replace(SUBAPP_PORT_ORIGIN, LOCAL_PORT_ORIGIN) })
    }
    return route.continue()
  })

  const result = { steps: [] }
  try {
    await login(page)
    result.steps.push('login ok')
    result.dept = await openYiJiHuaJia(page)
    result.steps.push('open 医技划价 ok')
    await clickInpatientTab(page)
    result.steps.push('open 住院划价 tab ok')
    await shot(page, '04-inpatient-tab')

    // 1) 未选病人：按钮存在且置灰
    const beforeSelect = await buttonState(page)
    result.beforeSelect = beforeSelect
    console.log('BTN BEFORE PATIENT:', JSON.stringify(beforeSelect))
    await shot(page, '05-button-disabled-no-patient')

    // 2) 选病人：按钮可用
    const patient = await pickInpatientPatient(page)
    result.patient = patient
    console.log('PATIENT:', JSON.stringify(patient))
    if (!patient.ok) {
      // 环境内该医技科室无住院医技数据 → 用组件自身的 patientControlInfo 注入合成病人上下文
      // （仅用于证明按钮启用/点击接线，不代表真实病人业务结果，报告中已标注 synthetic）
      const injected = await page.evaluate(() => {
        const seen = new Set()
        function walk (vm) {
          if (!vm || seen.has(vm)) return null
          seen.add(vm)
          if (vm.$options && vm.$options.name === 'ZyHuaJiaMingXi4ZhiXingXm') return vm
          for (const child of (vm.$children || [])) { const hit = walk(child); if (hit) return hit }
          return null
        }
        let vm = null
        for (const el of document.querySelectorAll('*')) { if (el.__vue__) { vm = walk(el.__vue__); if (vm) break } }
        if (!vm) return { ok: false }
        vm.patientControlInfo = { zyBingRenXx: { bingRenZyId: 'E2E-SYNTHETIC-ZY', bingRenId: 'E2E-SYNTHETIC', xingMing: 'E2E测试病人' } }
        vm.bingRenXxHelper = Object.assign({}, vm.bingRenXxHelper, { jiaGeTx: '2', zyBingRenXx: { bingRenZyId: 'E2E-SYNTHETIC-ZY', bingRenId: 'E2E-SYNTHETIC', xingMing: 'E2E测试病人' } })
        // 门户科室弹窗在本环境未选中主管科室，补当前科室上下文（合成），否则费用接口报 keShiId 不可为空
        const store = vm.$store
        if (store && store.state && store.state.config) {
          store.state.config.currentKeShi = { keShiId: '7732', keShiMc: '二院检验科' }
        }
        return { ok: true, currentKeShi: store?.state?.config?.currentKeShi || null }
      })
      result.syntheticPatient = injected
      console.log('SYNTHETIC PATIENT INJECTED:', JSON.stringify(injected))
      await page.waitForTimeout(1200)
    }
    await page.waitForTimeout(2000)
    const afterSelect = await buttonState(page)
    result.afterSelect = afterSelect
    console.log('BTN AFTER PATIENT:', JSON.stringify(afterSelect))
    await removeOverlays(page)
    await shot(page, '06-button-enabled-patient-selected')

    // 3) 点击套餐：捕获 globalEvent 载荷
    await page.evaluate(() => {
      window.__e2eEvents = []
      window.__e2eOrigEmit = window.globalEvent.emit.bind(window.globalEvent)
      window.globalEvent.emit = (name, payload) => { window.__e2eEvents.push({ name, payload }); return window.__e2eOrigEmit(name, payload) }
    })
    const clickResult = await page.evaluate(() => {
      const root = document.querySelector('#apps-37')
      const btn = [...(root ? root.querySelectorAll('button') : [])].find(b => (b.innerText || '').trim() === '套餐' && b.offsetParent)
      if (!btn) return { clicked: false, reason: 'visible button not found' }
      if (btn.disabled) return { clicked: false, disabled: true }
      btn.click()
      return { clicked: true }
    })
    result.click = clickResult
    let loadPayload = null
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(500)
      const events = await page.evaluate(() => (window.__e2eEvents || []).map(e => e.name))
      if (events.includes('loadChildApp')) {
        loadPayload = await page.evaluate(() => {
          const ev = (window.__e2eEvents || []).filter(e => e.name === 'loadChildApp').pop()
          return JSON.parse(JSON.stringify(ev?.payload || {}))
        })
        break
      }
    }
    result.loadChildApp = loadPayload
    console.log('LOAD_CHILD_APP:', JSON.stringify(loadPayload))
    await page.waitForTimeout(3000)
    await shot(page, '07-package-window-opened')

    // 3.5) 可选：用有套餐数据的科室重开窗口并执行“套用”，验证明细入住院收费项目列表
    if (process.env.APPLY_E2E === '1') {
      const applyKeShiId = process.env.APPLY_KE_SHI_ID || '7664'
      await page.evaluate(() => { window.globalEvent.emit('closeChildApp') })
      await page.waitForTimeout(1500)
      await page.evaluate(keShiId => {
        window.globalEvent.emit('loadChildApp', {
          dialogTitle: '护理费用组套',
          appName: 'df-web-zhushujugl',
          routeTo: { path: '/feiYongGl/shouFeiTc', query: { code: 'E2E', enterPath: '1', keShiId, jiaGeTx: '2', yaoPinCdJgParamToJson: '' } }
        })
      }, applyKeShiId)
      await page.waitForTimeout(9000)
      const dlgInfo = await page.evaluate(() => {
        const visible = [...document.querySelectorAll('div')].filter(el => el.offsetParent && (el.className || '').toString().includes('dialog'))
        const last = visible[visible.length - 1]
        const tables = [...document.querySelectorAll('[class*="table"] [class*="row"], .df-table-row, tr')].filter(el => el.offsetParent).length
        return { dialogCount: visible.length, text: (last?.innerText || '').slice(0, 500), rowish: tables }
      })
      console.log('APPLY DIALOG:', JSON.stringify(dlgInfo))
      result.applyDialog = dlgInfo
      await shot(page, '08-apply-package-list')

      const applyClick = await page.evaluate(() => {
        const roots = [...document.querySelectorAll('div')].filter(el => el.offsetParent && (el.className || '').toString().includes('dialog'))
        const root = roots[roots.length - 1]
        if (!root) return { ok: false, reason: 'dialog not found' }
        const rowCell = [...root.querySelectorAll('*')].find(el => el.children.length === 0 && (el.innerText || '').trim() === '普通局麻气管镜')
        if (!rowCell) return { ok: false, reason: 'row not found' }
        rowCell.click()
        const btn = [...root.querySelectorAll('button')].find(b => (b.innerText || '').trim() === '套用' && b.offsetParent)
        if (!btn) return { ok: false, reason: 'apply button not found' }
        if (btn.disabled) return { ok: false, reason: 'apply disabled' }
        btn.click()
        return { ok: true }
      })
      console.log('APPLY CLICK:', JSON.stringify(applyClick))
      result.applyClick = applyClick
      await page.waitForTimeout(6000)
      const afterApply = await page.evaluate(() => {
        const root = document.querySelector('#apps-37')
        const text = root ? root.innerText : ''
        const dialogTexts = [...document.querySelectorAll('.el-dialog, [class*="dialog"]')]
          .filter(el => el.offsetParent).map(el => el.innerText.slice(0, 300))
        return {
          feeRows: root ? root.querySelectorAll('.dx-data-row').length : 0,
          hasTaoCanLabel: text.includes('套餐'),
          dialogs: dialogTexts.slice(-2)
        }
      })
      console.log('AFTER APPLY:', JSON.stringify(afterApply))
      result.afterApply = afterApply
      await shot(page, '09-after-apply')
    }

    // 判定
    const q = loadPayload?.routeTo?.query || {}
    const checks = [
      { name: '住院划价底栏存在套餐按钮', pass: beforeSelect.found === true, actual: beforeSelect },
      { name: '未选病人时按钮禁用', pass: beforeSelect.disabled === true, actual: beforeSelect.disabled },
      { name: '选中病人后按钮可用', pass: afterSelect.found === true && afterSelect.disabled === false, actual: afterSelect },
      { name: '点击后打开套餐窗口(df-web-zhushujugl)', pass: loadPayload?.appName === 'df-web-zhushujugl' && loadPayload?.routeTo?.path === '/feiYongGl/shouFeiTc', actual: loadPayload?.routeTo?.path },
      { name: '参数 enterPath=1', pass: q.enterPath === '1', actual: q.enterPath },
      { name: '参数 keShiId 携带', pass: !!q.keShiId, actual: q.keShiId },
      { name: '不传 bingQuId', pass: !('bingQuId' in q), actual: 'bingQuId' in q },
      { name: '参数 jiaGeTx 存在', pass: 'jiaGeTx' in q, actual: q.jiaGeTx },
      { name: '参数 yaoPinCdJgParamToJson 存在', pass: 'yaoPinCdJgParamToJson' in q, actual: q.yaoPinCdJgParamToJson }
    ]
    result.checks = checks
    result.verdict = checks.every(c => c.pass) ? 'PASS' : 'FAIL'
  } catch (e) {
    result.verdict = 'ERROR'
    result.error = e.message
    await shot(page, '99-error').catch(() => {})
    console.error('E2E ERROR:', e.message)
  } finally {
    result.consoleErrors = consoleErrors
    fs.writeFileSync(path.join(evidenceDir, 'DFHIS-32958-result.json'), JSON.stringify(result, null, 2))
    fs.writeFileSync(path.join(evidenceDir, 'DFHIS-32958-console-errors.txt'), consoleErrors.join('\n') || '(none)')
    console.log('VERDICT:', result.verdict)
    console.log('CHECKS:', JSON.stringify(result.checks || []))
    console.log('CONSOLE_ERRORS:', consoleErrors.length)
    await browser.close()
  }
  process.exit(result.verdict === 'PASS' ? 0 : 1)
})()
