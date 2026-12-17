'use strict'

// DFHIS-33298 真实页面验证：在线 152 门户 + 本地最终构建包（同源静态映射，不关闭浏览器安全）
// 用法：E2E_USERNAME=.. E2E_PASSWORD=.. DIST_DIR=../evidence/ui/dist-final RUN=final EXPECT=fixed node verify.js

const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const PORTAL = process.env.PORTAL || 'http://192.168.1.151:8015'
const BUNDLE_PREFIX = '/__dfhis33298_bundle/'
const APP_NAME = 'web-chuanranbingbk'
const SYSTEM_NAME = '传染病报卡'
const MENU_GROUP = '报卡管理'
const MENU_LIST = '院内迟报的报告卡'
const MENU_FORM = '疾病上报'
const DIST_DIR = path.resolve(process.env.DIST_DIR || '')
const RUN = process.env.RUN || 'run'
const EXPECT = process.env.EXPECT || 'fixed'
const EXPLORE = process.env.EXPLORE === '1'
const SKIP_STANDALONE = process.env.SKIP_STANDALONE === '1'
const OUT_DIR = path.join(__dirname, 'out', RUN)
const USERNAME = process.env.E2E_USERNAME
const PASSWORD = process.env.E2E_PASSWORD

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json'
}

const NON_CAMPUS_KEYS = ['SHURUMLX', 'SHURUMA', 'COUNDITION']
const FIXED_CONDITION = '按输入码和院区过滤科室'
const RULE_MESSAGE = '诊断时间不能晚于报告日期'

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor (fn, timeoutMs = 15000, stepMs = 400) {
  const end = Date.now() + timeoutMs
  let last
  while (Date.now() < end) {
    try {
      last = await fn()
      if (last) return last
    } catch (e) {
      last = undefined
    }
    await sleep(stepMs)
  }
  return last
}

function campusKeyOf (chaXunCs) {
  return Object.keys(chaXunCs || {}).find(k => !NON_CAMPUS_KEYS.includes(k))
}

function toText (value) {
  return value === null || value === undefined ? '' : String(value)
}

function latestKeShiQuery (rec) {
  const hits = rec.dyResponses.filter(r => (r.post || '').includes('基础公用_科室'))
  return hits[hits.length - 1]
}

function unwrapDyRows (json) {
  const candidates = []
  if (Array.isArray(json)) candidates.push(json[0])
  if (json && !Array.isArray(json)) {
    if (Array.isArray(json.returnData)) candidates.push(json.returnData[0])
    else if (json.returnData && typeof json.returnData === 'object') candidates.push(json.returnData)
    if (Array.isArray(json.data)) candidates.push(json.data[0])
    else if (json.data && typeof json.data === 'object') candidates.push(json.data)
  }
  for (const c of candidates) {
    if (c && Array.isArray(c.data)) return c.data
  }
  return []
}

function parseDy (hit) {
  if (!hit) return null
  let body = null
  try {
    body = JSON.parse(hit.post)[0] || null
  } catch (e) {
    body = null
  }
  let rows = []
  try {
    rows = unwrapDyRows(hit.json)
  } catch (e) {
    rows = []
  }
  return { body, rows, shape: hit.json && !Array.isArray(hit.json) ? Object.keys(hit.json) : (Array.isArray(hit.json) ? ['<array>'] : []) }
}

