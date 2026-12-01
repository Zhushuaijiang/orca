// DFHIS-32238 缺陷复现 + 修复对照（UI 沙箱）
// ctrl（部署版，不拦截）：复现“组套套用后静配给药方式行执行科室被自动切成静配中心药房（制剂调配室）”
// fix（修复版，拦截 /apps/10 → 本地 build:new dist）：对照验证维护药房不被切换
// 弹窗打开手段：在真实 yiZhuKaiLi Vue 实例上直调 getZyYiZhuTaoCanDialogInstanceAsync + open（组件级，等同 F3 点击入口，报告披露）
// 红线：只读 + 套用生成未保存医嘱行，绝不点 保存/提交/执行
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32238'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results-repro.xml')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const USERNAME = process.env.DFHIS_USERNAME || ''
const PASSWORD = process.env.DFHIS_PASSWORD || ''

const LOCAL_SUBAPP = 'http://192.168.200.178:18010'
const LOCAL_APP_JS = 'app.110573f6fbb1c356b9a9.js'

const PATIENT = { bingRenZyId: '158853', name: '陈富香', zhuyuanhao: '202600016' }
const ZUTAO = { name: '0601801', id: '213861668616660992' }
const JINGPEI_YAOFANG = '制剂调配室'
const ROWS = [
  // 组套维护时存的名称是历史名（XX医院综合药房/急诊药房），科室 26323/26324 现名如下（运行时药房应用映射核实）
  { drug: '辛伐他汀片', maintained: '门诊病房综合药房', keshiId: '26323' },
  { drug: '3%过氧化氢', maintained: '病区药房', keshiId: '26324' }
]
// 红线：医嘱保存/提交/执行/复核/撤销类请求必须为 0。
// 注：套用按钮对“组套维护权限”账号会连带 saveYiZhuTc（组套自身原样回存，yiZhuTaoCanMain handleTaoYongClick 固有行为，非医嘱落库），单独披露不列入红线。
const MUTATION_PATTERNS = [
  /bingRenYz\/updateYiZhu/i, /bingRenYz\/yiZhuTiJiao/i,
  /yiZhuTc\/deleteYiZhuTc/i, /yiZhuTc\/updateShunXuHao/i, /bingRenYz\/yiZhuFuHe/i,
  /bingRenYz\/cheXiaoYiZhu/i, /yiZhuZx\/yiZhuZhiXing/i, /yiZhuZx\/zuoFeiZhiXingYz/i
]

function xml (value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}
function safeUrl (value) {
  try { const u = new URL(value); return `${u.origin}${u.pathname}` } catch { return '<invalid-url>' }
}
function redactText (value) {
  let result = String(value)
  for (const name of ['DFHIS_USERNAME', 'DFHIS_PASSWORD']) {
    const secret = process.env[name]
    if (secret) result = result.replaceAll(secret, `<${name.toLowerCase()}-redacted>`)
  }
  return result.slice(0, 1000)
}
function writeJUnit ({ duration, assertions }) {
  const testcases = assertions.map((a) => {
    let inner = ''
    if (a.skipped) inner = `<skipped message="${xml(a.skipped)}"/>`
    else if (!a.pass) inner = `<failure message="assert ${xml(a.name)}">${xml(`expected: ${a.expected}, got: ${a.actual}`)}</failure>`
    return `<testcase classname="dfhis.ui" name="${xml(a.name)}" time="0">${inner}</testcase>`
  }).join('')
  const failed = assertions.filter(a => !a.pass && !a.skipped).length
  const skipped = assertions.filter(a => a.skipped).length
  fs.writeFileSync(reportPath, `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}-repro" tests="${assertions.length}" failures="${failed}" errors="0" skipped="${skipped}" time="${duration.toFixed(3)}">${testcases}</testsuite>\n`)
}
async function shot (page, name) {
  await page.screenshot({ path: path.join(screenshotDir, `${name}.png`), fullPage: true }).catch((e) => console.log('[shot]', name, e.message))
}
function assert (assertions, name, pass, expected, actual, skipped) {
  assertions.push({ name, pass: !!pass, expected, actual, skipped })
  console.log(`[assert] ${name}: ${skipped ? 'SKIPPED(' + skipped + ')' : pass ? 'PASS' : 'FAIL'} | expected=${expected} | actual=${String(actual).slice(0, 250)}`)
}

async function dismissErrorDialogs (page) {
  let total = 0
  for (const f of page.frames()) {
    const n = await f.evaluate(() => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
      const dlgs = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper, .el-message-box__wrapper, [class*="message-box"]')]
        .filter((d) => visible(d) && /服务错误|网络错误|请重试/.test(d.textContent || ''))
      let closed = 0
      for (const d of dlgs) {
        const btn = [...d.querySelectorAll('button, .df-button')].filter((b) => visible(b) && (b.textContent || '').trim() === '确定')[0]
        if (btn) { btn.click(); closed++ } else {
          const x = [...d.querySelectorAll('.el-dialog__close, .df-dialog__close, [class*="close"]')].filter(visible)[0]
          if (x) { x.click(); closed++ }
        }
      }
      return closed
    }).catch(() => 0)
    total += n
  }
  if (total) console.log(`[dismiss] closed ${total} error dialog(s)`)
  return total
}

