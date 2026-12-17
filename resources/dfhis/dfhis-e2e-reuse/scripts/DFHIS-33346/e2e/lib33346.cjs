/** DFHIS-33346 shared helpers: 199 portal login -> ward -> patient -> 护理记录单批量录入页.
 * Credentials come from ~/.dfhis-e2e-env (never logged). No patient identity is logged.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32963/compatibility-proof/node_modules/playwright-core')

const BASE = process.env.BASE || 'http://192.168.199.101:8015'
const APP = '/apps/12'
const HULIDJ = process.env.HULIDJ || '1105' // 199: 一般护理记录单
const CHROME = '/Users/jianzhu/Library/Caches/ms-playwright/chromium-1161/chrome-mac/Chromium.app/Contents/MacOS/Chromium'
const sleep = ms => new Promise(r => setTimeout(r, ms))
function log (...a) { console.log(new Date().toISOString().slice(11, 19), ...a) }

function password () {
  const line = fs.readFileSync(path.join(os.homedir(), '.dfhis-e2e-env'), 'utf8').split(/\r?\n/).find(x => x.startsWith('DFHIS_PASSWORD='))
  if (!line) throw new Error('DFHIS_PASSWORD missing in ~/.dfhis-e2e-env')
  return line.slice('DFHIS_PASSWORD='.length).trim().replace(/^['"]|['"]$/g, '')
}

async function launch (viewport = { width: 1600, height: 900 }) {
  const browser = await chromium.launch({ headless: true, executablePath: CHROME })
  const context = await browser.newContext({ viewport })
  return { browser, context }
}

function watch (page, sink) {
  page.on('pageerror', e => sink.pageErrors.push(String((e && e.stack) || e).slice(0, 600)))
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') sink.consoleErrors.push(`[${m.type()}] ${m.text().slice(0, 600)}`) })
  page.on('dialog', d => d.dismiss().catch(() => {}))
}

/** click the deepest visible element whose normalised text equals `text` (works on Page or Frame) */
async function clickText (target, text, opt = {}) {
  const ok = await target.evaluate(({ text, scope, last }) => {
    const vis = el => !!(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
    const norm = s => (s || '').replace(/\s+/g, '')
    const roots = scope ? [...document.querySelectorAll(scope)] : [document.body]
    for (const root of roots) {
      if (!vis(root)) continue
      const all = [root, ...root.querySelectorAll('*')]
      const hits = all.filter(el => vis(el) && norm(el.textContent) === text && ![...el.children].some(c => vis(c) && norm(c.textContent) === text))
      if (hits.length) { (last ? hits[hits.length - 1] : hits[0]).click(); return true }
    }
    return false
  }, { text, scope: opt.scope, last: !!opt.last })
  return ok
}

/** the frame whose URL matches `re` (skips chrome-error frames) */
async function appFrame (page, re, timeoutMs = 60000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    for (const f of page.frames()) {
      if (f.url().startsWith('chrome-error:')) continue
      if (re.test(f.url())) return f
    }
    await sleep(500)
  }
  return null
}

const normText = s => (s || '').replace(/\s+/g, ' ').trim()

async function pickWard (page, wardHint) {
  // The ward dialog can take a few seconds to appear, and its confirm may be rejected with
  // 「使用范围不能为空」 (backend scope check, seen intermittently on 199): wait, then retry.
  const dlgOf = () => page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: /选择病区|选择科室/ }).first()
  const alertOf = () => page.locator('.df-message-box__wrapper:visible, .el-message-box__wrapper:visible').filter({ hasText: '使用范围不能为空' }).first()
  for (let attempt = 0; attempt < 4; attempt++) {
    const limit = attempt === 0 ? 24 : 6
    let visible = false
    for (let i = 0; i < limit && !visible; i++) {
      visible = await dlgOf().isVisible().catch(() => false)
      if (!visible) await sleep(500)
    }
    if (!visible) return attempt > 0 ? { picked: true, rowCount: -1, retried: attempt } : { picked: false }
    const rows = dlgOf().locator('tr.df-table__row:visible, .el-table__row:visible')
    const n = await rows.count()
    let target = -1
    for (let k = 0; k < n; k++) {
      const t = (await rows.nth(k).innerText().catch(() => '')) || ''
      if (wardHint && t.includes(wardHint)) { target = k; break }
    }
    if (target === -1 && n > 0) target = 0
    if (target >= 0) await rows.nth(target).click({ force: true })
    await sleep(2000)
    await dlgOf().getByRole('button', { name: /确\s*定|确\s*认/ }).last().click({ force: true })
    await sleep(2500)
    if (!(await alertOf().isVisible().catch(() => false))) return { picked: target >= 0, rowCount: n, retried: attempt }
    await alertOf().getByRole('button', { name: /^确\s*定$/ }).last().click({ force: true }).catch(() => {})
    await sleep(1500)
  }
  return { picked: false, reason: 'ward scope alert persisted' }
}