async function main () {
  if (!USERNAME || !PASSWORD) throw new Error('缺少 E2E_USERNAME / E2E_PASSWORD')
  if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) throw new Error('DIST_DIR 下没有 index.html: ' + DIST_DIR)
  fs.mkdirSync(OUT_DIR, { recursive: true })

  const rec = {
    run: RUN,
    expect: EXPECT,
    portal: PORTAL,
    dist: DIST_DIR,
    startedAt: new Date().toISOString(),
    served: [],
    missing: [],
    requests: [],
    dyResponses: [],
    checks: [],
    notes: [],
    failures: [],
    pageErrors: []
  }
  const check = (id, desc, pass, detail) => {
    rec.checks.push({ id, desc, pass: !!pass, detail })
    console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${desc}`)
  }

  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, ignoreHTTPSErrors: true })

  // 只拦截门户同源的专用静态前缀，用本地最终构建包原字节应答；未命中一律 404
  await context.route(`${PORTAL}${BUNDLE_PREFIX}**`, async (route) => {
    const url = new URL(route.request().url())
    const rel = decodeURIComponent(url.pathname.slice(BUNDLE_PREFIX.length))
    let file = path.join(DIST_DIR, rel)
    if (!file.startsWith(DIST_DIR)) return route.fulfill({ status: 403, body: 'forbidden' })
    if (!rel || fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(DIST_DIR, rel, 'index.html')
    if (!fs.existsSync(file)) {
      rec.missing.push(rel)
      return route.fulfill({ status: 404, body: 'not found: ' + rel })
    }
    rec.served.push(path.relative(DIST_DIR, file))
    return route.fulfill({
      status: 200,
      body: fs.readFileSync(file),
      contentType: MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
    })
  })

  // 导航前向门户源注入灰度会话：主壳按应用名读取入口地址
  await context.addInitScript(({ portal, appName, entry }) => {
    if (location.origin !== portal) return
    try {
      window.chrome = window.chrome || {}
      window.chrome.isDfHisLauncherStart = false
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem(appName, entry)
    } catch (e) {}
  }, { portal: PORTAL, appName: APP_NAME, entry: `${PORTAL}${BUNDLE_PREFIX}` })

  const page = await context.newPage()
  page.on('pageerror', (err) => rec.pageErrors.push(String(err && err.message || err).slice(0, 300)))
  page.on('request', (req) => {
    const url = req.url()
    if (/^POST$/i.test(req.method()) && !/\.(js|css|json|png|ico|woff2?|ttf|svg)(\?|$)/.test(url)) {
      rec.requests.push({ at: Date.now(), url: url.slice(0, 220), post: (req.postData() || '').slice(0, 3000) })
    }
  })
  page.on('response', async (resp) => {
    if (!resp.url().includes('DongTaiCx/getShuJuList')) return
    try {
      rec.dyResponses.push({ at: Date.now(), post: (resp.request().postData() || '').slice(0, 1500), json: await resp.json() })
    } catch (e) {}
  })

  const shot = async (name) => {
    try {
      await page.screenshot({ path: path.join(OUT_DIR, `${name}.png`) })
    } catch (e) {
      rec.notes.push('截图失败 ' + name + ': ' + String(e).slice(0, 120))
    }
  }

  const framesInfo = () => page.frames().map(f => ({ name: f.name(), url: f.url().slice(0, 140) }))

  async function detectScope () {
    const frames = [page.mainFrame(), ...page.frames().filter(f => f !== page.mainFrame())]
    for (const f of frames) {
      try {
        if (await f.locator('.chuanRanBingBkForm').count()) return f
      } catch (e) {}
    }
    return null
  }

  let scope = null
  // 不用 Escape（弹窗默认按 Escape 关闭）：点击弹窗标题收起下拉与日期面板
  const closePopovers = async () => {
    try {
      await scope.getByText('新增传染病报告卡', { exact: true }).first().click({ timeout: 5000 })
    } catch (e) {
      rec.notes.push({ step: 'close-popovers', error: String(e && e.message || e).slice(0, 160) })
    }
    await sleep(700)
  }

  async function detectListScope () {
    const frames = [page.mainFrame(), ...page.frames().filter(f => f !== page.mainFrame())]
    for (const f of frames) {
      try {
        const button = f.getByText('新增', { exact: true }).first()
        if (await button.count() && await button.isVisible()) return f
      } catch (e) {}
    }
    return null
  }

  async function readToasts (scope, ms = 3500) {
    const end = Date.now() + ms
    const seen = new Set()
    while (Date.now() < end) {
      try {
        const texts = await scope.locator('.df-message, .el-message').allInnerTexts()
        texts.forEach(t => seen.add(t.trim()))
      } catch (e) {}
      if (seen.size) await sleep(600)
      await sleep(300)
    }
    return [...seen]
  }

  async function formState () {
    const frames = [page.mainFrame(), ...page.frames().filter(f => f !== page.mainFrame())]
    for (const f of frames) {
      try {
        const state = await f.evaluate(() => {
          const el = document.querySelector('.chuanRanBingBkForm')
          const vm = el && el.__vue__
          if (!vm) return null
          const items = vm.options || []
          const itemOf = (label) => items.find(i => i.label === label) || {}
          const zdKey = itemOf('诊断时间').key
          const bgKey = itemOf('报告日期').key
          return {
            zdKey,
            bgKey,
            zd: vm.form[zdKey],
            bg: vm.form[bgKey],
            parameter: vm.parameter,
            activeYuanQu: vm.$store && vm.$store.state.config ? vm.$store.state.config.activeYuanQu : undefined,
            zdRules: (itemOf('诊断时间').rules || []).map(r => ({ required: r.required, message: r.message, hasValidator: typeof r.validator === 'function', trigger: r.trigger })),
            zdPickerOptionKeys: Object.keys(itemOf('诊断时间').pickerOptions || {}),
            selectableRange: itemOf('诊断时间').pickerOptions ? itemOf('诊断时间').pickerOptions.selectableRange : undefined
          }
        })
        if (state) return state
      } catch (e) {}
    }
    return null
  }

  async function setField (key, value) {
    const frames = [page.mainFrame(), ...page.frames().filter(f => f !== page.mainFrame())]
    for (const f of frames) {
      try {
        const ok = await f.evaluate(({ key, value }) => {
          const vm = document.querySelector('.chuanRanBingBkForm') && document.querySelector('.chuanRanBingBkForm').__vue__
          if (!vm) return false
          vm.$set(vm.form, key, value)
          return true
        }, { key, value })
        if (ok) return true
      } catch (e) {}
    }
    return false
  }

  async function validateField (key, value) {
    const frames = [page.mainFrame(), ...page.frames().filter(f => f !== page.mainFrame())]
    for (const f of frames) {
      try {
        const msg = await f.evaluate(async ({ key, value }) => {
          const vm = document.querySelector('.chuanRanBingBkForm') && document.querySelector('.chuanRanBingBkForm').__vue__
          if (!vm) return null
          vm.$set(vm.form, key, value)
          await vm.$nextTick()
          try {
            const dynForm = vm.$refs.form
            const dfForm = dynForm && (dynForm.$refs.form || dynForm)
            if (!dfForm) return 'no-form'
            if (typeof dfForm.validateField !== 'function') return 'no-validateField: ' + Object.getOwnPropertyNames(Object.getPrototypeOf(dfForm)).filter(k => /valid/i.test(k)).join(',')
            return await new Promise(resolve => dfForm.validateField(key, (errorMessage) => resolve(errorMessage || '')))
          } catch (e) {
            return 'error: ' + String(e && e.message || e).slice(0, 200)
          }
        }, { key, value })
        if (msg !== null) return msg
      } catch (e) {
        rec.notes.push({ step: 'validate-field-error', error: String(e && e.message || e).slice(0, 300) })
      }
    }
    return null
  }

  try {
    // ---- 登录（沿用 dfhis-e2e-reuse 的门户登录配方）----
    await page.goto(PORTAL + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.locator('input').first().waitFor({ timeout: 120000 })
    const loginInputs = page.locator('input')
    await loginInputs.nth(0).fill(USERNAME)
    await loginInputs.nth(1).fill(PASSWORD)
    await loginInputs.nth(2).click()
    await page.getByText('请选择系统', { exact: false }).first().waitFor({ timeout: 30000 })
    await page.locator('input[placeholder*="系统名称"]').first().fill('报卡')
    await sleep(2000)
    const sysItem = page.getByText(SYSTEM_NAME, { exact: false }).first()
    await sysItem.waitFor({ timeout: 30000 })
    rec.systemItem = (await sysItem.innerText()).trim()
    await sysItem.click()
    await sleep(1500)
    await page.getByRole('button', { name: /登\s*录/ }).click()
    await sleep(8000)
    await shot('01-after-login')
    rec.notes.push({ step: 'after-login', frames: framesInfo() })
    if (EXPLORE) {
      const texts = await page.evaluate(() => Array.from(document.querySelectorAll('a,li,span,div,button'))
        .filter(e => e.children.length === 0 && e.textContent.trim().length >= 2 && e.textContent.trim().length <= 14)
        .map(e => e.textContent.trim()).filter((v, i, a) => a.indexOf(v) === i).slice(0, 260))
      rec.notes.push({ step: 'after-login-texts', texts })
    }

    // ---- 菜单：菜单按钮 -> 报卡管理 -> 院内迟报的报告卡 ----
    await page.getByText('菜单', { exact: true }).first().click()
    await sleep(2000)
    await shot('02-menu-open')
    if (EXPLORE) {
      const menuTexts = await page.evaluate(() => Array.from(document.querySelectorAll('a,li,span,div,button'))
        .filter(e => e.children.length === 0 && e.textContent.trim().length >= 2 && e.textContent.trim().length <= 14)
        .map(e => e.textContent.trim()).filter((v, i, a) => a.indexOf(v) === i).slice(0, 200))
      rec.notes.push({ step: 'menu-open-texts', texts: menuTexts })
    }
    await page.getByText(MENU_GROUP, { exact: true }).first().click()
    await sleep(2000)
    await shot('02-menu')
    await page.getByText(MENU_LIST, { exact: true }).first().click()
    const listScope = await waitFor(detectListScope, 40000, 700)
    if (!listScope) {
      rec.notes.push({ step: 'list-not-mounted', frames: framesInfo(), url: page.url() })
      await shot('FAILED-list')
      throw new Error('未找到传染病报告卡列表页（未挂载）')
    }
    rec.notes.push({ step: 'list-mounted', frames: framesInfo(), url: page.url() })
    await sleep(2500)
    await shot('03-list')

    // ---- 新增 -> 全屏弹窗表单 ----
    const addButton = listScope.getByText('新增', { exact: true }).first()
    await addButton.click()
    scope = await waitFor(detectScope, 30000, 700)
    if (!scope) {
      rec.notes.push({ step: 'dialog-not-mounted', frames: framesInfo(), url: page.url() })
      await shot('FAILED-dialog')
      throw new Error('新增弹窗未打开（未找到传染病报告卡表单）')
    }
    await sleep(3000)
    if (EXPLORE) {
      const dom = await scope.evaluate(() => ({
        labels: Array.from(document.querySelectorAll('.chuanRanBingBkForm label')).map(l => l.textContent.trim()).filter(Boolean).slice(0, 60),
        inputs: Array.from(document.querySelectorAll('.chuanRanBingBkForm input')).slice(0, 40).map(i => ({ type: i.type, placeholder: i.placeholder, value: (i.value || '').slice(0, 30), cls: String(i.className).slice(0, 70) })),
        formItemClasses: [...new Set(Array.from(document.querySelectorAll('.chuanRanBingBkForm [class*=form-item]')).map(e => String(e.className).slice(0, 80)))].slice(0, 20)
      }))
      rec.notes.push({ step: 'dialog-dom', dom })
    }
    await shot('04-dialog')

    const state0 = await waitFor(formState, 10000)
    if (!state0) throw new Error('读不到表单组件状态')
    rec.notes.push({ step: 'state-initial', state: state0 })

    // ---- 1. 报告科室下拉：请求参数与候选科室所属院区 ----
    const deptItem = scope.locator('.chuanRanBingBkForm .df-form-item').filter({ hasText: '报告科室' }).first()
    const ksInput = deptItem.locator('input').first()
    const dyCountBefore = rec.dyResponses.length
    const nextKeShiHit = (from) => waitFor(() => (rec.dyResponses.length > from ? latestKeShiQuery(rec) : null), 15000)
    await deptItem.evaluate(el => el.scrollIntoView({ block: 'center' }))
    await sleep(600)
    await ksInput.click()
    await sleep(1000)
    let ksHit = rec.dyResponses.length > dyCountBefore ? latestKeShiQuery(rec) : null
    if (!ksHit) {
      await page.keyboard.type('e')
      ksHit = await nextKeShiHit(dyCountBefore)
    }
    if (!ksHit) {
      await deptItem.locator('.df-input__suffix').first().click()
      ksHit = await nextKeShiHit(dyCountBefore)
    }
    if (!ksHit) throw new Error('报告科室下拉未发出查询请求')
    await sleep(900)
    await shot('05a-dept-dropdown-open')
    const chainInfo = await scope.evaluate(() => {
      const item = Array.from(document.querySelectorAll('.df-select-dropdown__item')).find(e => e.offsetWidth || e.offsetHeight)
      if (!item) return null
      const out = []
      let e = item
      for (let i = 0; i < 8 && e && e !== document.body; i++) {
        const r = e.getBoundingClientRect()
        const cs = getComputedStyle(e)
        out.push({ tag: e.tagName, cls: String(e.className).slice(0, 60), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], display: cs.display, vis: cs.visibility, op: cs.opacity, z: cs.zIndex, ov: cs.overflow, tf: cs.transform.slice(0, 40) })
        e = e.parentElement
      }
      return out
    })
    rec.notes.push({ step: 'dept-dropdown-chain', chainInfo })
    await sleep(600)
    const dyKeyword = parseDy(ksHit)
    const visibleOptions = await scope.evaluate(() => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length)
      return Array.from(document.querySelectorAll('[class*=select-dropdown] *, [class*=select_page] *'))
        .filter(e => e.children.length === 0 && visible(e)).map(e => e.textContent.trim()).filter(Boolean).slice(0, 40)
    })
    rec.notes.push({ step: 'dept-dropdown-options', visibleOptions })
    const popperInfo = await scope.evaluate(() => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length)
      return Array.from(document.querySelectorAll('[class*=select-dropdown], [class*=df_select_page]')).filter(visible).slice(-3).map(e => {
        const r = e.getBoundingClientRect()
        const cs = getComputedStyle(e)
        return { cls: String(e.className).slice(0, 80), rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], display: cs.display, visibility: cs.visibility, opacity: cs.opacity, z: cs.zIndex, items: e.querySelectorAll('li').length }
      })
    })
    rec.notes.push({ step: 'dept-dropdown-popper', popperInfo })
    await sleep(600)
    await shot('05-dept-dropdown')
    const dyCountKeyword = rec.dyResponses.length
    await ksInput.click()
    await page.keyboard.press('Meta+A')
    await page.keyboard.press('Backspace')
    const ksHitFull = await nextKeShiHit(dyCountKeyword)
    const dy = parseDy(ksHitFull || ksHit)
    const campusKey = dy && dy.body ? campusKeyOf(dy.body.chaXunCs) : undefined
    const rowCampusField = campusKey || (dy && dy.rows[0] ? Object.keys(dy.rows[0]).find(k => /YUANQUID/i.test(k)) : undefined)
    const rowCampuses = dy ? [...new Set(dy.rows.map(r => toText(r[rowCampusField])))] : []
    rec.notes.push({
      step: 'report-dept-query',
      condition: dy && dy.body ? dy.body.fuWuTjMc : null,
      chaXunCsKeys: dy && dy.body ? Object.keys(dy.body.chaXunCs || {}) : [],
      campusKey,
      campusParam: dy && dy.body ? dy.body.chaXunCs[campusKey] : undefined,
      activeYuanQu: state0.activeYuanQu,
      rows: dy ? dy.rows.length : 0,
      rowCampuses,
      shape: dy ? dy.shape : null,
      rawSample: ksHit ? JSON.stringify(ksHit.json).slice(0, 700) : null,
      sample: dy ? dy.rows.slice(0, 5).map(r => r.KESHIMC) : []
    })
    await shot('05-dept-dropdown')
    if (EXPLORE) {
      const dropdownDom = await scope.evaluate(() => {
        const visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length)
        const panel = Array.from(document.querySelectorAll('[class*=select-dropdown], [class*=popper]')).filter(visible).pop()
        return panel ? { cls: String(panel.className).slice(0, 120), html: panel.outerHTML.slice(0, 2500) } : null
      })
      rec.notes.push({ step: 'dept-dropdown-dom', dropdownDom })
    }
    const dy2 = dyKeyword
    rec.notes.push({ step: 'report-dept-query-search', rows: dy2 ? dy2.rows.length : 0, rowCampuses: dy2 ? [...new Set(dy2.rows.map(r => toText(r[rowCampusField])))] : [] })
    await closePopovers()

    if (EXPECT === 'fixed') {
      check('AC-001a', '报告科室查询使用按院区过滤的条件', !!dy && dy.body && dy.body.fuWuTjMc === FIXED_CONDITION, dy && dy.body ? dy.body.fuWuTjMc : null)
      check('AC-001b', '查询参数带当前院区', !!dy && !!campusKey && toText(dy.body.chaXunCs[campusKey]) === toText(state0.activeYuanQu), { campusParam: dy && dy.body ? dy.body.chaXunCs[campusKey] : undefined, activeYuanQu: state0.activeYuanQu })
      check('AC-001c', '候选科室全部属于当前院区', !!dy && dy.rows.length > 0 && rowCampuses.length === 1 && rowCampuses[0] === toText(state0.activeYuanQu), { rows: dy ? dy.rows.length : 0, rowCampuses })
      check('AC-002', '按关键字检索仍只返回当前院区科室', !!dy2 && dy2.rows.length > 0 && [...new Set(dy2.rows.map(r => toText(r[rowCampusField])))].length === 1, { rows: dy2 ? dy2.rows.length : 0 })
    } else {
      check('BASE-001', '基线：报告科室查询不带院区参数（缺陷复现）', !!dy && (!campusKey || !toText(dy.body.chaXunCs[campusKey])), { condition: dy && dy.body ? dy.body.fuWuTjMc : null, campusKey })
      check('BASE-001b', '基线：候选科室跨多个院区（缺陷复现）', rowCampuses.length > 1, { rows: dy ? dy.rows.length : 0, rowCampuses })
    }

    // ---- 2. 诊断时间选择器：日期格约束与时刻超限纠正 ----
    const zdInput = scope.locator('.chuanRanBingBkForm .df-form-item').filter({ hasText: '诊断时间' }).locator('input').first()
    const bgMoment = String(state0.bg || '')
    const bgDay = bgMoment.slice(8, 10)
    const bgHour = Number(bgMoment.slice(11, 13))
    const pad = (n) => String(n).padStart(2, '0')
    const dayText = (day) => `${bgMoment.slice(0, 8)}${pad(day)}`
    const midnight = `${dayText(Number(bgDay))} 00:00:00`
    const lateHour = bgHour + 2 <= 23 ? bgHour + 2 : 23
    const canPickLateHour = bgHour + 2 <= 23
    await zdInput.click()
    await sleep(1200)
    const cellsOf = () => scope.evaluate(() => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length)
      const panel = Array.from(document.querySelectorAll('.df-picker-panel')).filter(visible).pop()
      if (!panel) return null
      const tds = Array.from(panel.querySelectorAll('.df-date-table td'))
      return {
        panelClass: String(panel.className).slice(0, 100),
        tds: tds.map(td => ({ text: td.textContent.trim(), cls: String(td.className) })),
        headerInputs: Array.from(panel.querySelectorAll('.df-date-picker__time-header input')).map(i => i.value)
      }
    })
    const cells0 = await waitFor(cellsOf, 8000)
    if (EXPLORE) rec.notes.push({ step: 'picker-dom', cells: cells0 && { panelClass: cells0.panelClass, headerInputs: cells0.headerInputs, sample: cells0.tds.slice(0, 45) } })
    await shot('06-zd-picker')
    const currentMonthCells = (cells) => (cells ? cells.tds.filter(c => /^\d{1,2}$/.test(c.text) && !/prev-month|next-month/.test(c.cls)) : [])
    const futureCells = currentMonthCells(cells0).filter(c => Number(c.text) > Number(bgDay))
    const reportDayCell = currentMonthCells(cells0).find(c => Number(c.text) === Number(bgDay))
    rec.notes.push({ step: 'picker-cells', reportDay: bgDay, future: futureCells.length, futureAvailable: futureCells.filter(c => /\bavailable\b/.test(c.cls)).length, reportDayClass: reportDayCell ? reportDayCell.cls : null })
    if (EXPECT === 'fixed') {
      check('AC-003', '报告日期之后的日期格不可选', futureCells.length > 0 && futureCells.every(c => !/\bavailable\b/.test(c.cls)), { future: futureCells.length, available: futureCells.filter(c => /\bavailable\b/.test(c.cls)).length })
    } else {
      check('BASE-003', '基线：报告日期之后的日期格可选（缺陷复现）', futureCells.length > 0 && futureCells.every(c => /\bavailable\b/.test(c.cls)), { future: futureCells.length, available: futureCells.filter(c => /\bavailable\b/.test(c.cls)).length })
    }

    const clickDayCell = async (day) => {
      const locator = scope.locator('.df-picker-panel:visible .df-date-table td:not(.prev-month):not(.next-month)').filter({ hasText: new RegExp(`^${day}$`) }).first()
      try {
        await locator.click({ timeout: 1500 })
        return 'mouse'
      } catch (e) {
        return scope.evaluate(({ day }) => {
          const visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length)
          const panel = Array.from(document.querySelectorAll('.df-picker-panel')).filter(visible).pop()
          if (!panel) return 'no-panel'
          const td = Array.from(panel.querySelectorAll('.df-date-table td')).find(t => t.textContent.trim() === String(day) && !/prev-month|next-month/.test(t.className))
          if (!td) return 'no-cell'
          td.click()
          return 'dom-click'
        }, { day })
      }
    }
    const openTimePanel = async () => scope.evaluate(() => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length)
      const panel = Array.from(document.querySelectorAll('.df-picker-panel')).filter(visible).pop()
      if (!panel) return false
      const timeInput = panel.querySelector('.df-date-picker__time-header .df-date-picker__editor-wrap:nth-of-type(2) input')
      if (!timeInput) return false
      timeInput.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      timeInput.focus()
      return true
    })
    const clickHour = (hour) => scope.evaluate(({ hour }) => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length)
      const panel = Array.from(document.querySelectorAll('.df-picker-panel')).filter(visible).pop()
      const wrapper = panel && panel.querySelector('.df-time-spinner__wrapper')
      const li = wrapper && Array.from(wrapper.querySelectorAll('.df-time-spinner__item')).find(l => Number(l.textContent.trim()) === hour)
      if (!li) return 'no-hour'
      li.click()
      return 'clicked'
    }, { hour })
    if (reportDayCell) {
      // A. 当前无值时点报告当日 -> 当日零点
      const modeA = await clickDayCell(Number(bgDay))
      await sleep(1000)
      const stateA = await formState()
      rec.notes.push({ step: 'pick-report-day-empty', modeA, zd: stateA && stateA.zd })

      if (canPickLateHour) {
        // B. 报告当日选一个晚于报告时刻的小时
        await openTimePanel()
        await sleep(700)
        const toastB = readToasts(scope, 6000)
        const hourModeB = await clickHour(lateHour)
        await sleep(500)
        const toastDomCountB = await scope.locator('.df-message').count()
        await shot('07-zd-report-day-late-hour')
        const toastsB = await toastB
        const stateB = await formState()
        rec.notes.push({ step: 'report-day-late-hour', hourModeB, lateHour, reportTime: bgMoment.slice(11), zd: stateB && stateB.zd, toastsB, toastDomCountB })
        if (EXPECT === 'fixed') {
          check('AC-004', '报告当日选晚于报告时刻的小时：回到当日零点并只提示一次', hourModeB === 'clicked' && !!stateB && stateB.zd === midnight && toastsB.some(t => t.includes(RULE_MESSAGE)) && toastDomCountB === 1, { zd: stateB && stateB.zd, toastsB, toastDomCountB })
        } else {
          check('BASE-004', '基线：报告当日可选晚于报告时刻的小时（缺陷复现）', hourModeB === 'clicked' && !!stateB && stateB.zd !== midnight, { zd: stateB && stateB.zd })
        }
      } else {
        rec.notes.push({ step: 'skip-late-hour', reason: '报告时刻已接近当天结束' })
      }

      // C. 更早日期选同一小时 -> 保留；D. 再切到报告当日 -> 回到零点并提示
      const earlierDay = Number(bgDay) > 1 ? Number(bgDay) - 1 : Number(bgDay) + 1
      if (earlierDay < Number(bgDay) && canPickLateHour) {
        const modeC = await clickDayCell(earlierDay)
        await sleep(1000)
        await openTimePanel()
        await sleep(700)
        const hourModeC = await clickHour(lateHour)
        await sleep(800)
        const stateC = await formState()
        rec.notes.push({ step: 'earlier-day-late-hour', modeC, hourModeC, zd: stateC && stateC.zd })
        const toastD = readToasts(scope, 6000)
        const modeD = await clickDayCell(Number(bgDay))
        await sleep(500)
        const toastsD = await toastD
        const stateD = await formState()
        rec.notes.push({ step: 'switch-to-report-day', modeD, zdBefore: stateC && stateC.zd, zdAfter: stateD && stateD.zd, toastsD })
        if (EXPECT === 'fixed') {
          check('AC-005', '更早日期选同一小时：保留所选时刻', hourModeC === 'clicked' && !!stateC && stateC.zd === `${dayText(earlierDay)} ${pad(lateHour)}:00:00`, { zd: stateC && stateC.zd })
          check('AC-004b', '从更早日期的较晚时刻切到报告当日：回到当日零点并提示', !!stateD && stateD.zd === midnight && toastsD.some(t => t.includes(RULE_MESSAGE)), { zdBefore: stateC && stateC.zd, zdAfter: stateD && stateD.zd, toastsD })
        } else {
          check('BASE-004b', '基线：切到报告当日不做纠正（缺陷复现）', !!stateD && stateD.zd !== midnight, { zdBefore: stateC && stateC.zd, zdAfter: stateD && stateD.zd })
        }
      }
    }
    await closePopovers()

    // ---- 2b. 手工输入诊断时间 ----
    const typeZhenDuan = async (text) => {
      await zdInput.click()
      await page.keyboard.press('Meta+A')
      await page.keyboard.type(text, { delay: 20 })
      const toastPromise = readToasts(scope, 2500)
      await page.keyboard.press('Tab')
      const toasts = await toastPromise
      return toasts
    }
    const typedGoodDay = Number(bgDay) > 1 ? Number(bgDay) - 1 : Number(bgDay) + 1
    const typedLate = `${dayText(Number(bgDay))} ${pad(lateHour)}:00:00`
    const typedGood = `${dayText(typedGoodDay)} 09:00:00`
    const typedFuture = `${dayText(Number(bgDay) < 28 ? Number(bgDay) + 1 : 1)} 08:00:00`
    const toastsTypedGood = await typeZhenDuan(typedGood)
    const stateTypedGood = await formState()
    const toastsTypedFuture = await typeZhenDuan(typedFuture)
    const stateTypedFuture = await formState()
    let toastsTypedLate = []
    let stateTypedLate = null
    if (canPickLateHour) {
      toastsTypedLate = await typeZhenDuan(typedLate)
      stateTypedLate = await formState()
    }
    rec.notes.push({ step: 'typed-input', typedGood, zdGood: stateTypedGood && stateTypedGood.zd, toastsTypedGood, typedFuture, zdFuture: stateTypedFuture && stateTypedFuture.zd, typedLate, zdLate: stateTypedLate && stateTypedLate.zd, toastsTypedLate })
    check('AC-006e', '手工输入不晚于报告日期的时间：按输入值生效', !!stateTypedGood && stateTypedGood.zd === typedGood, { zd: stateTypedGood && stateTypedGood.zd })
    if (EXPECT === 'fixed') {
      check('AC-006f', '手工输入报告日期之后的时间：不生效', !!stateTypedFuture && stateTypedFuture.zd !== typedFuture, { zd: stateTypedFuture && stateTypedFuture.zd })
      if (canPickLateHour) {
        check('AC-006g', '手工输入报告当日较晚时刻：回到当日零点并提示', !!stateTypedLate && stateTypedLate.zd === midnight && toastsTypedLate.some(t => t.includes(RULE_MESSAGE)), { zd: stateTypedLate && stateTypedLate.zd, toastsTypedLate })
      }
    } else {
      check('BASE-006f', '基线：手工输入报告日期之后的时间也能生效（缺陷复现）', !!stateTypedFuture && stateTypedFuture.zd === typedFuture, { zd: stateTypedFuture && stateTypedFuture.zd })
    }

    // ---- 3. 字段校验规则（真实表单项，不触发保存）----
    const badDay = Number(bgDay) < 28 ? Number(bgDay) + 1 : Number(bgDay) - 1
    const badValue = `${bgMoment.slice(0, 8)}${String(badDay).padStart(2, '0')} 00:00:00`
    const goodValue = `${bgMoment.slice(0, 8)}${String(Number(bgDay) > 1 ? Number(bgDay) - 1 : Number(bgDay)).padStart(2, '0')} 09:00:00`
    const msgBad = await validateField(state0.zdKey, badValue)
    const msgGood = await validateField(state0.zdKey, goodValue)
    rec.notes.push({ step: 'validate-field', badValue, msgBad, goodValue, msgGood })
    if (EXPECT === 'fixed') {
      check('AC-006a', '字段校验：晚于报告日期被拦并给出提示', msgBad === RULE_MESSAGE, { msgBad })
      check('AC-006b', '字段校验：不晚于报告日期通过', msgGood === '', { msgGood })
    } else {
      check('BASE-006', '基线：晚于报告日期不触发该规则（缺陷复现）', msgBad !== RULE_MESSAGE, { msgBad })
    }

    // ---- 4. 真实点击「确定」：时间倒挂被拦截，且不发出保存/锚点请求 ----
    await setField(state0.zdKey, badValue)
    await sleep(500)
    const reqBefore = rec.requests.length
    await scope.locator('.dialog-footer:visible button').filter({ hasText: /确/ }).last().click()
    const toasts = await readToasts(scope, 4000)
    const reqAfter = rec.requests.slice(reqBefore).map(r => ({ url: r.url, post: (r.post || '').slice(0, 200) }))
    rec.toasts = toasts
    rec.notes.push({ step: 'after-confirm-click', toasts, requestsAfterConfirm: reqAfter })
    await shot('08-confirm-blocked')
    const mutationRequests = reqAfter.filter(r => /chuanRanBingBk\/(create|update)|maoDian|anchor|Anchor|yewugymk/i.test(r.url + ' ' + r.post))
    if (EXPECT === 'fixed') {
      check('AC-006c', '点击确定：提示「诊断时间不能晚于报告日期」', toasts.some(t => t.includes(RULE_MESSAGE)), { toasts })
      check('AC-006d', '点击确定：未发出保存与锚点请求', mutationRequests.length === 0, { total: reqAfter.length, mutation: mutationRequests.map(r => r.url) })
    } else {
      check('BASE-006c', '基线：点击确定不提示该规则（缺陷复现）', !toasts.some(t => t.includes(RULE_MESSAGE)), { toasts })
      check('BASE-006d', '基线：点击确定未发出保存与锚点请求（必填项为空）', mutationRequests.length === 0, { total: reqAfter.length, mutation: mutationRequests.map(r => r.url) })
    }

    // ---- 5. 独立表单页（菜单：疾病上报）：同一表单的第二个入口 ----
    if (!SKIP_STANDALONE) {
      const visibleFormIn = (f) => f.evaluate(() => {
        const el = Array.from(document.querySelectorAll('.chuanRanBingBkForm')).find(e => e.offsetWidth || e.offsetHeight)
        return !!(el && el.__vue__)
      })
      const withVisibleForm = (f, fn, arg) => f.evaluate(fn, arg)
      await page.getByText('菜单', { exact: true }).first().click()
      await sleep(1500)
      await page.getByText(MENU_FORM, { exact: true }).first().click()
      await sleep(7000)
      rec.notes.push({ step: 'standalone-open', url: page.url(), frames: framesInfo() })
      await shot('09-standalone')
      let scope2 = null
      for (const f of [page.mainFrame(), ...page.frames()]) {
        try { if (await visibleFormIn(f)) { scope2 = f; break } } catch (e) {}
      }
      if (!scope2) {
        rec.notes.push({ step: 'standalone-not-mounted', url: page.url() })
        check('AC-008', '独立表单页（疾病上报）可打开同一表单', false, { url: page.url() })
      } else {
        const state2 = await withVisibleForm(scope2, () => {
          const vm = Array.from(document.querySelectorAll('.chuanRanBingBkForm')).find(e => e.offsetWidth || e.offsetHeight).__vue__
          const items = vm.options || []
          const itemOf = (label) => items.find(i => i.label === label) || {}
          const cs = (vm.parameter && vm.parameter.chaXunCs) || {}
          return {
            zdKey: itemOf('诊断时间').key,
            bg: vm.form[itemOf('报告日期').key],
            fuWuTjMc: vm.parameter && vm.parameter.fuWuTjMc,
            campusParam: Object.entries(cs).filter(([k]) => !['SHURUMLX', 'SHURUMA', 'COUNDITION'].includes(k)).map(([, v]) => v)[0],
            activeYuanQu: vm.$store && vm.$store.state.config ? vm.$store.state.config.activeYuanQu : undefined,
            hasValidator: (itemOf('诊断时间').rules || []).some(r => typeof r.validator === 'function'),
            pickerKeys: Object.keys(itemOf('诊断时间').pickerOptions || {})
          }
        })
        rec.notes.push({ step: 'standalone-state', state: state2 })
        const ksInput2 = scope2.locator('.chuanRanBingBkForm:visible .df-form-item').filter({ hasText: '报告科室' }).locator('input').first()
        const before2 = rec.dyResponses.length
        await ksInput2.click()
        await sleep(800)
        await page.keyboard.type('e')
        const hit2 = await waitFor(() => (rec.dyResponses.length > before2 ? latestKeShiQuery(rec) : null), 15000)
        const d2 = parseDy(hit2)
        const field2 = campusKeyOf(d2 && d2.body ? d2.body.chaXunCs : {}) || (d2 && d2.rows[0] ? Object.keys(d2.rows[0]).find(k => /YUANQUID/i.test(k)) : undefined)
        const campuses2 = d2 ? [...new Set(d2.rows.map(r => toText(r[field2])))] : []
        rec.notes.push({ step: 'standalone-dept-query', condition: d2 && d2.body ? d2.body.fuWuTjMc : null, campusParam: d2 && d2.body ? d2.body.chaXunCs[campusKeyOf(d2.body.chaXunCs)] : undefined, rows: d2 ? d2.rows.length : 0, campuses2 })
        const bg2 = String(state2.bg || '')
        const bad2 = `${bg2.slice(0, 8)}${String(Number(bg2.slice(8, 10)) < 28 ? Number(bg2.slice(8, 10)) + 1 : 1).padStart(2, '0')} 00:00:00`
        const msg2 = await withVisibleForm(scope2, async ({ key, value }) => {
          const vm = Array.from(document.querySelectorAll('.chuanRanBingBkForm')).find(e => e.offsetWidth || e.offsetHeight).__vue__
          vm.$set(vm.form, key, value)
          await vm.$nextTick()
          const dfForm = vm.$refs.form && vm.$refs.form.$refs.form
          if (!dfForm || typeof dfForm.validateField !== 'function') return 'no-form'
          return await new Promise(resolve => dfForm.validateField(key, (errorMessage) => resolve(errorMessage || '')))
        }, { key: state2.zdKey, value: bad2 })
        rec.notes.push({ step: 'standalone-validate', bad2, msg2 })
        if (EXPECT === 'fixed') {
          check('AC-008a', '独立表单页：报告科室查询按院区过滤', state2.fuWuTjMc === FIXED_CONDITION && toText(state2.campusParam) === toText(state2.activeYuanQu), state2)
          check('AC-008b', '独立表单页：候选科室全部属于当前院区', !!d2 && d2.rows.length > 0 && campuses2.length === 1 && campuses2[0] === toText(state2.activeYuanQu), { rows: d2 ? d2.rows.length : 0, campuses2 })
          check('AC-008c', '独立表单页：诊断时间校验规则生效', state2.hasValidator === true && msg2 === RULE_MESSAGE, { hasValidator: state2.hasValidator, msg2 })
        } else {
          check('BASE-008', '基线：独立表单页不带院区参数且无该规则（缺陷复现）', !state2.campusParam && state2.hasValidator === false && msg2 === '', { campusParam: state2.campusParam, hasValidator: state2.hasValidator, msg2 })
        }
      }
    }

    // ---- 6. 灰度挂载证据：入口、配置与懒加载块均由本地构建包应答 ----
    const servedSet = new Set(rec.served)
    check('MOUNT-001', '入口 index.html 由本地构建包应答', servedSet.has('index.html'), [...servedSet].slice(0, 40))
    check('MOUNT-002', '子应用 config.json 由本地构建包应答', servedSet.has('config.json'))
    const bundleConfig = JSON.parse(fs.readFileSync(path.join(DIST_DIR, 'config.json'), 'utf8'))
    rec.bundle = bundleConfig
    check('MOUNT-003', '加载的构建包与预期一致', !!bundleConfig && (EXPECT !== 'fixed' || String(bundleConfig.branch).includes('DFHIS-33298')), bundleConfig)
    check('MOUNT-004', '没有未命中的静态资源', rec.missing.length === 0, rec.missing.slice(0, 20))
  } catch (e) {
    rec.failures.push(String((e && e.stack) || e).slice(0, 1200))
    await shot('FAILED')
    console.error('FAILED:', String((e && e.message) || e).slice(0, 400))
  } finally {
    rec.finishedAt = new Date().toISOString()
    rec.summary = { passed: rec.checks.filter(c => c.pass).length, failed: rec.checks.filter(c => !c.pass).length }
    fs.writeFileSync(path.join(OUT_DIR, 'result.json'), JSON.stringify(rec, null, 2))
    await browser.close()
    console.log('RESULT=' + JSON.stringify({ run: rec.run, summary: rec.summary, checks: rec.checks.map(c => `${c.pass ? 'PASS' : 'FAIL'} ${c.id}`), failures: rec.failures.map(f => f.split('\n')[0]), out: OUT_DIR }))
    process.exitCode = rec.failures.length || rec.summary.failed ? 1 : 0
  }
}

main().catch((e) => {
  console.error('FATAL:', e)
  process.exit(2)
})
