/* DFHIS-32948 并集语义复测场景 本地 UI 验证（2026-11-04 二轮，四场景全 PASS）
 * 栈：df-web-main :9000（复用）+ df-web-bui :8034（复用）+ 本需求 worktree dev 自起新端口（本例 8019）
 * 关键：8016 被 DFHIS-33033 worktree dev server 占用且其代码无并集修复，
 *       故用 Playwright 路由把 localhost:8016 的全部请求代理到自起端口（不动他人进程/仓库）。
 *       代理目标端口 = 自己 worktree dev server 实际端口（以启动日志 App running at 为准；
 *       下方 proxy8016to8017 函数体内硬编码 8019，换端口时同步改那一处）
 * 桩：canShuXxWh/getList(医嘱_针剂类型=24|25) + getListYiQingLingiWeiFaYao(混合 7 行)
 * 断言（并集语义四场景）：
 *   U1 全不勾（卫材不勾）= 全部 7 行（4 卫材 + 3 药品）——复测第 1 点
 *   U2 四框全选          = 全部 7 行                    ——复测第 2 点
 *   U3 仅勾卫材          = 仅 4 卫材行
 *   U4 三类别勾卫材不勾  = 仅 3 药品行（塔城报障防泄漏回归）
 * 配方复用：dfhis-e2e-reuse（登录+选病区），一轮脚本 e2e_verify_32948.cjs（已被本脚本取代，其替换语义断言作废）
 */
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32918/e2e/node_modules/playwright-core')

const EVIDENCE = path.join(__dirname, 'evidence-union')
const USER = process.env.DFHIS_USERNAME || 'DBA'
const PASS = process.env.DFHIS_PASSWORD || ''
const APP_URL = '/apps/12/yaoPinQingLing'

const WEICAI_ROWS = [
  { yaoPinMc: '一次性使用静脉留置针Y式正压24G', lingYaoDFl: '61', baoZhuangDw: '套' },
  { yaoPinMc: '一次性使用真空采血管(PET)分离胶-促凝管', lingYaoDFl: '62', baoZhuangDw: '支' },
  { yaoPinMc: '预充式导管冲洗器10ml', lingYaoDFl: '63', baoZhuangDw: '支' },
  { yaoPinMc: '一体式吸氧管双鼻头式', lingYaoDFl: '64', baoZhuangDw: '套' }
]
const YAOPIN_ROWS = [
  { yaoPinMc: '葡萄糖氯化钠注射液500ml *1袋', lingYaoDFl: '41', jiXing: '99', baoZhuangDw: '袋' },
  { yaoPinMc: '盐酸哌替啶注射液1ml:50mg', lingYaoDFl: '11', jiXing: '24', baoZhuangDw: '支' },
  { yaoPinMc: '布洛芬混悬液100ml', lingYaoDFl: '12', jiXing: '99', baoZhuangDw: '瓶' }
]
const STUB_ROWS = [...WEICAI_ROWS, ...YAOPIN_ROWS].map((r, i) => ({
  bingRenZyId: 'stub-zy-' + i,
  dangQianCwBm: String(10 + i),
  bingRenXm: '测试病人' + i,
  yaoPinMc: r.yaoPinMc,
  yaoPinBm: '',
  yaoPinGg: '',
  yaoPinLx: '4',
  lingYaoDFl: r.lingYaoDFl,
  jiXing: r.jiXing || '',
  jiaoYiLx: 1,
  faYaoBz: 0,
  yeJianBz: 0,
  chuYuanDyBz: 0,
  zuHao: i + 1,
  shenQingSl: 1,
  baoZhuangDw: r.baoZhuangDw,
  lingYaoFsId: '0',
  lingYaoFsMc: '普通',
  kuCunZl: 100,
  shenQingKs: '心血管高血压科',
  shenQingBq: '心血管科病区',
  shenQingRq: '2026-10-29 10:00:00',
  yaoFangYyId: ''
}))

