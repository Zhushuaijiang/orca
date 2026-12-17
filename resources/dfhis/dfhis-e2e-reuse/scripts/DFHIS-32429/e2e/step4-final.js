const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const PORTAL = 'http://localhost:9001'
const PASSWORD = fs.readFileSync(path.join(__dirname, '.credential'), 'utf8').trim()
const OUT = path.join(__dirname, '..', 'evidence', 'screenshots')
fs.mkdirSync(OUT, { recursive: true })

async function clickLeafText (page, text, needVisible) {
  return page.evaluate(([t, nv]) => {
    const els = [...document.querySelectorAll('*')].filter(e =>
      e.children.length === 0 && e.textContent.trim() === t && (!nv || e.offsetParent !== null))
    if (els.length) { els[0].click(); return true }
    return false
  }, [text, needVisible])
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1000 } })
  page.on('pageerror', err => console.log('[pageerror]', err.message))

  // 登录
  await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(3000)
  await page.locator('input[placeholder*="工号"], input[placeholder*="账号"], input[placeholder*="用户"]').first().fill('DBA')
  await page.locator('input[type="password"]').first().fill(PASSWORD)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(4000)
  // 系统面板中选择病历质控系统（项文本为 [210001] 病历质控系统，用包含匹配）
  await page.evaluate(() => {
    const els = [...document.querySelectorAll('*')].filter(e =>
      e.children.length === 0 && e.textContent.includes('病历质控系统') && e.offsetParent !== null)
    if (els.length) els[els.length - 1].click()
  })
  await page.waitForTimeout(1500)
  // 登录按钮：按去空白文本精确定位后真实点击
  const loginBtn = page.getByRole('button', { name: /登\s*录/ })
  if (await loginBtn.count()) {
    await loginBtn.first().click()
  } else {
    await page.locator('button').last().click().catch(() => {})
  }
  await page.waitForTimeout(9000)
  console.log('URL after enter:', page.url())

  // 菜单（重试直到抽屉出现）
  let menuOpen = false
  for (let attempt = 0; attempt < 6 && !menuOpen; attempt++) {
    const menuLoc = page.locator('text=菜单')
    for (let i = 0; i < await menuLoc.count(); i++) {
      if (await menuLoc.nth(i).isVisible().catch(() => false)) { await menuLoc.nth(i).click().catch(() => {}); break }
    }
    await page.waitForTimeout(2000)
    menuOpen = await page.evaluate(() =>
      [...document.querySelectorAll('*')].some(e => e.children.length === 0 && e.textContent.trim() === '病历库(全院)' && e.offsetParent !== null))
    console.log('菜单打开尝试', attempt, menuOpen)
  }

  // 点击 病历库(全院)（最多3次）
  for (let k = 0; k < 3; k++) {
    await clickLeafText(page, '病历库(全院)', false)
    await page.waitForTimeout(3000)
    if (await page.evaluate(() => document.body.innerText.includes('在院状态'))) break
  }
  await page.waitForTimeout(6000)
  console.log('URL:', page.url())
  await page.screenshot({ path: path.join(OUT, '05-bingliku-page.png') })

  // DOM 断言
  const dom = await page.evaluate(() => {
    const labels = [...document.querySelectorAll('.el-form-item__label, label')].map(e => e.textContent.trim()).filter(Boolean)
    const headers = [...document.querySelectorAll('th, .dx-header-row td, [role="columnheader"], .dx-datagrid-headers td')].map(e => e.textContent.trim()).filter(Boolean)
    const grab = (txt) => {
      const el = [...document.querySelectorAll('.el-form-item__label, label')].find(e => e.textContent.trim().includes(txt))
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { top: Math.round(r.top), height: Math.round(r.height), left: Math.round(r.left) }
    }
    return {
      labels,
      hasZkHeader: headers.some(h => h.includes('质控医生')),
      geo: { zhiKong: grab('质控医生'), zhuZhi: grab('主治医生'), zaiYuan: grab('在院状态') }
    }
  })
  const zkIdx = dom.labels.findIndex(l => l.includes('质控医生'))
  const zyIdx = dom.labels.findIndex(l => l.includes('在院状态'))
  console.log('查询区标签:', dom.labels.join('|'))
  console.log('ASSERT 质控医生在在院状态前:', zkIdx >= 0 && zyIdx >= 0 && zkIdx < zyIdx)
  console.log('ASSERT 表头含质控医生:', dom.hasZkHeader)
  console.log('几何:', JSON.stringify(dom.geo))

  // 点击查询并截图
  await clickLeafText(page, '查询', true)
  await page.waitForTimeout(5000)
  await page.screenshot({ path: path.join(OUT, '06-bingliku-result.png') })

  // 打开质控医生选择器
  const opened = await page.evaluate(() => {
    const item = [...document.querySelectorAll('.el-form-item')].find(e => e.textContent.includes('质控医生'))
    const input = item && item.querySelector('input')
    if (!input) return false
    input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    input.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    input.click()
    return true
  })
  console.log('质控医生选择器点击:', opened)
  await page.waitForTimeout(2500)
  await page.screenshot({ path: path.join(OUT, '07-zhikongys-select.png') })

  await browser.close()
})().catch(e => { console.error('FATAL', e.message); process.exit(1) })
