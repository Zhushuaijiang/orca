/*
 * DFHIS-33087 主流程验收：152 共享门户真实后端 + devDebug 灰度接管本地 df-web-zhuyuanhsz(8045)。
 * 覆盖：待复核真实数据查询、同条件并发 search 合并、药品请领弹窗查询、直接药品菜单查询。
 * 只读：不点击请领确认、不保存；仅打开页面与查询。
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require('playwright-core')

const OUT = path.resolve(__dirname, 'main-flow-evidence')
fs.mkdirSync(OUT, { recursive: true })
const baseUrl = (process.env.DFHIS_BASE_URL || 'http://192.168.1.152:8015').replace(/\/$/, '')
const grayPort = process.env.E2E_GRAY_PORT || '8045'
const wardCandidates = [process.env.E2E_WARD, '手术室病区', '呼吸与危重症医学科一病区'].filter(Boolean)
const REVIEW_API = 'getlistbybingquid'
const QL_API = 'getListDaiQingLingYiZhuZx'
const sleep = ms => new Promise(r => setTimeout(r, ms))

function loadPassword () {
  if (process.env.E2E_PASSWORD) return process.env.E2E_PASSWORD
  if (process.env.DFHIS_PASSWORD) return process.env.DFHIS_PASSWORD
  const envFile = path.join(os.homedir(), '.dfhis-e2e-env')
  if (!fs.existsSync(envFile)) throw new Error('缺少口令：请设置环境变量或 ~/.dfhis-e2e-env')
  const line = fs.readFileSync(envFile, 'utf8').split(/\r?\n/).find(x => x.startsWith('DFHIS_PASSWORD='))
  if (!line) throw new Error('~/.dfhis-e2e-env 缺少 DFHIS_PASSWORD')
  return line.slice('DFHIS_PASSWORD='.length).trim().replace(/^['"]|['"]$/g, '')
}

function loadUser () {
  if (process.env.E2E_USER) return process.env.E2E_USER
  const envFile = path.join(os.homedir(), '.dfhis-e2e-env')
  if (fs.existsSync(envFile)) {
    const line = fs.readFileSync(envFile, 'utf8').split(/\r?\n/).find(x => x.startsWith('DFHIS_USERNAME='))
    if (line && line.slice('DFHIS_USERNAME='.length).trim()) return line.slice('DFHIS_USERNAME='.length).trim()
  }
  return 'DBA'
}

const result = {
  baseUrl,
  grayPort,
  ward: null,
  scenarios: [],
  requests: { review: [], ql: [] },
  consoleErrors: [],
  pageErrors: [],
  ok: false
}
const shot = async (page, name) => page.screenshot({ path: path.join(OUT, `${name}.png`) }).catch(() => {})

async function ensureWard (page) {
  for (let i = 0; i < 16; i++) {
    const dlg = page.locator('.df-dialog__wrapper:visible,.el-dialog__wrapper:visible').filter({ hasText: /选择病区|选择科室/ }).first()
    if (await dlg.isVisible().catch(() => false)) {
      const text = await dlg.innerText().catch(() => '')
      const ward = wardCandidates.find(w => text.includes(w))
      if (!ward) {
        result.wardDialogText = text.replace(/\s+/g, ' ').slice(0, 800)
        throw new Error('病区选择框内无候选病区: ' + wardCandidates.join(','))
      }
      await dlg.getByText(ward, { exact: true }).first().click({ force: true })
      await dlg.getByRole('button', { name: /确定|确认/ }).last().click({ force: true })
      await sleep(2500)
      result.ward = ward
      return true
    }
    await sleep(500)
  }
  return false
}

async function login (page) {
  await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  const user = page.getByPlaceholder(/请输入(账户|账号)/).first()
  await user.waitFor({ state: 'visible', timeout: 60000 })
  await user.fill(loadUser())
  await user.press('Tab')
  await sleep(2600)
  await page.getByPlaceholder(/请输入.*密码/).first().fill(loadPassword())
  await page.getByPlaceholder(/请选择系统/).first().click()
  let picked = false
  for (let i = 0; i < 30 && !picked; i++) {
    await sleep(700)
    picked = await page.locator('.app-item:visible').filter({ hasText: '病区护士站' }).first().click().then(() => true).catch(() => false)
    if (!picked) picked = await page.locator('.el-select-dropdown:visible li').filter({ hasText: '病区护士站' }).first().click().then(() => true).catch(() => false)
    if (!picked && i % 8 === 7) await page.getByPlaceholder(/请选择系统/).first().click({ force: true }).catch(() => {})
  }
  if (!picked) throw new Error('未选择病区护士站')
  await page.getByRole('button', { name: /登\s*录/ }).first().click()
  await sleep(6000)
  await ensureWard(page)
  await page.locator('.portal-menu-button').first().waitFor({ state: 'visible', timeout: 90000 })
}

async function frameOf (page) {
  for (const f of page.frames()) {
    if (f.url().startsWith('chrome-error:')) continue
    if (!/\/apps\/12\//.test(f.url())) continue
    const ok = await f.evaluate(() => !!(document.querySelector('.layout-left') || document.querySelector('.lists') || document.querySelector('.yi-zhu-fu-he'))).catch(() => false)
    if (ok) return f
  }
  return null
}

function attachCapture (page) {
  page.__captured = { review: [], ql: [] }
  page.on('request', r => {
    const url = r.url()
    const entry = { t: Date.now(), url, method: r.method(), payload: null, done: false }
    try { entry.payload = JSON.parse(r.postData() || 'null') } catch (e) { entry.payload = r.postData() }
    if (url.toLowerCase().includes(REVIEW_API)) page.__captured.review.push(entry)
    if (url.includes(QL_API)) page.__captured.ql.push(entry)
  })
  page.on('response', async r => {
    const url = r.url()
    const list = url.toLowerCase().includes(REVIEW_API) ? page.__captured.review : url.includes(QL_API) ? page.__captured.ql : null
    if (!list) return
    const entry = list.filter(x => x.url === url && x.t >= Date.now() - 120000).slice(-1)[0]
    if (!entry) return
    entry.done = true
    entry.doneAt = Date.now()
    entry.status = r.status()
    entry.durationMs = entry.doneAt - entry.t
    try {
      const body = await r.json()
      entry.bodyShape = Array.isArray(body) ? `array:${body.length}` : Object.keys(body || {}).join(',')
      entry.rowCount = Array.isArray(body) ? body.length : null
    } catch (e) { entry.bodyShape = 'non-json' }
  })
  page.on('pageerror', e => result.pageErrors.push(String(e.message).slice(0, 300)))
  page.on('console', m => { if (m.type() === 'error') result.consoleErrors.push(String(m.text()).slice(0, 300)) })
}

const requestKey = entry => {
  if (entry.payload && typeof entry.payload === 'object') return JSON.stringify(entry.payload)
  return String(entry.payload || '')
}

function sameKeyOverlaps (list) {
  const overlaps = []
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]
      const b = list[j]
      if (requestKey(a) !== requestKey(b)) continue
      if (b.t < (a.doneAt || Infinity)) overlaps.push({ i, j, key: requestKey(a).slice(0, 240) })
    }
  }
  return overlaps
}

async function openRoute (page, route, readyText, attempts = 8) {
  for (let i = 0; i < attempts; i++) {
    await page.goto(baseUrl + route, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await sleep(2500)
    await ensureWard(page)
    for (let j = 0; j < 25; j++) {
      await sleep(1200)
      const f = await frameOf(page)
      if (!f) continue
      const ready = await f.evaluate((text) => ({ hit: (document.body ? document.body.innerText : '').includes(text), text: (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').slice(0, 300) }), readyText).catch(() => null)
      if (ready && ready.hit) return f
    }
    result[`routeRetry_${route}`] = i + 1
    await sleep(5000)
  }
  await shot(page, 'route-not-ready')
  throw new Error('route not ready: ' + route)
}

async function findVm (page, name, extraSeen) {
  const f = await frameOf(page)
  if (!f) return null
  return f.evaluate(({ name, extraSeen }) => {
    const needles = ['.yi-zhu-fu-he', '.layout-left', '.lists', '.yao-pin-qing-ling']
    const roots = []
    for (const sel of needles) {
      const el = document.querySelector(sel)
      if (el && el.__vue__) roots.push(el.__vue__)
    }
    if (!roots.length) {
      const any = [...document.querySelectorAll('*')].find(el => el.__vue__)
      if (any) roots.push(any.__vue__)
    }
    const queue = roots.map(v => v.$root).concat(roots)
    const seen = new Set()
    while (queue.length) {
      const vm = queue.shift()
      if (!vm || seen.has(vm)) continue
      seen.add(vm)
      if (vm.$options.name === name) {
        return {
          name: vm.$options.name,
          loading: vm.daiFuHeLoading !== undefined ? vm.daiFuHeLoading : vm.loading,
          bingQuId: vm.bingQuId,
          selectBingRen: Array.isArray(vm.selectBingRen) ? vm.selectBingRen.length : null,
          rows: Array.isArray(vm.tableDataTop) ? vm.tableDataTop.length : null,
          filtered: Array.isArray(vm.filterTableData) ? vm.filterTableData.length : null,
          hasCoordinator: !!vm.daiFuHeQueryCoordinator
        }
      }
      for (const child of vm.$children || []) queue.push(child)
    }
    if (extraSeen) return { name: null }
    return null
  }, { name, extraSeen }).catch(() => null)
}

async function selectOnePatient (page) {
  let f = await frameOf(page)
  if (!f) throw new Error('no frame for patient selection')
  const header = f.locator('.layout-left .dx-datagrid-header-check, .layout-left .dx-header-row .dx-checkbox, .layout-left .dx-select-checkbox').first()
  const headerVisible = await header.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false)
  if (headerVisible) {
    // 先清空全选，再勾第一行
    const checked = await header.evaluate(el => /dx-checkbox-checked/.test(el.className || '') || !!el.querySelector('.dx-checkbox-checked')).catch(() => false)
    if (checked) { await header.click({ force: true }).catch(() => {}); await sleep(1200) }
  }
  const rowBox = f.locator('.layout-left .dx-data-row .dx-select-checkbox, .layout-left .dx-data-row .dx-checkbox').first()
  if (await rowBox.count()) await rowBox.click({ force: true }).catch(() => {})
  else {
    const row = f.locator('.layout-left .dx-data-row').first()
    if (!await row.count()) throw new Error('左侧病人列表无数据行')
    await row.click({ force: true }).catch(() => {})
  }
  await sleep(2500)
  return true
}

async function waitDaiFuHe (page, timeoutMs = 90000, expectRows = null) {
  const started = Date.now()
  let info = null
  while (Date.now() - started < timeoutMs) {
    await sleep(1200)
    info = await findVm(page, 'DaiFuHe', false)
    if (!info) continue
    const review = page.__captured.review
    const last = review[review.length - 1]
    const settled = info.loading === false && (!last || last.done)
    if (settled && (expectRows === null || (info.rows || 0) >= expectRows)) return info
  }
  return info
}

async function daiFuHeScenario (page) {
  const before = page.__captured.review.length
  await openRoute(page, '/apps/12/yiZhuFuHe', '待复核')
  const mounted = await findVm(page, 'DaiFuHe', false)
  await shot(page, 'daiFuHe-mounted')
  // 页面默认全选病人并自动查询，保持默认状态验收主路径，不缩小选择范围
  const settled = await waitDaiFuHe(page, 120000, 1)
  const reqs = page.__captured.review.slice(before)
  const rows = settled ? settled.rows : null
  const risks = []
  if (!settled) risks.push('未找到 DaiFuHe 组件')
  else {
    if (settled.loading !== false) risks.push('loading 未结束')
    if (settled.hasCoordinator !== true) risks.push('未加载 requestCoordinator')
  }
  if (!reqs.length) risks.push('页面未发出 getListByBingQuId')
  if (reqs.some(r => r.status && r.status >= 400)) risks.push('待复核接口 HTTP 失败')
  const overlaps = sameKeyOverlaps(reqs)
  if (overlaps.length) risks.push('同条件进行中请求重叠: ' + overlaps.length)
  const bodyText = await frameOf(page).then(f => f && f.evaluate(() => (document.body ? document.body.innerText : '').replace(/\s+/g, ' ').slice(0, 2200))).catch(() => '')
  if (/请求超时|超时/.test(bodyText)) risks.push('页面出现超时提示')
  const scenario = {
    name: 'daiFuHe-real-data',
    mounted: !!mounted,
    selectBingRen: settled && settled.selectBingRen,
    rows,
    filtered: settled && settled.filtered,
    loading: settled && settled.loading,
    requestCount: reqs.length,
    requests: reqs.map(r => ({ payload: String(requestKey(r)).slice(0, 400), status: r.status, durationMs: r.durationMs, rowCount: r.rowCount })),
    sameKeyOverlaps: overlaps,
    bodyTextHead: bodyText.slice(0, 600),
    pass: !!settled && settled.loading === false && rows > 0 && reqs.length >= 1 && overlaps.length === 0 && !/请求超时/.test(bodyText)
  }
  if (!scenario.pass) scenario.risks = risks
  await shot(page, 'daiFuHe-settled')
  return scenario
}

async function coalesceScenario (page) {
  // 条件构造：延迟待复核接口 6 秒，同一组件上连续两次 search()（等价于 created + watcher 同条件触发）。
  const delayed = []
  let first = true
  const reviewMatcher = /getListByBingQuId/i
  const handler = async route => {
    if (first) {
      first = false
      delayed.push(route.request().url())
      await sleep(6000)
      try { await route.continue() } catch (e) {}
    } else {
      await route.continue()
    }
  }
  await page.route(reviewMatcher, handler)
  const before = page.__captured.review.length
  const f = await frameOf(page)
  const triggered = await f.evaluate(() => {
    let vm = null
    const roots = []
    for (const sel of ['.yi-zhu-fu-he', '.layout-left', '.lists']) {
      const el = document.querySelector(sel)
      if (el && el.__vue__) roots.push(el.__vue__)
    }
    if (!roots.length) {
      const any = [...document.querySelectorAll('*')].find(el => el.__vue__)
      if (any) roots.push(any.__vue__)
    }
    const queue = roots.map(v => v.$root)
    const seen = new Set()
    while (queue.length) {
      const cur = queue.shift()
      if (!cur || seen.has(cur)) continue
      seen.add(cur)
      if (cur.$options.name === 'DaiFuHe') { vm = cur; break }
      for (const child of cur.$children || []) queue.push(child)
    }
    if (!vm) return { ok: false, reason: 'no DaiFuHe' }
    vm.search()
    vm.search()
    return { ok: true, bingQuId: vm.bingQuId, selectBingRen: (vm.selectBingRen || []).length }
  }).catch(e => ({ ok: false, reason: String(e.message).slice(0, 200) }))
  if (triggered.ok) {
    for (let i = 0; i < 40; i++) {
      await sleep(1000)
      const last = page.__captured.review[page.__captured.review.length - 1]
      if (last && last.done) break
    }
  }
  await page.unroute(reviewMatcher, handler)
  const reqs = page.__captured.review.slice(before)
  const info = await findVm(page, 'DaiFuHe', false)
  const scenario = {
    name: 'daiFuHe-same-key-coalesce',
    constructedCondition: '接口延迟 6 秒 + 同条件连续两次 search()（等价 created+watcher 并发）',
    triggered,
    requestCount: reqs.length,
    delayedCount: delayed.length,
    requests: reqs.map(r => ({ payload: String(requestKey(r)).slice(0, 300), status: r.status, durationMs: r.durationMs })),
    rows: info && info.rows,
    loading: info && info.loading,
    pass: triggered.ok && reqs.length === 1
  }
  await shot(page, 'daiFuHe-coalesce')
  return scenario
}

async function qingLingDialogInfo (page) {
  const f = await frameOf(page)
  if (!f) return { found: false, reason: 'no-frame' }
  return f.evaluate(() => {
    const d = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')].find(el => el.getClientRects().length && /药品请领/.test(el.textContent || ''))
    if (!d) return { found: false }
    const root = d.querySelector('.lists') || d
    let vm = root.__vue__
    while (vm && !Array.isArray(vm.displayData)) vm = vm.$parent
    const text = d.innerText.replace(/\s+/g, ' ')
    return {
      found: true,
      hasVm: !!vm,
      seq: vm ? vm._qingLingQuerySeq : null,
      inFlight: vm ? !!vm._qingLingInFlightSig : null,
      loading: vm ? vm.loading : null,
      time: vm ? vm.formData && vm.formData.time : null,
      ids: vm ? (vm.bingRenZyIds || []).length : null,
      display: vm ? (vm.displayData || []).length : null,
      table: vm ? (vm.tableData || []).length : null,
      domRows: d.querySelectorAll('.dx-data-row').length,
      emptyVisible: /无数据/.test(text),
      timeoutVisible: /请求超时|超时/.test(text),
      textHead: text.slice(0, 300)
    }
  }).catch(e => ({ found: false, reason: String(e.message).slice(0, 160) }))
}

async function waitQingLing (page, beforeCount, timeoutMs = 150000) {
  const started = Date.now()
  let info = null
  while (Date.now() - started < timeoutMs) {
    await sleep(1200)
    info = await qingLingDialogInfo(page)
    if (!info.found) continue
    const reqs = page.__captured.ql.slice(beforeCount)
    const last = reqs[reqs.length - 1]
    if (last && last.done && (!info.hasVm || info.loading === false)) return info
  }
  return info
}

async function clickQingLing (page) {
  const f = await frameOf(page)
  const btn = f.getByRole('button', { name: /请\s*领/ })
  const n = await btn.count()
  for (let i = 0; i < n; i++) {
    const el = btn.nth(i)
    if (await el.isVisible().catch(() => false)) { await el.click({ force: true }); return }
  }
  throw new Error('请领 button not visible')
}

async function dismissToasts (page) {
  const f = await frameOf(page)
  if (!f) return
  await f.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .df-message').forEach(el => el.remove())
    const box = [...document.querySelectorAll('.df-message-box__wrapper, .el-message-box__wrapper')].find(el => el.getClientRects().length)
    if (box) {
      const btn = [...box.querySelectorAll('button')].find(b => /确定|关闭/.test(b.textContent || ''))
      if (btn) btn.click()
    }
  }).catch(() => {})
  await sleep(300)
}

async function openQingLing (page) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await dismissToasts(page)
    try { await clickQingLing(page) } catch (e) { await sleep(1200); continue }
    for (let i = 0; i < 30; i++) {
      await sleep(600)
      const info = await qingLingDialogInfo(page)
      if (info.found) return info
    }
  }
  throw new Error('药品请领弹窗未打开')
}

async function closeDialog (page) {
  const f = await frameOf(page)
  if (f) {
    await f.evaluate(() => {
      const d = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')].find(el => el.getClientRects().length && /药品请领/.test(el.textContent || ''))
      const btn = d && d.querySelector('.df-dialog__headerbtn, .el-dialog__headerbtn')
      if (btn) btn.click()
    }).catch(() => {})
  }
  await sleep(1200)
}

async function failureRecoveryScenario (page) {
  // 条件构造：中断一次待复核请求，验证失败后再次查询仍可发起并恢复数据。
  const matcher = /getListByBingQuId/i
  let aborted = false
  const handler = async route => {
    if (!aborted) {
      aborted = true
      await route.abort('failed')
    } else {
      await route.continue()
    }
  }
  await page.route(matcher, handler)
  const before = page.__captured.review.length
  const trigger = await findVm(page, 'DaiFuHe', false).then(() => frameOf(page)).then(f => f.evaluate(() => {
    let vm = null
    const roots = []
    for (const sel of ['.yi-zhu-fu-he', '.layout-left', '.lists']) {
      const el = document.querySelector(sel)
      if (el && el.__vue__) roots.push(el.__vue__)
    }
    if (!roots.length) {
      const any = [...document.querySelectorAll('*')].find(el => el.__vue__)
      if (any) roots.push(any.__vue__)
    }
    const queue = roots.map(v => v.$root)
    const seen = new Set()
    while (queue.length) {
      const cur = queue.shift()
      if (!cur || seen.has(cur)) continue
      seen.add(cur)
      if (cur.$options.name === 'DaiFuHe') { vm = cur; break }
      for (const child of cur.$children || []) queue.push(child)
    }
    if (!vm) return { ok: false, reason: 'no DaiFuHe' }
    vm.search()
    return { ok: true, bingQuId: vm.bingQuId, selectBingRen: (vm.selectBingRen || []).length }
  })).catch(e => ({ ok: false, reason: String(e.message).slice(0, 200) }))
  let failedRequest = null
  for (let i = 0; i < 40; i++) {
    await sleep(500)
    const reqs = page.__captured.review.slice(before)
    if (reqs.length) { failedRequest = reqs[0]; break }
  }
  await sleep(1500)
  await page.unroute(matcher, handler)
  const beforeRetry = page.__captured.review.length
  const retry = await frameOf(page).then(f => f.evaluate(() => {
    let vm = null
    const roots = []
    for (const sel of ['.yi-zhu-fu-he', '.layout-left', '.lists']) {
      const el = document.querySelector(sel)
      if (el && el.__vue__) roots.push(el.__vue__)
    }
    if (!roots.length) {
      const any = [...document.querySelectorAll('*')].find(el => el.__vue__)
      if (any) roots.push(any.__vue__)
    }
    const queue = roots.map(v => v.$root)
    const seen = new Set()
    while (queue.length) {
      const cur = queue.shift()
      if (!cur || seen.has(cur)) continue
      seen.add(cur)
      if (cur.$options.name === 'DaiFuHe') { vm = cur; break }
      for (const child of cur.$children || []) queue.push(child)
    }
    if (!vm) return { ok: false, reason: 'no DaiFuHe' }
    vm.search()
    return { ok: true }
  })).catch(e => ({ ok: false, reason: String(e.message).slice(0, 200) }))
  let successRequest = null
  for (let i = 0; i < 120; i++) {
    await sleep(1000)
    const reqs = page.__captured.review.slice(beforeRetry)
    const last = reqs[reqs.length - 1]
    if (last && last.done) { successRequest = last; break }
  }
  const info = await findVm(page, 'DaiFuHe', false)
  const scenario = {
    name: 'daiFuHe-failure-recovery',
    constructedCondition: '中断一次 getListByBingQuId 请求后再次 search()',
    trigger,
    failedRequest: !!failedRequest,
    retry,
    successRequest: successRequest ? { status: successRequest.status, durationMs: successRequest.durationMs } : null,
    rows: info && info.rows,
    loading: info && info.loading,
    pass: !!(trigger.ok && failedRequest && retry.ok && successRequest && successRequest.status === 200 && info && info.loading === false && info.rows > 0)
  }
  await shot(page, 'daiFuHe-failure-recovery')
  return scenario
}

async function qingLingScenario (page) {
  const before = page.__captured.ql.length
  await dismissToasts(page)
  // 失败恢复场景会改变页面选择态，重新打开待复核页后再走请领弹窗主路径
  await openRoute(page, '/apps/12/yiZhuFuHe', '待复核')
  await sleep(2000)
  await selectOnePatient(page)
  await sleep(2000)
  const opened = await openQingLing(page)
  const settled = await waitQingLing(page, before, 150000)
  const reqs = page.__captured.ql.slice(before)
  const payload = reqs.length ? reqs[reqs.length - 1].payload : null
  const info = settled && settled.found ? settled : opened
  const risks = []
  if (!info || !info.found) risks.push('药品请领弹窗未打开')
  if (info && info.timeoutVisible) risks.push('弹窗出现请求超时')
  if (info && info.hasVm && info.loading !== false) risks.push('查询 loading 未结束')
  if (!reqs.length) risks.push('未发出 getListDaiQingLingYiZhuZx')
  if (reqs.some(r => r.status && r.status >= 400)) risks.push('请领接口 HTTP 失败')
  const scenario = {
    name: 'yaoPinQingLing-from-review',
    dialog: info,
    requestCount: reqs.length,
    payload: payload ? { bingQuId: payload.bingQuId, ids: (payload.bingRenZyIds || []).length, time: payload.yuZhiXingTimeEndTime } : null,
    requests: reqs.map(r => ({ status: r.status, durationMs: r.durationMs })),
    pass: !!(info && info.found && (!info.hasVm || info.loading === false) && reqs.length >= 1 && !info.timeoutVisible && ((info.display || 0) > 0 || (info.domRows || 0) > 0))
  }
  if (!scenario.pass) scenario.risks = risks
  await shot(page, 'yaoPinQingLing-from-review-settled')
  await closeDialog(page)
  return scenario
}

async function directQingLingScenario (page) {
  const before = page.__captured.ql.length
  await openRoute(page, '/apps/12/yaoPinQingLing', '药品明细')
  const f = await frameOf(page)
  const selectOk = await (async () => {
    try { await selectOnePatient(page); return true } catch (e) { return false }
  })()
  await sleep(2000)
  let info = null
  const started = Date.now()
  while (Date.now() - started < 120000) {
    await sleep(1200)
    info = await f.evaluate(() => {
      const roots = []
      for (const sel of ['.layout-left', '.lists', '.yao-pin-qing-ling']) {
        const el = document.querySelector(sel)
        if (el && el.__vue__) roots.push(el.__vue__)
      }
      if (!roots.length) {
        const any = [...document.querySelectorAll('*')].find(el => el.__vue__)
        if (any) roots.push(any.__vue__)
      }
      const queue = roots.map(v => v.$root)
      const seen = new Set()
      let vm = null
      while (queue.length) {
        const cur = queue.shift()
        if (!cur || seen.has(cur)) continue
        seen.add(cur)
        if (Array.isArray(cur.displayData) && typeof cur.loading === 'boolean') { vm = cur; break }
        for (const child of cur.$children || []) queue.push(child)
      }
      if (!vm) return { found: false, domRows: document.querySelectorAll('.dx-data-row').length }
      return { found: true, seq: vm._qingLingQuerySeq, loading: vm.loading, ids: (vm.bingRenZyIds || []).length, display: (vm.displayData || []).length, time: vm.formData && vm.formData.time, domRows: document.querySelectorAll('.dx-data-row').length }
    }).catch(() => ({ found: false }))
    if (info && info.found && info.loading === false && (info.display > 0 || (info.domRows || 0) > 0)) break
  }
  const reqs = page.__captured.ql.slice(before)
  const scenario = {
    name: 'yaoPinQingLing-direct-menu',
    selectOk,
    info,
    requestCount: reqs.length,
    requests: reqs.map(r => ({ status: r.status, durationMs: r.durationMs })),
    pass: !!(info && info.found && info.loading === false && (info.display > 0 || (info.domRows || 0) > 0) && reqs.length >= 1 && reqs.every(r => !r.status || r.status < 400))
  }
  await shot(page, 'yaoPinQingLing-direct-settled')
  return scenario
}

async function main () {
  const browser = await chromium.launch({
    headless: true,
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    args: ['--disable-web-security', '--disable-site-isolation-trials']
  })
  const context = await browser.newContext({ viewport: { width: 1922, height: 1049 } })
  await context.addInitScript((p) => {
    sessionStorage.setItem('devDebug', 'test')
    sessionStorage.setItem('df-web-zhuyuanhsz', '//localhost:' + p)
  }, grayPort)
  const page = await context.newPage()
  attachCapture(page)
  try {
    await login(page)
    result.login = { ok: true, url: page.url(), ward: result.ward }
    const s1 = await daiFuHeScenario(page)
    result.scenarios.push(s1)
    if (s1.pass) {
      const s2 = await coalesceScenario(page)
      result.scenarios.push(s2)
      const s2b = await failureRecoveryScenario(page)
      result.scenarios.push(s2b)
      const s3 = await qingLingScenario(page)
      result.scenarios.push(s3)
    }
    const s4 = await directQingLingScenario(page)
    result.scenarios.push(s4)
    result.requests.review = page.__captured.review.map(r => ({ payload: String(requestKey(r)).slice(0, 400), status: r.status, durationMs: r.durationMs, rowCount: r.rowCount }))
    result.requests.ql = page.__captured.ql.map(r => ({ status: r.status, durationMs: r.durationMs }))
    result.ok = result.scenarios.length > 0 && result.scenarios.every(s => s.pass)
  } catch (e) {
    result.error = String(e.message || e)
    await shot(page, 'main-flow-error')
  } finally {
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2))
    await browser.close()
  }
  console.log(JSON.stringify(result, null, 2))
  if (!result.ok) process.exitCode = 1
}

main().catch(e => { console.error(e); process.exitCode = 1 })
