/* DFHIS-32659 患者头住院医师显示本地 UI 验证
 * 栈：本地 dev 三服务（df-web-main :9000 已含修复 / df-web-bui :8034 / df-web-shoumagl :8024）
 * 网关：152 dev（vue.config 代理已指向）
 * 断言：手术安排列表双击住院患者 → 患者头 zyBingRenXx 区域出现「住院医生 <姓名>」
 */
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const EVIDENCE = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32659/evidence')
const USER = process.env.DFHIS_LOGIN_USER || 'DBA'
const PASS = process.env.DFHIS_LOGIN_PASS || ''
const APP_URL = process.env.DFHIS_APP_URL || '/apps/18/ShouShuAnPaiDj?chaXunTs=30&diaoYongCs=4'
const EXEC = path.join(process.env.HOME, 'Library/Caches/ms-playwright/chromium-1243/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')

function log (msg) { console.log(`[32659] ${new Date().toISOString()} ${msg}`) }
async function shot (page, name) {
  const p = path.join(EVIDENCE, `${name}.png`)
  await page.screenshot({ path: p, fullPage: false })
  log(`截图 ${p}`)
  return p
}

;(async () => {
  fs.mkdirSync(EVIDENCE, { recursive: true })
  if (!PASS) { console.error('缺少 DFHIS_LOGIN_PASS'); process.exit(2) }
  const browser = await chromium.launch({ executablePath: EXEC, headless: true, args: ['--no-sandbox', '--window-size=1680,950'] })
  const page = await browser.newPage({ viewport: { width: 1680, height: 950 } })
  // 测试桩：本环境自定义 _ZY_BINGREN_TITLE 无「住院医生」字段，注入仓库默认患者头配置以便可视化断言
  const defaultZy = JSON.parse(fs.readFileSync(path.join(EVIDENCE, 'default-zy-settings.json'), 'utf8'))
  const mockedZy = JSON.stringify({ biaoDanZjkBm: '_ZY_BINGREN_TITLE', biaoDanZjkNr: JSON.stringify(defaultZy) })
  await page.route('**/biaoDanZjk/getPage**', async route => {
    const body = (route.request().postData()) || ''
    if (!body.includes('_ZY_BINGREN_TITLE')) return route.fallback()
    if (process.env.DFHIS_MOCK_ZY === '1') {
      const row = { beiZhu: 'DFHIS-32659 UI验证桩', biaoDanZjkBm: '_ZY_BINGREN_TITLE', biaoDanZjkMc: '住院病人抬头', biaoDanZjkNr: JSON.stringify(defaultZy) }
      const payload = JSON.stringify({ returnCode: 1, returnData: { businessData: null, list: [row] } })
      return route.fulfill({ status: 200, contentType: 'application/json', body: payload })
    }
    return route.fallback()
  })
  page.on('console', m => { if (m.type() === 'error') log(`console.error: ${m.text().slice(0, 200)}`) })

  // 1. 登录页
  await page.goto('http://localhost:9000/', { waitUntil: 'networkidle', timeout: 60000 }).catch(e => log(`goto: ${e.message}`))
  await page.waitForTimeout(2500)
  log(`当前URL ${page.url()}`)
  await shot(page, '01-login-page')

  // 2. 填工号/密码
  const userInput = page.locator('input[placeholder="请输入账户/账号"]').first()
  await userInput.click()
  await userInput.fill(USER)
  await page.locator('input[type="password"]').fill(PASS)
  await shot(page, '02-login-filled')

  // 3. 选择系统（readonly input → 下拉）
  const sysInput = page.locator('input[readonly][placeholder="请选择系统"]').first()
  if (await sysInput.count()) {
    await sysInput.click()
    await page.waitForTimeout(1200)
    await shot(page, '03-system-dropdown')
    // 下拉项：优先包含 云HIS / 手术，否则第一项
    const option = page.locator('li:visible, .df-select-dropdown__item:visible, [class*="dropdown"] li:visible').filter({ hasText: /云HIS|手术|HIS/ }).first()
    const fallback = page.locator('li:visible, .df-select-dropdown__item:visible, [class*="dropdown"] li:visible').first()
    const target = (await option.count()) ? option : fallback
    if (await target.count()) {
      const txt = (await target.textContent() || '').trim()
      log(`选择系统: ${txt}`)
      await target.click()
      await page.waitForTimeout(600)
    } else { log('未发现系统下拉项') }
  }
  await shot(page, '04-before-submit')

  // 4. 提交登录
  await page.getByRole('button', { name: /登\s*录/ }).click()
  await page.waitForTimeout(6000)
  log(`登录后URL ${page.url()}`)
  await shot(page, '05-after-login')

  // 5. 直接打开手术安排及术后登记（全院窗口30天）
  await page.goto(`http://localhost:9000${APP_URL}`, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(e => log(`goto app: ${e.message}`))
  await page.waitForTimeout(12000)
  await shot(page, '06-shoumagl-list')

  // 6. 调整查询时间窗到当月并查询
  const dateInputs = page.locator('input.dx-texteditor-input, .dx-datebox input').all()
  try {
    const boxes = page.locator('.df-datetime-range-picker input:visible, .el-date-editor input:visible, input[placeholder*=时间]:visible')
    const n = await boxes.count()
    log(`日期输入框数量 ${n}`)
    if (n >= 2) {
      await boxes.nth(0).click({ clickCount: 3 })
      await page.keyboard.type('2026-09-01 00:00:00')
      await page.keyboard.press('Enter')
      await boxes.nth(1).click({ clickCount: 3 })
      await page.keyboard.type('2026-09-30 23:59:59')
      await page.keyboard.press('Enter')
      await page.getByRole('button', { name: /查\s*询/ }).click()
      await page.waitForTimeout(6000)
    }
  } catch (e) { log(`日期调整: ${e.message}`) }
  await shot(page, '06-shoumagl-list')

  // 7. 等列表行（含住院医生列值）
  const rows = page.locator('.dx-data-row, .dx-row[role="row"]').filter({ hasText: /\S/ })
  let rowCount = 0
  try { await page.waitForSelector('tr:has-text("测试328")', { timeout: 20000 }); rowCount = await rows.count() } catch (e) { log(`列表等待: ${e.message}`) }
  log(`列表行数 ${rowCount}`)
  if (!rowCount) {
    await shot(page, '07-list-empty')
    await browser.close()
    process.exit(3)
  }

  // 8. 双击含住院医生的首行
  const firstRow = page.locator('tr', { hasText: '测试328' }).last()
  await firstRow.dblclick()
  await page.waitForTimeout(9000)
  await shot(page, '08-patient-opened')

  // 9. 诊断：读患者头组件的设置与医生类型参数
  try {
    const diag = await page.evaluate(() => {
      const el = document.querySelector('.patient-info')
      const vm = el && el.__vue__
      if (!vm) return { err: 'no vm' }
      const zy = vm.zySettings || []
      return {
        menzhenBz: vm.menzhenBz,
        yiShengType: vm.yiShengType,
        zyTitles: zy.map(i => i.title).join('|'),
        zyChildren: zy.map(i => (i.children || []).map(c => c.title).join('+')).join('|'),
        zhuYuanYsXm: vm.patientInfo && vm.patientInfo.zyBingRenXx && vm.patientInfo.zyBingRenXx.zhuYuanYsXm,
        zhuZhiYsXm: vm.patientInfo && vm.patientInfo.zyBingRenXx && vm.patientInfo.zyBingRenXx.zhuZhiYsXm,
        rowZhuYuanYsXm: vm.activePatient && vm.activePatient.bingRenZyXx && vm.activePatient.bingRenZyXx.zhuYuanYsXm
      }
    })
    log(`诊断 ${JSON.stringify(diag)}`)
    fs.writeFileSync(path.join(EVIDENCE, 'patient-info-diag.json'), JSON.stringify(diag, null, 2))
  } catch (e) { log(`诊断失败: ${e.message}`) }

  // 10. 断言患者头住院医生
  const bodyText = await page.evaluate(() => document.body.innerText)
  const m = bodyText.match(/住院医生\s*[:：]\s*([一-龥·]{2,6})/)
  fs.writeFileSync(path.join(EVIDENCE, 'patient-header-text.txt'), bodyText)
  log(`患者头住院医生匹配: ${m ? m[0] : '未命中'}`)
  await browser.close()
  if (m) { log('UI 验证通过'); process.exit(0) }
  log('UI 验证未命中住院医生文案')
  process.exit(4)
})().catch(e => { console.error('[32659] fatal', e); process.exit(1) })
