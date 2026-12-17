const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')
const BASE = 'http://192.168.1.151:8015'
const OUT = process.env.TEST_ARTIFACT_ROOT + '/' + process.env.TEST_WORK_ITEM_ID + '/evidence/screenshots'
const h = ms => new Promise(r => setTimeout(r, ms))
const cred = { DFHIS_USERNAME: process.env.DFHIS_USERNAME, DFHIS_PASSWORD: process.env.DFHIS_PASSWORD }
async function shot (p, n) { await p.screenshot({ path: path.join(OUT, n + '.png'), fullPage: true }) }
async function visibleWorkFrame (p) {
  for (const f of p.frames()) {
    if (!f.url().includes('/apps/10')) continue
    const el = await f.frameElement().catch(() => null)
    if (!el) continue
    const box = await el.boundingBox().catch(() => null)
    if (box && box.width > 500 && box.height > 300) return f
  }
  return p.mainFrame()
}
async function clickText (f, text) {
  return f.evaluate(text => {
    const els = [...document.querySelectorAll('body *')].filter(e => e.getClientRects().length && e.children.length === 0 && (e.innerText || '').trim() === text)
    if (!els.length) return false
    els[els.length - 1].click(); return true
  }, text)
}
;(async () => {
  const b = await chromium.launch({ headless: true, executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const c = await b.newContext({ viewport: { width: 1680, height: 950 } })
  const p = await c.newPage()
  await p.addInitScript(() => { if (!window.chrome) window.chrome = {}; window.chrome.isDfHisLauncherStart = false })
  p.on('pageerror', e => console.log('[pageerror]', e.message))
  await p.goto(BASE + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 }); await h(3500)
  await p.fill('input[placeholder="请输入账户/账号"]', cred.DFHIS_USERNAME)
  await p.press('input[placeholder="请输入账户/账号"]', 'Tab'); await h(2200)
  await p.click('input[type="password"]'); await h(1000)
  await p.click('input[placeholder="请选择系统"]'); await h(2200)
  await p.evaluate(() => { const li = [...document.querySelectorAll('.applicationPop ul li.app-item')].find(li => li.innerText.includes('病区医生站')); if (li) li.click() })
  await h(1500); await p.fill('input[type="password"]', cred.DFHIS_PASSWORD)
  await p.click('button:has-text("登")'); await h(10000)
  for (let i = 0; i < 6; i++) {
    await p.evaluate(() => { const d = [...document.querySelectorAll('.el-dialog,.df-dialog,[class*="dialog"]')].find(d => d.offsetParent && d.innerText && d.innerText.includes('选择科室')); if (!d) return; const row = [...d.querySelectorAll('*')].find(e => e.offsetParent && e.children.length === 0 && (e.innerText || '').trim() === '测试住院科室'); if (row) row.click() })
    await h(700)
    await p.evaluate(() => { const d = [...document.querySelectorAll('.el-dialog,.df-dialog,[class*="dialog"]')].find(d => d.offsetParent && d.innerText && d.innerText.includes('选择科室')); if (!d) return; const btn = [...d.querySelectorAll('button')].find(b => b.offsetParent && b.innerText.trim() === '确定'); if (btn) btn.click() })
    await h(4000)
    if (await p.locator('.is-card').count()) break
  }
  const cards = await p.locator('.is-card').allInnerTexts(); console.log('[cards]', JSON.stringify(cards))
  const card = p.locator('.is-card').filter({ hasText: '李花花' }).filter({ hasText: '职工保险' }).first()
  if (!await card.count()) throw new Error('职工保险测试患者李花花不在当前列表')
  const bb = await card.boundingBox(); await p.mouse.dblclick(bb.x + 40, bb.y + 45); await h(15000)
  const f = await visibleWorkFrame(p)
  console.log('[frame]', f.url())
  console.log('[pageText]', (await f.evaluate(() => document.body.innerText)).slice(0, 3000))
  let authHeaders = {}
  p.on('request', req => { if (req.url().includes('getListAndFyByBingRenZyId')) authHeaders = req.headers() })
  console.log('[openYuanWai]', await clickText(f, '院外处方')); await h(6000)
  await f.getByRole('button', { name: '刷新' }).click(); await h(4000)
  const cleanup = await f.evaluate(async (authHeaders) => {
    const headers = { ...authHeaders, nullMapping: '0' }
    delete headers['content-type']
    headers['Content-Type'] = 'application/json;charset=UTF-8'
    const listRes = await fetch('/api/winbff-linchuangzy/bingRenYz/getListAndFyByBingRenZyId', { method: 'POST', headers, body: JSON.stringify({ bingRenZyId: '153960', fetchYiZhuFeiYong: true, fetchYiZhuFjxx: true }) })
    const listData = await listRes.json()
    const rows = (listData.returnData || []).filter(r => r.yiShengZt === 'DFHIS32329-E2E-20261027')
    const res = await fetch('/api/winbff-linchuangzy/bingRenYz/cheXiaoYzListNew', { method: 'POST', headers, body: JSON.stringify({ yiZhuList: rows, cheXiaoLx: '', cheXiaoSqr: 'DBA', cheXiaoSqRxm: 'CS系统管理员', cheXiaoYy: '', cheXiaoKsId: rows[0]?.kaiZhuKsId, bingRenLjByXxList: [] }) })
    return { status: res.status, body: await res.text(), ids: rows.map(r => r.yiZhuId) }
  }, authHeaders)
  console.log('[cleanupApi]', JSON.stringify(cleanup)); await h(5000)
  await shot(p, 'cleanup-after-delete')
  console.log('[cleanupText]', (await f.evaluate(() => document.body.innerText)).includes('DFHIS32329-E2E-20261027') ? 'TAG_STILL_PRESENT' : 'TAG_REMOVED')
  await b.close()
})().catch(e => { console.error('FATAL', e.stack || e); process.exit(1) })