function log (msg) { console.log(`[32948u] ${new Date().toISOString()} ${msg}`) }
async function shot (page, name) {
  const p = path.join(EVIDENCE, `${name}.png`)
  await page.screenshot({ path: p, fullPage: false })
  log(`截图 ${p}`)
  return p
}

function reqGrid (page) {
  return page.locator('.dx-datagrid').filter({ hasText: '药品名称/规格' }).first()
}
async function readRows (page) {
  await page.waitForTimeout(1500)
  const cells = reqGrid(page).locator('.dx-data-row td:nth-child(4)')
  const n = await cells.count()
  const names = []
  for (let i = 0; i < n; i++) names.push(((await cells.nth(i).textContent()) || '').trim())
  return names
}

async function setCheckbox (page, label, checked) {
  const box = page.locator('label.df-checkbox, label.el-checkbox').filter({ hasText: label }).first()
  const cur = await box.locator('input').isChecked().catch(() => false)
  if (cur !== checked) {
    await box.click()
    await page.waitForTimeout(400)
    log(`勾选 ${label} -> ${checked}`)
  }
}

// 8016 -> 自起端口（8019）代理（仅 http 静态资源；HMR websocket 失败无碍 E2E）
async function proxy8016to8017 (route) {
  const url = route.request().url()
  const target = url.replace('http://localhost:8016/', 'http://localhost:8019/')
  try {
    const resp = await fetch(target, { headers: { Accept: route.request().headers()['accept'] || '*/*' } })
    const buf = Buffer.from(await resp.arrayBuffer())
    await route.fulfill({
      status: resp.status,
      contentType: resp.headers.get('content-type') || 'application/octet-stream',
      body: buf
    })
  } catch (e) {
    log(`代理失败 ${url.slice(0, 80)}: ${e.message}`)
    await route.abort()
  }
}

async function assertState (page, state, expectWeicai, expectYaopin) {
  const names = await readRows(page)
  const joined = names.join(' | ')
  const weicaiHit = WEICAI_ROWS.filter(w => joined.includes(w.yaoPinMc))
  const yaopinHit = YAOPIN_ROWS.filter(y => joined.includes(y.yaoPinMc))
  log(`[${state}] 行数=${names.length} 药品命中=${yaopinHit.length}/3 卫材命中=${weicaiHit.length}/4`)
  log(`[${state}] 行明细: ${joined.slice(0, 260)}`)
  const ok = expectWeicai ? weicaiHit.length === 4 : weicaiHit.length === 0
  const ok2 = expectYaopin ? yaopinHit.length === 3 : yaopinHit.length === 0
  await shot(page, `32948-${state}`)
  return { state, ok: ok && ok2, rows: names.length }
}

