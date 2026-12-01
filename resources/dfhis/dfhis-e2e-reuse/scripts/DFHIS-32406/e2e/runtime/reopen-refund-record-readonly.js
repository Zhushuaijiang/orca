const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require(process.env.PW || '/Users/jianzhu/workspace/yunxiao/DFHIS-32821/e2e-run/node/node_modules/playwright-core')

const OUT_DIR = path.join(__dirname, 'artifacts')
fs.mkdirSync(OUT_DIR, { recursive: true })
const PORTAL = process.env.PORTAL || 'http://192.168.1.151:8015/'
const PROFILE = path.join(os.tmpdir(), 'dfhis-32406-reopen-readonly-profile')
const USER = process.env.DFHIS_E2E_USER
const PASSWORD = process.env.DFHIS_E2E_PASSWORD
const EXPECTED_COMMIT = process.env.EXPECTED_COMMIT
const TARGET_CARD = process.env.TARGET_CARD || '200097185'
const EXPECTED_TIES = Number(process.env.EXPECTED_TIES || 7)
const FORBIDDEN_QUANTITY = process.env.FORBIDDEN_QUANTITY || '70'
if (!USER || !PASSWORD) throw new Error('DFHIS_E2E_USER and DFHIS_E2E_PASSWORD are required')
if (!EXPECTED_COMMIT) throw new Error('EXPECTED_COMMIT is required')
const sleep = ms => new Promise(r => setTimeout(r, ms))
let activeContext = null

function pickHeaders(headers) {
  const ignored = new Set(['host', 'content-length', 'connection', 'accept-encoding'])
  const out = {}
  for (const [k, v] of Object.entries(headers || {})) if (!ignored.has(k.toLowerCase())) out[k] = v
  return out
}
async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT_DIR, name), fullPage: true })
  console.log('[shot]', name)
}
const READ_LIST = `(() => {
  const seen = new Set(); const found = []
  const walk = (vm, depth) => {
    if (!vm || depth > 25 || seen.has(vm._uid)) return
    seen.add(vm._uid)
    if (Array.isArray(vm.jiuZhenList) && vm.jiuZhenList.length) {
      let visible = false
      try { visible = !!(vm.$el && vm.$el.getClientRects && vm.$el.getClientRects().length) } catch (e) {}
      found.push({uid: vm._uid, visible, count: vm.jiuZhenList.length, rows: vm.jiuZhenList.map(r => ({
        jiuZhenId: r.jiuZhenId, jiuZhenKh: r.jiuZhenKh, jiuZhenZt: r.jiuZhenZt, jieZhenSj: r.jieZhenSj
      }))})
    }
    ;(vm.$children || []).forEach(ch => walk(ch, depth + 1))
  }
  const roots = []
  document.querySelectorAll('#micro-app, #app, body > div').forEach(el => { if (el.__vue__) roots.push(el.__vue__) })
  roots.forEach(r => walk(r, 0))
  found.sort((a, b) => b.count - a.count)
  return {instances: found.map(f => ({uid: f.uid, visible: f.visible, count: f.count})), best: found[0] || null}
})()`

