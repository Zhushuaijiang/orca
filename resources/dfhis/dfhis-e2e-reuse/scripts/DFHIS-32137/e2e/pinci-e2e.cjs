// DFHIS-32137 频次信息页查询显示优化 E2E：
// 9000门户(临时worktree) + 本地worktree子应用8033 + df-web-bui 8034，代理152网关
// 断言：查询区新控件（院区/启停用标志/频次类型/使用范围复选）、顺序号列位于状态左侧、
//       pageList 请求携带新参数（zuoFeiBz/pinCiLx/yuanQuId/使用范围OR语义）
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const BASE = process.env.E2E_BASE || 'http://localhost:9000'
const SHOTS = path.resolve(__dirname, 'screenshots')
const PASSWORD = (process.env.E2E_PASSWORD || fs.readFileSync(path.resolve(__dirname, '.credential'), 'utf8')).trim()
const results = { pageListRequests: [], consoleErrors: [], checks: {} }

async function main () {
  fs.mkdirSync(SHOTS, { recursive: true })
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `DFHIS-32137-${name}.png`), fullPage: false })
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1760, height: 1000 } })
  const page = await context.newPage()
  page.on('pageerror', e => { results.consoleErrors.push(e.message.slice(0, 200)) })
  page.on('console', m => { if (m.type() === 'error') results.consoleErrors.push(m.text().slice(0, 200)) })
  page.on('request', req => {
    if (req.url().includes('/gy-jichufw/pinCi/pageList')) results.pageListRequests.push(req.url().replace(BASE, ''))
  })

  // ---- 登录 ----
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  const inputs = page.locator('input')
  await inputs.nth(0).fill(process.env.E2E_ACCOUNT || 'DBA11')
  await inputs.nth(1).fill(PASSWORD)
  await inputs.nth(2).click()
  await page.waitForTimeout(2500)
  await page.getByText('基础配置管理系统', { exact: false }).first().click()
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  console.log('[ok] 已提交登录，等待院区/应用选择或门户加载…')

  // ---- 登录后可能出现 院区/应用选择视图：点选 主数据管理 应用 ----
  const appDeadline = Date.now() + 120000
  while (Date.now() < appDeadline) {
    const appCard = page.getByText('主数据管理', { exact: false }).first()
    if (await appCard.isVisible().catch(() => false)) {
      await appCard.click().catch(() => {})
      await page.waitForTimeout(2000)
      // 若点击后仍在选择视图（卡片式需双击），补一次双击
      if (await appCard.isVisible().catch(() => false)) { await appCard.dblclick().catch(() => {}); await page.waitForTimeout(2000) }
      console.log('[ok] 已选择主数据管理应用')
      break
    }
    const pinCi = page.getByText('频次信息', { exact: false }).first()
    if (await pinCi.isVisible().catch(() => false)) break
    await page.waitForTimeout(1500)
  }

  // ---- 等频次信息入口出现：打开菜单抽屉后直接点 频次信息 ----
  let pinCiSeen = false
  const navDeadline = Date.now() + 180000
  while (Date.now() < navDeadline && !pinCiSeen) {
    pinCiSeen = await page.getByText('频次信息', { exact: true }).first().isVisible().catch(() => false)
    if (!pinCiSeen) {
      const menuBtn = page.getByText('菜单', { exact: true }).first()
      if (await menuBtn.isVisible().catch(() => false)) { await menuBtn.click().catch(() => {}); await page.waitForTimeout(2500) }
      // 抽屉打开后再探一次（抽屉内的 频次信息 节点）
      pinCiSeen = await page.getByText('频次信息', { exact: true }).first().isVisible().catch(() => false)
    }
    await page.waitForTimeout(1500)
  }
  if (!pinCiSeen) { await shot(page, '90-no-pinci-entry'); throw new Error('频次信息入口未出现') }
  await page.getByText('频次信息', { exact: true }).first().click()
  console.log('[ok] 已进入频次信息页')

  // ---- 等表格行 ----
  const gridDeadline = Date.now() + 90000
  while (Date.now() < gridDeadline) {
    if (await page.locator('.dx-data-row').count() > 0) break
    await page.waitForTimeout(1500)
  }
  await page.waitForTimeout(2000)

  // ---- 断言1：查询区新控件 ----
  const searchBar = page.locator('.df-search-bar').first()
  await searchBar.waitFor({ timeout: 30000 })
  const barText = await searchBar.innerText()
  results.checks.hasYuanQu = barText.includes('院区')
  results.checks.hasQiTingYong = barText.includes('启停用标志')
  results.checks.hasPinCiLx = barText.includes('频次类型')
  results.checks.hasShiYongFw = barText.includes('使用范围')
  console.log('[check] 查询区控件:', JSON.stringify(results.checks))

  // ---- 断言2：表格列头顺序（顺序号在状态左侧，限定频次页网格 .pinCiXxPage） ----
  const gridSel = '.pinCiXxPage'
  const headers = await page.locator(`${gridSel} .dx-header-row th, ${gridSel} .dx-header-row td`).allInnerTexts()
  const rawCols = headers.map(t => t.trim())
  const idxShunXu = rawCols.findIndex(c => c.includes('顺序号'))
  const idxZhuangTai = rawCols.findIndex(c => c.includes('状态'))
  results.checks.headers = rawCols.filter(Boolean).slice(0, 8)
  results.checks.shunXuLeftOfStatus = idxShunXu !== -1 && idxZhuangTai !== -1 && idxShunXu < idxZhuangTai
  // 顺序号列有值：状态单元格（正常/停用）左侧相邻 td 应为纯数字
  const rowTds = await page.locator(`${gridSel} .dx-data-row`).first().locator('td').allInnerTexts().catch(() => [])
  const idxStatusCell = rowTds.findIndex(t => /正常|停用/.test((t || '').trim()))
  const shunXuCell = idxStatusCell > 0 ? (rowTds[idxStatusCell - 1] || '').trim() : ''
  results.checks.firstRowCells = rowTds.map(t => (t || '').trim()).filter(Boolean).slice(0, 5)
  results.checks.shunXuCellValue = shunXuCell
  results.checks.shunXuHasValue = /^\d+$/.test(shunXuCell)
  console.log('[check] 列头:', rawCols.filter(Boolean).slice(0, 8).join('|'), '顺序号值:', shunXuCell)
  await shot(page, '10-default')

  // ---- 断言3：下拉选项（院区列表来自 yuanQuGl/getAll；启停用/频次类型选项） ----
  const selectIn = (label) => searchBar.locator(`.df-search-bar-item:has-text("${label}")`).locator('.df-select').first()
  await selectIn('院区').click()
  await page.waitForTimeout(800)
  const yqOptions = await page.locator('.df-select-dropdown:visible .df-select-dropdown__item, .el-select-dropdown:visible .el-select-dropdown__item').allInnerTexts().catch(() => [])
  results.checks.yuanQuOptions = yqOptions.map(t => t.trim()).filter(Boolean).slice(0, 6)
  console.log('[check] 院区下拉:', results.checks.yuanQuOptions.join(','))
  await shot(page, '20-yuanqu-dropdown')
  await page.keyboard.press('Escape')

  await selectIn('频次类型').click()
  await page.waitForTimeout(800)
  const lxOptions = await page.locator('.df-select-dropdown:visible .df-select-dropdown__item, .el-select-dropdown:visible .el-select-dropdown__item').allInnerTexts().catch(() => [])
  results.checks.pinCiLxOptions = lxOptions.map(t => t.trim()).filter(Boolean)
  console.log('[check] 频次类型下拉:', results.checks.pinCiLxOptions.join(','))
  await page.keyboard.press('Escape')

  await selectIn('启停用标志').click()
  await page.waitForTimeout(800)
  const ztOptions = await page.locator('.df-select-dropdown:visible .df-select-dropdown__item, .el-select-dropdown:visible .el-select-dropdown__item').allInnerTexts().catch(() => [])
  results.checks.zuoFeiOptions = ztOptions.map(t => t.trim()).filter(Boolean)
  console.log('[check] 启停用标志下拉:', results.checks.zuoFeiOptions.join(','))
  await page.keyboard.press('Escape')

  // ---- 断言4：修改筛选并发起带参请求 ----
  const pickOption = async (label, optionText) => {
    await selectIn(label).click()
    await page.waitForTimeout(600)
    await page.locator('.df-select-dropdown:visible .df-select-dropdown__item, .el-select-dropdown:visible .el-select-dropdown__item', { hasText: optionText }).first().click()
    await page.waitForTimeout(1800)
  }
  results.pageListRequests = []
  await pickOption('启停用标志', '启用')
  await pickOption('频次类型', '临时')
  const yqOpt = (results.checks.yuanQuOptions.find(o => o && o !== '全部') || '')
  if (yqOpt) await pickOption('院区', yqOpt)
  await shot(page, '30-filters-applied')

  // 使用范围：取消 住院、急诊，仅留门诊
  const fwItem = searchBar.locator('.df-search-bar-item', { hasText: '使用范围' }).first()
  results.pageListRequests = []
  await fwItem.getByText('住院', { exact: true }).click()
  await page.waitForTimeout(1500)
  await fwItem.getByText('急诊', { exact: true }).click()
  await page.waitForTimeout(2000)
  await shot(page, '40-scope-menzhen-only')

  const lastReq = results.pageListRequests[results.pageListRequests.length - 1] || ''
  results.checks.lastRequest = lastReq
  results.checks.reqZuoFeiBz = lastReq.includes('zuoFeiBz=0') ? '0' : null
  results.checks.reqPinCiLx = lastReq.includes('pinCiLx=2') ? '2' : null
  results.checks.reqYuanQuId = /[?&]yuanQuId=[^&]+/.test(lastReq)
  results.checks.reqScope = {
    menzhen: lastReq.includes('menZhenSy=1'),
    zhuyuan: lastReq.includes('zhuYuanSy=0'),
    jizhen: lastReq.includes('jiZhenSy=0')
  }
  console.log('[check] 最后请求:', lastReq)

  // 噪声过滤：门户临时栈/环境既有错误（WebSocket探测、PatientInfo caiDanId、qiankun 预取其它应用失败、
  // CORS 到 152/132 生产入口、runtime.js、$router、事件监听、Permissions policy）均与本次改动无关；
  // 只保留与本页面相关的错误（pinCi/zhushuju/df-ui/vue 渲染错误）
  const noisePatterns = ['ERR_CONNECTION_REFUSED', 'Permissions policy', 'PatientInfo', 'caiDanId',
    'qiankun', 'import-html-entry', 'CORS', 'ERR_FAILED', 'Failed to fetch', 'runtime.js',
    '$router', '事件监听', 'yewugymk']
  const relevantErrors = results.consoleErrors.filter(e => !noisePatterns.some(p => e.includes(p)))
  results.checks.relevantConsoleErrors = relevantErrors

  const ok = results.checks.hasYuanQu && results.checks.hasQiTingYong && results.checks.hasPinCiLx && results.checks.hasShiYongFw &&
    results.checks.shunXuLeftOfStatus && results.checks.shunXuHasValue &&
    results.checks.reqZuoFeiBz === '0' && results.checks.reqPinCiLx === '2' && !!results.checks.reqYuanQuId &&
    results.checks.reqScope.menzhen === true && results.checks.reqScope.zhuyuan === true && results.checks.reqScope.jizhen === true &&
    (results.checks.zuoFeiOptions.join(',')).includes('全部') && (results.checks.zuoFeiOptions.join(',')).includes('停用') &&
    (results.checks.pinCiLxOptions.join(',')).includes('必要时') && relevantErrors.length === 0

  results.overall = ok ? 'PASS' : 'FAIL'
  console.log('[RESULT]', JSON.stringify({ overall: results.overall, checks: results.checks, consoleErrors: results.consoleErrors.slice(0, 5) }, null, 1))
  fs.writeFileSync(path.resolve(__dirname, 'pinci-e2e-result.json'), JSON.stringify(results, null, 2))
  await browser.close()
  process.exit(ok ? 0 : 1)
}

main().catch(e => { console.error('[FATAL]', e.message); process.exit(1) })
