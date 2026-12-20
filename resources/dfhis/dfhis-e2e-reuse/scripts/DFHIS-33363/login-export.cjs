/* DFHIS-33208 152 主路径验证 · 第一步：登录门户导出 token
 * 复用 DFHIS-33159 登录配方：8015 门户 → 账号 Tab → 选系统(病区医生站) → 登录。
 * 产出 token.json：{ token, userInfo, yingYongXx } 供后续 API 步使用。
 */
const fs = require('fs')
const path = require('path')
const { chromium } = (process.env.PLAYWRIGHT_MODULE ? require(process.env.PLAYWRIGHT_MODULE) : require('../_portable_e2e_env.cjs').loadPlaywright())

const PORTAL = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015'
const OUT = path.join(__dirname, 'token.json')

function parseCred (f) {
  const cred = {}
  fs.readFileSync(f, 'utf8').split('\n').forEach(l => {
    const m = l.match(/^([A-Z_]+)=(.*)$/); if (m) cred[m[1]] = m[2]
  })
  return cred
}
function loadCred () {
  if (process.env.E2E_CRED_FILE) return parseCred(process.env.E2E_CRED_FILE)
  const names = fs.readdirSync(process.env.HOME).filter(n => n.startsWith('.') && n.length < 64)
  for (const n of names) {
    const f = path.join(process.env.HOME, n)
    try {
      if (!fs.statSync(f).isFile()) continue
      const s = fs.readFileSync(f, 'utf8')
      if (s.includes('DFHIS_USERNAME=') && s.includes('DFHIS_PASSWORD=')) return parseCred(f)
    } catch (e) { /* skip */ }
  }
  throw new Error('未找到凭据文件')
}
const cred = loadCred()
const h = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true })
  const c = await b.newContext({ viewport: { width: 1680, height: 950 } })
  await c.addInitScript(() => {
    if (!window.chrome) window.chrome = {}
    if (window.chrome.isDfHisLauncherStart === undefined) window.chrome.isDfHisLauncherStart = false
    if (!window.chrome.webview) window.chrome.webview = { hostObjects: {} }
  })
  const p = await c.newPage()
  p.on('pageerror', err => console.log('[pageerror]', String(err && err.message || err).slice(0, 200)))

  await p.goto(PORTAL + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 }); await h(3500)
  await p.fill('input[placeholder="请输入账户/账号"]', cred.DFHIS_USERNAME)
  await p.press('input[placeholder="请输入账户/账号"]', 'Tab'); await h(2600)
  await p.click('input[type="password"]'); await h(1200)
  await p.click('input[placeholder="请选择系统"]'); await h(2200)
  await p.evaluate(`(()=>{const li=[...document.querySelectorAll('.applicationPop ul li.app-item')].find(li=>li.innerText.includes('病区医生站')); if(li) li.click()})()`)
  await h(1500); await p.fill('input[type="password"]', cred.DFHIS_PASSWORD); await h(400)
  await p.evaluate(`document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())`)
  await p.click('button:has-text("登")'); await h(10000)

  await p.waitForFunction(() => !!sessionStorage.getItem('token'), null, { timeout: 60000 })
  const dump = await p.evaluate(() => {
    const token = sessionStorage.getItem('token')
    let userInfo = null; let globalVuex = null
    try { userInfo = JSON.parse(sessionStorage.getItem('userInfo') || 'null') } catch (e) {}
    try { globalVuex = JSON.parse(sessionStorage.getItem('global_vuex') || 'null') } catch (e) {}
    return { url: location.href, token, userInfo, globalVuex, keys: Object.keys(sessionStorage) }
  })
  if (!dump.token) throw new Error('登录后未取得 token: ' + JSON.stringify({ url: dump.url, keys: dump.keys }))
  fs.writeFileSync(OUT, JSON.stringify(dump, null, 2))
  console.log('[ok] token 导出 ->', OUT)
  console.log('[ok] url=', dump.url)
  console.log('[ok] userInfo.yongHuId=', dump.userInfo && dump.userInfo.yongHuId)
  const gv = dump.globalVuex || {}
  console.log('[ok] global_vuex keys=', Object.keys(gv).slice(0, 20).join(','))
  await b.close()
})().catch(e => { console.error('[fatal]', e.message); process.exit(1) })