async function login (page, tag) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForTimeout(4000)
  await shot(page, `${tag}_01_login`)
  const account = page.getByPlaceholder(/账户|账号/).first()
  await account.waitFor({ state: 'visible', timeout: 30_000 })
  await account.fill(USERNAME)
  await page.getByPlaceholder(/密码/).first().fill(PASSWORD)
  const trigger = page.locator('input[placeholder="请选择系统"]').first()
  await trigger.click({ timeout: 12_000 })
  await page.waitForTimeout(3000)
  const hzTarget = await page.evaluate(() => {
    const hits = [...document.querySelectorAll('*')].filter((e) => {
      const t = (e.textContent || '').trim()
      return t.includes('病区医生站') && (e.offsetWidth || e.offsetHeight) && !e.querySelector('*')
    })
    const el = hits[0]
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2 }
  })
  if (!hzTarget) throw new Error('系统抽屉中未找到 病区医生站')
  await page.mouse.click(hzTarget.cx, hzTarget.cy)
  await page.waitForTimeout(1500)
  await page.keyboard.press('Escape').catch(() => {})
  await page.waitForTimeout(800)
  const loginBtn = page.locator('button, .el-button, .dx-button').filter({ hasText: /登\s*录/ }).first()
  if (await loginBtn.isDisabled().catch(() => true)) throw new Error('登录按钮未启用')
  await loginBtn.click()
  await page.waitForTimeout(12000)
  console.log('[login] after login url:', page.url())
  await shot(page, `${tag}_03_after_login`)
  for (let i = 0; i < 3; i++) {
    const handled = await page.evaluate(() => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
      const dlgs = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper, [class*="dialog"]')]
        .filter((d) => visible(d) && /选择.*科室/.test(d.textContent || ''))
      if (!dlgs.length) return false
      const dlg = dlgs[0]
      const ks = [...dlg.querySelectorAll('*')].filter((e) => visible(e) && !e.querySelector('*') && (e.textContent || '').trim() === '测试住院科室')[0]
      if (ks) ks.click()
      return true
    })
    if (!handled) break
    await page.waitForTimeout(1200)
    const okClicked = await page.evaluate(() => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
      const dlgs = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper, [class*="dialog"]')]
        .filter((d) => visible(d) && /选择.*科室/.test(d.textContent || ''))
      if (!dlgs.length) return false
      const btn = [...dlgs[0].querySelectorAll('button, .df-button')].filter((b) => visible(b) && (b.textContent || '').trim() === '确定')[0]
      if (btn) { btn.click(); return true }
      return false
    })
    console.log('[login] dept dialog ok clicked =', okClicked)
    await page.waitForTimeout(4000)
    if (!okClicked) break
  }
  await shot(page, `${tag}_04_after_dept`)
}

async function openPatient (page, tag) {
  let row = page.locator('.dx-data-row:visible').filter({ hasText: PATIENT.zhuyuanhao }).first()
  let count = 0
  for (let i = 0; i < 3; i++) {
    count = await row.count()
    if (count) break
    await page.waitForTimeout(3000)
  }
  if (count) {
    await row.scrollIntoViewIfNeeded().catch(() => {})
    await row.dblclick({ timeout: 10_000 }).catch((e) => console.log('[patient] dblclick err:', e.message))
  } else {
    console.log('[patient] row not found, fallback vuex addPatientTab')
  }
  const re = new RegExp(`/apps/10/zy_${PATIENT.bingRenZyId}/`)
  let bizFrame = page.frames().find((f) => re.test(f.url()))
  if (!bizFrame) await page.waitForTimeout(8000)
  bizFrame = bizFrame || page.frames().find((f) => re.test(f.url()))
  if (!bizFrame) {
    await page.evaluate(({ mzbz, brid }) => {
      const app = document.querySelector('#app')
      const vm = app && app.__vue__
      return vm && vm.$store.dispatch('addPatientTab', { menZhenZyBz: mzbz, bingRenZyId: brid })
    }, { mzbz: '2', brid: PATIENT.bingRenZyId }).catch((e) => console.log('[patient] dispatch note:', e.message.slice(0, 80)))
    console.log('[patient] dispatched addPatientTab via main-shell vuex (等价双击 action)')
    for (let i = 0; i < 12 && !bizFrame; i++) {
      await page.waitForTimeout(4000)
      bizFrame = page.frames().find((f) => re.test(f.url()))
    }
  }
  if (!bizFrame) throw new Error('未出现病人业务 iframe /apps/10/zy_158853/')
  console.log('[patient] biz frame:', bizFrame.url())
  await page.waitForTimeout(6000)
  await shot(page, `${tag}_05_patient_opened`)
  return bizFrame
}

