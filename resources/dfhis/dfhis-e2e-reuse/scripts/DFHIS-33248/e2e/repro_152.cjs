// DFHIS-33248: 152 部署壳+子应用（无 devDebug）— 病人李测试打开后 frame 内 pushState 进旧护理记录单页
// 保存含°文本 -> 抓 saveHuLiJl / getProcessedHuLiJl / generatePDF 请求响应；DB 字节另查
const fs = require('fs')
const path = require('path')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32963/compatibility-proof/node_modules/playwright-core')

const BASE = process.env.BASE || 'http://192.168.1.152:8015'
const OUT = '/Users/jianzhu/workspace/yunxiao/DFHIS-33248/e2e'
const PATIENT_NAME = process.env.PATIENT_NAME || '李测试'
const BR_ZY_ID = process.env.BR_ZY_ID || '159074'
const WARD = process.env.E2E_WARD || '胸外科病区'
const HULIDJ = process.env.HULIDJ || '1005' // 一般护理记录单
const TEST_TEXT = process.env.TEST_TEXT || '抬高床头30°，鼻塞吸氧，特殊字符测试×≥℃末尾'
const sleep = ms => new Promise(r => setTimeout(r, ms))
function log (...a) { console.log(new Date().toISOString().slice(11, 19), ...a) }
async function shot (page, name) { await page.screenshot({ path: path.join(OUT, 'shots/' + name + '.png'), fullPage: false }).catch(e => log('shot fail', e.message)) }
async function appFrame (page) { for (const f of page.frames()) { if (f.url().startsWith('chrome-error:')) continue; if (/\/apps\/\d+\//.test(f.url())) return f } return null }
async function navInFrame (f, relUrl) { await f.evaluate(u => { history.pushState(null, '', u); window.dispatchEvent(new PopStateEvent('popstate')) }, relUrl); await sleep(6000) }

;(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: '/Users/jianzhu/Library/Caches/ms-playwright/chromium-1161/chrome-mac/Chromium.app/Contents/MacOS/Chromium' })
  const context = await browser.newContext({ viewport: { width: 1920, height: 1000 } })
  await context.addInitScript(() => {
    sessionStorage.setItem('devDebug', 'test'); sessionStorage.setItem('df-web-zhuyuanhsz', '//localhost:8016')
    // 阻断壳的默认路由定时器把深链页顶掉（只挡从 hu-li-ji-lu-dan 到 bingRenLieBiao/yiZhuChuLi 的跳转）
    const _ps = history.pushState.bind(history); const _rs = history.replaceState.bind(history)
    const block = (u) => { try { const p = new URL(u, location.href).pathname; return /hu-li-ji-lu-dan/.test(location.pathname) && /bingRenLieBiao|yiZhuChuLi/.test(p) } catch (e) { return false } }
    history.pushState = function (st, t, u) { if (block(u)) { console.log('[e2e] blocked pushState', u); return } return _ps(st, t, u) }
    history.replaceState = function (st, t, u) { if (block(u)) { console.log('[e2e] blocked replaceState', u); return } return _rs(st, t, u) }
  })
  const page = await context.newPage()

  page.on('response', async resp => {
    const url = resp.url()
    try {
      if (/saveHuLiJl/.test(url) && resp.request().method() === 'POST') {
        const req = resp.request().postData() || ''
        const body = await resp.text().catch(() => '')
        fs.appendFileSync(path.join(OUT, 'traffic.log'), `\n===== SAVE ${url} status=${resp.status()}\nREQ: ${req.slice(0, 8000)}\nRESP: ${body.slice(0, 800)}\n`)
        log('SAVE captured', url.slice(0, 120), 'status', resp.status())
      }
      if (/getProcessedHuLiJl|getHuLiJlDaYinList/.test(url)) {
        const body = await resp.text().catch(() => '')
        fs.writeFileSync(path.join(OUT, 'print_data_resp.json'), body)
        log('PRINT DATA captured', url.slice(0, 130), 'len', body.length)
      }
      if (/ruiLang\/generatePDF|GeneratePDF|rubylong/.test(url)) {
        const req = resp.request().postData() || ''
        const body = await resp.text().catch(() => '')
        fs.writeFileSync(path.join(OUT, 'pdf_req.json'), req)
        fs.writeFileSync(path.join(OUT, 'pdf_resp.raw'), body.slice(0, 300000))
        log('PDF GEN captured', url.slice(0, 130), 'reqLen', req.length, 'respLen', body.length)
      }
    } catch (e) { log('cap err', e.message) }
  })
  page.on('requestfailed', r => { if (/ruiLang|rubylong|generatePDF/.test(r.url())) log('PDF REQ FAILED', r.url().slice(0, 140), r.failure() && r.failure().errorText) })
  page.on('response', r => { if (r.status() >= 400 && !/\.js|\.css|\.png|\.svg|\.woff/.test(r.url())) log('HTTP', r.status(), r.url().split('/api').pop().slice(0, 90)) })
  page.on('pageerror', e => { const s = String((e && e.stack) || e); if (!/专用浏览器/.test(s)) log('PAGEERROR:', s.split('\n').slice(0, 4).join(' <= ').slice(0, 400)) })

  // ---- login ----
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  const user = page.getByPlaceholder(/请输入(账户|账号)/).first()
  await user.waitFor({ state: 'visible', timeout: 60000 })
  await user.fill('DBA')
  await user.press('Tab'); await sleep(2600)
  await page.getByPlaceholder(/请输入.*密码/).first().fill(process.env.E2E_PASSWORD)
  await page.getByPlaceholder(/请选择系统/).first().click({ force: true })
  let picked = false
  for (let i = 0; i < 30 && !picked; i++) {
    await sleep(700)
    picked = await page.locator('.app-item:visible').filter({ hasText: '病区护士站' }).first().click().then(() => true).catch(() => false)
    if (!picked) picked = await page.locator('.el-select-dropdown:visible li').filter({ hasText: '病区护士站' }).first().click().then(() => true).catch(() => false)
    if (!picked && i % 8 === 7) await page.getByPlaceholder(/请选择系统/).first().click({ force: true }).catch(() => {})
  }
  if (!picked) throw new Error('system not picked')
  await page.getByRole('button', { name: /登\s*录/ }).first().click()
  await sleep(6000)
  for (let i = 0; i < 16; i++) {
    const dlg = page.locator('.df-dialog__wrapper:visible,.el-dialog__wrapper:visible').filter({ hasText: /选择病区|选择科室/ }).first()
    if (await dlg.isVisible().catch(() => false)) {
      await dlg.getByText(WARD, { exact: false }).first().click({ force: true })
      await sleep(800)
      await dlg.getByRole('button', { name: /确定|确认/ }).last().click({ force: true })
      await sleep(2500); log('ward picked', WARD); break
    }
    await sleep(500)
  }
  await page.locator('.portal-menu-button').first().waitFor({ state: 'visible', timeout: 90000 })
  await sleep(5000)
  await shot(page, 'l1_after_login')

  // ---- devDebug 深链直开旧护理记录单页（本地构建 standalone）----
  const DEEP = `${BASE}/apps/12/hu-li-ji-lu-dan?jiuZhenLx=2&bingRenZyId=${BR_ZY_ID}&huLiDjId=${HULIDJ}`
  await page.goto(DEEP, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(12000)
  await page.evaluate(() => document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())).catch(() => {})
  await shot(page, 'n0_deep')
  const f = page
  const t0 = await f.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 300))
  log('deep text:', t0)

  // ---- open patient (UNUSED: kept for reference) ----
  await page.getByText('病人列表', { exact: true }).first().click({ force: true })
  await sleep(2500)

  // ---- 深链后子应用 store 重置，选择病区弹窗会再次出现 ----
  for (let i = 0; i < 20; i++) {
    const dlg = page.locator('.df-dialog__wrapper:visible,.el-dialog__wrapper:visible').filter({ hasText: /选择病区|选择科室/ }).first()
    if (await dlg.isVisible().catch(() => false)) {
      await dlg.getByText(WARD, { exact: false }).first().click({ force: true })
      await sleep(800)
      await dlg.getByRole('button', { name: /确定|确认/ }).last().click({ force: true })
      await sleep(2500); log('ward re-picked on deep page'); break
    }
    await sleep(500)
  }
  await page.evaluate(() => document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())).catch(() => {})
  // 关掉"出院未结算"等警告弹窗
  for (let round = 0; round < 4; round++) {
    let closed = false
    const wraps = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible')
    for (let i = 0; i < await wraps.count(); i++) {
      const w = wraps.nth(i)
      if (!(await w.isVisible().catch(() => false))) continue
      const ok = w.getByRole('button', { name: /确\s*定|确\s*认/ }).last()
      if (await ok.isVisible().catch(() => false)) { await ok.click({ force: true }); closed = true; await sleep(800); break }
    }
    if (!closed) break
    await page.evaluate(() => document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())).catch(() => {})
  }
  await shot(page, 'n0b_ward')

  // ---- 注入 patient store（standalone 深链下壳不会下发 changePatient）----
  const injectRes = await page.evaluate(() => {
    const root = document.querySelector('#app') && document.querySelector('#app').__vue__
    if (!root || !root.$store) return 'no store'
    let pageVm = null
    const walk = (vm, d) => { if (d > 8) return; if (vm.zhuYuanBrXx && vm.zhuYuanBrXx.bingRenZyId) { pageVm = vm; return } vm.$children.forEach(c => walk(c, d + 1)) }
    walk(root, 0)
    if (!pageVm) return 'no pageVm with zhuYuanBrXx'
    const p = pageVm.zhuYuanBrXx
    pageVm.$store.commit('config/SET_PATIENT', { jiuZhenLx: '2', patient: p, bingRenXx: { bingRenXx: p, dtoZjJiuZhenXx: {}, zyBingRenXx: p }, menZhenBingRenXx: {}, bingRenZyXx: p })
    pageVm.$store.commit('config/SET_ACTIVE_PATIENT', Object.assign({}, p, { zyBingRenXx: p, bingRenXx: p }))
    return 'injected ' + JSON.stringify({ bingRenZyId: p.bingRenZyId, xm: p.xingMing, bingQu: p.dangQianBqMc })
  })
  log('patient inject:', injectRes)

  // ---- 新增记录 ----
  const addBtn = f.locator("button.df-button--success").filter({ hasText: '新增' }).first()
  let added = false
  for (let i = 0; i < 30 && !added; i++) {
    if (await addBtn.isVisible().catch(() => false)) { await addBtn.click({ force: true }); added = true; log('clicked 新增') } else await sleep(1000)
  }
  if (!added) {
    log('新增 still not visible after 30s')
    const dump = await f.evaluate(() => {
      const out = []
      document.querySelectorAll('button, [role=button]').forEach(el => {
        const r = el.getBoundingClientRect()
        const t = (el.innerText || '').replace(/\s+/g, ' ').trim()
        if (t) out.push(`${el.tagName}.${String(el.className).slice(0, 30)} "${t.slice(0, 12)}" vis=${r.width > 0} ${Math.round(r.x)},${Math.round(r.y)}`)
      })
      return [...new Set(out)].join(' | ')
    })
    log('BTN DUMP:', dump.slice(0, 1500))
    log('frames:', page.frames().map(x => x.url().slice(0, 90)).join(' ;; '))
  }
  await sleep(5000)
  await shot(page, 'n2_dialog')

  // ---- fill textarea ----
  const tas = f.locator('textarea:visible')
  const n = await tas.count()
  log('visible textareas:', n)
  let filled = false
  for (let i = n - 1; i >= 0; i--) {
    const t = tas.nth(i)
    const ph = await t.getAttribute('placeholder').catch(() => '')
    log('textarea', i, 'ph:', ph)
    if (ph && /病情|措施/.test(ph)) { await t.fill(TEST_TEXT); filled = true; log('filled textarea', i); break }
  }
  if (!filled && n) { await tas.last().fill(TEST_TEXT); filled = true; log('filled last textarea') }
  if (!filled) log('NO textarea filled!')
  await shot(page, 'n3_filled')

  // ---- save ----
  const dlgBtn = f.locator('button:visible, [role=button]:visible').filter({ hasText: '保存' }).last()
  let saved = false
  for (let i = 0; i < 15 && !saved; i++) {
    if (await dlgBtn.isVisible().catch(() => false)) { await dlgBtn.click({ force: true }); saved = true; log('clicked 保存按钮') } else await sleep(1000)
  }
  if (!saved) {
    log('保存按钮 not found')
    const dmp = await f.evaluate(() => {
      const out = []
      document.querySelectorAll('button, [role=button], .df-button').forEach(el => {
        const r = el.getBoundingClientRect(); const t = (el.innerText || '').replace(/\s+/g, ' ').trim()
        if (t && r.width > 0) out.push(`<${el.tagName.toLowerCase()} class="${String(el.className).slice(0, 40)}">${t.slice(0, 12)}</>`)
      })
      return [...new Set(out)].join(' ')
    })
    log('DUMP:', dmp.slice(0, 1200))
  }
  await sleep(7000)
  await shot(page, 'n4_saved')
  const msgTxt = await page.evaluate(() => { const m = (document.body.innerText || '').match(/(保存成功|保存失败|请完善|必填|不能为空)[^\n]{0,40}/g); return m ? m.join(' | ') : '' }).catch(() => '')
  if (msgTxt) log('MSG:', msgTxt)

  // ---- print ----
  const printBtn = f.locator("button.df-button").filter({ hasText: '打印' }).first()
  let printed = false
  for (let i = 0; i < 20 && !printed; i++) {
    if (await printBtn.isVisible().catch(() => false)) { await printBtn.click({ force: true }); printed = true; log('clicked 打印') } else await sleep(1000)
  }
  if (!printed) log('打印 not found')
  await sleep(20000)
  await shot(page, 'n5_print')

  await browser.close()
  log('DONE')
})().catch(e => { console.error('FATAL', e.message); process.exit(1) })