;(async () => {
  fs.mkdirSync(EVIDENCE, { recursive: true })
  if (!PASS) { console.error('缺少 DFHIS_PASSWORD'); process.exit(2) }
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox', '--window-size=1680,950'] })
  const page = await browser.newPage({ viewport: { width: 1680, height: 950 } })
  await page.addInitScript(() => {
    setInterval(() => {
      document.querySelectorAll('.df-utils-message-wrapper, .df-utils-message-overlay, .el-message, .v-modal').forEach(el => el.remove())
    }, 800)
  })
  await page.route('**/*', async route => {
    const url = route.request().url()
    if (url.startsWith('http://localhost:8016/')) return proxy8016to8017(route)
    return route.continue()
  })

  // 桩 1：参数 医嘱_针剂类型=24|25
  await page.route('**/canShuXxWh/getList*', async route => {
    let wanted = []
    try { wanted = (JSON.parse(route.request().postData()) || []).map(x => x.canShuId) } catch (e) {}
    const payload = (wanted.length ? wanted : ['医嘱_针剂类型']).map(id => ({
      canShuId: id,
      canShuZhi: id === '医嘱_针剂类型' ? '24|25' : '',
      canShuMc: id
    }))
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ returnCode: 1, returnData: payload, returnMessage: 'success' }) })
  })
  // 桩 2：病区未发药药品 list
  await page.route('**/getListYiQingLingiWeiFaYao*', async route => {
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ returnCode: 1, returnData: STUB_ROWS, returnMessage: 'success' }) })
  })
  page.on('console', m => { if (m.type() === 'error') log(`console.error: ${m.text().slice(0, 160)}`) })
  page.on('pageerror', err => log(`pageerror: ${String(err.message).slice(0, 160)}`)})

  // 1. 登录（复用 32679/一轮 32948 配方）
  await page.goto('http://localhost:9000/', { waitUntil: 'networkidle', timeout: 90000 }).catch(e => log(`goto: ${e.message}`))
  await page.waitForTimeout(3000)
  const userInput = page.locator('input[placeholder="请输入账户/账号"]').first()
  await userInput.click()
  await userInput.fill(USER)
  await page.locator('input[type="password"]').fill(PASS)
  await page.waitForTimeout(3500)
  const sysInput = page.locator('input[readonly][placeholder="请选择系统"]').first()
  await sysInput.click()
  await page.waitForTimeout(2500)
  const option = page.locator('.df-select-dropdown__item, .el-select-dropdown__item, li, .df-option, [class*="option"]').filter({ hasText: '病区护士站' }).first()
  const fallback = page.getByText('病区护士站', { exact: false }).last()
  const target = (await option.count()) ? option : fallback
  if (await target.count()) {
    log(`选择系统: ${((await target.textContent()) || '').trim()}`)
    await target.click()
    await page.waitForTimeout(1000)
  } else {
    log('未找到病区护士站系统项')
    await shot(page, '32948-92-sys-panel-missing')
    await browser.close()
    process.exit(3)
  }
  const loginBtn = page.getByRole('button', { name: /登\s*录/ }).first()
  for (let i = 0; i < 10 && !(await loginBtn.isEnabled()); i++) await page.waitForTimeout(1000)
  if (!(await loginBtn.isEnabled())) {
    log('登录按钮仍禁用')
    await shot(page, '32948-93-login-disabled')
    await browser.close()
    process.exit(3)
  }
  await loginBtn.click({ timeout: 10000 })
  await page.waitForTimeout(8000)
  log(`登录后URL ${page.url()}`)

  // 2. 打开 药品请领
  await page.goto(`http://localhost:9000${APP_URL}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(e => log(`goto app: ${e.message}`))
  await page.waitForTimeout(15000)

  // 3. 选择病区弹窗（首行）
  try {
    const dlg = page.locator('.df-dialog__wrapper').filter({ hasText: '选择病区' }).first()
    await dlg.waitFor({ state: 'visible', timeout: 8000 })
    const bqRow = dlg.getByText('测试病区', { exact: true }).first()
    if (await bqRow.count()) {
      await bqRow.click()
      log('已选病区: 测试病区')
    } else {
      await dlg.locator('.df-dialog__body td, .df-dialog__body li').first().click()
      log('已选病区: 首行')
    }
    await dlg.getByRole('button', { name: /确\s*定/ }).click()
    await page.waitForTimeout(4000)
  } catch (e) { log(`选择病区弹窗: ${e.message.slice(0, 80)}`) }

  // 3.5 关闭业务提示弹窗（最多 3 个）
  for (let i = 0; i < 3; i++) {
    const confirmDlg = page.locator('.df-dialog__wrapper:visible').filter({ has: page.getByRole('button', { name: /确\s*定/ }) }).first()
    if (!(await confirmDlg.count())) break
    const title = ((await confirmDlg.textContent()) || '').slice(0, 40)
    await confirmDlg.getByRole('button', { name: /确\s*定/ }).click()
    log(`关闭提示弹窗: ${title}`)
    await page.waitForTimeout(1500)
  }

  // 4. 打开 药品请领 页签
  const directTab = page.getByText('病区未发药药品', { exact: true }).first()
  if (!(await directTab.count())) {
    await page.getByText('菜单', { exact: true }).first().click()
    await page.waitForTimeout(2500)
    const menuItem = page.getByText('药品请领', { exact: true }).first()
    const itemFallback = page.locator('[class*="menu"] li, [class*="menu"] [class*="item"], li').filter({ hasText: '药品请领' }).first()
    const target2 = (await menuItem.count()) ? menuItem : itemFallback
    if (!(await target2.count())) {
      log('菜单面板未找到 药品请领')
      await shot(page, '32948-94-menu-missing')
      await browser.close()
      process.exit(3)
    }
    log(`菜单点击: ${((await target2.textContent()) || '').trim().slice(0, 20)}`)
    await target2.click()
    await page.waitForTimeout(6000)
  }
  const tab = page.getByText('病区未发药药品', { exact: true }).first()
  if (!(await tab.count())) {
    const fuzzy = page.locator('.df-tabs__item, [class*="tab"]').filter({ hasText: '病区未发药' }).first()
    if (!(await fuzzy.count())) {
      log('未找到 病区未发药药品 页签')
      await shot(page, '32948-90-tab-missing')
      await browser.close()
      process.exit(3)
    }
    await fuzzy.click()
  } else {
    await tab.click()
  }
  await page.waitForTimeout(3000)

  // 5. 左侧病人列表勾选第一位病人（触发查询）
  const leftGrid = page.locator('.dx-datagrid').filter({ hasText: '在院状态' }).first()
  const patientBox = leftGrid.locator('.dx-data-row').first().locator('.dx-checkbox, .dx-checkbox-icon, td').first()
  if (await patientBox.count()) {
    await patientBox.click()
    log('已勾选左侧第一位病人')
    await page.waitForTimeout(4000)
  } else {
    log('左侧未找到病人复选框，查询将不触发')
  }

  // 6. U1 复测第1点：全不勾（卫材不勾）= 全部 7 行
  const results = []
  await setCheckbox(page, '卫材', false)
  await setCheckbox(page, '大输液', false)
  await setCheckbox(page, '针剂', false)
  await setCheckbox(page, '非针剂', false)
  await page.getByRole('button', { name: /查\s*询/ }).first().click()
  results.push(await assertState(page, 'U1-quanbugou-hanweicai', true, true))

  // 7. U2 复测第2点：四框全选 = 全部 7 行
  await setCheckbox(page, '卫材', true)
  await setCheckbox(page, '大输液', true)
  await setCheckbox(page, '针剂', true)
  await setCheckbox(page, '非针剂', true)
  await page.getByRole('button', { name: /查\s*询/ }).first().click()
  results.push(await assertState(page, 'U2-siquanxuan-quanbu', true, true))

  // 8. U3：仅勾卫材 = 仅 4 卫材行
  await setCheckbox(page, '大输液', false)
  await setCheckbox(page, '针剂', false)
  await setCheckbox(page, '非针剂', false)
  await page.getByRole('button', { name: /查\s*询/ }).first().click()
  results.push(await assertState(page, 'U3-jian-weicai', true, false))

  // 9. U4 报障回归：三类别勾卫材不勾 = 仅 3 药品行
  await setCheckbox(page, '卫材', false)
  await setCheckbox(page, '大输液', true)
  await setCheckbox(page, '针剂', true)
  await setCheckbox(page, '非针剂', true)
  await page.getByRole('button', { name: /查\s*询/ }).first().click()
  results.push(await assertState(page, 'U4-sanleibie-wuweicai', false, true))

  const allOk = results.every(r => r.ok)
  log(`断言结果: ${results.map(r => `${r.state}=${r.ok ? 'PASS' : 'FAIL'}(rows=${r.rows})`).join(', ')}`)
  fs.writeFileSync(path.join(EVIDENCE, 'assertions.json'), JSON.stringify({ allOk, results }, null, 2))
  await browser.close()
  process.exit(allOk ? 0 : 4)
})().catch(e => { console.error('[32948u] fatal:', e); process.exit(1) })
