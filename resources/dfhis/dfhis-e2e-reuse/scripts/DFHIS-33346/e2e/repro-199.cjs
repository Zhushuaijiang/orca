// DFHIS-33346 runtime reproduction / verification on the real 199 portal.
// MODE=baseline : deployed package as-is (pre-fix evidence)
// MODE=fixed    : /apps/12 static resources served from DIST (local build of the fix)
// SAVE=1        : additionally perform one real 保存 for the test patient (writes one nursing record on 199)
// EXPLORE=1     : dump dialog structure and stop
const fs = require('fs')
const path = require('path')
const http = require('http')
const L = require('./lib33346.cjs')

const MODE = process.env.MODE || 'baseline'
const DIST = process.env.DIST || ''
const SAVE = process.env.SAVE === '1'
const EXPLORE = process.env.EXPLORE === '1'
// EVIDENCE=1: crop screenshots to the content panel (no patient header, no shell identity, no side notifications)
const EVIDENCE = process.env.EVIDENCE === '1'
const CLIP = EVIDENCE ? { x: 272, y: 124, width: 1270, height: 774 } : undefined
const RANGE_START = process.env.RANGE_START || '2026-08-01 00:00:00'
const RANGE_END = process.env.RANGE_END || '2026-12-01 23:59:59'
const OUT = path.join(__dirname, 'out', process.env.RUN || MODE)
fs.mkdirSync(OUT, { recursive: true })
const result = { mode: MODE, run: process.env.RUN || MODE, startedAt: new Date().toISOString(), steps: [], verdict: 'RUNNING', package: {} }
const rec = (id, pass, detail) => { result.steps.push({ id, pass, detail }); L.log(pass === null ? 'INFO' : (pass ? 'PASS' : 'FAIL'), id, JSON.stringify(detail).slice(0, 1200)) }

