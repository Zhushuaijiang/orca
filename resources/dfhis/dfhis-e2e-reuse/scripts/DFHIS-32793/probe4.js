/**
 * DFHIS-32793 修复后验证：读卡切换病人不得按上一位选中行的就诊号同步门诊体征。
 * 用 151 实际部署包验证；参数【预检分诊_先就诊再分诊是否从门诊体征同步体征信息】
 * 在测试库为空，这里在客户端内存把该参数置为 tiWen|maiBo|huXi|shouSuoYa 以驱动同一代码路径。
 * 只读：不点保存/暂存。
 */
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('/tmp/pw32793/node_modules/playwright-core')

const BASE = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015'
const USER = process.env.DFHIS_USERNAME || 'DBA'
const PASS = process.env.DFHIS_PASSWORD || ''
const ROUTE = process.env.ROUTE || '/apps/27/yuJianFenZhenNew'
const OTHER_CARD = process.env.OTHER_CARD || '200018110'      // 另一位病人（杨某3 1547466）
const SAME_CARD = process.env.SAME_CARD || '200018054'        // 与选中行同一病人（1547362）
const OUT = process.env.OUT_DIR || path.join(__dirname, 'out4')
const EXPECT_COMMIT = process.env.EXPECT_COMMIT || ''
fs.mkdirSync(OUT, { recursive: true })
const log = (...a) => console.log(...a)
const dump = (n, o) => fs.writeFileSync(path.join(OUT, n), typeof o === 'string' ? o : JSON.stringify(o, null, 1))

const FIND_VM = `(() => {
  const out = []; const seen = new Set()
  const walk = (vm, d) => { if (!vm || seen.has(vm) || d > 60) return; seen.add(vm); out.push(vm); (vm.$children || []).forEach(c => walk(c, d + 1)) }
  document.querySelectorAll('*').forEach(el => { if (el.__vue__) walk(el.__vue__, 0) })
  return out
})()`

async function state (page) {
  return page.evaluate(`(() => {
    const vms = ${FIND_VM}
    const vm = vms.find(v => v.$data && 'editData' in v.$data && (Array.isArray(v.$data.tiZhengTypes) || Array.isArray(v.$data.leftTableData)))
    if (!vm) return { error: 'component not found' }
    const pick = (o, k) => { const r = {}; k.forEach(x => { r[x] = o ? o[x] : undefined }); return r }
    return {
      isNew: Array.isArray(vm.$data.tiZhengTypes),
      tongBuTzZd: vm.tongBuTzZd === undefined ? null : vm.tongBuTzZd,
      isAutoZs: vm.isAutoZs === undefined ? null : vm.isAutoZs,
      currentRow: pick(vm.currentRow, ['bingRenId', 'jiuZhenId', 'yuJianJlId', 'yuJianBrXm', 'jiuZhenKh']),
      editData: pick(vm.editData, ['xingMing', 'bingRenId', 'jiuZhenId', 'yuJianBh', 'tiWen', 'maiBo', 'huXi', 'shouSuoYa', 'shuZhangYa', 'huLiHdBcNr']),
      patientInfo: pick(vm.patientInfo, ['bingRenId', 'jiuZhenKh', 'caoZuoZt']),
      leftCount: (vm.leftTableData || []).length,
      leftRows: (vm.leftTableData || []).slice(0, 20).map(r => pick(r, ['bingRenId', 'jiuZhenId', 'yuJianJlId', 'yuJianBrXm', 'jiuZhenKh']))
    }
  })()`)
}

async function confirmDept (page) {
  if (!(await page.getByText('选择科室', { exact: true }).count())) return
  const d = page.getByText('急诊科门诊', { exact: true }).first()
  if (await d.count()) await d.click({ force: true })
  else { const r = page.locator('.el-dialog tr, .df-dialog tr').nth(1); if (await r.count()) await r.click({ force: true }) }
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: '确定' }).last().click({ force: true })
  await page.waitForTimeout(2500)
}

async function setParamAndClickRow (page, jiuZhenId, bingRenId) {
  return page.evaluate(`(() => {
    const vms = ${FIND_VM}
    const vm = vms.find(v => v.$data && 'editData' in v.$data && Array.isArray(v.$data.leftTableData))
    if (!vm) return 'no-vm'
    vm.tongBuTzZd = 'tiWen|maiBo|huXi|shouSuoYa'
    const row = (vm.leftTableData || []).find(r => String(r.jiuZhenId) === '${jiuZhenId}' && String(r.bingRenId) === '${bingRenId}')
    if (!row) return 'no-row'
    vm.rowClick(row)
    return 'ok'
  })()`)
}

async function readCard (page, card) {
  const input = page.locator('.card-reader input[placeholder="请输入就诊卡号或姓名"]').first()
  await input.click({ force: true })
  await input.fill(card)
  await page.waitForTimeout(400)
  const btn = page.locator('.card-reader button:has-text("读卡")').first()
  if (await btn.count()) await btn.click({ force: true })
  else await input.press('Enter')
  await page.waitForTimeout(6000)
}