// 找真实 yiZhuKaiLi Vue 实例所在 frame（BFS 所有 el.__vue__；骨架 frame 无 Vue 应用）。带诊断统计。
async function findYiZhuVmFrame (page, { diag = false } = {}) {
  if (diag) console.log('[frames]', JSON.stringify(page.frames().map((f) => f.url())))
  for (const f of page.frames()) {
    const res = await f.evaluate(() => {
      if (!(document.body && (document.body.textContent || '').includes('F3套餐'))) return { skip: true }
      // YiZhuKaiLi 组件根是 <df-layout>，其 __vue__ 被子组件覆盖，扫不到父 vm；
      // 改从任意带套餐对话框 loader 方法的 vm（如 YiZhuList）沿 $parent 链向上找 handleTaoYongSubmit 属主。
      let anchor = null
      for (const el of document.querySelectorAll('*')) {
        const v = el.__vue__
        if (v && typeof v.getZyYiZhuTaoCanDialogInstanceAsync === 'function') { anchor = v; break }
      }
      if (!anchor) return { found: false, reason: 'no anchor vm' }
      let v = anchor
      const chain = []
      while (v && chain.length < 15) {
        chain.push((v.$options && v.$options.name) || '(noname)')
        if (typeof v.handleTaoYongSubmit === 'function' && v.asyncComponentConfig) return { found: true, chain }
        v = v.$parent
      }
      return { found: false, chain }
    }).catch((e) => ({ error: e.message.slice(0, 100) }))
    if (diag) console.log(`[vmdiag] frame=${f.url().slice(-70)}`, JSON.stringify(res).slice(0, 500))
    if (res.found) return f
  }
  return null
}

// 组件级打开“医嘱套餐”对话框（等同 F3 点击入口的下游，跳过 FnAvailable/主诊断前置；报告披露）
async function openTaoCanDialogByVm (frame) {
  return frame.evaluate(async () => {
    let anchor = null
    for (const el of document.querySelectorAll('*')) {
      const v = el.__vue__
      if (v && typeof v.getZyYiZhuTaoCanDialogInstanceAsync === 'function') { anchor = v; break }
    }
    if (!anchor) return { ok: false, reason: 'no anchor vm' }
    let vm = anchor
    while (vm && !(typeof vm.handleTaoYongSubmit === 'function' && vm.asyncComponentConfig)) vm = vm.$parent
    if (!vm) return { ok: false, reason: 'yiZhuKaiLi vm not found in $parent chain' }
    try {
      const inst = await vm.getZyYiZhuTaoCanDialogInstanceAsync()
      if (inst && typeof inst.open === 'function') inst.open()
      return { ok: !!inst, hasOpen: !!(inst && inst.open), owner: (vm.$options && vm.$options.name) || '(noname)' }
    } catch (e) {
      return { ok: false, error: e.message.slice(0, 150) }
    }
  })
}

async function readZhiXingKs (frame, drug) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await frame.evaluate((name) => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length)
      const grids = [...document.querySelectorAll('.dx-datagrid')]
      const out = { gridCount: grids.length, found: false }
      for (const grid of grids) {
        const rows = [...grid.querySelectorAll('.dx-data-row')].filter((r) => visible(r) && (r.textContent || '').includes(name))
        if (!rows.length) continue
        out.found = true
        const headers = [...grid.querySelectorAll('.dx-header-row td')]
        const h = headers.find((x) => (x.textContent || '').replace(/\s/g, '') === '执行科室')
        out.headerRendered = !!h
        const row = rows[rows.length - 1] // 取最后一条同名行（同轮重复套用时为最新行）
        out.rowText = (row.textContent || '').replace(/\s+/g, ' ').slice(0, 160)
        if (!h) continue
        const colindex = h.getAttribute('aria-colindex')
        const cells = [...row.querySelectorAll('td')]
        const cell = cells.find((c) => c.getAttribute('aria-colindex') === colindex)
        out.value = cell ? (cell.textContent || '').trim() : null
        if (out.value !== null && out.value !== undefined) return out
      }
      return out
    }, drug).catch((e) => ({ error: e.message }))
    console.log(`[grid] read ${drug} attempt${attempt}:`, JSON.stringify(result).slice(0, 300))
    if (result.value) return result
    await frame.evaluate(() => {
      const rows = [...document.querySelectorAll('.dx-data-row')]
      for (const r of rows) {
        const grid = r.closest('.dx-datagrid')
        const sc = grid && grid.querySelector('.dx-scrollable-container')
        if (sc) sc.scrollLeft = sc.scrollWidth
      }
    }).catch(() => {})
    await frame.page().waitForTimeout(2000)
    if (result.found && !result.headerRendered) continue
    if (!result.found) break
  }
  return { found: false }
}

