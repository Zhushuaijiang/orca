const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require(process.env.PW || '/Users/jianzhu/workspace/yunxiao/DFHIS-32821/e2e-run/node/node_modules/playwright-core')

const OUT_DIR = path.join(__dirname, 'artifacts')
fs.mkdirSync(OUT_DIR, { recursive: true })
const PORTAL = process.env.PORTAL || 'http://192.168.1.151:8015/'
const PROFILE = process.env.E2E_PROFILE || path.join(os.tmpdir(), 'dfhis-32406-main-profile')
const USER = process.env.DFHIS_E2E_USER || 'DBA'
const PASSWORD = process.env.DFHIS_E2E_PASSWORD
const sleep = ms => new Promise(r => setTimeout(r, ms))
let activeContext = null

function pickHeaders(headers) {
  const ignored = new Set(['host', 'content-length', 'connection', 'accept-encoding'])
  const out = {}
  for (const [k, v] of Object.entries(headers || {})) if (!ignored.has(k.toLowerCase())) out[k] = v
  return out
}
function quantities(details, field) {
  return details.map(d => ({ yiZhuId: d.yiZhuId, yiZhuFyId: d.yiZhuFyId, q: Number(d.shuLiang), value: Number(d[field] || 0), chuFangTs: d.chuFangTs }))
}
async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT_DIR, name), fullPage: true })
  console.log('[shot]', name)
}

