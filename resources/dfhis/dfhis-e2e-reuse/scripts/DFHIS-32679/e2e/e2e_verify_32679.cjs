/* DFHIS-32679 今日出院弹窗住院天数自然日口径 本地 UI 验证（Windows）
 * 栈：本地 dev 三服务（df-web-main :9000 / df-web-bui :8034 / df-web-zhuyuanhsz worktree :8016）
 * 网关：152 dev（vue.config 代理已指向）
 * 断言：护士站病人列表 → 今日出院弹窗「住院天数」= 出院日期-入院日期（自然日，住几晚）
 * 数据：网络层拦截 getChuYuanBingRenXxV2 注入需求截图同款病人（不改库、不依赖 152 数据）
 */
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const EVIDENCE = path.join(__dirname, 'evidence')
const USER = process.env.DFHIS_LOGIN_USER || 'DBA'
const PASS = process.env.DFHIS_LOGIN_PASS || ''
const APP_URL = process.env.DFHIS_APP_URL || '/apps/12/bingRenLieBiao'

// 需求截图病人：赵春洋/班红云为少 1 天的 bug 场景（预期 4），崔园芝为回归不变场景（预期 1）
const STUB_PATIENTS = [
  { bingRenZyId: 'stub-zy-1', dangQianCwBm: '031', zhuYuanHao: '882743', xingMing: '赵春洋', zhuYuanYsXm: '王惠', ruYuanRq: '2026-10-02 10:38:00', chuYuanRq: '2026-10-06 10:33:00', yingErBz: 0 },
  { bingRenZyId: 'stub-zy-2', dangQianCwBm: '2', zhuYuanHao: '848846', xingMing: '崔园芝', zhuYuanYsXm: '段润波', ruYuanRq: '2026-10-05 03:12:00', chuYuanRq: '2026-10-06 10:42:00', yingErBz: 0 },
  { bingRenZyId: 'stub-zy-3', dangQianCwBm: '26', zhuYuanHao: '822770', xingMing: '班红云', zhuYuanYsXm: '王惠', ruYuanRq: '2026-10-02 20:07:00', chuYuanRq: '2026-10-06 10:54:00', yingErBz: 0 }
]

function log (msg) { console.log(`[32679] ${new Date().toISOString()} ${msg}`) }
async function shot (page, name) {
  const p = path.join(EVIDENCE, `${name}.png`)
  await page.screenshot({ path: p, fullPage: false })
  log(`截图 ${p}`)
  return p
}

