// 主壳修复 runtime UI 冒烟（token 注入版，最终跑通版）：本地壳(含被测改动) :9100 经 static_serve.cjs 反代 152，
// 注入 token-dump.json 后直接进 门诊取消归档审核，点第一行「查看病历」。
// 运行史：firstClickOutcome=navigated（患者页签+门诊病历1 加载）+ secondClickDone=true + xiTongIdTypeErrors=[]（2026-11-05）。
// 注意：走胡必先 goto 壳根 / 再 history.pushState+popstate 进菜单深链——直跳 /apps/21/... 会命中 152 nginx SPA fallback 拿到线壳 index.html（测错对象）。
const fs = require('fs')
const path = require('path')
const { chromium } = (process.env.PLAYWRIGHT_PATH ? require(process.env.PLAYWRIGHT_PATH) : require('../_portable_e2e_env.cjs').loadPlaywright())

const BASE = "http://localhost:9100"
const OUT = path.join(__dirname)
const MENU_URL = '/apps/21/menZhenQxGdSh/menZhenQxGdSh'
const WARNING_TEXT = '当前应用未配置可打开的患者菜单'
const TYPEERROR_SNIP = "reading 'xiTongId'"
const log = (...a) => console.log(new Date().toISOString(), ...a)

const errors = []

