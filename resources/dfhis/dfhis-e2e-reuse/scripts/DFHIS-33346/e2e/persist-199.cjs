// DFHIS-33346 read-only persistence check on the real 199 portal (deployed package):
// re-query through the real toolbar (全部 -> 查询) and locate the record saved by repro-199.cjs SAVE=1.
// No save, no import, no edit: only queries. Patient identity is never logged.
const fs = require('fs')
const path = require('path')
const L = require('./lib33346.cjs')

const OUT = path.join(__dirname, 'out', 'persist')
fs.mkdirSync(OUT, { recursive: true })
const MARKER = 'E2E-DFHIS-33346'
const result = { startedAt: new Date().toISOString(), verdict: 'RUNNING' }

;(async () => {
  const { browser, context } = await L.launch({ width: 1600, height: 900 })
  const page = await context.newPage()
  const sink = { pageErrors: [], consoleErrors: [] }
  L.watch(page, sink)
  const form = () => L.appFrame(page, /hu-li-wen-shu-hui-zong/, 15000)
  try {
    await L.login(page, '测试')
    await page.addStyleTag({ content: '.el-notification,[class*="el-notification"],.df-notification,[class*="df-notification"]{display:none!important}' }).catch(() => {})
    const cards = await page.evaluate(() => [...document.querySelectorAll('.card-item')].filter(e => e.getClientRects().length).map(p => { const r = p.getBoundingClientRect(); return { x: r.x, y: r.y, text: (p.textContent || '').replace(/\s+/g, '') } }))
    const c = cards.find(x => /测试/.test(x.text)) || cards[0]
    result.fixture = { bed: (c.text.match(/^[^床]{0,8}床/) || [''])[0] }
    await page.mouse.dblclick(c.x + 60, c.y + 50)
    await L.sleep(8000)
    await L.clearOverlays(page)
    await L.clickText(page, '护理表单')
    await L.sleep(5000)
    let frame = await form()
    await L.clickText(frame, '一般护理记录单')
    await L.sleep(6000)
    frame = await form()
    await L.clickText(frame, '全部')
    await L.sleep(1500)
    await L.clickText(frame, '查询')
    await L.sleep(6000)
    frame = await form()
    const rows = await frame.evaluate((marker) => {
      const root = document.querySelector('#app').__vue__
      let lt = null
      const seen = new Set(); const q = [root]
      while (q.length && !lt) { const vm = q.shift(); if (!vm || seen.has(vm)) continue; seen.add(vm); if (vm.$options && vm.$options.name === 'LoadTable') lt = vm; (vm.$children || []).forEach(x => q.push(x)) }
      if (!lt) return null
      return (lt.tableData || []).map(x => ({ id: x.huLiJlId, len: typeof x.bingQingJlNr === 'string' ? x.bingQingJlNr.length : (x.bingQingJlNr === null ? 'null' : -1), has: typeof x.bingQingJlNr === 'string' && x.bingQingJlNr.includes(marker), time: x.ceLiangSj }))
    }, MARKER)
    // the same rows as rendered in the grid (text of the 病情 column)
    const grid = await frame.evaluate(() => {
      const trs = [...document.querySelectorAll('tr.df-fast-tr')].filter(e => e.getClientRects().length)
      return trs.map(tr => { const tds = [...tr.children].filter(e => e.getClientRects().length); const i = tds.findIndex((td, k) => Math.round(td.getBoundingClientRect().width) === 180 && tds[k + 1] && Math.round(tds[k + 1].getBoundingClientRect().width) === 40); return { hasMarker: i >= 0 && (tds[i].textContent || '').includes('E2E-DFHIS-33346'), len: i >= 0 ? (tds[i].textContent || '').trim().length : null } })
    })
    result.rows = rows
    result.grid = grid
    const hits = (rows || []).filter(r => r.has)
    result.hit = hits[0] || null
    result.verdict = hits.length === 1 && grid.some(g => g.hasMarker) ? 'PASS' : 'FAIL'
    await L.shot(page, OUT, 'persist_after_requery', { x: 272, y: 124, width: 1270, height: 774 })
  } catch (e) {
    result.verdict = 'ERROR'
    result.error = e.message
    await L.shot(page, OUT, 'x_failed').catch(() => {})
  } finally {
    result.finishedAt = new Date().toISOString()
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 1))
    L.log('VERDICT', result.verdict, JSON.stringify({ rows: (result.rows || []).map(r => ({ id: r.id, len: r.len, has: r.has })), grid: result.grid }).slice(0, 600))
    await browser.close()
    process.exit(result.verdict === 'PASS' ? 0 : 1)
  }
})()