// record API responses that carry a given text (diagnostics for login/ward failures); never stores credentials
function watchResponses (page, needle, sink) {
  page.on('response', async resp => {
    try {
      const u = resp.url()
      if (/\.(js|css|png|svg|woff2?|ttf|json|map)(\?|$)/.test(u)) return
      const body = await resp.text()
      if (!body || body.length > 400000 || !body.includes(needle)) return
      sink.push({ url: u.split('/api').pop().slice(0, 120), status: resp.status(), method: resp.request().method(), req: (resp.request().postData() || '').replace(/"(password|token|pwd|passWord)":"[^"]*"/gi, '"$1":"***"').slice(0, 260), resp: body.slice(0, 300) })
    } catch (e) {}
  })
}
module.exports.watchResponses = watchResponses

async function login (page, wardHint) {
  page.__scopeHits = page.__scopeHits || []
  watchResponses(page, '使用范围不能为空', page.__scopeHits)
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  const user = page.getByPlaceholder(/请输入(账户|账号)/).first()
  await user.waitFor({ state: 'visible', timeout: 60000 })
  await user.fill('DBA')
  await user.press('Tab'); await sleep(2600)
  await page.getByPlaceholder(/请输入.*密码/).first().fill(password())
  await page.getByPlaceholder(/请选择系统/).first().click({ force: true })
  let picked = false
  for (let i = 0; i < 30 && !picked; i++) {
    await sleep(700)
    picked = await page.locator('.app-item:visible').filter({ hasText: '病区护士站' }).first().click().then(() => true).catch(() => false)
    if (!picked) picked = await page.locator('.el-select-dropdown:visible li').filter({ hasText: '病区护士站' }).first().click().then(() => true).catch(() => false)
    if (!picked && i % 8 === 7) await page.getByPlaceholder(/请选择系统/).first().click({ force: true }).catch(() => {})
  }
  if (!picked) throw new Error('system 病区护士站 not picked')
  await page.getByRole('button', { name: /登\s*录/ }).first().click()
  await sleep(6000)
  const ward = await pickWard(page, wardHint)
  await page.locator('.portal-menu-button').first().waitFor({ state: 'visible', timeout: 90000 }).catch(() => {})
  await sleep(4000)
  return ward
}

/** dismiss blocking dialogs/messages after navigation */
async function clearOverlays (page) {
  await page.evaluate(() => document.querySelectorAll('.df-utils-message-wrapper, .el-message, .df-message, .v-modal').forEach(el => el.remove())).catch(() => {})
  for (let round = 0; round < 3; round++) {
    let closed = false
    const wraps = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible')
    for (let i = 0; i < await wraps.count(); i++) {
      const w = wraps.nth(i)
      if (!(await w.isVisible().catch(() => false))) continue
      const t = (await w.innerText().catch(() => '')) || ''
      if (/选择病区|选择科室/.test(t)) continue
      const ok = w.getByRole('button', { name: /^确\s*定$|^确\s*认$|^关\s*闭$|^取\s*消$/ }).last()
      if (await ok.isVisible().catch(() => false)) { await ok.click({ force: true }); closed = true; await sleep(700); break }
    }
    if (!closed) break
  }
}

// clip: optional {x,y,width,height} in page pixels (used to keep patient headers / shell identity out of evidence)
async function shot (page, dir, name, clip) {
  fs.mkdirSync(dir, { recursive: true })
  await page.screenshot({ path: path.join(dir, name + '.png'), fullPage: false, ...(clip ? { clip } : {}) }).catch(e => log('shot fail', name, e.message))
}

module.exports = { BASE, APP, HULIDJ, chromium, sleep, log, launch, watch, clickText, appFrame, normText, pickWard, login, clearOverlays, shot, password }

/* ---------- batch nursing-record page (hui-li-ji-lu-dan-pi-liang) helpers ---------- */

/** rect + scroll/clip info of the condition (病情) cell editor and its ancestors, measured inside `frame` */
async function editorInfo (frame) {
  return frame.evaluate(() => {
    const vis = el => !!el.getClientRects().length
    const norm = s => (s || '').replace(/\s+/g, '')
    const link = [...document.querySelectorAll('a, span')].find(e => vis(e) && norm(e.textContent) === '导入医嘱' && e.children.length === 0)
    if (!link) return { present: false }
    let root = link
    while (root.parentElement && root.parentElement.tagName !== 'TD') root = root.parentElement
    const rect = el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } }
    const chain = []
    for (let el = root; el && el.tagName !== 'BODY'; el = el.parentElement) {
      const cs = getComputedStyle(el)
      const r = el.getBoundingClientRect()
      chain.push({ tag: el.tagName, cls: String(el.className).slice(0, 60), rect: rect(el), overflowY: cs.overflowY, overflowX: cs.overflowX, position: cs.position, scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, display: cs.display, heightCss: cs.height })
    }
    const ta = root.querySelector('textarea')
    // a link is visible when its centre is inside every clipping ancestor's box
    const links = [...root.querySelectorAll('a')].map(a => {
      const r = a.getBoundingClientRect(); const cx = r.x + r.width / 2; const cy = r.y + r.height / 2
      let clippedBy = null
      for (let el = a.parentElement; el && el.tagName !== 'BODY'; el = el.parentElement) {
        const cs = getComputedStyle(el)
        if (cs.overflowY === 'hidden' || cs.overflowY === 'auto' || cs.overflowY === 'scroll' || cs.overflowX === 'hidden' || cs.overflowX === 'auto' || cs.overflowX === 'clip') {
          const b = el.getBoundingClientRect()
          if (cx < b.x || cx > b.right || cy < b.y || cy > b.bottom) { clippedBy = el.tagName + '.' + String(el.className).slice(0, 40); break }
        }
      }
      const topEl = document.elementFromPoint(cx, cy)
      return { text: norm(a.textContent), rect: rect(a), clippedBy, hit: !!(topEl && (a === topEl || a.contains(topEl))) }
    })
    return { present: true, rootTag: root.tagName, rootCls: String(root.className), chain, links, textarea: ta ? { rect: rect(ta), len: (ta.value || '').length, scrollTop: ta.scrollTop, scrollHeight: ta.scrollHeight, clientHeight: ta.clientHeight, focused: document.activeElement === ta } : null }
  })
}

module.exports.editorInfo = editorInfo
