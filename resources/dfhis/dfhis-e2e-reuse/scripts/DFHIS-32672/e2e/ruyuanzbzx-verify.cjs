/* DFHIS-32672 本地 UI 验证：登录 → 入院准备中心 → 预入院列表 补充检查列 */
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')

const OUT_DIR = path.resolve(__dirname, '../evidence/screenshots')
const BASE = 'http://localhost:9000'
const USER = process.env.E2E_USER || 'DBA'
const PWD = fs.readFileSync(path.resolve(__dirname, '.credential'), 'utf8').trim()

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  const consoleErrors = []
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300))
  })
  page.on('pageerror', err => consoleErrors.push('PAGEERROR: ' + err.message.slice(0, 300)))

  // 1. 登录
  await page.goto(BASE, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(3000)
  const userInput = page.locator('input[placeholder="请输入账户/账号"]').last()
  await userInput.waitFor({ timeout: 20000 })
  await userInput.click()
  await userInput.fill(USER)
  const pwdInput = page.locator('input[placeholder="请输入您的密码"]').first()
  await pwdInput.click()
  await pwdInput.fill(PWD)
  // 系统：点击选择框展开 app-item 列表，选第一项
  await page.locator('input[placeholder="请选择系统"]').click()
  await page.waitForTimeout(1200)
  await page.locator('.app-item').first().click()
  await page.waitForTimeout(800)
  await page.locator('button:has-text("登 录"), button:has-text("登录")').last().click({ timeout: 10000 })
  await page.waitForTimeout(12000)
  console.log('URL after login:', page.url())
  await page.screenshot({ path: path.join(OUT_DIR, 'DFHIS-32672-step3-after-login.png') })
  const token = await page.evaluate(() => sessionStorage.getItem('token'))
  console.log('TOKEN-PRESENT:', !!token)
  if (!token) throw new Error('登录未获取 token')

  // 2. 可能出现院区/工作站选择弹窗，截图并尝试关闭
  await page.screenshot({ path: path.join(OUT_DIR, 'DFHIS-32672-step4-post-login-dialog.png') })

  // 3. 找菜单：入院准备中心 / 住院准备中心
  const menuNames = ['入院准备中心', '住院准备中心']
  let opened = false
  for (const name of menuNames) {
    const m = page.locator(`text=${name}`).first()
    if (await m.count() > 0 && await m.isVisible().catch(() => false)) {
      await m.click()
      opened = true
      break
    }
  }
  console.log('MENU-CLICKED:', opened)
  await page.waitForTimeout(12000)
  await page.screenshot({ path: path.join(OUT_DIR, 'DFHIS-32672-step5-app-page.png') })

  // 4. 若在列表页，切到预入院页签
  const yuRuYuanRadio = page.locator('.df-radio:has-text("预入院"), label:has-text("预入院")').first()
  if (await yuRuYuanRadio.count() > 0) {
    await yuRuYuanRadio.click()
    await page.waitForTimeout(5000)
  }
  // 移除可能的遮罩
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())
  })
  await page.screenshot({ path: path.join(OUT_DIR, 'DFHIS-32672-step6-yuruyuan-list.png') })

  // 5. 断言补充检查列与导入按钮
  const result = await page.evaluate(() => {
    const headers = Array.from(document.querySelectorAll('.dx-datagrid-header-panel td, .dx-datagrid-header-panel th, .dx-header-row td'))
      .map(c => c.textContent.trim())
    const daoRuButtons = Array.from(document.querySelectorAll('.daoRu-button'))
      .map(b => ({ text: b.textContent.trim(), cls: b.className }))
    return { hasBuChongHeader: headers.includes('补充检查'), headersSample: headers.slice(0, 20), daoRuButtons }
  })
  console.log('ASSERT:', JSON.stringify(result))
  fs.writeFileSync(path.join(OUT_DIR, 'DFHIS-32672-assert.json'), JSON.stringify(result, null, 2))
  fs.writeFileSync(path.join(OUT_DIR, 'DFHIS-32672-console-errors.log'), consoleErrors.join('\n') || 'NO-CONSOLE-ERRORS')
  await browser.close()
})().catch(err => {
  console.error('E2E-FAILED:', err.message)
  process.exit(1)
})