async function main () {
  let browser
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true })
  } catch (e) {
    const cache = process.env.HOME + '/Library/Caches/ms-playwright'
    const cands = fs.existsSync(cache) ? fs.readdirSync(cache).filter(d => d.startsWith('chromium-')).sort() : []
    if (!cands.length) throw e
    const exe = cache + '/' + cands[cands.length - 1] + '/chrome-mac/Chromium.app/Contents/MacOS/Chromium'
    browser = await chromium.launch({ executablePath: exe, headless: true })
  }
  const context = await browser.newContext({ viewport: { width: 1680, height: 950 } })
  const tokens = JSON.parse(fs.readFileSync(path.join(OUT, 'token-dump.json'), 'utf8'))
  // /apps/** 与 /api/** 由本地 static_serve.cjs 反代到 152 部署件——子应用同源挂载，无需 CORS 垫片。
  // token 注入让本地（含修复 tab.js 的）壳直接进入病历质控系统。
  await context.addInitScript((payload) => {
    try {
      Object.entries(payload.tokens).forEach(([k, v]) => { if (k.startsWith('s:')) window.sessionStorage.setItem(k.slice(2), v) })
    } catch (e) {}
  }, { tokens })
  // widen the list query window by rewriting shenQingSjBegin/End on outgoing /api requests
  // （口径参考 dfhis-e2e-reuse DFHIS-33020 keeper：放宽报告时间窗，页面默认 7 天在 152 常无数据）
  await context.route('**/api/**', async (route) => {
    const req = route.request()
    const pd = req.postData()
    if (pd && req.method() === 'POST' && (/menZhenQxGdSh|qxGd/i.test(req.url()) || /kaiShiSj|jieShuSj/.test(pd))) {
      try {
        const j = JSON.parse(pd)
        let changed = false
        for (const [k, v] of Object.entries(j)) {
          if (/kaiShiSj|shenQingSjBegin|baoGaoSjBegin/.test(k) && typeof v === 'string') { j[k] = '2020-01-01 00:00:00'; changed = true }
          if (/jieShuSj|shenQingSjEnd|baoGaoSjEnd/.test(k) && typeof v === 'string') { j[k] = '2026-11-06 23:59:59'; changed = true }
        }
        if (changed) { await route.continue({ postData: JSON.stringify(j) }); return }
      } catch (e) {}
    }
    await route.continue()
  })
  const page = await context.newPage()
  page.on('console', (m) => {
    const t = m.text() || ''
    if (t.includes(TYPEERROR_SNIP)) errors.push('[console] ' + t.slice(0, 300))
    else if (m.type() === 'error' && /TypeError|Cannot read/.test(t)) errors.push('[console] ' + t.slice(0, 300))
  })
  page.on('pageerror', (e) => {
    const t = String(e && ((e && e.message) || e))
    if (t.includes(TYPEERROR_SNIP) || /TypeError/.test(t)) errors.push('[pageerror] ' + t.slice(0, 300))
  })
  const apiLog = []
  page.on('response', async (r) => {
    try {
      const u = r.url()
      if (/menZhenQxGdSh|qxGd|menZhenBl|bingRenMenu|appMenu/i.test(u) && r.request().method() !== 'OPTIONS') {
        apiLog.push({ status: r.status(), url: u.slice(u.indexOf('/api') >= 0 ? u.indexOf('/api') : Math.max(0, u.length - 70)) })
      }
    } catch (e) {}
  })

  // 先加载本地壳根（它自己的 index.html），再内部导航到 /apps/21/... 菜单路由。
  // 直接把菜单地址当 URL 打开会被 152 nginx SPA fallback 应答成线上部署壳的 index.html——那不是被测产物。
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {})
  for (let i = 0; i < 15; i++) {
    await page.waitForTimeout(2500)
    const n = await page.evaluate(() => { const a = document.getElementById('app'); return a ? a.children.length : -1 })
    if (n > 0) { log('shell-root-booted iter=', i); break }
  }
  await page.evaluate(((pathUrl) => {
    window.history.pushState({}, '', pathUrl)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }), MENU_URL)
  await page.waitForTimeout(1500)
  let booted = false
  for (let i = 0; i < 15; i++) {
    await page.waitForTimeout(3000)
    const st = await page.evaluate(() => ({
      micro: [...document.querySelectorAll('micro-app, qiankun-app')].length,
      nav: [...document.querySelectorAll('[id^=apps-]')].map(e => ({ id: e.id, len: (e.innerHTML || '').length })),
      hdf: [...document.querySelectorAll('#apps-21 .el-date-editor input, #apps-21 input')].length,
      tables: [...document.querySelectorAll('#apps-21 .df-table__body-tr, #apps-21 .el-table__row, #apps-21 tr')].length,
      iframe: [...document.querySelectorAll('iframe')].length,
      bodyLen: (document.body ? document.body.innerHTML.length : 0),
      text: (document.body ? document.body.innerText.replace(/\n/g, '|').slice(0, 160) : '')
    }))
    log('boot', i, page.url(), 'micro=' + st.micro, 'iframe=' + st.iframe, 'nav=' + JSON.stringify(st.nav), 'hdf=' + st.hdf, 'tables=' + st.tables, JSON.stringify(st.text.slice(0, 60)))
    if (st.micro > 0 || st.iframe > 0) { booted = true; break }
  }
  if (!booted) log('WARN sub-app container never appeared')
  await page.waitForTimeout(9000)
  await page.screenshot({ path: path.join(OUT, '10-menu-page.png') })

  // hunt for 查看病历 entries inside any frame
  let clickOk = false
  for (let i = 0; i < 20 && !clickOk; i++) {
    const r = await page.evaluate(`(() => {
      const vis = el => !!(el && el.getClientRects().length)
      const cands = [...document.querySelectorAll('a, button, span, i, .el-button')].filter(el => vis(el) && (el.innerText || '').replace(/\\s/g, '') === '查看病历')
      return cands.length
    })()`)
    if (r > 0) { clickOk = true; break }
    await page.waitForTimeout(1800)
  }
  await page.screenshot({ path: path.join(OUT, '11-menu-with-rows.png') })
  log('rows-found=', clickOk)
  if (!clickOk) {
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ boot: booted, rows: 0, api: apiLog, errors }, null, 2))
    await browser.close()
    return
  }

  await page.evaluate(`(() => {
    const vis = el => !!(el && el.getClientRects().length)
    const cands = [...document.querySelectorAll('a, button, span, i, .el-button')].filter(el => vis(el) && (el.innerText || '').replace(/\\s/g, '') === '查看病历')
    if (cands.length) { cands[0].click(); return cands.length }
    return -1
  })()`)
  log('clicked 查看病历')
  let outcome = null
  for (let i = 0; i < 12 && !outcome; i++) {
    await page.waitForTimeout(1500)
    const s = await page.evaluate((w) => {
      const vis = el => !!(el && el.getClientRects().length)
      const body = document.body ? document.body.innerText : ''
      const warned = [...document.querySelectorAll('.df-utils-message-wrapper, .el-message, .df-message')].some(el => vis(el) && (el.innerText || '').includes(w)) || body.includes(w)
      return { warned, url: location.pathname }
    }, WARNING_TEXT)
    if (s.warned) outcome = 'warning'
    else if (!s.url.startsWith('/apps/21/menZhenQxGdSh')) outcome = 'navigated'
  }
  await page.waitForTimeout(2500)
  await page.screenshot({ path: path.join(OUT, '12-after-first-click.png') })
  if (outcome === 'navigated') {
    await page.waitForTimeout(6000)
    await page.screenshot({ path: path.join(OUT, '13-patient-view.png') })
  }

  // 回到列表页：同患者再点一次（addPatientTab findTab 分支）
  await page.evaluate(((pathUrl) => {
    window.history.pushState({}, '', pathUrl)
    window.dispatchEvent(new PopStateEvent('popstate'))
  }), MENU_URL)
  let again = false
  for (let i = 0; i < 15 && !again; i++) {
    await page.waitForTimeout(2000)
    again = await page.evaluate(`(() => {
      const vis = el => !!(el && el.getClientRects().length)
      const cands = [...document.querySelectorAll('a, button, span, i, .el-button')].filter(el => vis(el) && (el.innerText || '').replace(/\\s/g, '') === '查看病历')
      return cands.length
    })()`) > 0
  }
  await page.screenshot({ path: path.join(OUT, '14-back-to-list.png') })
  let s2 = -1
  if (again) {
    s2 = await page.evaluate(`(() => {
      const vis = el => !!(el && el.getClientRects().length)
      const cands = [...document.querySelectorAll('a, button, span, i, .el-button')].filter(el => vis(el) && (el.innerText || '').replace(/\\s/g, '') === '查看病历')
      if (cands.length) { cands[0].click(); return cands.length }
      return -1
    })()`)
    log('clicked same row again, cands=', s2)
    await page.waitForTimeout(5000)
  }
  await page.screenshot({ path: path.join(OUT, '15-after-second-click.png') })

  const result = { boot: booted, rows: true, firstClickOutcome: outcome, secondClickDone: s2 >= 0, xiTongIdTypeErrors: errors.filter(e => e.includes(TYPEERROR_SNIP)), typeErrors: errors, api: apiLog }
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2))
  log('RESULT', JSON.stringify({ outcome, secondClick: s2 >= 0, typeErr: result.typeErrors.length }))
  await browser.close()
}

main().catch((e) => {
  log('FATAL', e && e.message)
  process.exit(1)
})