async function runPhase (browser, mode, assertions, allRequests) {
  const tag = mode // ctrl=部署版(复现) / fix=修复版(对照)
  const intercepted = []
  const context = await browser.newContext({
    viewport: { width: 1600, height: 900 },
    recordVideo: { dir: videoDir, size: { width: 1600, height: 900 } }
  })
  await context.addInitScript(() => {
    window.chrome = { ...window.chrome, isDfHisLauncherStart: false }
    // 捕获瞬态 toast/message（套用校验失败提示 3 秒即消失，轮询会漏）
    window.__capturedMsgs = []
    const mo = new MutationObserver((muts) => {
      for (const m of muts) {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue
          const cls = String(n.className || '')
          if (/message|notification/i.test(cls)) {
            const t = (n.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160)
            if (t) window.__capturedMsgs.push(t)
          }
        }
      }
    })
    if (document.body) mo.observe(document.body, { childList: true, subtree: true })
    else document.addEventListener('DOMContentLoaded', () => mo.observe(document.body, { childList: true, subtree: true }))
  })
  const page = await context.newPage()
  page.on('request', (request) => allRequests.push({ phase: tag, url: safeUrl(request.url()), method: request.method() }))
  page.on('console', (m) => { if (['warning', 'error'].includes(m.type())) console.log(`[console:${m.type()}]`, redactText(m.text()).slice(0, 200)) })
  page.on('pageerror', (e) => console.log('[pageerror]', redactText(e.message).slice(0, 200)))
  if (mode === 'fix') {
    await context.route('**/apps/10/**', async (route) => {
      const url = new URL(route.request().url())
      const rest = url.pathname.replace(/^\/apps\/10\/+/, '')
      if (rest === 'config.json') {
        intercepted.push({ path: rest, action: 'passthrough' })
        return route.continue()
      }
      const localUrl = `${LOCAL_SUBAPP}/${rest || 'index.html'}`
      try {
        const resp = await route.fetch({ url: localUrl })
        intercepted.push({ path: rest || 'index.html', action: 'local', status: resp.status() })
        await route.fulfill({ response: resp })
      } catch (e) {
        intercepted.push({ path: rest, action: 'abort', error: e.message.slice(0, 120) })
        await route.abort()
      }
    })
  }
  try {
    await login(page, tag)
    assert(assertions, `R-01 ${tag}: 登录病区医生站并选择测试住院科室`, true, '登录成功', page.url())
    await openPatient(page, tag)
    assert(assertions, `R-02 ${tag}: 打开病人158853医嘱开立iframe`, true, '/apps/10/zy_158853/', 'frame appeared')
    if (mode === 'fix') {
      const appOk = intercepted.some((r) => r.path === LOCAL_APP_JS && r.status === 200)
      assert(assertions, 'R-03 fix: 修复版子应用接管(/apps/10 来自本地dist)', appOk, `本地 ${LOCAL_APP_JS} 200`, JSON.stringify(intercepted.filter(r => String(r.path).includes('app.') || r.action === 'passthrough').slice(0, 6)))
    }
    // 找真实 Vue frame 并组件级打开套餐对话框
    let frame = null
    for (let i = 0; i < 15 && !frame; i++) {
      await dismissErrorDialogs(page)
      frame = await findYiZhuVmFrame(page, { diag: i % 3 === 2 })
      if (!frame) await page.waitForTimeout(4000)
    }
    if (!frame) throw new Error('未找到含 yiZhuKaiLi Vue 实例的业务 frame')
    console.log('[vm] yiZhuKaiLi vm frame:', frame.url())
    const openRes = await openTaoCanDialogByVm(frame)
    console.log('[vm] open dialog:', JSON.stringify(openRes))
    assert(assertions, `R-04 ${tag}: 组件级打开医嘱套餐对话框`, openRes.ok === true, 'dialog instance open() called', JSON.stringify(openRes))
    await page.waitForTimeout(8000)
    const dialogReady = async () => frame.evaluate(() => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
      return [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')]
        .some((d) => visible(d) && (d.textContent || '').includes('医嘱套餐'))
    }).catch(() => false)
    for (let i = 0; i < 12; i++) {
      if (await dialogReady()) break
      await dismissErrorDialogs(page)
      if (i === 4) { const r2 = await openTaoCanDialogByVm(frame); console.log('[vm] retry open:', JSON.stringify(r2)) }
      await page.waitForTimeout(4000)
    }
    if (!(await dialogReady())) throw new Error('医嘱套餐对话框未渲染')
    await shot(page, `${tag}_06_taocan_dialog_open`)
    // 选中组套行（元素级 click）
    const clickZutaoRow = async () => frame.evaluate((name) => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
      const rows = [...document.querySelectorAll('.dx-data-row')].filter((r) => visible(r) && (r.textContent || '').includes(name))
      const r0 = rows[0]
      if (!r0) return false
      r0.scrollIntoView({ block: 'center' })
      r0.click()
      return true
    }, ZUTAO.name)
    let zt = await clickZutaoRow()
    if (!zt) {
      const searchInput = frame.locator('input[placeholder="请输入搜索关键字"]:visible').first()
      if (await searchInput.count()) {
        await searchInput.fill(ZUTAO.name)
        await page.waitForTimeout(3000)
        await frame.evaluate((name) => {
          const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
          const item = [...document.querySelectorAll('.el-autocomplete-suggestion li, [class*="suggestion"] li')]
            .filter((e) => visible(e) && (e.textContent || '').includes(name))[0]
          if (item) item.click()
        }, ZUTAO.name).catch(() => {})
        await page.waitForTimeout(3000)
        zt = await clickZutaoRow()
      }
    }
    if (!zt) {
      await shot(page, `${tag}_07_zutao_not_found`)
      throw new Error(`医嘱套餐列表中未找到组套 ${ZUTAO.name}`)
    }
    await page.waitForTimeout(6000)
    await dismissErrorDialogs(page)
    await shot(page, `${tag}_07_zutao_detail`)
    const detailState = await frame.evaluate(() => {
      const t = document.body.textContent || ''
      return {
        hasDrug1: t.includes('辛伐他汀片'), hasDrug2: t.includes('3%过氧化氢'),
        hasYf1: t.includes('XX医院综合药房'), hasYf2: t.includes('急诊药房'),
        hasJingPei: t.includes('制剂调配室')
      }
    }).catch((e) => ({ error: e.message }))
    console.log('[taocan] detail state:', JSON.stringify(detailState))
    assert(assertions, `R-05 ${tag}: 组套0601801明细显示维护执行科室`,
      detailState.hasDrug1 && detailState.hasDrug2 && detailState.hasYf1 && detailState.hasYf2,
      '明细含 辛伐他汀片/3%过氧化氢 + XX医院综合药房/急诊药房', JSON.stringify(detailState))
    // 安装 $message 间谍（df-ui toast DOM 类名多变，直接拦组件级调用最可靠）
    const spyRes = await frame.evaluate(() => {
      window.__capturedMsgs = window.__capturedMsgs || []
      let n = 0
      const wrap = (vm) => {
        if (!vm || vm.__msgSpy) return
        try {
          const orig = vm.$message
          Object.defineProperty(vm, '__msgSpy', { value: true })
          vm.$message = (opts) => {
            const msg = typeof opts === 'string' ? opts : (opts && (opts.message || JSON.stringify(opts).slice(0, 120))) || ''
            window.__capturedMsgs.push('[vm.$message] ' + String(msg).slice(0, 160))
            return orig.call(vm, opts)
          }
          n++
        } catch (e) {}
      }
      // 对 YiZhuTanCanMain 与 YiZhuKaiLi 两个 vm 装间谍
      for (const el of document.querySelectorAll('*')) {
        const v = el.__vue__
        if (!v) continue
        let p = v
        for (let d = 0; p && d < 12; d++) {
          if (typeof p.handleTaoYongClick === 'function' || typeof p.handleTaoYongSubmit === 'function') wrap(p)
          p = p.$parent
        }
      }
      return n
    }).catch((e) => 0)
    console.log('[taocan] message spy installed on', spyRes, 'vms')
    // 勾选明细行复选框（getSeletedTcMxDataList 只取勾选行，不勾则套用静默为空）
    const tickRes = await frame.evaluate(() => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
      const dlg = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')]
        .filter((d) => visible(d) && (d.textContent || '').includes('医嘱套餐'))[0]
      if (!dlg) return { err: 'no dialog' }
      const boxes = [...dlg.querySelectorAll('.dx-data-row .dx-checkbox')].filter(visible)
      let ticked = 0
      for (const c of boxes) {
        if (!c.classList.contains('dx-checkbox-checked')) { c.click(); ticked++ }
      }
      return { total: boxes.length, ticked }
    }).catch((e) => ({ err: e.message.slice(0, 100) }))
    console.log('[taocan] detail checkboxes:', JSON.stringify(tickRes))
    await page.waitForTimeout(1500)
    // 组件级夹具：该参数在 152 运行时 canShuList 天然缺失（环境未生效，已记录于探针与第13轮证据）；
    // 为复现缺陷现象，在 YiZhuKaiLi vm 上注入 canShuList['医嘱开立_选择静脉配给药方式自动切换到静脉配置药房']='1'，
    // 后续套用仍走真实前端代码与真实后端（披露）。
    const injectRes = await frame.evaluate(() => {
      const KEY = '医嘱开立_选择静脉配给药方式自动切换到静脉配置药房'
      let anchor = null
      for (const el of document.querySelectorAll('*')) {
        const v = el.__vue__
        if (v && typeof v.getZyYiZhuTaoCanDialogInstanceAsync === 'function') { anchor = v; break }
      }
      if (!anchor) return { err: 'no anchor' }
      let vm = anchor
      while (vm && !(typeof vm.handleTaoYongSubmit === 'function' && vm.canShuList)) vm = vm.$parent
      if (!vm) return { err: 'no yiZhuKaiLi vm' }
      const before = vm.canShuList[KEY]
      vm.canShuList[KEY] = '1'
      return { ok: true, before: before === undefined ? 'undefined(环境未生效)' : String(before), after: vm.canShuList[KEY] }
    }).catch((e) => ({ err: e.message.slice(0, 120) }))
    console.log('[fixture] param inject:', JSON.stringify(injectRes))
    assert(assertions, `R-05b ${tag}: 运行时参数缺失已按夹具注入='1'（环境缺口披露）`, injectRes.ok === true, 'inject ok', JSON.stringify(injectRes))
    // 点击“套用”（精确匹配；元素级 click）
    const taoYongClick = await frame.evaluate(() => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
      const btns = [...document.querySelectorAll('button, .df-button')].filter((b) => visible(b) && (b.textContent || '').trim() === '套用')
      const b = btns[0]
      if (!b) return { clicked: false, reason: 'no 套用 button' }
      if (b.disabled || b.classList.contains('is-disabled')) return { clicked: false, reason: 'disabled' }
      b.click()
      return { clicked: true }
    }).catch((e) => ({ clicked: false, error: e.message }))
    console.log('[taoyong] click:', JSON.stringify(taoYongClick))
    if (!taoYongClick.clicked) throw new Error('套用按钮不可点击: ' + JSON.stringify(taoYongClick))
    // 等待医嘱行生成；1s 级轮询：捕获瞬态 toast、枚举所有可见弹窗与按钮，处理“继续使用”类确认
    let generated = false
    let lastMsgCount = 0
    let directInvoked = false
    for (let i = 0; i < 60; i++) {
      await page.waitForTimeout(1000)
      if (i % 5 === 4) await dismissErrorDialogs(page)
      // 8s 仍无进展：按钮 click 可能未生效（permit 按钮包装层拦截），沿按钮 __vue__ $parent 链直调 handleTaoYongClick（同一 handler，报告披露）
      if (i === 8 && !directInvoked) {
        directInvoked = true
        const inv = await frame.evaluate(async () => {
          const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
          const b = [...document.querySelectorAll('button, .df-button')].filter((x) => visible(x) && (x.textContent || '').trim() === '套用')[0]
          if (!b) return { err: 'no button' }
          let start = b.__vue__ || null
          if (!start) {
            let p = b.parentElement
            while (p && !start) { if (p.__vue__) start = p.__vue__; p = p.parentElement }
          }
          let vm = start
          while (vm && typeof vm.handleTaoYongClick !== 'function') vm = vm.$parent
          if (!vm) return { err: 'handler vm not found', start: start && start.$options && start.$options.name }
          try {
            const r = await vm.handleTaoYongClick()
            return { ok: true, name: (vm.$options && vm.$options.name) || '(noname)', ret: String(r).slice(0, 60) }
          } catch (e) {
            return { ok: false, error: e.message.slice(0, 200) }
          }
        }).catch((e) => ({ err: e.message.slice(0, 120) }))
        console.log('[taoyong] direct invoke:', JSON.stringify(inv).slice(0, 400))
      }
      const state = await frame.evaluate((drug) => {
        const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
        const dialogs = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper, .el-message-box__wrapper')]
          .filter((d) => visible(d))
          .map((d) => ({
            text: (d.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80),
            buttons: [...d.querySelectorAll('button, .df-button')].filter(visible).map((b) => (b.textContent || '').trim()).slice(0, 6)
          }))
        const captured = (window.__capturedMsgs || []).slice(-8)
        return {
          dialogs,
          captured,
          taoCanDialogOpen: dialogs.some((d) => d.text.includes('医嘱套餐'))
        }
      }, ROWS[0].drug).catch((e) => ({ error: e.message }))
      if (state.error) { frame = await findYiZhuVmFrame(page) || frame; continue }
      if (state.captured.length > lastMsgCount) {
        console.log('[taoyong] msgs:', JSON.stringify(state.captured).slice(0, 500))
        lastMsgCount = state.captured.length
      }
      const other = (state.dialogs || []).filter((d) => !d.text.includes('医嘱套餐') && !/服务错误|网络错误|请重试/.test(d.text))
      if (other.length) {
        console.log('[taoyong] dialogs:', JSON.stringify(other).slice(0, 500))
        const cont = await frame.evaluate(() => {
          const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
          const dlgs = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper, .el-message-box__wrapper')]
            .filter((d) => visible(d) && !(d.textContent || '').includes('医嘱套餐') && !/服务错误|网络错误|请重试/.test(d.textContent || ''))
          for (const d of dlgs) {
            const b = [...d.querySelectorAll('button, .df-button')]
              .filter((x) => visible(x) && /^(继续使用|继\s*续|确\s*定)$/.test((x.textContent || '').trim()))[0]
            if (b) { b.click(); return (b.textContent || '').trim() }
          }
          return null
        }).catch(() => null)
        if (cont) { console.log('[taoyong] 确认弹窗已点:', cont); continue }
      }
      // BUI 规则引擎弹窗可能渲染在顶层文档或其他 frame：全 frame 扫描并点“继续使用”
      let externalClicked = null
      for (const f of page.frames()) {
        if (f === frame) continue
        const ext = await f.evaluate(() => {
          const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
          const dlgs = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper, .el-message-box__wrapper, [class*="gui-ze"], [class*="guize"], [class*="GuiZe"]')]
            .filter((d) => visible(d))
            .map((d) => ({ el: d, text: (d.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100), buttons: [...d.querySelectorAll('button, .df-button')].filter(visible).map((b) => (b.textContent || '').trim()).slice(0, 8) }))
          const hit = dlgs.find((d) => d.buttons.some((b) => /继续使用|放弃使用/.test(b)) || /规则|校验/.test(d.text))
          if (!hit) return null
          const b = [...hit.el.querySelectorAll('button, .df-button')].filter((x) => visible(x) && /^(继续使用|继\s*续|确\s*定)$/.test((x.textContent || '').trim()))[0]
          if (b) { b.click(); return { text: hit.text, clicked: (b.textContent || '').trim() } }
          return { text: hit.text, clicked: null }
        }).catch(() => null)
        if (ext) {
          console.log('[taoyong] external dialog:', f.url().slice(-60), JSON.stringify(ext).slice(0, 300))
          if (ext.clicked) { externalClicked = ext.clicked; break }
        }
      }
      if (externalClicked) { console.log('[taoyong] 外部规则弹窗已点:', externalClicked); continue }
      if (!state.taoCanDialogOpen) { generated = true; break }
    }
    await page.waitForTimeout(4000)
    await dismissErrorDialogs(page)
    await shot(page, `${tag}_09_after_taoyong`)
    if (!generated) console.log('[taoyong] warn: 未确认医嘱行生成，仍尝试读取网格')
    // 运行时探针：切换守卫的三要素（参数值 / 当前应用西药药房列表含静配应用 / 行对象字段），判定缺陷在 152 是否具备复现条件
    const runtimeProbe = await frame.evaluate(() => {
      const out = {}
      let anchor = null
      for (const el of document.querySelectorAll('*')) {
        const v = el.__vue__
        if (v && typeof v.getZyYiZhuTaoCanDialogInstanceAsync === 'function') { anchor = v; break }
      }
      if (!anchor) return { error: 'no anchor vm' }
      let vm = anchor
      while (vm && !(typeof vm.handleTaoYongSubmit === 'function' && vm.canShuList)) vm = vm.$parent
      if (vm) {
        out.vmName = (vm.$options && vm.$options.name) || '(noname)'
        out.canShuKeys = vm.canShuList ? Object.keys(vm.canShuList).filter((k) => k.includes('静脉配')) : null
        out.canShu = vm.canShuList['医嘱开立_选择静脉配给药方式自动切换到静脉配置药房']
        out.faYaoType = typeof vm.faYaoShouFeiXxs
        out.mapKeys = (vm.faYaoShouFeiXxs && vm.faYaoShouFeiXxs.dangQianYyDyYfMap) ? Object.keys(vm.faYaoShouFeiXxs.dangQianYyDyYfMap) : null
        const m = vm.faYaoShouFeiXxs && vm.faYaoShouFeiXxs.dangQianYyDyYfMap && vm.faYaoShouFeiXxs.dangQianYyDyYfMap['ZHUYUAN|4']
        if (m) {
          out.xiYaoYf = (m.xiYaoFangYyIdList || []).map((id, i) => ({ yyId: id, ks: (m.xiYaoZxKsMc || [])[i], ksId: (m.xiYaoZxKsIdList || [])[i] }))
          out.chengYaoYf = (m.chengYaoFangYyIdList || []).map((id, i) => ({ yyId: id, ks: (m.chengYaoZxKsMc || [])[i] }))
          out.morenXiYaoYyId = m.moRenXiYaoFangYyId
        } else out.mapMissing = true
        // 守卫第三要素：kaiZhu-F1 的 geiYaoFsList 字典行是否携带 JINGMAIPEIBZ（及类型）
        let kz = null
        const walkChildren = (v, d) => {
          if (!v || kz || d > 10) return
          if (Array.isArray(v.geiYaoFsList) && v.geiYaoFsList.length && v.geiYaoFsList[0] && 'GEIYAOFSID' in v.geiYaoFsList[0]) { kz = v; return }
          for (const c of v.$children || []) walkChildren(c, d + 1)
        }
        walkChildren(vm, 0)
        if (kz) {
          const items = kz.geiYaoFsList.filter((g) => String(g.GEIYAOFSID) === '6895' || String(g.GEIYAOFSID) === '8')
          out.geiYaoFsItems = items.map((g) => ({
            id: g.GEIYAOFSID, idType: typeof g.GEIYAOFSID, mc: g.GEIYAOFSMC,
            hasJm: 'JINGMAIPEIBZ' in g, jm: g.JINGMAIPEIBZ, jmType: typeof g.JINGMAIPEIBZ,
            keys: Object.keys(g).filter((k) => /JING|MAI|PEI/i.test(k))
          }))
          out.geiYaoFsCount = kz.geiYaoFsList.length
        } else out.noKaiZhuVm = true
      } else out.noYiZhuKaiLiVm = true
      // 药品行对象：深度递归扫 YiZhuKaiLi vm 的整个 $data（含列表组件数据）
      out.rows = []
      const scan = (obj, depth) => {
        if (!obj || depth > 6 || out.rows.length >= 4) return
        if (Array.isArray(obj)) {
          for (const item of obj) {
            if (item && typeof item === 'object' && !Array.isArray(item) && /辛伐他汀|过氧化氢/.test(String(item.yiZhuXmMc || ''))) {
              out.rows.push({
                mc: item.yiZhuXmMc, zhiXingKsMc: item.zhiXingKsMc, zhiXingKs: item.zhiXingKs,
                yaoFangYyId: item.yaoFangYyId, jingMaiPbZ: item.jingMaiPbZ,
                geiYaoFsId: item.geiYaoFsId, yiZhuFl: item.yiZhuFl
              })
            }
          }
          return
        }
        if (typeof obj === 'object') for (const k of Object.keys(obj)) { if (out.rows.length >= 4) break; scan(obj[k], depth + 1) }
      }
      scan(vm ? vm.$data : anchor.$data, 0)
      return out
    }).catch((e) => ({ error: e.message.slice(0, 120) }))
    console.log('[probe] runtime:', JSON.stringify(runtimeProbe).slice(0, 1200))
    // 读执行科室并断言（两阶段均已注入参数='1'：ctrl 期望被切成制剂调配室=缺陷复现；fix 期望保留组套维护科室现名）
    const vmFrame = await findYiZhuVmFrame(page) || frame
    for (const [idx, row] of ROWS.entries()) {
      const got = await readZhiXingKs(vmFrame, row.drug)
      if (mode === 'ctrl') {
        assert(assertions, `R-0${6 + idx} ctrl【缺陷复现】: 参数=1 时套用后 ${row.drug} 行执行科室被切成静配中心药房`,
          got.value === JINGPEI_YAOFANG, JINGPEI_YAOFANG, `value=${got.value} row=${got.rowText || got.error || '未找到行'}`)
      } else {
        assert(assertions, `R-0${7 + idx} fix【修复对照】: 参数=1 时套用后 ${row.drug} 行执行科室保留组套维护值`,
          got.value === row.maintained, row.maintained, `value=${got.value} row=${got.rowText || got.error || '未找到行'}`)
      }
    }
    // 关闭套餐对话框（仅关弹窗，非保存），露出医嘱列表供最终截图
    await frame.evaluate(() => {
      const visible = (e) => !!(e.offsetWidth || e.offsetHeight)
      const dlgs = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')]
        .filter((d) => visible(d) && (d.textContent || '').includes('医嘱套餐'))
      const d = dlgs[0]
      if (!d) return
      const x = [...d.querySelectorAll('.el-dialog__close, .df-dialog__close, [class*="close"]')].filter(visible)[0]
      if (x) x.click()
    }).catch(() => {})
    await page.waitForTimeout(3000)
    await dismissErrorDialogs(page)
    await shot(page, `${tag}_10_final_yizhu_list`)
  } catch (e) {
    console.log(`[phase ${tag}] error:`, e.message)
    await shot(page, `${tag}_99_phase_error`)
    const need = mode === 'ctrl'
       ? ['R-01', 'R-02', 'R-04', 'R-05', 'R-05b', 'R-06', 'R-07']
      : ['R-01', 'R-02', 'R-03', 'R-04', 'R-05', 'R-05b', 'R-07', 'R-08']
    for (const no of need) {
      if (!assertions.some((a) => a.name.startsWith(`${no} ${tag}`) || a.name.startsWith(`${no} `))) {
        assert(assertions, `${no} ${tag}: (phase 中断)`, false, 'phase 完成', e.message.slice(0, 250))
      }
    }
  } finally {
    fs.writeFileSync(path.join(networkDir, `intercepted_apps10_${tag}.json`), JSON.stringify(intercepted.slice(0, 800), null, 2))
    await context.close().catch(() => {})
  }
}

