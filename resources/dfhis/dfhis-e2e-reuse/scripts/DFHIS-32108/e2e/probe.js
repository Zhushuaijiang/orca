const {chromium} = require('playwright-core')

;(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || undefined,
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-sandbox'],
    headless: false
  })
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  page.on('console', m => console.log('[console]', m.type(), m.text().slice(0, 200)))
  const pwd = require('fs').readFileSync(require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32108/e2e/.e2e_password'), 'utf8')
  await page.goto('http://192.168.1.151:8015', {waitUntil: 'domcontentloaded'})
  await page.waitForTimeout(5000)
  // Inject grayDebug
  await page.evaluate(() => {
    sessionStorage.setItem('devDebug', 'test')
    sessionStorage.setItem('df-web-menzhenysz', '//localhost:8023')
  })
  await page.reload({waitUntil: 'domcontentloaded'})
  await page.waitForTimeout(5000)
  // Fill account
  try {
    const acc = await page.$('input[placeholder*="工号"], input[placeholder*="账号"], input[type="text"]:visible')
    if (acc) {
      await acc.fill('DBA')
      await page.keyboard.press('Tab')
      await page.waitForTimeout(2000)
    }
  } catch (e) { console.log('acc fill err', e.message) }
  // Fill password
  try {
    const pw = await page.$('input[type="password"]')
    if (pw) { await pw.fill(pwd); await page.keyboard.press('Enter') }
  } catch (e) { console.log('pw fill err', e.message) }
  await page.waitForTimeout(8000)
  // Dump visible app-like text
  const texts = await page.evaluate(() => {
    const out = []
    document.querySelectorAll('li, .app-item, [class*="app"], [class*="system"]').forEach(el => {
      const t = (el.innerText || '').trim()
      if (t && t.length > 0 && t.length < 60) out.push(t)
    })
    return [...new Set(out)].slice(0, 60)
  })
  console.log('=== TEXTS ===')
  texts.forEach(t => console.log(JSON.stringify(t)))
  await page.screenshot({path: require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32108/e2e/probe.png'), fullPage: true})
  await browser.close()
})().catch(e => { console.error(e); process.exit(1) })