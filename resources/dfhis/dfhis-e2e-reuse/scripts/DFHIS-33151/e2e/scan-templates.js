/**
 * DFHIS-33151 探路 3：枚举 152 护理单据模板，找出含 <ChartPoint dataSource="VS1008"> 的模板。
 * 只读，不改数据库；复用真实登录会话的 headers 调 getHuLiDjXgXx。
 */
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')

const BASE = process.env.BASE_URL || 'http://192.168.1.152:8015'
const envText = fs.readFileSync(path.join(process.env.HOME, '.dfhis-e2e-env'), 'utf8')
const envMap = {}
envText.split('\n').forEach(line => {
  const i = line.indexOf('=')
  if (i > 0) envMap[line.slice(0, i).trim()] = line.slice(i + 1).trim()
})
const ACCOUNT = envMap.DFHIS_USERNAME || 'DBA'
const PASSWORD = process.env.E2E_PASSWORD || envMap.DFHIS_PASSWORD
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args)

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, ignoreHTTPSErrors: true })
  const page = await context.newPage()
  let captured = null
  page.on('request', req => {
    if (/getHuLiDjXgXx/.test(req.url()) && !captured) captured = { url: req.url(), headers: req.headers(), post: req.postData() }
  })
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(4000)
  await page.getByPlaceholder('请输入账户/账号').fill(ACCOUNT).catch(async () => page.locator('input').first().fill(ACCOUNT))
  await page.getByPlaceholder('请输入您的密码').fill(PASSWORD).catch(async () => page.locator('input[type="password"]').fill(PASSWORD))
  await page.waitForTimeout(800)
  await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  await page.waitForTimeout(2500)
  for (let i = 0; i < 20; i++) {
    const item = page.locator('.applicationPop .app-item:visible, .el-select-dropdown:visible li').filter({ hasText: '病区护士站' }).first()
    if (await item.count()) { await item.click().catch(() => {}); break }
    await page.waitForTimeout(500)
  }
  await page.getByRole('button', { name: /登\s*录/ }).click().catch(() => page.click('button:has-text("登")'))
  await page.waitForTimeout(6000)
  const deptDialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '选择病区' }).first()
  if (await deptDialog.isVisible().catch(() => false)) {
    await deptDialog.getByText('呼吸与危重症医学科一病区', { exact: false }).first().click().catch(() => {})
    await page.waitForTimeout(800)
    await deptDialog.getByRole('button', { name: /确\s*定/ }).last().click().catch(() => {})
  }
  await page.waitForTimeout(7000)
  await page.goto(`${BASE}/apps/12/Chart?jiuZhenLx=2&menZhenZyBz=2&bingRenZyId=152773&huLiLxId=8&huLiDjId=922&bingQuId=6637&uneditable=1`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(9000)
  if (!captured) throw new Error('no getHuLiDjXgXx request captured')
  log('captured config request')

  const basePayload = JSON.parse(captured.post)
  const headers = { ...captured.headers }
  delete headers['content-length']
  const results = []
  const ids = [...new Set([...Array(41)].map((_, i) => String(900 + i)).concat(['922', '923', '902', '903', '10002', '10003']))]
  for (const id of ids) {
    const payload = { ...basePayload, huLiDjId: id }
    let out = { id, ok: false }
    try {
      const res = await page.request.post(captured.url, { headers, data: JSON.stringify(payload), timeout: 30000 })
      const body = await res.json()
      const rows = Array.isArray(body.returnData) ? body.returnData : (body.returnData && body.returnData.data) || []
      const configs = []
      rows.forEach((row, ri) => (row.huLiDjPzList || []).forEach((cfg, ci) => {
        let tpl = String(cfg.huLiDjPzXx || '')
        try { const j = JSON.parse(tpl); tpl = String(j.template || tpl) } catch (e) {}
        const painNodes = (tpl.match(/<ChartPoint[^>]*dataSource="VS1008"[^>]*>/g) || [])
        configs.push({ ri, ci, pzId: cfg.huLiDjPzId || cfg.danJuPzId || null, templateLength: tpl.length, hasVs1008: tpl.includes('VS1008'), painChartPoints: painNodes.length, painNode: painNodes[0] || null })
      }))
      out = { id, ok: true, status: res.status(), returnCode: body.returnCode, rows: rows.length, name: rows[0] && (rows[0].huLiDjMc || rows[0].danJuMc), configs }
    } catch (e) { out.error = e.message.slice(0, 120) }
    results.push(out)
    const hits = (out.configs || []).filter(c => c.painChartPoints > 0)
    if (hits.length) log('FOUND pain ChartPoint', id, JSON.stringify(hits[0]).slice(0, 300))
  }
  fs.writeFileSync(path.join(__dirname, 'templates.json'), JSON.stringify(results, null, 2))
  log('scanned', results.length, 'ids, result written')
  await browser.close()
})().catch(err => { console.error('FATAL', err.message); process.exit(1) })
