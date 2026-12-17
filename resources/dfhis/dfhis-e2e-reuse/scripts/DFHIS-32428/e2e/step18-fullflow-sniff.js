const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const PORTAL = 'http://localhost:9001'
const PASSWORD = fs.readFileSync(path.join(__dirname, '.credential'), 'utf8').trim()
const OUT = path.join(__dirname, 'screenshots')
fs.mkdirSync(OUT, { recursive: true })

async function enterBingLiEdit (page) {
  await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(3000)
  await page.locator('input[placeholder*="工号"], input[placeholder*="账号"], input[placeholder*="用户"]').first().fill('DBA')
  await page.locator('input[type="password"]').first().fill(PASSWORD)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(4000)
  await page.locator('text=门诊医生站').first().click().catch(() => {})
  await page.waitForTimeout(2000)
  const loginBtn = page.locator('button:has-text("登 录"), button:has-text("登录")').last()
  if (await loginBtn.isVisible().catch(() => false)) await loginBtn.click().catch(() => {})
  await page.waitForTimeout(12000)
  const deptDialog = page.locator('text=选择科室').first()
  if (await deptDialog.isVisible().catch(() => false)) {
    await page.locator('text=皮肤科门诊').first().click()
    await page.waitForTimeout(800)
    await page.locator('button:has-text("确 定"), button:has-text("确定")').last().click()
  }
  await page.waitForTimeout(8000)
  const search = page.locator('input[placeholder*="就诊卡号或姓名"]').first()
  await search.click()
  await search.fill('陈富香')
  await page.waitForTimeout(3000)
  await page.keyboard.press('Enter')
  await page.waitForTimeout(3000)
  const dlgRow = page.locator('.el-dialog tr:has-text("陈富香"), [role="dialog"] tr:has-text("陈富香")').first()
  if (await dlgRow.isVisible().catch(() => false)) {
    await dlgRow.click()
    await page.waitForTimeout(600)
    await page.locator('.el-dialog button:has-text("确 定"), .el-dialog button:has-text("确定"), [role="dialog"] button:has-text("确定")').last().click()
  }
  await page.waitForTimeout(8000)
  const jz = page.locator('button:has-text("接诊")').first()
  if (await jz.isVisible().catch(() => false)) {
    await jz.click()
    await page.waitForTimeout(4000)
    // 处理"正在其他机器接诊"锁提示：点确定接管
    await page.evaluate(() => {
      const boxes = [...document.querySelectorAll('.el-message-box, .el-dialog, .df-dialog, [role="dialog"]')].filter(e => e.offsetParent !== null && e.innerText.includes('诊间接诊'))
      for (const box of boxes) {
        const btn = [...box.querySelectorAll('button')].find(b => /确\s*定/.test(b.innerText))
        if (btn) btn.click()
      }
    })
    await page.waitForTimeout(10000)
  }
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1000 } })
  page.on('response', async resp => {
    try {
      const t = await resp.text()
      if (t.includes('诊断绑定')) {
        const i = t.indexOf('门诊病历_启用医嘱与诊断绑定模式')
        console.log('CANSU-HIT', resp.url().split('/api/')[1] || resp.url(), '=>', t.slice(Math.max(0, i - 100), i + 150))
      }
    } catch (e) {}
  })
  page.on('pageerror', err => console.log('[pageerror]', err.message))
  await enterBingLiEdit(page)

  // 新增治疗医嘱
  await page.locator('text=治疗分类').first().click()
  await page.waitForTimeout(5000)
  await page.locator('text=测试医嘱项目').first().click()
  await page.waitForTimeout(1500)
  await page.locator('button:has-text("确定"):visible').first().click()
  await page.waitForTimeout(5000)

  // 打开医保信息弹窗
  await page.evaluate(() => {
    const imgs = [...document.querySelectorAll('img[title="请点击设置规定病种"]')]
    imgs[0].scrollIntoView({ block: 'center' })
    imgs[0].click()
  })
  await page.waitForTimeout(6000)

  // 就诊类型选 规定病种
  await page.evaluate(() => {
    const dlg = [...document.querySelectorAll('.el-dialog, [role="dialog"], .df-dialog')].find(e => e.offsetParent !== null && e.innerText.includes('医保信息'))
    const radio = [...dlg.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent.trim() === '规定病种')
    radio.click()
  })
  await page.waitForTimeout(3000)
  await page.screenshot({ path: path.join(OUT, '16-guidingbz.png') })

  // 打开关联诊断下拉（弹窗内第一个关联诊断选择器）
  const yibaoDlg = page.locator('.el-dialog:visible, .df-dialog:visible').last()
  await yibaoDlg.locator('text=关联诊断').first().click()
  await page.waitForTimeout(1500)
  await yibaoDlg.locator('input[placeholder*="关联诊断"], .df-page-select, .el-select').first().click().catch(() => {})
  await page.waitForTimeout(3000)
  await page.screenshot({ path: path.join(OUT, '17-guanlian-dropdown.png') })
  const drop = await page.evaluate(() => {
    const pops = [...document.querySelectorAll('.el-select-dropdown, .df-select-dropdown, [class*="dropdown"], [class*="popover"]')].filter(e => e.offsetParent !== null)
    return pops.map(e => e.innerText.slice(0, 300))
  })
  console.log('dropdowns:', JSON.stringify(drop))
  await browser.close()
})().catch(e => { console.error('FATAL', e.message); process.exit(1) })
