/**
 * DFHIS-32793 探针 2：在 151 实机复现「读卡后带出上一位病人体征」。
 * 客户端只读 + 直接改内存状态；不点保存/暂存，不改数据库。
 */
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('/tmp/pw32793/node_modules/playwright-core')

const BASE = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015'
const USER = process.env.DFHIS_USERNAME || 'DBA'
const PASS = process.env.DFHIS_PASSWORD || ''
const OUT = process.env.OUT_DIR || path.join(__dirname, 'out2')
const DATE_BEGIN = process.env.DATE_BEGIN || '2026-08-01 00:00:00'
const DATE_END = process.env.DATE_END || '2026-10-19 23:59:59'
const READ_CARD = process.env.READ_CARD || ''
fs.mkdirSync(OUT, { recursive: true })
const log = (...a) => console.log(...a)
const dump = (name, obj) => fs.writeFileSync(path.join(OUT, name), typeof obj === 'string' ? obj : JSON.stringify(obj, null, 1))

async function shot (page, name) { await page.screenshot({ path: path.join(OUT, name) }).catch(() => {}) }

const FIND_VM = `(() => {
  const out = []
  const seen = new Set()
  const walk = (vm, depth) => {
    if (!vm || seen.has(vm) || depth > 60) return
    seen.add(vm)
    out.push(vm)
    ;(vm.$children || []).forEach(c => walk(c, depth + 1))
  }
  document.querySelectorAll('*').forEach(el => { if (el.__vue__) walk(el.__vue__, 0) })
  return out
})()`

async function grabState (page) {
  return page.evaluate(`(() => {
    const vms = ${FIND_VM}
    const vm = vms.find(v => v.$data && Array.isArray(v.$data.tiZhengTypes) && 'editData' in v.$data)
    if (!vm) return { error: 'yuJianBaoGao component not found', count: vms.length }
    const items = []
    ;(vm.tiZhengTypes || []).forEach(fz => (fz.list || []).forEach(xm => {
      const it = (xm.items || [])[0] || {}
      items.push({ id: xm.shuJuXmId, mc: xm.shuJuXmMc, shuZhi1: it.shuZhi1, shuZhi2: it.shuZhi2, ceLiangFsMc: it.ceLiangFsMc, yuJianJlXmId: it.yuJianJlXmId })
    }))
    const boxes = []
    document.querySelectorAll('.smtzpf-block .divBox').forEach(b => {
      boxes.push({ label: (b.querySelector('.contentText')?.innerText || '').trim(), inputs: Array.from(b.querySelectorAll('input')).map(i => i.value) })
    })
    const pick = (o, keys) => { const r = {}; keys.forEach(k => { r[k] = o ? o[k] : undefined }); return r }
    return {
      tongBuTzZd: vm.tongBuTzZd === undefined ? null : vm.tongBuTzZd,
      currentRow: pick(vm.currentRow, ['bingRenId', 'jiuZhenId', 'yuJianJlId', 'yuJianBrXm', 'jiuZhenKh', 'tiWen', 'maiBo', 'huXi', 'shouSuoYa']),
      editData: pick(vm.editData, ['xingMing', 'bingRenId', 'jiuZhenId', 'yuJianBh', 'yuJianJlId', 'tiWen', 'maiBo', 'huXi', 'shouSuoYa', 'shuZhangYa', 'tiZhong', 'xueTang', 'xueYangNd', 'xinLv', 'mewsPf', 'rtsPf']),
      patientInfoKeys: vm.patientInfo ? Object.keys(vm.patientInfo) : [],
      patientInfo: pick(vm.patientInfo, ['bingRenId', 'jiuZhenId', 'jiuZhenKh', 'caoZuoZt', 'message']),
      items, boxes,
      leftCount: (vm.leftTableData || []).length,
      leftRows: (vm.leftTableData || []).slice(0, 12).map(r => pick(r, ['bingRenId', 'jiuZhenId', 'yuJianJlId', 'yuJianBrXm', 'jiuZhenKh', 'tiWen', 'maiBo', 'huXi', 'shouSuoYa']))
    }
  })()`)
}

async function confirmDeptIfNeeded (page) {
  if (!(await page.getByText('选择科室', { exact: true }).count())) return
  const dept = page.getByText('急诊科门诊', { exact: true }).first()
  if (await dept.count()) await dept.click({ force: true })
  else { const row = page.locator('.el-dialog .el-table__row, .df-dialog .el-table__row, .el-dialog tr').nth(1); if (await row.count()) await row.click({ force: true }) }
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: '确定' }).last().click({ force: true })
  await page.waitForTimeout(2500)
}