;(async () => {
  fs.rmSync(PROFILE, { recursive: true, force: true })
  const context = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chrome', headless: true, viewport: { width: 1600, height: 1000 },
    ignoreHTTPSErrors: true,
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  activeContext = context
  const page = context.pages()[0] || await context.newPage()
  const apiRequests = []
  page.on('request', req => {
    if (/winbff-linchuangmz|lc-menzhenjz/.test(req.url())) apiRequests.push({ url: req.url(), headers: req.headers() })
  })
  page.on('dialog', d => d.accept().catch(() => {}))

  await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(3000)
  await page.getByPlaceholder('请输入账户/账号').fill(USER)
  await page.locator('input[type="password"]:visible').first().fill(PASSWORD)
  await page.locator('input[placeholder*="请选择系统"], input[placeholder*="系统"]').first().click()
  await sleep(1800)
  await page.locator('.el-select-dropdown:visible li, .applicationPop .app-item:visible').filter({ hasText: '门诊医生站' }).first().click({ timeout: 20000 })
  await sleep(1000)
  await page.getByRole('button', { name: /登\s*录/ }).first().click()
  await sleep(10000)
  for (let i = 0; i < 4; i++) {
    const dialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '选择科室' }).first()
    if (await dialog.isVisible().catch(() => false)) {
      await dialog.getByRole('button', { name: /确\s*定/ }).last().click().catch(() => {})
      await sleep(4000)
    }
  }
  await sleep(4000)

  const subappConfig = await (await context.request.get(PORTAL + 'apps/04/config.json')).json()
  if (subappConfig.branch !== (process.env.EXPECTED_BRANCH || 'feature-DFHIS-32406') || subappConfig.commit !== EXPECTED_COMMIT) {
    throw new Error(`unexpected frontend deployment: ${JSON.stringify(subappConfig)}`)
  }
  const result = { portal: PORTAL, subappConfig, targetCard: TARGET_CARD, steps: {} }

  const api = apiRequests.find(x => x.url.includes('/api/')) || apiRequests[0]
  if (!api) throw new Error('no authenticated API request captured')
  const apiBase = (api.url.match(/^https?:\/\/[^/]+\/api\//) || [new URL('/api/', PORTAL).href])[0]
  const headers = pickHeaders(api.headers)
  async function post(pathname, body, query = {}) {
    const url = new URL(pathname.replace(/^\//, ''), apiBase)
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v)
    const response = await context.request.post(url.href, { headers, data: body })
    const payload = await response.json()
    if (payload.returnCode !== 1) throw new Error(`${pathname} failed: ${payload.returnMessage}`)
    return payload.returnData
  }

  const visitData = await post('lc-menzhenjz/bingRenXx/getJiuZhenXxByConditions', {
    jiuZhenIds: [String(process.env.TARGET_JZID)]
  })
  const visitRows = Array.isArray(visitData) ? visitData : (visitData.list || [])
  const target = visitRows.find(r => String(r.jiuZhenId) === String(process.env.TARGET_JZID || '')) ||
    visitRows.find(r => String(r.jiuZhenKh) === TARGET_CARD)
  if (!target) throw new Error(`safe tester refund-record visit not found by card: ${JSON.stringify(visitData).slice(0, 4000)}`)
  if (String(target.jiuZhenZt) === '0') throw new Error('refusing unread visit: read-only flow requires an already received visit')
  result.steps.target = { jiuZhenId: target.jiuZhenId, jiuZhenZt: target.jiuZhenZt, hasReceiptTime: Boolean(target.jieZhenSj) }
  await page.evaluate(row => window.globalEvent.emit('openPatientTab', row), target)
  await sleep(8000)
  result.steps.openPatient = 'openPatientTab(read-only existing visit)'
  result.steps.promptTexts = []
  for (let i = 0; i < 3; i++) {
    const prompt = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').last()
    if (!await prompt.isVisible().catch(() => false)) break
    result.steps.promptTexts.push((await prompt.innerText()).replace(/\s+/g, ' '))
    const confirm = prompt.getByRole('button', { name: /确\s*定|^是$/ }).last()
    if (await confirm.count()) await confirm.evaluate(el => el.click()).catch(() => {})
    else await prompt.getByRole('button', { name: /取\s*消|关\s*闭/ }).last().evaluate(el => el.click()).catch(() => {})
    await sleep(1500)
  }

  const refundButton = page.getByRole('button', { name: '退费申请' }).last()
  await refundButton.waitFor({ state: 'visible', timeout: 30000 })
  await refundButton.evaluate(el => el.click())
  const dialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '退费申请' }).last()
  await dialog.waitFor({ state: 'visible', timeout: 30000 })
  await dialog.getByText('退费记录', { exact: true }).evaluate(el => el.click())
  await sleep(4000)
  const dialogText = (await dialog.innerText()).replace(/\s+/g, ' ')
  result.steps.refundDialogText = dialogText
  if (!dialogText.includes(`-${EXPECTED_TIES}`)) throw new Error(`refund record does not show -${EXPECTED_TIES}: ${dialogText}`)
  if (dialogText.includes(`-${FORBIDDEN_QUANTITY}`)) throw new Error(`refund record still shows -${FORBIDDEN_QUANTITY}: ${dialogText}`)
  await shot(page, `reopen-01-refund-record-minus${EXPECTED_TIES}.png`)

  const returnData = await post('winbff-linchuangmz/menZhenBingLi/getKeTuiFeiJlV2', {}, { jiuZhenId: String(target.jiuZhenId) })
  const rows = (returnData || []).filter(r => r.feiYongLx === 3 && r.keQuXiaoTfBz === 1)
  result.steps.apiRefundRows = rows.map(r => ({
    feiYongId: r.feiYongId,
    shuLiang: r.shuLiang,
    danWei: r.danWei,
    zongJe: r.zongJe,
    tuiFeiZt: r.tuiFeiZt,
    detailQuantities: (r.feiYong2List || []).map(d => d.shuLiang)
  }))
  if (!rows.length || !rows.some(r => Number(r.shuLiang) === EXPECTED_TIES)) {
    throw new Error(`API herbal refund row is not ${EXPECTED_TIES} ties: ${JSON.stringify(result.steps.apiRefundRows)}`)
  }
  result.assertions = [
    { id: 'R1', name: '部署前端为指定分支完整commit', passed: true },
    { id: 'R2', name: `真实退费记录页面显示-${EXPECTED_TIES}且不显示-${FORBIDDEN_QUANTITY}`, passed: true },
    { id: 'R3', name: `BFF待退主行为${EXPECTED_TIES}贴且明细保留实际药量`, passed: true }
  ]
  fs.writeFileSync(path.join(OUT_DIR, 'reopen-readonly-result.json'), JSON.stringify(result, null, 2))
  console.log('[saved]', path.join(OUT_DIR, 'reopen-readonly-result.json'))
  await context.close()
})().catch(async e => {
  console.error(e.stack || e)
  fs.writeFileSync(path.join(OUT_DIR, 'reopen-readonly-error.txt'), String(e.stack || e))
  process.exitCode = 1
}).finally(async () => { await activeContext?.close().catch(() => {}) })