;(async () => {
  const context = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chrome', headless: true, viewport: { width: 1600, height: 1000 }, ignoreHTTPSErrors: true,
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  activeContext = context
  const page = context.pages()[0] || await context.newPage()
  const apiRequests = []
  page.on('request', req => {
    if (/winbff-linchuangmz|winbff-yaokufang|lc-menzhenjz/.test(req.url())) apiRequests.push({ url: req.url(), headers: req.headers() })
  })
  page.on('dialog', d => d.accept().catch(() => {}))
  await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(3000)
  const loginInput = page.getByPlaceholder('请输入账户/账号')
  if (await loginInput.isVisible().catch(() => false)) {
    if (!PASSWORD) throw new Error('existing authorized browser session is unavailable')
    await loginInput.fill(USER)
    await page.locator('input[type="password"]:visible').first().fill(PASSWORD)
    const systemInput = page.locator('input[placeholder*="请选择系统"], input[placeholder*="系统"]').first()
    await systemInput.click({ force: true })
    let systemPicked = false
    for (let i = 0; i < 12 && !systemPicked; i++) {
      await sleep(700)
      const option = page.locator('.el-select-dropdown:visible li, .applicationPop .app-item:visible').filter({ hasText: '门诊医生站' }).first()
      if (await option.count()) {
        await option.click({ force: true })
        systemPicked = true
        break
      }
      if (i % 4 === 3) await systemInput.click({ force: true }).catch(() => {})
    }
    if (!systemPicked) {
      await shot(page, 'reopen-20261026-login-system-error.png')
      throw new Error(`clinic system option not found: ${(await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 1500)}`)
    }
    await sleep(1000)
    await page.getByRole('button', { name: /登\s*录/ }).first().click()
    await sleep(10000)
  }
  for (let i = 0; i < 4; i++) {
    const dialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '选择科室' }).first()
    if (await dialog.isVisible().catch(() => false)) {
      await dialog.getByRole('button', { name: /确\s*定/ }).last().click().catch(() => {})
      await sleep(4000)
    }
  }
  await sleep(8000)
  await shot(page, 'reopen-20261026-00-login.png')

  const api = apiRequests.find(x => x.url.includes('/api/')) || apiRequests[0]
  if (!api) throw new Error('no authenticated API request captured')
  const apiBase = (api.url.match(/^https?:\/\/[^/]+\/api\//) || [new URL('/api/', PORTAL).href])[0]
  const headers = pickHeaders(api.headers)
  const result = { portal: PORTAL, user: USER, apiBase, samples: {}, assertions: [] }
  async function post(pathname, body, query = {}) {
    const url = new URL(pathname.replace(/^\//, ''), apiBase)
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v)
    const response = await context.request.post(url.href, { headers, data: body })
    const text = await response.text()
    let json
    try { json = JSON.parse(text) } catch (_) { json = { parseError: true, text: text.slice(0, 3000) } }
    return { status: response.status(), json }
  }
  function ok(response, label) {
    if (response.json.returnCode !== 1) throw new Error(`${label}: ${response.json.returnMessage || JSON.stringify(response.json)}`)
    return response.json.returnData
  }
  async function details(chuFangId) {
    const data = ok(await post('winbff-linchuangmz/menZhenChuFang/getChuFangMxXxByChuFangId', {}, { chuFangId }), 'prescription details')
    const rows = data.filter(d => String(d.yaoPinLx) === '3' && Number(d.shuLiang) > 0)
    if (rows.length < 2 || rows.some(d => Number(d.chuFangTs) !== 3)) {
      throw new Error(`unsafe or unexpected herbal sample ${chuFangId}: ${JSON.stringify(quantities(rows, 'keTuiSl'))}`)
    }
    return rows
  }
  function expectActual(rows, field, multiplier, label) {
    for (const d of rows) {
      const expected = Number(d.shuLiang) * multiplier
      if (Number(d[field] || 0) !== expected) {
        throw new Error(`${label}: expected ${field}=${expected}, actual ${d[field]}; ${JSON.stringify(quantities(rows, field))}`)
      }
    }
  }
  async function getHerbRow(jiuZhenId, chuFangId) {
    const rows = ok(await post('winbff-linchuangmz/menZhenBingLi/getKeTuiFeiJlV2', {}, { jiuZhenId }), 'refund rows')
    const row = rows.find(r => String(r.chuFangId) === String(chuFangId) && r.feiYongLx === 3)
    if (!row) throw new Error(`refund row not found: ${chuFangId}`)
    return row
  }
  function pharmacyPayload(rows, requestedField) {
    const mainSource = rows[0]
    const pharmacyDetails = rows.map(d => ({ ...d, shuLiang: Number(d[requestedField]) }))
    return {
      chuFangFaTuiYao: {
        ...mainSource,
        chuFangId: mainSource.chuFangId,
        chuFangHm: mainSource.chuFangHm,
        chuFangTs: mainSource.chuFangTs,
        bingRenId: mainSource.bingRenId,
        bingRenXm: mainSource.bingRenXm,
        jiuZhenId: mainSource.jiuZhenId,
        jiuZhenKh: mainSource.jiuZhenKh,
        kaiDanKs: mainSource.kaiDanKs,
        kaiDanKsMc: mainSource.kaiDanKsMc,
        kaiDanRq: mainSource.kaiDanRq,
        faYaoBz: mainSource.faYaoBz,
        shouFeiBz: mainSource.shouFeiBz,
        faYaoSj: mainSource.faYaoSj
      },
      yiZhuFaTuiYaoList: pharmacyDetails,
      kuFangYyId: '050102',
      shiWuFfYf: '050102',
      chuangKouId: mainSource.faYaoCkId || '050102',
      faYaoRen: USER,
      faYaoRenXm: 'CS系统管理员',
      faYaoShRen: USER,
      faYaoShRenXm: 'CS系统管理员',
      peiYaoRen: USER,
      peiYaoRenXm: 'CS系统管理员',
      faYaoKs: mainSource.zhiXingKs || '7670',
      faYaoKsMc: mainSource.zhiXingKsMc || '草药房',
      chuRuKuFs: '59'
    }
  }
  async function confirmPharmacy(rows, requestedField, label) {
    const payload = pharmacyPayload(rows, requestedField)
    const response = await post('winbff-yaokufang/MenZhenFty/menZhenTuiYaoTcc', payload)
    result.samples[label].pharmacySubmit = { status: response.status, response: response.json, request: quantities(payload.yiZhuFaTuiYaoList, 'shuLiang') }
    ok(response, `${label} pharmacy TCC`)
    await sleep(8000)
  }

  const a = { chuFangId: '2320801', jiuZhenId: '157213' }
  if (process.env.DIRECT_ONLY !== '1') {
    result.samples.doctorThree = { input: a }
    const aBefore = await details(a.chuFangId)
    expectActual(aBefore, 'keTuiSl', 3, 'doctor sample initial direct remaining')
    const aRow = await getHerbRow(a.jiuZhenId, a.chuFangId)
    if (Number(aRow.shuLiang) !== 3 || Number(aRow.keTuiShuLiang) !== 3) throw new Error('doctor sample is not 3 refundable ties')
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    const doctorPayload = aRow.feiYong2List.map(d => ({
      dtoState: 0,
      dtoMzYiZhuTySq: {
        tuiFeiSl: 3, tuiFeiBz: 1, tuiYaoYy: 'DFHIS-32406再次打开真实退药验证', dtoState: 0,
        yiZhuFyId: d.yiZhuFyId, tuiYaoYzId: d.yiZhuId, yiZhuId: d.yiZhuId,
        chuangJianRen: USER, chuangJianSj: now, xiuGaiRen: USER, xiuGaiSj: now
      },
      yiZhuId: d.yiZhuId, yiZhuFyId: d.yiZhuFyId, feiYongMxId: d.feiYongMxId,
      jiLuLy: d.jiLuLy === undefined ? 1 : d.jiLuLy, weiShouXfBz: 0
    }))
    const doctorSubmit = await post('winbff-linchuangmz/menZhenBingLi/menZhenTuiYao', doctorPayload)
    result.samples.doctorThree.doctorSubmit = { status: doctorSubmit.status, response: doctorSubmit.json }
    ok(doctorSubmit, 'doctor three-tie refund')
    await sleep(3000)
    const aPending = await details(a.chuFangId)
    expectActual(aPending, 'keTuiSl', 3, 'doctor pending keTuiSl')
    expectActual(aPending, 'tuiYaoSl', 3, 'doctor pending tuiYaoSl')
    result.samples.doctorThree.pending = quantities(aPending, 'tuiYaoSl')
    await confirmPharmacy(aPending, 'tuiYaoSl', 'doctorThree')
    const aAfter = await details(a.chuFangId)
    expectActual(aAfter, 'keTuiSl', 0, 'doctor sample after pharmacy')
    const aAfterRow = await getHerbRow(a.jiuZhenId, a.chuFangId)
    if (Number(aAfterRow.keTuiShuLiang) !== 0 || Number(aAfterRow.yaoFangDaiQrSl || 0) !== 0 || Number(aAfterRow.daiTuiSl) !== 3) {
      throw new Error(`doctor sample post-refund row mismatch: ${JSON.stringify(aAfterRow)}`)
    }
    result.samples.doctorThree.after = { details: quantities(aAfter, 'keTuiSl'), row: aAfterRow }
    result.assertions.push({ id: 'A1', name: '医生站退3贴申请及药房查询均为q×3', passed: true })
    result.assertions.push({ id: 'A2', name: '药房确认3贴TCC成功，剩余0且待退费3贴', passed: true })
  }

  const b = { chuFangId: '2311318', jiuZhenId: '156255' }
  result.samples.directThree = { input: b }
  const bBefore = await details(b.chuFangId)
  expectActual(bBefore, 'keTuiSl', 3, 'direct sample initial remaining')
  result.samples.directThree.before = quantities(bBefore, 'keTuiSl')
  await confirmPharmacy(bBefore, 'keTuiSl', 'directThree')
  const bAfter = await details(b.chuFangId)
  expectActual(bAfter, 'keTuiSl', 0, 'direct sample after pharmacy')
  result.samples.directThree.after = quantities(bAfter, 'keTuiSl')
  result.assertions.push({ id: 'B1', name: '无医生申请时药房直接退3贴，按q×3提交并成功', passed: true })

  const visitData = ok(await post('lc-menzhenjz/bingRenXx/getJiuZhenXxByConditions', { jiuZhenIds: [a.jiuZhenId] }), 'target visit')
  const target = (Array.isArray(visitData) ? visitData : visitData.list || []).find(r => String(r.jiuZhenId) === a.jiuZhenId)
  if (target) {
    await page.evaluate(row => window.globalEvent.emit('openPatientTab', row), target)
    await sleep(8000)
    const refundButton = page.getByRole('button', { name: '退费申请' }).last()
    await refundButton.waitFor({ state: 'visible', timeout: 30000 })
    await refundButton.evaluate(el => el.click())
    const dialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '退费申请' }).last()
    await dialog.waitFor({ state: 'visible', timeout: 30000 })
    await dialog.getByText('退费记录', { exact: true }).evaluate(el => el.click())
    await sleep(4000)
    result.refundDialogText = (await dialog.innerText()).replace(/\s+/g, ' ')
    if (!result.refundDialogText.includes('-3')) throw new Error(`refund record does not show -3: ${result.refundDialogText}`)
    await shot(page, 'reopen-20261026-01-doctor-three-refund-record.png')
    result.assertions.push({ id: 'U1', name: '真实医生站退费记录显示-3贴', passed: true })
  }

  fs.writeFileSync(path.join(OUT_DIR, 'reopen-20261026-main-flow-result.json'), JSON.stringify(result, null, 2))
  console.log('[saved] reopen-20261026-main-flow-result.json')
  await context.close()
})().catch(async e => {
  console.error(e.stack || e)
  fs.writeFileSync(path.join(OUT_DIR, 'reopen-20261026-main-flow-error.txt'), String(e.stack || e))
  process.exitCode = 1
}).finally(async () => { await activeContext?.close().catch(() => {}) })
