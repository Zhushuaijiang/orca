const fs = require('fs')
const pw = (process.env.PLAYWRIGHT_PATH ? require(process.env.PLAYWRIGHT_PATH) : require('../_portable_e2e_env.cjs').loadPlaywright())
const CRED = process.env.DFHIS_E2E_CREDENTIAL_FILE || require('path').join(require('os').homedir(), '.dfhis-e2e-env')
const DUMP_OUT = process.env.TOKEN_DUMP_OUT || require('path').join(__dirname, 'runtime/token-dump.json')
const TARGET_SYSTEM = process.env.TARGET_SYSTEM || /门.*诊医生站/
const env = {}
for (const line of fs.readFileSync(CRED, 'utf8').split('\n')) {
  const match = line.match(/^([A-Z_]+)=(.*)$/)
  if (match) env[match[1]] = match[2].trim()
}

;(async () => {
  const browser = await pw.chromium.launch({ channel: 'chrome', headless: true })
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage()
  await page.goto('http://192.168.1.152:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 60000 })
  await page.getByPlaceholder('请输入账户/账号').fill(env.DFHIS_USERNAME)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(2600)
  await page.getByPlaceholder('请输入您的密码').fill(env.DFHIS_PASSWORD)
  await page.waitForTimeout(1200)
  await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  let selected = false
  for (let i = 0; i < 15; i++) {
    await page.waitForTimeout(700)
    const dropdown = page.locator('.el-select-dropdown:visible li').filter({ hasText: TARGET_SYSTEM }).first()
    if (await dropdown.count()) {
      await dropdown.click()
      selected = true
      break
    }
    const item = page.locator('.applicationPop .app-item:visible').filter({ hasText: TARGET_SYSTEM }).first()
    if (await item.count()) {
      await item.click()
      selected = true
      break
    }
    if (i % 5 === 4) await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  }
  if (!selected) throw new Error(`未找到目标系统：${TARGET_SYSTEM}`)
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: /登\s*录/ }).first().click()
  await page.waitForTimeout(12000)
  if (!page.url().includes('/apps/04')) throw new Error(`登录后未进入门诊医生站，当前路径：${page.url()}`)
  const state = await page.evaluate(() => {
    const values = {}
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i)
      values['s:' + key] = sessionStorage.getItem(key)
    }
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      values['l:' + key] = localStorage.getItem(key)
    }
    return values
  })
  fs.mkdirSync(require('path').dirname(DUMP_OUT), { recursive: true })
  fs.writeFileSync(DUMP_OUT, JSON.stringify(state, null, 1))
  console.log(JSON.stringify({ url: page.url(), exportedKeys: Object.keys(state).length }))
  await browser.close()
})().catch(error => {
  console.error(error.message)
  process.exit(1)
})