async function main () {
  if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('Run through run_container_ui_test.py')
  for (const d of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) fs.mkdirSync(d, { recursive: true })
  const assertions = []
  const allRequests = []
  const started = Date.now()
  const browser = await chromium.launch({
    headless: true,
    executablePath: process.env.HIS_CHROME_PATH || '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-web-security', '--disable-site-isolation-trials']
  })
  try {
    await runPhase(browser, 'ctrl', assertions, allRequests) // 部署版：复现缺陷
    await runPhase(browser, 'fix', assertions, allRequests)   // 修复版：对照
  } finally {
    await browser.close().catch(() => {})
  }
  const mutations = allRequests.filter((r) => MUTATION_PATTERNS.some((p) => p.test(r.url)))
  assert(assertions, 'R-09: 红线-全程无医嘱落库请求(保存/提交/执行/复核/撤销；组套自身回存 saveYiZhuTc 属套用固有副作用另计披露)', mutations.length === 0, '0 条医嘱变更请求', `${mutations.length} 条: ${JSON.stringify(mutations.slice(0, 5))}`)
  fs.writeFileSync(path.join(networkDir, 'requests-repro.json'), JSON.stringify(allRequests, null, 2))
  writeJUnit({ duration: (Date.now() - started) / 1000, assertions })
  const failed = assertions.filter((a) => !a.pass && !a.skipped)
  if (failed.length) {
    console.error('FAILED assertions:', failed.map((f) => f.name).join(' | '))
    process.exitCode = 1
  }
}

main().catch((e) => { console.error(e.stack || e.message || String(e)); process.exitCode = 1 })