;(async () => {
  fs.mkdirSync(EVIDENCE, { recursive: true })
  if (!PASS) { console.error('缺少 DFHIS_LOGIN_PASS'); process.exit(2) }
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox', '--window-size=1680,950'] })
  const page = await browser.newPage({ viewport: { width: 1680, height: 950 } })
  // 已知坑：df-utils-message 弹层不自动消失会拦截点击，注入周期清理
  await page.addInitScript(() => {
    setInterval(() => {
      document.querySelectorAll('.df-utils-message-wrapper, .df-utils-message-overlay, .el-message, .v-modal').forEach(el => el.remove())
    }, 800)
  })

  // 网络桩：今日出院列表接口注入截图病人（响应包裹 returnCode/returnData）
  await page.route('**/getChuYuanBingRenXxV2*', async route => {
    const payload = JSON.stringify({ returnCode: 1, returnData: STUB_PATIENTS, returnMessage: 'success' })
    return route.fulfill({ status: 200, contentType: 'application/json', body: payload })
  })
  page.on('console', m => { if (m.type() === 'error') log(`console.error: ${m.text().slice(0, 200)}`) })
  page.on('pageerror', err => log(`pageerror: ${String(err.message).slice(0, 200)}`))

  // 1. 登录
  await page.goto('http://localhost:9000/', { waitUntil: 'networkidle', timeout: 90000 }).catch(e => log(`goto: ${e.message}`))
  await page.waitForTimeout(3000)
  log(`当前URL ${page.url()}`)
  const userInput = page.locator('input[placeholder="请输入账户/账号"]').first()
  await userInput.click()
  await userInput.fill(USER)
  await page.locator('input[type="password"]').fill(PASS)
  const sysInput = page.locator('input[readonly][placeholder="请选择系统"]').first()
  if (await sysInput.count()) {
    await sysInput.click()
    await page.waitForTimeout(1500)
    // 系统面板：点击【120101】病区护士站
    const option = page.locator('li, .df-option, [class*="option"], [class*="system-item"]').filter({ hasText: '病区护士站' }).first()
    const fallback = page.getByText('病区护士站', { exact: false }).last()
    const target = (await option.count()) ? option : fallback
    if (await target.count()) {
      log(`选择系统: ${(await target.textContent() || '').trim()}`)
      await target.click()
      await page.waitForTimeout(800)
    } else {
      log('未找到病区护士站系统项')
      await shot(page, '00-system-panel')
    }
  }
  await page.getByRole('button', { name: /登\s*录/ }).click()
  await page.waitForTimeout(8000)
  log(`登录后URL ${page.url()}`)
  await shot(page, '01-after-login')

  // 2. 打开病区护士站-病人列表
  await page.goto(`http://localhost:9000${APP_URL}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(e => log(`goto app: ${e.message}`))
  await page.waitForTimeout(15000)
  await shot(page, '02-bingren-liebiao')

  // 3. 处理「选择病区」弹窗：选第一个病区并确定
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
  await shot(page, '03-bingqu-selected')

  // 3.5 关闭业务提示弹窗（如“200天内出院未结算”），最多 3 个
  for (let i = 0; i < 3; i++) {
    const confirmDlg = page.locator('.df-dialog__wrapper:visible').filter({ has: page.getByRole('button', { name: /确\s*定/ }) }).first()
    if (!(await confirmDlg.count())) break
    const title = (await confirmDlg.textContent() || '').slice(0, 40)
    await confirmDlg.getByRole('button', { name: /确\s*定/ }).click()
    log(`关闭提示弹窗: ${title}`)
    await page.waitForTimeout(1500)
  }

  // 3.6 若关闭弹窗后跳到了医嘱处理，切回「病人列表」页签
  const brlbTab = page.getByText('病人列表', { exact: true }).first()
  if (await brlbTab.count()) {
    const curBtn = page.getByRole('button', { name: /今日出院/ })
    if (!(await curBtn.count())) {
      await brlbTab.click()
      log('切回病人列表页签')
      await page.waitForTimeout(5000)
    }
  }

  // 4. 等「今日出院」按钮出现（stub 注入 3 人）
  const chuYuanBtn = page.getByRole('button', { name: /今日出院/ }).first()
  try {
    await chuYuanBtn.waitFor({ state: 'visible', timeout: 30000 })
    let btnText = ''
    for (let i = 0; i < 10; i++) {
      btnText = (await chuYuanBtn.textContent() || '').trim()
      if (/今日出院 [1-9]/.test(btnText)) break
      await page.waitForTimeout(1500)
    }
    log(`今日出院按钮: ${btnText}`)
  } catch (e) {
    log(`今日出院按钮未出现: ${e.message}`)
    await shot(page, '04-btn-missing')
    await browser.close()
    process.exit(3)
  }

  // 4. 打开弹窗
  await chuYuanBtn.click()
  await page.waitForTimeout(3000)
  await shot(page, '05-chuyuan-dialog')

  // 5. 断言住院天数（自然日口径）
  const expect = [['赵春洋', '4'], ['班红云', '4'], ['崔园芝', '1']]
  let failed = 0
  for (const [name, days] of expect) {
    const row = page.locator('.dx-data-row, tr[role="row"]').filter({ hasText: name }).first()
    if (!(await row.count())) {
      log(`FAIL 未找到 ${name} 行`)
      failed++
      continue
    }
    const cells = await row.locator('td').allTextContents()
    log(`${name} 行: [${cells.map(t => t.trim()).join(' | ')}]`)
    // 列顺序: 序号/床位/住院号/姓名/住院天数/...
    const actual = (cells[4] || '').trim()
    if (actual !== days) {
      log(`FAIL ${name} 住院天数期望 ${days} 实际 ${actual}`)
      failed++
    } else {
      log(`PASS ${name} 住院天数 = ${days}`)
    }
  }
  await shot(page, '06-final-dialog')

  await browser.close()
  if (failed) {
    console.error(`DFHIS-32679 UI 验证失败 ${failed} 项`)
    process.exit(4)
  }
  console.log('DFHIS-32679 UI 验证全部通过：住院天数按住几晚(自然日)统计')
})().catch(e => { console.error(e); process.exit(1) })
