// 152 直登导出 sessionStorage（token/vuex/userInfo/gatewayPort 等，s: 前缀存 sessionStorage、l: 前缀存 localStorage），供本地壳注入复用登录态。
// 配套 smoke_inject_prod.cjs。口令不在本文件：从 DFHIS_E2E_CREDENTIAL_FILE（0600 格式 KEY=VALUE）运行时读取；导出的 token-dump.json 只落在本地，never 入库/上传。
const fs = require('fs')
const pw = (process.env.PLAYWRIGHT_PATH ? require(process.env.PLAYWRIGHT_PATH) : require('../_portable_e2e_env.cjs').loadPlaywright())
const CRED = process.env.DFHIS_E2E_CREDENTIAL_FILE || require('path').join(require('os').homedir(), '.dfhis-e2e-env')
const DUMP_OUT = process.env.TOKEN_DUMP_OUT || require('path').join(__dirname, 'token-dump.json')
const env = {}
for (const line of fs.readFileSync(CRED, 'utf8').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/)
  if (m) env[m[1]] = m[2].trim()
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
  for (let i = 0; i < 15; i++) {
    await page.waitForTimeout(700)
    const dd = page.locator('.el-select-dropdown:visible li').filter({ hasText: '病历质控' }).first()
    if (await dd.count()) { await dd.click(); break }
    const it = page.locator('.applicationPop .app-item:visible').filter({ hasText: '病历质控' }).first()
    if (await it.count()) { await it.click(); break }
    if (i % 5 === 4) await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  }
  await page.waitForTimeout(800)
  await page.getByRole('button', { name: /登\s*录/ }).first().click()
  await page.waitForTimeout(12000)
  const state = await page.evaluate(() => {
    const s = {}
    for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i); s['s:' + k] = sessionStorage.getItem(k) }
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); s['l:' + k] = localStorage.getItem(k) }
    return s
  })
  const keys = Object.keys(state)
  const dump = {}
  keys.forEach(k => { dump[k] = state[k] })
  fs.writeFileSync(DUMP_OUT, JSON.stringify(dump, null, 1))
  console.log('url-now=', page.url())
  console.log('keys=', keys.map(k => k + '(' + String(state[k]).length + ')').join(' '))
  await browser.close()
})().catch(e => { console.error('FATAL', e && e.message); process.exit(1) })
