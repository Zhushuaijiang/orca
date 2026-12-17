/* [已过时 2026-11-04] 本脚本的断言 B"全不勾=仅药品"基于替换语义，该语义已被用户裁决推翻并改为并集
 * （全不勾=全部行含卫材）。断言口径作废，勿直接复用跑并集代码——会把正确行为判 FAIL。
 * 并集四场景正本：同目录 e2e_verify_32948_union.cjs（U1 全不勾=7行含卫材 / U2 四框全选=全部 /
 * U3 仅卫材=4卫材 / U4 三类别不勾卫材=仅药品）。本文件仅保留登录/选病区/菜单导航配方参考。
 */
/* DFHIS-32948 药品请领-病区未发药品 卫材过滤 本地 UI 验证
 * 栈：本地 dev 三服务（df-web-main :9000 / df-web-bui :8034 / df-web-zhuyuanhsz 需求 worktree :8016）
 * 网关：152 dev（vue.config 代理已指向）
 * 桩：canShuXxWh/getList(医嘱_针剂类型=24|25) + getListYiQingLingiWeiFaYao(塔城截图同款混合数据)
 * 断言：三状态 —— A 三类别全勾卫材不勾(报障场景)=仅药品；B 全不勾=仅药品；C 仅勾卫材=仅卫材
 * 配方复用：dfhis-e2e-reuse scripts/DFHIS-32679/e2e/e2e_verify_32679.cjs（登录+选病区）
 */
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32918/e2e/node_modules/playwright-core')

const EVIDENCE = path.join(__dirname, 'evidence')
const USER = process.env.DFHIS_USERNAME || 'DBA'
const PASS = process.env.DFHIS_PASSWORD || ''
const APP_URL = '/apps/12/yaoPinQingLing'

// 桩数据：塔城 DFHIS-32948 截图同款混合行（4 卫材 + 大输液 + 针剂 + 非针剂）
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

function log (msg) { console.log(`[32948] ${new Date().toISOString()} ${msg}`) }
async function shot (page, name) {
  const p = path.join(EVIDENCE, `${name}.png`)
  await page.screenshot({ path: p, fullPage: false })
  log(`截图 ${p}`)
  return p
}

// 右侧请领表格：按表头文本定位（避开左侧病人列表表格），药品名称/规格 = 第 4 个 td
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

async function assertState (page, state, expectWeicai, expectYaopin) {
  const names = await readRows(page)
  const joined = names.join(' | ')
  const weicaiLeak = WEICAI_ROWS.filter(w => joined.includes(w.yaoPinMc))
  const yaopinHit = YAOPIN_ROWS.filter(y => joined.includes(y.yaoPinMc))
  log(`[${state}] 行数=${names.length} 药品命中=${yaopinHit.length}/3 卫材命中=${weicaiLeak.length}/4`)
  log(`[${state}] 行明细: ${joined.slice(0, 260)}`)
  const ok = expectWeicai ? weicaiLeak.length === 4 : weicaiLeak.length === 0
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

  // 桩 1：参数 医嘱_针剂类型=24|25（其余参数回空，保证泛化安全）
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
  page.on('pageerror', err => log(`pageerror: ${String(err.message).slice(0, 160)}`))

  // 1. 登录（复用 32679 配方）
  await page.goto('http://localhost:9000/', { waitUntil: 'networkidle', timeout: 90000 }).catch(e => log(`goto: ${e.message}`))
  await page.waitForTimeout(3000)
  const userInput = page.locator('input[placeholder="请输入账户/账号"]').first()
  await userInput.click()
  await userInput.fill(USER)
  await page.locator('input[type="password"]').fill(PASS)
  // 系统列表经 getYongHuYuanQuYyList 异步加载，需等 XHR 完成再开面板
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
  await shot(page, '32948-01-after-login')

  // 2. 打开 药品请领
  await page.goto(`http://localhost:9000${APP_URL}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(e => log(`goto app: ${e.message}`))
  await page.waitForTimeout(15000)
  await shot(page, '32948-02-yao-pin-qing-ling')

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

  // 4. 打开 药品请领 页签：关闭弹窗后可能落在医嘱处理，走顶部 菜单 面板导航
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
    // 页签 label 渲染可能带空白，退回模糊匹配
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

  // 5. 左侧病人列表（含"在院状态"表头的 dx 表格）勾选第一位病人（触发 bingRenZyIds watch -> 查询）
  const leftGrid = page.locator('.dx-datagrid').filter({ hasText: '在院状态' }).first()
  const patientBox = leftGrid.locator('.dx-data-row').first().locator('.dx-checkbox, .dx-checkbox-icon, td').first()
  if (await patientBox.count()) {
    await patientBox.click()
    log('已勾选左侧第一位病人')
    await page.waitForTimeout(4000)
  } else {
    log('左侧未找到病人复选框（病区可能无在院病人），查询将不触发')
    await shot(page, '32948-91-no-patient')
  }
  await shot(page, '32948-03-tab-ready')

  // 6. 状态 A（报障场景）：勾 大输液+针剂+非针剂，卫材不勾 → 查询 → 应仅药品
  const results = []
  await setCheckbox(page, '大输液', true)
  await setCheckbox(page, '针剂', true)
  await setCheckbox(page, '非针剂', true)
  await setCheckbox(page, '卫材', false)
  await page.getByRole('button', { name: /查\s*询/ }).first().click()
  results.push(await assertState(page, 'A-baozhang-sanleiquan-gou', false, true))

  // 7. 状态 B：三类别全不勾 → 查询 → 应仅药品
  await setCheckbox(page, '大输液', false)
  await setCheckbox(page, '针剂', false)
  await setCheckbox(page, '非针剂', false)
  await page.getByRole('button', { name: /查\s*询/ }).first().click()
  results.push(await assertState(page, 'B-quan-bu-gou', false, true))

  // 8. 状态 C：仅勾 卫材 → 查询 → 应仅卫材
  await setCheckbox(page, '卫材', true)
  await page.getByRole('button', { name: /查\s*询/ }).first().click()
  results.push(await assertState(page, 'C-jian-weicai', true, false))

  const allOk = results.every(r => r.ok)
  log(`断言结果: ${results.map(r => `${r.state}=${r.ok ? 'PASS' : 'FAIL'}(rows=${r.rows})`).join(', ')}`)
  fs.writeFileSync(path.join(EVIDENCE, 'assertions.json'), JSON.stringify({ allOk, results }, null, 2))
  await browser.close()
  process.exit(allOk ? 0 : 4)
})().catch(e => { console.error('[32948] fatal:', e); process.exit(1) })