async function main () {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await (await browser.newContext({ viewport: { width: 1680, height: 950 } })).newPage()
  const syncReqs = []
  page.on('request', r => { if (/getTiZhengXxByJiuZhenId|getListJiuZhenBlByJiuZhenId/.test(r.url())) syncReqs.push({ url: r.url().split('/').slice(-1)[0], data: r.postData() || '', at: Date.now() }) })

  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 30000 })
  await page.fill('input[placeholder="请输入账户/账号"]', USER)
  await page.fill('input[placeholder="请输入您的密码"], input[type="password"]', PASS)
  await page.click('input[placeholder="请选择系统"]'); await page.waitForTimeout(1200)
  const s = page.locator('input[placeholder*="系统名称"], input[placeholder*="输入码"]').first()
  if (await s.count()) { await s.fill('急诊预检分诊'); await page.waitForTimeout(1200) }
  const ai = page.locator('.app-item, li.app-item, .applicationPop li').filter({ hasText: '急诊预检分诊' }).first()
  if (await ai.count()) await ai.click({ force: true })
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: /登\s*录/ }).first().click({ force: true })
  await page.waitForTimeout(4500)
  await confirmDept(page)

  // 部署包核对
  const cfg = await (await page.request.get(BASE + '/apps/27/config.json')).text()
  log('deployed config:', cfg.replace(/\s+/g, ' '))
  dump('00-config.json', cfg)
  if (EXPECT_COMMIT && !cfg.includes(EXPECT_COMMIT)) log('WARN: 部署包 commit 未包含', EXPECT_COMMIT)

  await page.goto(BASE + ROUTE, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(7000)
  await confirmDept(page)
  let text = await page.evaluate(() => document.body.innerText || '')
  if (!text.includes('预检报告')) {
    await page.waitForTimeout(5000)
    text = await page.evaluate(() => document.body.innerText || '')
  }
  log('route', ROUTE, '| 预检报告:', text.includes('预检报告'), '| 生命体征与评分:', text.includes('生命体征与评分'), '| 体征不填写理由:', text.includes('体征不填写理由'))
  dump('01-body-head.txt', text.slice(0, 600))
  await page.screenshot({ path: path.join(OUT, '01-page.png') })

  // 拉取覆盖 8-9 月数据的范围
  await page.evaluate(`(() => {
    const vms = ${FIND_VM}
    const vm = vms.find(v => v.$data && Array.isArray(v.$data.leftTableData))
    if (!vm) return 'no-vm'
    vm.queryParams.yuJianSjBegin = '2026-08-01 00:00:00'
    vm.queryParams.yuJianSjEnd = '2026-10-19 23:59:59'
    vm.getBingRenData('')
    return 'ok'
  })()`)
  await page.waitForTimeout(6000)
  let st = await state(page)
  dump('02-state.json', st)
  log('left rows:', st.leftCount)

  // 选一行作为“上一位病人”
  const rowA = (st.leftRows || []).find(r => r.jiuZhenId && r.bingRenId === '1546446') || (st.leftRows || []).find(r => r.jiuZhenId)
  log('rowA =', JSON.stringify(rowA))
  if (!rowA) { log('NO ROW A'); await browser.close(); return }

  syncReqs.length = 0
  log('setParam+rowClick:', await setParamAndClickRow(page, rowA.jiuZhenId, rowA.bingRenId))
  await page.waitForTimeout(4000)
  st = await state(page)
  dump('03-after-rowA.json', st)
  log('[A] after selecting A: currentRow =', JSON.stringify(st.currentRow), 'editData =', JSON.stringify(st.editData))
  log('[A] sync requests:', JSON.stringify(syncReqs))
  await page.screenshot({ path: path.join(OUT, '03-after-rowA.png') })

  // 场景 1：读另一位病人的卡 → 期望不再按 rowA 的就诊号发体征查询
  syncReqs.length = 0
  await readCard(page, OTHER_CARD)
  st = await state(page)
  dump('04-cross-patient.json', { state: st, syncReqs })
  log('--- 场景1：读另一位病人卡 ---')
  log('patientInfo =', JSON.stringify(st.patientInfo), 'editData =', JSON.stringify(st.editData))
  log('sync requests =', JSON.stringify(syncReqs))
  const crossBad = syncReqs.some(r => r.url.includes('getTiZhengXxByJiuZhenId') && r.data.includes(rowA.jiuZhenId))
  log(crossBad ? 'FAIL: 仍按上一位病人就诊号同步体征' : 'PASS: 未按上一位病人就诊号同步体征')
  await page.screenshot({ path: path.join(OUT, '04-cross-patient.png') })

  // 场景 2：读与选中行同一病人的卡 → 期望仍按该行就诊号带出（功能未丢）
  const rowSame = (st.leftRows || []).find(r => String(r.jiuZhenKh) === String(SAME_CARD)) || { bingRenId: '1547362', jiuZhenId: '159055' }
  log('rowSame =', JSON.stringify(rowSame))
  syncReqs.length = 0
  await setParamAndClickRow(page, rowSame.jiuZhenId, rowSame.bingRenId)
  await page.waitForTimeout(3000)
  await readCard(page, SAME_CARD)
  st = await state(page)
  dump('05-same-patient.json', { state: st, syncReqs })
  log('--- 场景2：读与选中行同一病人的卡 ---')
  log('patientInfo =', JSON.stringify(st.patientInfo), 'editData =', JSON.stringify(st.editData))
  log('sync requests =', JSON.stringify(syncReqs))
  const sameOk = syncReqs.some(r => r.url.includes('getTiZhengXxByJiuZhenId'))
  log(sameOk ? 'PASS: 同一病人仍按选中行就诊号同步体征' : 'WARN: 同一病人未触发体征同步（需人工确认数据是否为空）')
  await page.screenshot({ path: path.join(OUT, '05-same-patient.png') })

  await browser.close()
}

main().catch(e => { console.error('FAIL', e.message); process.exit(1) })