async function main () {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await (await browser.newContext({ viewport: { width: 1680, height: 950 } })).newPage()
  page.on('console', m => { const t = m.text(); if (/读卡|体征|jiuZhen|error/i.test(t) && m.type() === 'error') log('[err]', t.slice(0, 180)) })
  page.on('request', r => { if (/getTiZhengXxByJiuZhenId|getCanShuList/.test(r.url())) log('[req]', r.method(), r.url().split('/').slice(-1)[0], r.postData() || '') })

  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 30000 })
  await page.fill('input[placeholder="请输入账户/账号"]', USER)
  await page.fill('input[placeholder="请输入您的密码"], input[type="password"]', PASS)
  await page.click('input[placeholder="请选择系统"]')
  await page.waitForTimeout(1200)
  const search = page.locator('input[placeholder*="系统名称"], input[placeholder*="输入码"]').first()
  if (await search.count()) { await search.fill('急诊预检分诊'); await page.waitForTimeout(1200) }
  const appItem = page.locator('.app-item, li.app-item, .applicationPop li').filter({ hasText: '急诊预检分诊' }).first()
  if (await appItem.count()) await appItem.click({ force: true })
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: /登\s*录/ }).first().click({ force: true })
  await page.waitForTimeout(4000)
  await confirmDeptIfNeeded(page)

  await page.goto(BASE + '/apps/27/yuJianFenZhenNew', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(6000)
  await confirmDeptIfNeeded(page)
  await page.waitForTimeout(2000)
  await shot(page, '10-opened.png')

  // 拉取一个覆盖 8-9 月数据的范围
  const setRange = await page.evaluate(`(() => {
    const vms = ${FIND_VM}
    const vm = vms.find(v => v.$data && Array.isArray(v.$data.tiZhengTypes))
    if (!vm) return 'no-vm'
    vm.queryParams.yuJianSjBegin = '${DATE_BEGIN}'
    vm.queryParams.yuJianSjEnd = '${DATE_END}'
    vm.getBingRenData('')
    return 'ok'
  })()`)
  log('setRange:', setRange)
  await page.waitForTimeout(6000)
  let st = await grabState(page)
  dump('20-after-query.json', st)
  log('left rows:', st.leftCount)
  ;(st.leftRows || []).forEach(r => log('  row:', JSON.stringify(r)))
  await shot(page, '20-after-query.png')

  // 找一个有 jiuZhenId 的行（未分诊就诊/已预检）作为“上一位病人”
  const target = (st.leftRows || []).find(r => r.jiuZhenId) || (st.leftRows || [])[0]
  log('selected row A =', JSON.stringify(target))
  if (!target) { log('NO ROWS'); await browser.close(); return }

  // 打开参数（客户端内存模拟）并点击该行
  await page.evaluate(`(() => {
    const vms = ${FIND_VM}
    const vm = vms.find(v => v.$data && Array.isArray(v.$data.tiZhengTypes))
    vm.tongBuTzZd = '体温|脉搏|呼吸|血压'
    const idx = (vm.leftTableData || []).findIndex(r => String(r.jiuZhenId) === '${target.jiuZhenId}' && String(r.bingRenId) === '${target.bingRenId}')
    if (idx >= 0) vm.rowClick(vm.leftTableData[idx])
    return idx
  })()`)
  await page.waitForTimeout(5000)
  st = await grabState(page)
  dump('30-after-clickA.json', st)
  log('--- after selecting row A ---')
  log('tongBuTzZd =', JSON.stringify(st.tongBuTzZd))
  log('currentRow:', JSON.stringify(st.currentRow))
  log('editData:', JSON.stringify(st.editData))
  log('items(体征项):', JSON.stringify(st.items))
  await shot(page, '30-after-clickA.png')

  // 用读卡控件读另一位病人的卡
  const card = READ_CARD
  log('read card =', card)
  const reader = page.locator('.card-reader input[placeholder="请输入就诊卡号或姓名"]').first()
  await reader.click({ force: true })
  await reader.fill(card)
  await page.waitForTimeout(500)
  const btn = page.locator('.card-reader button:has-text("读卡")').first()
  if (await btn.count()) await btn.click({ force: true })
  else await reader.press('Enter')
  await page.waitForTimeout(6000)
  st = await grabState(page)
  dump('40-after-readcard.json', st)
  log('--- after 读卡 another patient ---')
  log('tongBuTzZd =', JSON.stringify(st.tongBuTzZd))
  log('patientInfo:', JSON.stringify(st.patientInfo))
  log('currentRow:', JSON.stringify(st.currentRow))
  log('editData:', JSON.stringify(st.editData))
  log('items(体征项):', JSON.stringify(st.items))
  log('boxes:', JSON.stringify(st.boxes))
  await shot(page, '40-after-readcard.png')
  const txt = await page.evaluate(() => document.body.innerText.slice(0, 400))
  dump('40-body.txt', txt)

  await browser.close()
}

main().catch(e => { console.error('FAIL', e.message); process.exit(1) })
