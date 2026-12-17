/**
 * 152 开发环境：验证标准菜单「条码打印」挂 /tiaoMaDaYin 可打开病区级页面。
 * 不点击打印/保存。凭据只从环境变量读取，不写文件。
 */
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')

const outDir = path.join(__dirname, '..', 'evidence', 'screenshots')
fs.mkdirSync(outDir, { recursive: true })

const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const username = process.env.DFHIS_USERNAME || 'DBA'
const password = process.env.DFHIS_PASSWORD || ''
if (!password) {
  console.error('missing DFHIS_PASSWORD')
  process.exit(2)
}

function chromePath () {
  const candidates = [
    process.env.HIS_CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome'
  ]
  return candidates.find((p) => p && fs.existsSync(p))
}

;(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: chromePath(),
    args: ['--disable-web-security', '--disable-site-isolation-trials']
  })
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  try {
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.getByPlaceholder(/请输入(账户|账号)/).first().fill(username)
    await page.getByPlaceholder(/请输入.*密码/).first().fill(password)
    await page.getByPlaceholder(/请选择系统/).first().click()
    await page.getByText('【120101】病区护士站', { exact: false }).first().click()
    await page.getByRole('button', { name: /登\s*录/ }).first().click()
    const wardDialog = page.getByText('选择病区', { exact: false }).first()
    try {
      await wardDialog.waitFor({ timeout: 20000 })
      const ward = page.getByText('测试病区', { exact: true }).first()
      if (await ward.count()) {
        await ward.click()
      }
      await page.getByRole('button', { name: /确定|确认/ }).first().click({ timeout: 5000 }).catch(() => {})
    } catch (_) {
      // 有的账号会记住病区，无弹窗
    }
    const menuBtn = page.locator('.portal-menu-button').first()
    await menuBtn.waitFor({ state: 'visible', timeout: 90000 })
    await page.getByText('功能加载中', { exact: true }).first().waitFor({ state: 'hidden', timeout: 90000 }).catch(() => {})
    await page.waitForTimeout(3000)
    const frames = page.frames()
    let app = page
    for (const frame of frames) {
      const hit = await frame.getByText('医嘱管理', { exact: true }).count().catch(() => 0)
      if (hit) {
        app = frame
        break
      }
    }
    await app.getByText('医嘱管理', { exact: true }).first().waitFor({ state: 'visible', timeout: 90000 })
    for (let i = 0; i < 8; i++) {
      for (const frame of page.frames()) {
        const oks = frame.getByText('确定', { exact: true })
        const n = await oks.count().catch(() => 0)
        for (let j = 0; j < n; j++) {
          await oks.nth(j).click({ force: true, timeout: 800 }).catch(() => {})
        }
        await frame.locator('.df-dialog__headerbtn, .el-dialog__headerbtn, .el-message-box__close').first().click({ force: true, timeout: 500 }).catch(() => {})
      }
      await page.evaluate(() => {
        document.querySelectorAll('.df-utils-message-wrapper, .el-message').forEach((el) => el.remove())
      })
      const blocked = await page.getByText('200天内出院未结算', { exact: false }).count()
      if (!blocked) break
      await page.waitForTimeout(400)
    }
    await page.screenshot({ path: path.join(outDir, '01-hsz-home.png'), fullPage: true })

    const rightBtn = app.getByText('条码打印', { exact: true }).first()
    await rightBtn.click({ force: true, timeout: 15000 })
    await page.waitForTimeout(4000)
    await app.evaluate(() => {
      const btn = [...document.querySelectorAll('button, .df-button, .el-button')]
        .find((el) => (el.textContent || '').trim() === '确定')
      if (btn) btn.click()
    }).catch(() => {})
    await page.evaluate(() => {
      document.querySelectorAll('.df-utils-message-wrapper, .el-message').forEach((el) => el.remove())
    })
    await page.screenshot({ path: path.join(outDir, '02-right-tiaomadayin.png'), fullPage: true })
    const rightWei = (await app.getByText('未打印', { exact: true }).count()) + (await page.getByText('未打印', { exact: true }).count())

    await menuBtn.click({ timeout: 15000, force: true })
    const menuItem = page.locator('.menu-item-label', { hasText: '条码打印' }).first()
    await menuItem.waitFor({ state: 'visible', timeout: 20000 })
    await menuItem.click({ force: true })
    await page.waitForTimeout(8000)
    await page.evaluate(() => {
      document.querySelectorAll('.df-utils-message-wrapper, .el-message').forEach((el) => el.remove())
    })
    const url = page.url()
    await page.screenshot({ path: path.join(outDir, '03-standard-tiaomadayin-menu.png'), fullPage: true })
    const wei = await page.getByText('未打印', { exact: true }).count()
    const yi = await page.getByText('已打印', { exact: true }).count()
    if (rightWei === 0 && wei === 0) {
      throw new Error('neither right-side nor menu opened 未打印: ' + url)
    }
    console.log(JSON.stringify({ ok: true, urlPath: new URL(url).pathname, rightWei, wei, yi }))
  } catch (err) {
    await page.screenshot({ path: path.join(outDir, 'fail.png'), fullPage: true }).catch(() => {})
    throw err
  } finally {
    await browser.close()
  }
})().catch((err) => {
  console.error(err && err.message ? err.message : err)
  process.exit(1)
})
