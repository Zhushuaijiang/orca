// 152 登录诊断：只读，登录 DBA，选 VTE 系统，记录点击登录后 45 秒内的 URL/portal 可见性/控制台/关键接口。
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')
const base = process.env.DFHIS_BASE_URL || 'http://192.168.1.152:8015'
const workItem = process.env.TEST_WORK_ITEM_ID || 'VTE-152-DIAG'
const out = path.posix.join(process.env.TEST_ARTIFACT_ROOT || '/artifacts', workItem)
const evidenceDir = path.posix.join(out, 'evidence')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const diag = { base, console: [], pageErrors: [], api: [], timeline: [] }

async function chooseVteSystem(page) {
  await page.getByPlaceholder(/请选择系统/).first().click({ force: true })
  for (let i = 0; i < 30; i++) {
    await wait(700)
    for (const selector of [
      '.applicationPop .app-item:visible',
      '.el-select-dropdown:visible li, .df-select-dropdown:visible li'
    ]) {
      const item = page.locator(selector).filter({ hasText: 'VTE防治管理' }).first()
      if (await item.isVisible().catch(() => false)) {
        await item.click()
        return true
      }
    }
    if (i % 8 === 7) await page.getByPlaceholder(/请选择系统/).first().click({ force: true }).catch(() => {})
  }
  return false
}

;(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  })
  try {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
    context.setDefaultTimeout(20000)
    const page = await context.newPage()
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') diag.console.push(m.type() + ': ' + m.text().slice(0, 300)) })
    page.on('pageerror', (e) => diag.pageErrors.push(String(e && e.message || e).slice(0, 400)))
    page.on('response', (r) => {
      const u = r.url()
      if (/login|denglu|token|userInfo|caidan|menu/i.test(u)) diag.api.push({ url: u.slice(0, 200), status: r.status() })
    })
    await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 90000 })
    await page.getByPlaceholder(/请输入(账户|账号)/).first().fill(process.env.DFHIS_USERNAME || 'DBA')
    await page.getByPlaceholder(/请输入.*密码/).first().fill(process.env.DFHIS_PASSWORD || '')
    diag.systemSelected = await chooseVteSystem(page)
    diag.beforeClick = { url: page.url(), buttons: await page.getByRole('button').allTextContents().catch(() => []) }
    await page.getByRole('button', { name: /登\s*录/ }).first().click()
    for (let i = 0; i < 15; i++) {
      await wait(3000)
      const snap = await page.evaluate(() => {
        const portal = document.querySelector('.portal')
        const body = document.body ? document.body.innerText.replace(/\s+/g, ' ').slice(0, 200) : ''
        return {
          url: location.href,
          portal: portal ? (getComputedStyle(portal).display + '/' + portal.offsetWidth + 'x' + portal.offsetHeight) : null,
          body
        }
      }).catch((e) => ({ error: String(e).slice(0, 200) }))
      diag.timeline.push({ t: (i + 1) * 3, ...snap })
      if (snap.portal && !snap.portal.startsWith('none')) break
    }
    await page.screenshot({ path: path.posix.join(evidenceDir, 'login-diag.png'), fullPage: false }).catch(() => {})
    diag.ok = true
  } catch (e) {
    diag.error = String(e && e.stack || e).slice(0, 800)
  } finally {
    fs.writeFileSync(path.posix.join(evidenceDir, 'login-diag.json'), JSON.stringify(diag, null, 2))
    console.log(JSON.stringify(diag, null, 2))
    await browser.close()
  }
})()
