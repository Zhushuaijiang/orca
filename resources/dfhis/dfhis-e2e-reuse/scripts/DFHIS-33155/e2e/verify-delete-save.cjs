// Reuses DFHIS-31939 editor binding and DFHIS-33155 genuine portal login.
// Test fixtures only; no response mocks, validation overrides, or global parameter changes.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const { login, gotoPatientList, BASE } = require('./lib199')
const output = path.join(__dirname, 'verified-result.json')
if (!process.env.TEST_VISIT_FIXTURE) throw Error('TEST_VISIT_FIXTURE must name an authorized synthetic visit fixture')
fs.mkdirSync(path.join(__dirname, 'shots'), { recursive: true })
const fixture = JSON.parse(fs.readFileSync(process.env.TEST_VISIT_FIXTURE, 'utf8'))
const visit = fixture.dtoZjJiuZhenXx
const orderKey = Object.keys(fixture).find(k => Array.isArray(fixture[k]) && fixture[k].some(x => x && x.yiZhuId))
const ids = fixture[orderKey].map(x => String(x.yiZhuId))
const report = { startedAt: new Date().toISOString(), environment: BASE, fixture: 'round-6 dedicated test visit', editorInput: 'existing bindBingLiFieldTextData method', stages: [], saves: [], readbacks: [], messages: [] }
const write = () => fs.writeFileSync(output, JSON.stringify(report, null, 2))
const stage = (name, details = {}) => { report.stages.push({ name, at: new Date().toISOString(), ...details }); write(); console.log(name, JSON.stringify(details)) }
const safeOrders = xs => (xs || []).map(x => ({ id: String(x.yiZhuId), name: x.yiZhuMc, state: x.dtoState, fees: (x.dtoMzYiZhuFyList || []).map(f => ({ id: f.yiZhuFyId, state: f.dtoState })) }))
;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1760, height: 940 } })
  const page = await context.newPage()
  page.setDefaultTimeout(12000)
  let headers, lastSavedPayload, lastSavedPath
  page.on('request', async req => {
    try { if (new URL(req.url()).pathname.includes('/winbff-linchuangmz/')) headers = await req.allHeaders() } catch (_) {}
  })
  page.on('response', async res => {
    try {
      if (!new URL(res.url()).pathname.endsWith('/saveMenZhenBlReturnData')) return
      const payload = res.request().postDataJSON()
      const body = await res.json()
      lastSavedPayload = payload; lastSavedPath = new URL(res.url()).pathname
      report.saves.push({ at: new Date().toISOString(), http: res.status(), code: body.returnCode, message: body.returnMessage, resultCode: body.returnData?.cuoWuLx, visitMatches: String(payload.dtoZjJiuZhenXx?.jiuZhenId) === String(visit.jiuZhenId), visitStatus: payload.dtoZjJiuZhenXx?.jiuZhenZt, orders: safeOrders(payload[orderKey]) }); write()
    } catch (e) { report.responseError = e.message; write() }
  })
  async function readOrders(label) {
    assert.ok(headers?.authorization, 'No authenticated application headers')
    const h = { ...headers }; delete h.host; delete h['content-length']
    const moduleName = JSON.parse(fs.readFileSync(path.join(__dirname, 'query-routes.json'), 'utf8')).orderModule
    const call = async route => {
      const res = await context.request.post(BASE + '/api/' + route, { headers: h, data: ids })
      const body = await res.json()
      if (body.returnCode !== 1) {
        report.readApiFailure = { route, http: res.status(), keys: Object.keys(body), message: body.returnMessage || body.message || body.error, responseShape: JSON.stringify(body).slice(0, 1500) }; write()
        throw Error('Read API response unexpected: ' + JSON.stringify(report.readApiFailure))
      }
      return body.returnData || []
    }
    const orders = await call('lc-menzhenjz/' + moduleName + '/getListYiZhu')
    const fees = await call('lc-menzhenjz/menZhenYzFy/getListYiZhuFyByYzIdList')
    const data = { label, orderCount: orders.length, feeCount: fees.length, visitMatches: orders.every(x => String(x.jiuZhenId) === String(visit.jiuZhenId)), orders: safeOrders(orders) }
    report.readbacks.push(data); write(); return data
  }
  async function chart() {
    await page.waitForFunction(() => [...document.querySelectorAll('.jian-cha-cz-layout')].some(e => e.getClientRects().length), null, { timeout: 45000 })
    await page.evaluate(() => {
      const el = [...document.querySelectorAll('.jian-cha-cz-layout')].find(e => e.getClientRects().length)
      let vm = el?.__vue__; for (let n = 0; vm && n < 12 && !vm.tableData; n++) vm = vm.$parent
      let main = vm; for (let n = 0; main && n < 12 && !main.$refs?.curJianChaCzRef; n++) main = main.$parent
      window.testChart = { orders: vm, main }
    })
    const identity = await page.evaluate(() => window.testChart.main.activePatient.dtoZjJiuZhenXx)
    assert.equal(String(identity.jiuZhenId), String(visit.jiuZhenId), 'Wrong test visit opened')
    assert.equal(String(identity.bingRenId), String(visit.bingRenId), 'Wrong patient opened')
    return identity
  }
  async function messages() {
    return page.locator('.df-message:visible,.el-message:visible,.df-message-box:visible').evaluateAll(xs => xs.map(x => x.innerText))
  }
  try {
    assert.ok(await login(page)); assert.ok(await gotoPatientList(page))
    stage('portal_ready')
    const stamp = visit.jiuZhenRq || visit.chuangJianSj
    const selected = await page.evaluate(stamp => {
      const rows = [...document.querySelectorAll('tr')].filter(x => x.getClientRects().length && x.textContent.includes(stamp))
      if (rows.length !== 1) return { count: rows.length }
      const row = rows[0]
      const receive = [...row.querySelectorAll('a,span,button')].find(x => x.textContent.trim() === '接诊')
      if (receive) receive.click(); else row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      return { count: 1, method: receive ? '接诊' : 'dblclick' }
    }, stamp)
    assert.equal(selected.count, 1, 'Expected unique test visit from round-6 timestamp')
    await chart()
    const receive = page.getByRole('button', { name: '接诊', exact: true }).last()
    if (await receive.isVisible().catch(() => false)) { await receive.click(); await chart() }
    await page.waitForFunction(() => !!window.testChart?.main?.$refs.curBingLiRef?.$refs.bingLiCom?.editor?.document, null, { timeout: 45000 })
    await page.waitForFunction(() => window.testChart.orders.tableData.some(x => /诊查费/.test(x.yiZhuMc || '')), null, { timeout: 30000 })
    stage('correct_visit_and_editor_ready', { route: new URL(page.url()).pathname.replace(/mz_\d+/, 'mz_test-visit') })
    const before = await readOrders('before_delete')
    assert.ok(before.visitMatches); assert.equal(before.orderCount, 1)
    stage('persisted_registration_fee_confirmed', { orderCount: before.orderCount, feeCount: before.feeCount })
    const prepared = await page.evaluate(async () => {
      const c = window.testChart.main.$refs.curBingLiRef.$refs.bingLiCom
      await c.getCodeMap()
      const fields = c.codeMap.filter(f => /主诉|诊疗意见|处理意见/.test(f.name || f.bingLiLbMc || ''))
      if (!fields.length) throw Error('Required template field mapping not found')
      await c.bindBingLiFieldTextData(fields.map(f => ({ code: f.code, name: f.name, bingLiNr: '自动化测试专用：验证删除诊查费后保留中保存，不用于临床。' })))
      const list = await window.testChart.main.$refs.curBingLiRef.getDataSource()
      return { bound: fields.map(f => f.name), nonempty: list.filter(x => /主诉|诊疗意见|处理意见/.test(x.bingLiLbMc || '')).map(x => ({ name: x.bingLiLbMc, filled: !!x.bingLiNr })), remainingRequired: c.getEmptyFields() }
    })
    assert.ok(prepared.nonempty.length && prepared.nonempty.every(x => x.filled), 'Editor fields did not bind')
    stage('test_record_fields_filled', prepared)
    const grid = page.locator('.jian-cha-cz-layout:visible').first()
    await grid.screenshot({ path: path.join(__dirname, 'shots/final-before-delete.png') })
    // Fixed operation columns are rendered in a separate table from the order-name cell.
    const visibleOrderIds = await page.evaluate(() => window.testChart.orders.tableData.filter(x => x.yiZhuId).map(x => String(x.yiZhuId)))
    assert.deepEqual(visibleOrderIds, ids, 'Expected only this test visit registration fee before deleting')
    const del = grid.getByText('删除', { exact: true })
    let clicked = false
    for (let i = 0; i < await del.count() && !clicked; i++) {
      if (await del.nth(i).isVisible()) { await del.nth(i).click(); clicked = true }
    }
    assert.ok(clicked, 'No visible delete control')
    const confirm = page.locator('.df-message-box:visible,.el-message-box:visible').filter({ hasText: '删除' })
    await confirm.getByRole('button', { name: '确定', exact: true }).click()
    await page.waitForFunction(() => !window.testChart.orders.tableData.some(x => /诊查费/.test(x.yiZhuMc || '')))
    stage('delete_confirmed')
    const responsePromise = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/saveMenZhenBlReturnData'), { timeout: 45000 })
    responsePromise.catch(() => {})
    await page.getByRole('button', { name: '保留中', exact: true }).last().click()
    const response = await responsePromise
    const body = await response.json()
    assert.equal(response.status(), 200); assert.equal(body.returnCode, 1, body.returnMessage)
    assert.equal(String(response.request().postDataJSON().dtoZjJiuZhenXx.jiuZhenId), String(visit.jiuZhenId))
    assert.notEqual(String(response.request().postDataJSON().dtoZjJiuZhenXx.jiuZhenZt), '3', 'Visit must remain unfinished')
    await page.waitForTimeout(1000)
    report.messages = await messages()
    assert.ok(!report.messages.some(x => /不存在.*不能删除/.test(x)))
    const after = await readOrders('after_save')
    assert.equal(after.orderCount, 0); assert.equal(after.feeCount, 0)
    await grid.screenshot({ path: path.join(__dirname, 'shots/final-after-save.png') })
    stage('delete_then_save_passed', { code: body.returnCode, orderCount: 0, feeCount: 0 })
    // Re-submit the same validated test-visit deletion once to exercise missing-order idempotency.
    assert.ok(lastSavedPayload && lastSavedPath)
    const h = { ...headers }; delete h.host; delete h['content-length']
    const replay = await context.request.post(BASE + lastSavedPath, { headers: h, data: lastSavedPayload })
    const replayBody = await replay.json()
    assert.equal(replay.status(), 200); assert.equal(replayBody.returnCode, 1, replayBody.returnMessage)
    const replayReadback = await readOrders('after_same_delete_replay')
    assert.equal(replayReadback.orderCount, 0); assert.equal(replayReadback.feeCount, 0)
    stage('same_delete_replay_passed', { code: replayBody.returnCode, orderCount: 0, feeCount: 0 })
    await page.getByRole('button', { name: '刷新', exact: true }).last().click()
    await page.waitForTimeout(3000)
    const refreshed = await chart()
    const remaining = await page.evaluate(ids => window.testChart.orders.tableData.filter(x => ids.includes(String(x.yiZhuId))).length, ids)
    assert.equal(remaining, 0)
    assert.notEqual(String(refreshed.jiuZhenZt), '3')
    stage('refreshed_state_verified', { remainingDeletedOrders: remaining, visitStatus: refreshed.jiuZhenZt })
    report.frontendAssets = await page.evaluate(() => performance.getEntriesByType('resource').map(x => x.name).filter(x => /\/apps\/04\/.*\.js/.test(x)).map(x => new URL(x).pathname))
    report.verdict = 'passed'; write()
  } catch (e) {
    report.verdict = 'failed'; report.error = e.message; report.messages = await messages().catch(() => []); write()
    await page.screenshot({ path: path.join(__dirname, 'shots/final-failure.png') }).catch(() => {})
    console.error('verification_failed', e.message, JSON.stringify(report.messages)); process.exitCode = 1
  } finally { await browser.close() }
})().catch(e => { console.error(e.message); process.exitCode = 1 })
