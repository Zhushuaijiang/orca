const path = require('path')
const fs = require('fs')
const { chromium } = require('playwright-core')

const baseUrl = process.env.UI_BASE_URL || 'http://127.0.0.1:9000'
const evidenceDir = path.resolve(__dirname, '../evidence/screenshots')
fs.mkdirSync(evidenceDir, { recursive: true })

const cred = fs.readFileSync(path.resolve(__dirname, '.cred.env'), 'utf8')
  .trim().split('\n').reduce((acc, line) => {
    const [k, v] = line.split('=')
    acc[k] = v
    return acc
  }, {})

const dump = (page, name) => page.evaluate(() => document.body.innerText.slice(0, 3000))
  .then(t => fs.writeFileSync(path.join(evidenceDir, name), t))

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1720, height: 960 } })
  const consoleErrors = []
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message))

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(5000)
  await page.fill('input[placeholder="请输入账户/账号"]', cred.LOGIN_USER)
  await page.fill('input[placeholder="请输入您的密码"]', cred.UNIVERSAL_PWD)
  await page.click('input[placeholder="请选择系统"]')
  await page.waitForTimeout(1200)
  await page.click('li:has-text("【370101】医技管理")')
  await page.waitForTimeout(800)
  await page.screenshot({ path: path.join(evidenceDir, '03-before-login.png') })
  await page.click('button:has-text("登 录"), .login-btn:has-text("登 录"), button:has-text("登录")')
  await page.waitForTimeout(12000)
  await page.screenshot({ path: path.join(evidenceDir, '04-after-login.png'), fullPage: false })
  await dump(page, '04-after-login-dom.txt')
  fs.writeFileSync(path.join(evidenceDir, 'console-errors-login.txt'), consoleErrors.join('\n') || '(none)')
  console.log('url:', page.url())
  await browser.close()
  console.log('login step done')
})().catch(e => { console.error('E2E FAILED:', e.message); process.exit(1) })