// ---------- optional: serve local dist for the nurse-station sub-app ----------
function serveDist (dir, port) {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.gif': 'image/gif' }
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const u = decodeURIComponent(new URL(req.url, 'http://x').pathname)
      const file = path.join(dir, u)
      if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return }
      res.writeHead(200, { 'Content-Type': types[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Access-Control-Allow-Origin': '*' })
      fs.createReadStream(file).pipe(res)
    })
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

;(async () => {
  const { browser, context: initialContext } = await L.launch({ width: 1600, height: 900 })
  await initialContext.close().catch(() => {})
  let page, context, sink, server = null, port = 0
  const localHits = { n: 0 }
  // One login session. 199 intermittently rejects the post-login scope check (「使用范围不能为空」,
  // backend daiBanSxCx), which leaves the patient list empty; such a session is discarded and retried.
  const openSession = async () => {
    if (context) await context.close().catch(() => {})
    context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
    page = await context.newPage()
    sink = { pageErrors: [], consoleErrors: [], routed: [] }
    L.watch(page, sink)
    if (MODE === 'fixed') {
      // Only the sub-app's own static files come from the local build. Extension-less paths are the
      // shell's route/container pages (login, menus) and stay with the real portal.
      await context.route(url => url.href.startsWith('http://192.168.199.101:8015/apps/12/'), async route => {
        const u = new URL(route.request().url())
        const pathname = u.pathname.replace(/\/{2,}/g, '/') // nginx merges repeated slashes (/apps/12//config.json)
        const isEntry = pathname === '/apps/12/' || pathname === '/apps/12/index.html'
        const isStatic = /\.[a-z0-9]+$/i.test(pathname) && !/\.html?$/i.test(pathname)
        if (!isEntry && !isStatic) return route.continue()
        const local = `http://127.0.0.1:${port}/` + (pathname.replace(/^\/apps\/12\//, '') || 'index.html') + u.search
        const response = await route.fetch({ url: local })
        if (response.status() === 200) localHits.n++
        else if (sink.routed.length < 400) sink.routed.push('LOCAL ' + response.status() + ' ' + pathname)
        await route.fulfill({ response })
      })
    }
    if (MODE === 'fixed' && !server) {
      if (!DIST || !fs.existsSync(path.join(DIST, 'index.html'))) throw new Error('DIST must point to a built dist folder')
      server = await serveDist(DIST, 0)
      port = server.address().port
    }
  }
  if (MODE === 'fixed') await openSession()
  const form = () => L.appFrame(page, /hu-li-wen-shu-hui-zong/, 15000)
  const openPatient = async () => {
    const ward = await L.login(page, '测试')
    result.ward = ward
    result.scopeHits = page.__scopeHits || []
    let cards = []
    for (let i = 0; i < 30 && !cards.length; i++) {
      cards = await page.evaluate(() => [...document.querySelectorAll('.card-item')].filter(e => e.getClientRects().length).map(p => { const r = p.getBoundingClientRect(); return { x: r.x, y: r.y, text: (p.textContent || '').replace(/\s+/g, '') } }))
      if (!cards.length) await L.sleep(1000)
    }
    return { ward, cards }
  }
  let frame
  try {
    let session = null
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (!page || attempt > 1) await openSession()
      session = await openPatient()
      if (session.ward && session.ward.picked && session.cards.length) break
      L.log('session unusable (attempt ' + attempt + ')', JSON.stringify(session.ward), 'cards', session.cards.length, 'scopeHits', (session.scopeHits || result.scopeHits || []).length)
      await L.shot(page, OUT, 'x_session_retry_' + attempt)
      session = null
    }
    if (!session) throw new Error('no usable login session after 3 attempts: ' + JSON.stringify(result.ward) + ' scopeHits=' + JSON.stringify(result.scopeHits).slice(0, 600))
    const cards = session.cards
    // evidence hygiene: suppress shell notifications about other patients
    await page.addStyleTag({ content: '.el-notification,[class*="el-notification"],.df-notification,[class*="df-notification"]{display:none!important}' }).catch(() => {})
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
    const cfg = await page.request.get('http://192.168.199.101:8015/apps/12/config.json').then(r => r.json()).catch(() => ({}))
    result.package = { branch: cfg.branch, commit: cfg.commit, date: cfg.date, localHits: MODE === 'fixed' ? null : 'n/a' }
    L.log('package', JSON.stringify(result.package))
    rec('page.batch-loaded', !!(await frame.locator('tr.df-fast-tr, .df-fast-table').count()), result.package)

    // component handles (read-only access to state; declared where used as trigger)
    const bindVm = `(() => {
      const root = document.querySelector('#app').__vue__
      const seen = new Set(); const q = [root]
      while (q.length) { const vm = q.shift(); if (!vm || seen.has(vm)) continue; seen.add(vm)
        if (vm.$options && vm.$options.name === 'LoadTable') window.__lt = vm
        if (vm.$options && vm.$options.name === 'DaoRuYz') window.__dr = vm
        vm.$children.forEach(c => q.push(c)) }
      return !!(window.__lt && window.__dr) })()`
    if (!(await frame.evaluate(bindVm))) throw new Error('LoadTable/DaoRuYz vm not found')
    // the row appended by 新增 is the last body row (earlier saved records of this patient may be listed above it)
    const LAST = `(() => { const trs = [...document.querySelectorAll('tr.df-fast-tr')].filter(e => e.getClientRects().length); return trs.length - 1 })()`
    const rowState = () => frame.evaluate(() => { const lt = window.__lt; const r = lt.tableData[lt.tableData.length - 1] || {}; return { dtoState: r.dtoState, asd: typeof r.asd === 'string' ? r.asd.length : r.asd, bingQingJlNr: typeof r.bingQingJlNr === 'string' ? r.bingQingJlNr.length : r.bingQingJlNr, rows: lt.tableData.length } })
    const cellText = () => frame.evaluate(() => { const trs = [...document.querySelectorAll('tr.df-fast-tr')].filter(e => e.getClientRects().length); if (!trs.length) return null; const tds = [...trs[trs.length - 1].children].filter(e => e.getClientRects().length); const i = tds.findIndex((td, k) => Math.round(td.getBoundingClientRect().width) === 180 && tds[k + 1] && Math.round(tds[k + 1].getBoundingClientRect().width) === 40); return { rowIndex: trs.length - 1, index: i, text: (tds[i].textContent || '').trim() } })
    const lastRowCell = () => frame.locator('tr.df-fast-tr').last().locator('td')

    // ---------- step 1: 新增 -> open the empty 病情 cell -> direct 导入医嘱 ----------
    await L.clickText(frame, '新增')
    await L.sleep(2500)
    const cell = await cellText()
    rec('add.row-empty', cell && cell.text === '' && (await rowState()).asd === undefined, { cell, row: await rowState() })
    await lastRowCell().nth(cell.index).click({ timeout: 8000 })
    await L.sleep(1200)
    frame = await form()
    let info = await L.editorInfo(frame)
    rec('editor.opened-empty', !!(info.present && info.textarea && info.textarea.len === 0), info.present ? { root: info.chain[0], td: info.chain[1], textarea: info.textarea } : info)
    await L.shot(page, OUT, 's1_empty_editor', CLIP)
    const openImport = async () => {
      await L.clickText(frame, '导入医嘱')
      await L.sleep(2500)
      frame = await form()
      await frame.evaluate(bindVm)
      // test-data preparation (declared): widen the dialog's date range through the component, then real UI clicks
      await frame.evaluate(([s, e]) => { const d = window.__dr; d.dataInfo.jiuZhenRq = [s, e]; return d.queryData() }, [RANGE_START, RANGE_END])
      await L.sleep(5000)
    }
    const pickFirstOrder = async () => {
      const dlgInfo = await frame.evaluate(() => {
        const vis = e => e.getClientRects().length
        const dlg = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')].filter(e => vis(e) && /医嘱数据/.test(e.textContent)).pop()
        if (!dlg) return { dialog: false }
        const rows = [...dlg.querySelectorAll('.df-table__row, .el-table__row')].filter(vis)
        const boxes = [...dlg.querySelectorAll('.df-checkbox__inner, .el-checkbox__inner, .df-checkbox__input, .el-checkbox__input')].filter(vis)
        return { dialog: true, title: (dlg.querySelector('.df-dialog__title, .el-dialog__title') || {}).textContent, rows: rows.length, checkboxes: boxes.length, firstRowText: rows[0] ? rows[0].textContent.replace(/\s+/g, ' ').slice(0, 80) : '', buttons: [...dlg.querySelectorAll('button')].filter(vis).map(b => b.textContent.replace(/\s+/g, '')) }
      })
      return dlgInfo
    }
    // real dialog flow: tick first order -> 生成文本 (fills the dialog text) -> 导入
    const dialogBox = () => frame.locator('.df-dialog__wrapper:visible .df-table__row:visible .df-checkbox__inner, .df-dialog__wrapper:visible .el-table__row:visible .el-checkbox__inner').first()
    const dialogTextLength = () => frame.evaluate(() => { const vis = e => e.getClientRects().length; const dlg = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')].filter(e => vis(e) && /医嘱数据/.test(e.textContent)).pop(); if (!dlg) return null; const ta = [...dlg.querySelectorAll('textarea')].filter(vis)[0]; return ta ? ta.value.length : -1 })
    const importViaDialog = async (tag) => {
      await dialogBox().click({ timeout: 8000 })
      await L.sleep(600)
      await L.clickText(frame, '生成文本', { scope: '.df-dialog__wrapper, .el-dialog__wrapper' })
      await L.sleep(1800)
      const generated = await dialogTextLength()
      await L.shot(page, OUT, tag + '_dialog_generated', CLIP)
      ;(result.pageErrorsBeforeImport = result.pageErrorsBeforeImport || []).push(...sink.pageErrors.slice(0, 5))
      sink.pageErrors.length = 0; sink.consoleErrors.length = 0
      await L.clickText(frame, '导入', { scope: '.df-dialog__wrapper, .el-dialog__wrapper' })
      await L.sleep(2500)
      frame = await form()
      return { dialogTextLength: generated, errors: sink.pageErrors.concat(sink.consoleErrors).filter(s => /slice|TypeError|upData|exportSave/.test(s)).slice(0, 3) }
    }
    const editorText = () => frame.evaluate(() => { const ta = [...document.querySelectorAll('td.df-fast-td.edit textarea')].filter(t => t.getClientRects().length)[0]; return ta ? ta.value : null })
    const dialogOpen = () => frame.evaluate(() => { const vis = e => e.getClientRects().length; return [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')].some(e => vis(e) && /医嘱数据/.test(e.textContent)) })
    await openImport()
    const d1 = await pickFirstOrder()
    if (EXPLORE) { rec('explore.dialog', null, d1); throw new Error('EXPLORE stop') }
    const r1 = await importViaDialog('s2')
    const taAfterImport = await editorText()
    rec('s1.direct-import-into-empty-cell', typeof taAfterImport === 'string' && taAfterImport.length > 0 && r1.dialogTextLength > 0, { editorTextLength: taAfterImport == null ? null : taAfterImport.length, dialogTextLength: r1.dialogTextLength, dialogStillOpen: await dialogOpen(), row: await rowState(), errors: r1.errors })
    await L.shot(page, OUT, 's3_after_direct_import', CLIP)

    if (!result.steps.find(s => s.id === 's1.direct-import-into-empty-cell').pass) {
      // ---------- step 1b: the reported workaround (type something first, then import) ----------
      if (await dialogOpen()) await frame.evaluate(() => { window.__dr.visible = false })
      await L.sleep(500)
      frame = await form()
      if (!(await L.editorInfo(frame)).present) { await lastRowCell().nth(cell.index).click({ timeout: 8000 }); await L.sleep(1000) }
      await frame.locator('td.df-fast-td.edit textarea').first().click({ timeout: 8000 })
      await page.keyboard.type('ww')
      await L.sleep(600)
      await openImport()
      const r2 = await importViaDialog('s2b')
      const taAfterWorkaround = await editorText()
      rec('s1b.import-after-typing', typeof taAfterWorkaround === 'string' && taAfterWorkaround.length > 2, { editorTextLength: taAfterWorkaround == null ? null : taAfterWorkaround.length, dialogTextLength: r2.dialogTextLength, row: await rowState(), errors: r2.errors })
      await L.shot(page, OUT, 's3b_after_import_with_text', CLIP)
    }

    // ---------- step 2: long content keeps the import entries visible ----------
    await frame.locator('td.df-fast-td.edit textarea').first().click({ timeout: 8000 })
    await page.keyboard.press('End')
    // Enter in this textarea jumps to the next cell, so long content is typed as one wrapped line
    await page.keyboard.type('E2E-DFHIS-33346 病情内容较长时的入口可见性验证。'.repeat(9))
    await L.sleep(800)
    frame = await form()
    info = await L.editorInfo(frame)
    const td = info.chain[1]
    const linksVisible = info.links.filter(l => l.clippedBy === null && l.hit)
    await L.shot(page, OUT, 's4_long_content', CLIP)
    rec('s4.entries-visible-with-long-content', linksVisible.length === info.links.length && td.scrollTop === 0, { tdScrollTop: td.scrollTop, tdScrollHeight: td.scrollHeight, tdClientHeight: td.clientHeight, links: info.links.map(l => ({ t: l.text, clippedBy: l.clippedBy, hit: l.hit })), textarea: info.textarea })
    // every entry must still be reachable with a raw mouse click at its on-screen centre (no auto-scroll)
    const linkCentre = () => frame.evaluate(() => {
      const vis = e => e.getClientRects().length
      const a = [...document.querySelectorAll('td.df-fast-td.edit a.df-link')].find(e => vis(e) && e.textContent.replace(/\s+/g, '') === '导入医嘱')
      if (!a) return null
      const r = a.getBoundingClientRect(); const fe = window.frameElement; const o = fe ? fe.getBoundingClientRect() : { x: 0, y: 0 }
      return { x: o.x + r.x + r.width / 2, y: o.y + r.y + r.height / 2 }
    })
    const lc = await linkCentre()
    if (lc) await page.mouse.click(lc.x, lc.y)
    await L.sleep(2500)
    rec('s4.entry-clickable-without-scrolling', !!(lc && (await pickFirstOrder()).dialog), { linkCentre: lc, dialogOpened: await dialogOpen() })
    await L.shot(page, OUT, 's4b_entry_click', CLIP)
    await page.keyboard.press('Escape')
    await frame.evaluate(() => { const d = window.__dr; if (d) d.close() }).catch(() => {})
    await L.sleep(1200)

    // ---------- step 3: after save the column shows the content without 查询 ----------
    if (SAVE) {
      const saves = []
      const onSave = async resp => {
        if (!/saveHuLiJlNew/.test(resp.url()) || resp.request().method() !== 'POST') return
        try {
          const req = JSON.parse(resp.request().postData() || '[]')
          const body = await resp.text()
          saves.push({ status: resp.status(), records: Array.isArray(req) ? req.length : null, bingQingLengths: (Array.isArray(req) ? req : []).map(r => (typeof r.bingQingJlNr === 'string' ? r.bingQingJlNr.length : r.bingQingJlNr)), response: body.slice(0, 160) })
        } catch (e) { saves.push({ err: e.message }) }
      }
      page.on('response', onSave)
      sink.pageErrors.length = 0
      // success/failure toasts are transient: record them with a MutationObserver from the moment 保存 is clicked
      await frame.evaluate(() => {
        window.__toasts = []
        const seen = new Set()
        const push = t => { if (t && !seen.has(t)) { seen.add(t); window.__toasts.push(t) } }
        const scan = n => {
          if (n.nodeType === 1 && /message|toast|notification/i.test(String(n.className) + ' ' + String(n.className.baseVal || ''))) push((n.textContent || '').trim())
          ;[...(n.querySelectorAll ? n.querySelectorAll('[class*=message],[class*=toast]') : [])].forEach(e => push((e.textContent || '').trim()))
        }
        new window.MutationObserver(ms => ms.forEach(m => { if (m.addedNodes) [...m.addedNodes].forEach(scan) })).observe(document.body, { childList: true, subtree: true })
        ;[...document.querySelectorAll('.df-message, .el-message, .df-utils-message, [class*=message]')].forEach(e => push((e.textContent || '').trim()))
      })
      await L.clickText(frame, '保存')
      await L.sleep(6000)
      page.off('response', onSave)
      result.saveRequests = saves
      result.saveToast = await frame.evaluate(() => (window.__toasts || []).filter(t => /成功|失败|错误|异常/.test(t)).slice(0, 6))
    } else {
      // declared simulation: handleSaveData() is exactly what save() runs after a successful save (single-patient mode keeps local rows)
      // save() first closes the cell editor, then (single patient mode) keeps the local rows as they are
      await frame.evaluate(() => { const lt = window.__lt; lt.$refs.table.closeEdit(); return lt.handleSaveData() })
      await L.sleep(1200)
    }
    frame = await form()
    const shown = await cellText()
    const editorStillOpen = await frame.evaluate(() => !!document.querySelector('td.df-fast-td.edit'))
    const saveOk = SAVE ? (result.saveRequests.some(r => r.status === 200 && r.records === 1 && !r.err && /"returnCode":1/.test(r.response)) && (result.saveToast || []).some(t => /成功/.test(t))) : true
    rec(SAVE ? 's3.column-shows-content-after-save' : 's3.column-shows-content-after-save(simulated-handleSaveData)', !!(shown && shown.text.length > 0) && !editorStillOpen && saveOk, { cellTextLength: shown ? shown.text.length : null, editorStillOpen, saveMode: SAVE ? 'real' : 'simulated', saveRequests: SAVE ? result.saveRequests : undefined, saveToast: SAVE ? result.saveToast : undefined })
    await L.shot(page, OUT, 's6_final', CLIP)
    if (SAVE) {
      // persistence: re-query through the real toolbar and read the stored record id for a DB read-back
      await L.clickText(frame, '全部')
      await L.sleep(1500)
      await L.clickText(frame, '查询')
      await L.sleep(6000)
      frame = await form()
      await frame.evaluate(bindVm)
      // the cell content = imported order text + typed E2E marker, so the saved row is located by inclusion and must be the latest one
      const after = await frame.evaluate(() => {
        const lt = window.__lt
        const rows = (lt.tableData || []).map(x => ({ id: x.huLiJlId, len: typeof x.bingQingJlNr === 'string' ? x.bingQingJlNr.length : -1, has: typeof x.bingQingJlNr === 'string' && x.bingQingJlNr.includes('E2E-DFHIS-33346'), time: x.ceLiangSj }))
        const hits = rows.filter(x => x.has).sort((a, b) => String(b.time).localeCompare(String(a.time)))
        return { rows: rows.length, total: lt.total, matches: hits.length, hulijlId: hits[0] ? hits[0].id : null, bingQingLength: hits[0] ? hits[0].len : 0, time: hits[0] ? hits[0].time : null }
      })
      result.persisted = after
      rec('s3.requery-shows-same-record', !!(after.hulijlId && after.bingQingLength === shown.text.length && result.saveRequests.some(r => (r.bingQingLengths || [])[0] === after.bingQingLength)), after)
      await L.shot(page, OUT, 's7_after_requery', CLIP)
    }
    // ---------- step 4: sibling entry on an empty cell -> 特殊字符 (not saved) ----------
    {
      await L.clickText(frame, '新增')
      await L.sleep(3000)
      frame = await form()
      const last = await frame.evaluate(() => {
        const trs = [...document.querySelectorAll('tr.df-fast-tr')].filter(e => e.getClientRects().length)
        const tds = [...trs[trs.length - 1].children].filter(e => e.getClientRects().length)
        const i = tds.findIndex((td, k) => Math.round(td.getBoundingClientRect().width) === 180 && tds[k + 1] && Math.round(tds[k + 1].getBoundingClientRect().width) === 40)
        return { row: trs.length - 1, index: i }
      })
      await frame.locator('tr.df-fast-tr').nth(last.row).locator('td').nth(last.index).click({ timeout: 8000 })
      await L.sleep(1200)
      frame = await form()
      const centreOf = (sel, text) => frame.evaluate(({ sel, text }) => {
        const vis = e => e.getClientRects().length
        const el = [...document.querySelectorAll(sel)].find(e => vis(e) && (!text || e.textContent.replace(/\s+/g, '') === text))
        if (!el) return null
        const r = el.getBoundingClientRect(); const fe = window.frameElement; const o = fe ? fe.getBoundingClientRect() : { x: 0, y: 0 }
        return { x: o.x + r.x + r.width / 2, y: o.y + r.y + r.height / 2 }
      }, { sel, text })
      const sc = await centreOf('td.df-fast-td.edit a.df-link', '特殊字符')
      if (sc) await page.mouse.click(sc.x, sc.y)
      await L.sleep(1200)
      const charItem = await centreOf('.char-wrapper-pop .char-item')
      await L.shot(page, OUT, 's8_special_char_popover', CLIP)
      sink.pageErrors.length = 0; sink.consoleErrors.length = 0
      if (charItem) await page.mouse.click(charItem.x, charItem.y)
      await L.sleep(1200)
      frame = await form()
      const taAfterChar = await editorText()
      rec('s5.special-character-into-empty-cell', typeof taAfterChar === 'string' && taAfterChar.length === 1, { linkFound: !!sc, charItemFound: !!charItem, editorTextLength: taAfterChar == null ? null : taAfterChar.length, errors: sink.pageErrors.concat(sink.consoleErrors).filter(x => /slice|TypeError|choseSpecialCharacters/.test(x)).slice(0, 2) })
      await L.shot(page, OUT, 's9_after_special_char', CLIP)
    }
    result.verdict = result.steps.every(s => s.pass !== false) ? 'PASS' : 'FAIL'
  } catch (e) {
    result.verdict = 'ERROR'
    result.error = e.message
    result.scopeHits = page.__scopeHits || []
    L.log('RUN FAILED', e.message)
    await L.shot(page, OUT, 'x_failed', CLIP)
  } finally {
    if (server) { result.package.localHits = localHits.n; server.close() }
    if (sink.routed) result.routed = sink.routed.slice(0, 60)
    result.pageErrors = sink.pageErrors.slice(0, 20)
    result.consoleErrors = sink.consoleErrors.filter(s => !/专用浏览器|sockjs|WebSocket|DevTools|Download the Vue Devtools/.test(s)).slice(0, 30)
    result.finishedAt = new Date().toISOString()
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 1))
    L.log('VERDICT', result.verdict, 'passed', result.steps.filter(s => s.pass).length, '/', result.steps.length, 'localHits', localHits.n)
    await browser.close()
    process.exit(result.verdict === 'PASS' ? 0 : 1)
  }
})()
