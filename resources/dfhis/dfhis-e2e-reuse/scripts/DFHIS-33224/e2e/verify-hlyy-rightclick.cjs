/*
 * DFHIS-33224 验证：152 共享门户 + devDebug 灰度挂本地 df-web-zhuyuanysz(8038, hotfix-DFHIS-33224)。
 * 场景：医嘱开立页真实右键菜单「合理用药」→ 展示接口出参（弹窗/通过提示/错误提示三分支）。
 * 出参桩数据取自工单附件日志（维生素B2片 jinJi=1 returnCode=-2 taskStatus=1），仅替换外部美康调用，
 * 右键菜单、getZhenDuanZl、StepOfValidateHeLiYongYao、事件接线、弹窗渲染均为真实代码。
 * 只读：不保存医嘱；关闭弹窗即止。
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32980/e2e/node_modules/playwright-core')

const OUT = path.resolve(__dirname, 'hlyy-evidence')
fs.mkdirSync(OUT, { recursive: true })
const baseUrl = (process.env.DFHIS_BASE_URL || 'http://192.168.1.152:8015').replace(/\/$/, '')
const grayPort = process.env.E2E_GRAY_PORT || '8038'
const patientNo = process.env.PATIENT || '4444444'
const wardCandidates = [process.env.E2E_WARD, '测试住院科室', '呼吸与危重症医学科一病区'].filter(Boolean)
const sleep = ms => new Promise(r => setTimeout(r, ms))

function loadEnv (key, envName) {
  if (process.env[envName]) return process.env[envName]
  const envFile = path.join(os.homedir(), '.dfhis-e2e-env')
  if (fs.existsSync(envFile)) {
    const line = fs.readFileSync(envFile, 'utf8').split(/\r?\n/).find(x => x.startsWith(key + '='))
    if (line) return line.slice(key.length + 1).trim().replace(/^['"]|['"]$/g, '')
  }
  return null
}

const result = { baseUrl, grayPort, patientNo, cases: [], consoleErrors: [], pageErrors: [], ok: false }
const shot = async (page, name) => page.screenshot({ path: path.join(OUT, name + '.png') }).catch(() => {})

// 工单附件02日志出参（C# 模式 resultStr 原样）
const ticketPayload = {
  returnMsg: '', returnObj: {}, isSuccess: true,
  heLiYaoInfoList: [{
    shuoMing: '维生素B2片，该药品时间不匹配，用药时间不在审查时间内。',
    jinJi: '1',
    yaoPinMcGg: '维生素B2片',
    yiZhuld: '22739297',
    chuFangId: null,
    returnCode: '-2',
    taskStatus: 1
  }]
}

async function ensureWard (page) {
  for (let i = 0; i < 16; i++) {
    const dlg = page.locator('.df-dialog__wrapper:visible,.el-dialog__wrapper:visible').filter({ hasText: /选择病区|选择科室/ }).first()
    if (await dlg.isVisible().catch(() => false)) {
      const text = await dlg.innerText().catch(() => '')
      const ward = wardCandidates.find(w => text.includes(w))
      if (!ward) { result.wardDialogText = text.replace(/\s+/g, ' ').slice(0, 500); return null }
      await dlg.getByText(ward, { exact: true }).first().click({ force: true })
      await dlg.getByRole('button', { name: /确定|确认/ }).last().click({ force: true })
      await sleep(2500)
      result.ward = ward
      return ward
    }
    await sleep(500)
  }
  return null
}

async function login (page) {
  await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  const user = page.getByPlaceholder(/请输入(账户|账号)/).first()
  await user.waitFor({ state: visibleFn(), timeout: 60000 })
  await user.fill(loadEnv('DFHIS_USERNAME', 'E2E_USER') || 'DBA')
  await user.press('Tab')
  await sleep(2600)
  await page.getByPlaceholder(/请输入.*密码/).first().fill(loadEnv('DFHIS_PASSWORD', 'E2E_PASSWORD'))
  await page.getByPlaceholder(/请选择系统/).first().click()
  let picked = false
  for (let i = 0; i < 30 && !picked; i++) {
    await sleep(700)
    picked = await page.locator('.app-item:visible').filter({ hasText: '病区医生站' }).first().click().then(() => true).catch(() => false)
    if (!picked) picked = await page.locator('.el-select-dropdown:visible li').filter({ hasText: '病区医生站' }).first().click().then(() => true).catch(() => false)
    if (!picked && i % 8 === 7) await page.getByPlaceholder(/请选择系统/).first().click({ force: true }).catch(() => {})
  }
  if (!picked) throw new Error('未选择病区医生站')
  await page.getByRole('button', { name: /登\s*录/ }).first().click()
  await sleep(6000)
  await ensureWard(page)
  await page.locator('.portal-menu-button').first().waitFor({ state: visibleFn(), timeout: 90000 })
}
function visibleFn () { return 'visible' }

async function appFrame (page) {
  for (const f of page.frames()) {
    if (f.url().startsWith('chrome-error:')) continue
    if (!/\/apps\/10\//.test(f.url())) continue
    const ok = await f.evaluate(() => {
      if (document.querySelector('#kai-yi-zhu')) return true
      return !![...document.querySelectorAll('*')].find(el => el.__vue__ && typeof el.__vue__.handleHeLiYongYaoResult === 'function')
    }).catch(() => false)
    if (ok) return f
  }
  return null
}

async function openPatient (page) {
  for (let attempt = 0; attempt < 4; attempt++) {
    await sleep(5000)
    const cards = await page.locator('.is-card:visible').count().catch(() => 0)
    result.cardCount = cards
    if (cards > 0) {
      const target = page.locator('.is-card:visible').filter({ hasText: patientNo }).first()
      if (await target.count()) {
        await target.dblclick({ force: true }).catch(async () => {
          await target.evaluate((el) => {
            const r = el.getBoundingClientRect()
            el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 }))
          })
        })
        await sleep(18000)
        return true
      }
      result.noMatchCard = true
    }
  }
  await shot(page, 'patient-cards-not-ready')
  throw new Error('病人卡片未就绪或无 ' + patientNo)
}

// 定位 YiZhuList vm（含 handleHeLiYongYaoResult 的实例），并注入出参桩
async function stubAndFindVm (f, payload) {
  return f.evaluate((payload) => {
    // 直接扫描所有挂 vm 的元素（与 appFrame 同口径），避免首元素 $root 树覆盖不全
    const hits = [...document.querySelectorAll('*')].filter(el => el.__vue__ && typeof el.__vue__.handleHeLiYongYaoResult === 'function' && typeof el.__vue__.StepOfValidateHeLiYongYao === 'function')
    if (!hits.length) {
      const withOne = [...document.querySelectorAll('*')].filter(el => el.__vue__ && typeof el.__vue__.handleHeLiYongYaoResult === 'function')
      return { ok: false, reason: 'no-yizhulist-vm', withHandle: withOne.length }
    }
    const vm = hits[0].__vue__
    window.__hlyyVm = vm
    if (vm.$yewugymk) window.__hlyyRealGymk = vm.$yewugymk
    vm.$yewugymk = { heLiYongYaoAction: async () => payload }
    return { ok: true, protoHasGymk: !!(vm.$options.base && vm.$options.base.prototype && vm.$options.base.prototype.$yewugymk) }
  }, payload)
}

// 右键医嘱行并点击「合理用药」菜单；返回尝试过程

async function toastShot (f, page, name) {
  // 依次在壳层与子应用帧找可见 toast 并元素级截图
  for (const scope of [page, f]) {
    const loc = scope.locator('.df-message:visible, .el-message:visible').last()
    if (await loc.count().catch(() => 0)) {
      try { await loc.screenshot({ path: path.join(OUT, name + '.png'), timeout: 4000 }); return 'element' } catch (e) {}
    }
  }
  await shot(page, name + '-full')
  return 'full'
}

async function dialogText (f) {
  return f.evaluate(() => {
    const wrappers = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')]
    const d = wrappers.find(el => el.getClientRects().length && /合理用药提醒/.test(el.textContent || ''))
    return d ? d.innerText.replace(/\s+/g, ' ').slice(0, 400) : ''
  }).catch(() => '')
}

async function rightClickHlYy (f, page) {
  const rows = f.locator('.dx-data-row:visible')
  const n = Math.min(await rows.count().catch(() => 0), 8)
  for (let i = 0; i < n; i++) {
    const row = rows.nth(i)
    const rowText = (await row.innerText().catch(() => '')).replace(/\s+/g, ' ')
    await row.click({ button: 'right', force: true }).catch(() => {})
    await sleep(900)
    // dx 上下文菜单可能在 frame 或顶层 body
    const menu = f.locator('.dx-context-menu:visible, .dx-menu:visible').last()
    let item = null
    if (await menu.count().catch(() => 0)) {
      const cand = menu.getByText('合理用药', { exact: true }).first()
      if (await cand.isVisible().catch(() => false)) item = cand
    }
    if (!item) {
      const top = page.locator('.dx-context-menu:visible .dx-menu-item-text, .dx-context-menu:visible li').filter({ hasText: /^合理用药$/ }).first()
      if (await top.isVisible().catch(() => false)) item = top
    }
    if (!item) { await shot(page, 'ctx-menu-miss-row' + i); continue }
    const disabled = await item.getAttribute('class').then(c => /disabled/.test(c || '')).catch(() => false)
    if (disabled) { result['rowDisabled' + i] = rowText.slice(0, 60); continue }
    await item.click({ force: true })
    await sleep(1500)
    return { clicked: true, rowText: rowText.slice(0, 120) }
  }
  return { clicked: false }
}

async function dialogInfo (f, page) {
  const read = (scope) => scope.evaluate(() => {
    const wrappers = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')]
    const d = wrappers.find(el => el.getClientRects().length && /合理用药提醒/.test(el.textContent || ''))
    const toasts = [...document.querySelectorAll('.df-message, .el-message, .df-utils-message-wrapper')].filter(el => el.getClientRects().length).map(el => {
      const r = el.getBoundingClientRect()
      return { text: (el.textContent || '').trim(), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }
    })
    return { dialog: !!d, toasts }
  }).catch(() => ({ dialog: false, toasts: [] }))
  const [a, b] = await Promise.all([read(f), page ? read(page) : Promise.resolve({ dialog: false, toasts: [] })])
  const flat = [...a.toasts, ...b.toasts]
  return { visible: a.dialog || b.dialog, text: '', toasts: flat.map(x => x.text), toastBox: flat[0] || null, frameDialog: a.dialog }
}

async function findIndexState (f) {
  return f.evaluate(() => {
    const vm = window.__hlyyVm
    if (!vm) return null
    let p = vm
    let idx = null
    while (p && !idx) {
      if (p.isShowHeLiYongYao !== undefined && p.$refs && p.$refs.heLiYongYaoRef !== undefined) { idx = p; break }
      p = p.$parent
    }
    if (!idx) return { hasIdx: false }
    let dialogVm = null
    const walk = v => { if (v.$options.name === 'HeLiYongYaoDialog') { dialogVm = v; return } (v.$children || []).forEach(walk) }
    walk(idx.$root)
    return {
      hasIdx: true, isShowHeLiYongYao: idx.isShowHeLiYongYao, listLen: (idx.heLiYaoInfoList || []).length, isNext: idx.isNext,
      dialogResolveNullGuard: dialogVm ? typeof dialogVm.closedEvent === 'function' : null
    }
  }).catch(() => null)
}

async function closeDialog (f) {
  const closed = await f.evaluate(() => {
    const wrappers = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')]
    const d = wrappers.find(el => el.getClientRects().length && /合理用药提醒/.test(el.textContent || ''))
    if (!d) return false
    const btn = [...d.querySelectorAll('button')].find(b => /返回/.test(b.textContent || ''))
    if (btn) { btn.click(); return true }
    return false
  }).catch(() => false)
  await sleep(1500)
  return closed
}

async function restoreGymk (f) {
  await f.evaluate(() => {
    const vm = window.__hlyyVm
    if (vm) { if (window.__hlyyRealGymk) vm.$yewugymk = window.__hlyyRealGymk; else delete vm.$yewugymk }
  }).catch(() => {})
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
    sessionStorage.setItem('df-web-zhuyuanysz', '//localhost:' + p)
  }, grayPort)
  // 本地 devServer /api → 152 后端（等价 vue.config 代理，但不动仓库文件）
  await context.route('**/api/**', async (route) => {
    const url = route.request().url()
    if (!url.startsWith('http://localhost:' + grayPort + '/api/')) { await route.continue(); return }
    const target = url.replace('http://localhost:' + grayPort + '/api/', 'http://192.168.1.152:9000/')
    try {
      const resp = await route.fetch({ url: target })
      await route.fulfill({ response: resp })
    } catch (e) {
      await route.abort('failed')
    }
  })
  const page = await context.newPage()
  page.on('pageerror', e => result.pageErrors.push(String(e.message).slice(0, 300)))
  page.on('console', m => { if (m.type() === 'error') result.consoleErrors.push(String(m.text()).slice(0, 300)) })
  try {
    await login(page)
    result.login = { ok: true, ward: result.ward }
    await openPatient(page)
    let f = null
    for (let i = 0; i < 30 && !f; i++) { await sleep(1500); f = await appFrame(page) }
    if (!f) { await shot(page, 'no-app-frame'); throw new Error('未找到 /apps/10 医嘱开立 frame (devDebug=' + grayPort + ')') }
    result.frameUrl = f.url()
    await shot(page, 'yizhu-page-ready')

    const stubbed = await stubAndFindVm(f, ticketPayload)
    if (!stubbed.ok) throw new Error('vm 定位失败: ' + stubbed.reason)
    result.stub = stubbed

    // 场景1：有出参 → 弹窗展示
    const c1 = { name: 'dialog-with-result' }
    const r1 = await rightClickHlYy(f, page)
    c1.menuClicked = r1.clicked; c1.rowText = r1.rowText
    const info1 = await dialogInfo(f, page)
    const st1 = await findIndexState(f)
    await sleep(1200)
    const info1b = await dialogInfo(f, page)
    const text1 = await dialogText(f)
    c1.dialog = { visible: info1b.visible, text: text1, toasts: info1b.toasts }
    c1.indexState = st1
    c1.pass = !!(r1.clicked && info1b.visible && /维生素B2片/.test(text1) && /时间不匹配/.test(text1) && /提示/.test(text1) && st1 && st1.hasIdx && st1.isShowHeLiYongYao === true && st1.listLen === 1)
    await shot(page, '01-dialog-with-result')
    // 关闭弹窗（返回），断言无空指针崩溃
    const errsBefore = result.pageErrors.length + result.consoleErrors.length
    c1.closed = await closeDialog(f)
    const st1c = await findIndexState(f)
    await sleep(800)
    c1.stateAfterClose = st1c
    const newErrs = result.pageErrors.slice(errsBefore).concat(result.consoleErrors.slice(errsBefore)).filter(t => /TypeError|resolve/i.test(t))
    c1.noCloseError = newErrs.length === 0
    c1.pass = c1.pass && c1.closed && st1c && st1c.isShowHeLiYongYao === false && c1.noCloseError
    result.cases.push(c1)

    // 场景2：无出参 → 通过提示
    const c2 = { name: 'pass-toast' }
    await stubAndFindVm(f, { returnMsg: '', returnObj: {}, isSuccess: true, heLiYaoInfoList: [] })
    const r2 = await rightClickHlYy(f, page)
    await sleep(700)
    const info2a = await dialogInfo(f, page)
    c2.toastShot = await toastShot(f, page, '02-pass-toast')
    await sleep(1100)
    const info2 = await dialogInfo(f, page)
    info2.toasts = [...new Set([...info2a.toasts, ...info2.toasts])]
    info2.toastBox = info2a.toastBox
    c2.menuClicked = r2.clicked
    c2.toasts = info2.toasts
    c2.dialogNotShown = !info2.visible
    c2.pass = !!(r2.clicked && !info2.visible && (info2.toasts || []).some(t => /合理用药审查通过/.test(t)))
    await shot(page, '02-pass-toast')
    result.cases.push(c2)

    // 场景3：接口失败 → 错误提示
    const c3 = { name: 'error-toast' }
    await stubAndFindVm(f, { isSuccess: false, returnMsg: '合理用药接口不可用' })
    const r3 = await rightClickHlYy(f, page)
    await sleep(700)
    const info3a = await dialogInfo(f, page)
    c3.toastShot = await toastShot(f, page, '03-error-toast')
    await sleep(1100)
    const info3 = await dialogInfo(f, page)
    info3.toasts = [...new Set([...info3a.toasts, ...info3.toasts])]
    info3.toastBox = info3a.toastBox
    c3.menuClicked = r3.clicked
    c3.toasts = info3.toasts
    c3.dialogNotShown = !info3.visible
    c3.pass = !!(r3.clicked && !info3.visible && (info3.toasts || []).some(t => /合理用药接口不可用/.test(t)))
    await shot(page, '03-error-toast')
    result.cases.push(c3)

    await restoreGymk(f)
    result.ok = result.cases.length === 3 && result.cases.every(c => c.pass)
  } catch (e) {
    result.error = String(e.message || e)
    await shot(page, 'hlyy-error')
  } finally {
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2))
    await browser.close()
  }
  console.log(JSON.stringify(result, null, 2))
  if (!result.ok) process.exitCode = 1
}

main().catch(e => { console.error(e); process.exitCode = 1 })
