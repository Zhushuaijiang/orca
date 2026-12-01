/**
 * DFHIS-32723 输液管理「费用录入/病历夹」按钮 UI 验证
 * 152 环境（192.168.1.151:8015）真实登录 + devDebug 子应用覆盖加载本地构建产物。
 * 用法：
 *   node e2e/verify-buttons.cjs
 * 环境变量：
 *   DFHIS_BASE_URL   默认 http://192.168.1.151:8015/
 *   DFHIS_USERNAME   默认 DBA
 *   DFHIS_PASSWORD   默认 123
 *   LOCAL_ENTRY      默认 http://localhost:8023/
 *   SHOT_DIR         截图输出目录，默认 ../evidence/screenshots
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const localEntry = process.env.LOCAL_ENTRY || 'http://localhost:8023/'
const shotDir = process.env.SHOT_DIR || path.resolve(__dirname, '../evidence/screenshots')
const username = process.env.DFHIS_USERNAME || 'DBA'
const password = process.env.DFHIS_PASSWORD ||
  fs.readFileSync(path.join(require('node:os').homedir(), '.dfhis_152_e2e_pwd'), 'utf8').trim()

fs.mkdirSync(shotDir, { recursive: true })

async function shot (page, name) {
  const file = path.join(shotDir, `${name}.png`)
  await page.screenshot({ path: file, fullPage: false })
  console.log(`[shot] ${file}`)
}

async function main () {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-web-security', '--disable-features=BlockInsecurePrivateNetworkRequests']
  })
  const context = await browser.newContext({ viewport: { width: 1680, height: 950 }, ignoreHTTPSErrors: true })
  await context.addInitScript(({ entry }) => {
    window.chrome = { ...window.chrome, isDfHisLauncherStart: false }
    window.sessionStorage.setItem('devDebug', 'test')
    window.sessionStorage.setItem('df-web-pishisy', entry)
  }, { entry: localEntry })
  const page = await context.newPage()
  page.on('pageerror', err => console.log('[pageerror]', String(err).slice(0, 300)))
  const localHits = []
  page.on('response', resp => { if (resp.url().startsWith(localEntry)) localHits.push(`${resp.status()} ${resp.url().replace(localEntry, '/')}`) })

  // 登录并选择系统
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.getByPlaceholder(/账户|账号/).first().fill(username)
  await page.getByPlaceholder(/密码/).first().fill(password)
  await page.getByPlaceholder('请选择系统').first().click()
  const systemOption = page.locator('li:visible').filter({ hasText: '门诊护士站' }).last()
  await systemOption.waitFor({ state: 'visible', timeout: 30_000 })
  await systemOption.click()
  await page.locator('button:visible').filter({ hasText: /登\s*录/ }).last().click()
  await page.locator(':text-is("菜单"):visible').last().waitFor({ state: 'visible', timeout: 90_000 })

  // 科室选择弹窗（如有）：过滤并选有输液数据的科室
  const ksName = process.env.KS_NAME || '门诊病房综合药房'
  async function ensureDepartment () {
    for (let attempt = 0; attempt < 3; attempt++) {
      const deptDialog = page.locator('.df-dialog__wrapper:visible').filter({ hasText: '选择科室' }).last()
      const needsDepartment = await deptDialog.waitFor({ state: 'visible', timeout: 8_000 }).then(() => true).catch(() => false)
      if (!needsDepartment) break
      await deptDialog.getByPlaceholder('请输入名称或者拼音码过滤').fill(ksName)
      await page.waitForTimeout(1000)
      await deptDialog.getByText(ksName, { exact: true }).last().click()
      await page.waitForTimeout(500)
      await deptDialog.locator('button:visible').filter({ hasText: /确\s*定/ }).last().click()
      await page.waitForTimeout(2500)
      const stillOpen = await deptDialog.isVisible().catch(() => false)
      console.log(`[check] 科室选择第${attempt + 1}次，弹窗仍开: ${stillOpen}`)
      if (!stillOpen) break
    }
  }
  await ensureDepartment()

  // 打开输液管理菜单（32253 已验证路径）
  await page.locator(':text-is("菜单"):visible').last().click()
  const infusionMenu = page.locator(':text-is("输液管理"):visible').last()
  await infusionMenu.waitFor({ state: 'visible', timeout: 30_000 })
  await infusionMenu.scrollIntoViewIfNeeded()
  await infusionMenu.click()
  await page.waitForFunction(() => {
    const container = document.querySelector('#apps-27')
    const root = container && container.querySelector('#micro-app')
    return Boolean(container && root && container.getBoundingClientRect().width > 0 && root.childElementCount > 0)
  }, null, { timeout: 90_000 })

  // 本地子应用挂载校验
  const zhiXingBtn = page.locator('#apps-27').getByRole('button', { name: /执行.*卡/ }).first()
  await zhiXingBtn.waitFor({ state: 'visible', timeout: 60_000 })
  await page.waitForTimeout(2000)
  console.log('[check] 本地资源命中数:', localHits.length)
  console.log(localHits.slice(0, 10).join('\n'))
  await ensureDepartment()
  await shot(page, '00-页面加载后')

  const feiYongBtn = page.locator('#apps-27').getByRole('button', { name: '费用录入', exact: true }).first()
  const bingLiJiaBtn = page.locator('#apps-27').getByRole('button', { name: '病历夹', exact: true }).first()
  await feiYongBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await bingLiJiaBtn.waitFor({ state: 'visible', timeout: 15_000 })
  await shot(page, '01-输液管理-新按钮')

  // 场景1：未选择患者点「费用录入」→ 提示"请选择患者"
  await feiYongBtn.click()
  const toast1 = page.locator('.df-message:visible, .el-message:visible').filter({ hasText: '请选择患者' }).last()
  await toast1.waitFor({ state: 'visible', timeout: 8_000 })
  await shot(page, '02-未选患者-提示请选择患者')
  await toast1.screenshot({ path: path.join(shotDir, '02b-toast-请选择患者.png') }).catch(() => {})
  console.log('[check] 未选患者提示文本:', (await toast1.innerText()).trim())
  await page.waitForTimeout(3500)

  // 场景2：读卡输入就诊卡号定位患者 → 点「费用录入」（有输液卡直接打开/无卡弹就诊选择）
  const cardInput = page.locator('#apps-27').getByPlaceholder(/请输入就诊卡号或姓名/).first()
  await cardInput.fill(process.env.TEST_JIU_ZHEN_KH || '200018219')
  await cardInput.press('Enter')
  await page.waitForTimeout(5000)
  await shot(page, '03-读卡定位患者')
  await feiYongBtn.click()
  await page.waitForTimeout(5000)
  await shot(page, '03-选中患者-费用录入')

  // 无输液卡时弹就诊记录选择框：选中第一行并确定
  const jzDialog = page.locator('.df-dialog__wrapper:visible').filter({ hasText: '就诊卡号' }).last()
  if (await jzDialog.isVisible().catch(() => false)) {
    console.log('[check] 就诊记录选择框已弹出')
    await jzDialog.locator('.df-table__body tr:visible, .el-table__body tr:visible').first().click()
    await page.waitForTimeout(500)
    await jzDialog.locator('button:visible').filter({ hasText: /确\s*定/ }).last().click()
    await page.waitForTimeout(6000)
    await shot(page, '03c-就诊选择后费用录入')
  }

  const childDialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '费用录入' }).first()
  const feeEntryOpened = await childDialog.isVisible().catch(() => false)
  console.log(`[check] 费用录入弹层打开: ${feeEntryOpened}`)
  if (feeEntryOpened) {
    const closeBtn = childDialog.locator('.df-dialog__headerbtn, .el-dialog__headerbtn, [aria-label="Close"]').first()
    if (await closeBtn.isVisible().catch(() => false)) await closeBtn.click()
    await page.waitForTimeout(1500)
    const stillOpen = await childDialog.isVisible().catch(() => false)
    console.log(`[check] 费用录入弹层关闭: ${!stillOpen}`)
  }

  // 场景3：点「病历夹」（152 未配置病历夹URI时提示"病历夹URL为空！"，配置则弹新窗口）
  const popupPromise = context.waitForEvent('page', { timeout: 8_000 }).catch(() => null)
  await bingLiJiaBtn.click()
  const popup = await popupPromise
  await page.waitForTimeout(2000)
  await shot(page, '04-病历夹点击')
  console.log(`[check] 病历夹新窗口: ${popup ? popup.url() : '无（可能提示URL为空或按就诊打开失败）'}`)
  if (popup) await popup.close()

  await browser.close()
  console.log('E2E 完成')
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
