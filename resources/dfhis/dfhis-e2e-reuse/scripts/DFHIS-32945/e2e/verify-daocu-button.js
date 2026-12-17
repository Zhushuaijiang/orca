// DFHIS-32945 UI 验收：151 壳 + grayDebug 挂本地 8017 修复包，
// 打开病区护士站-病人列表（在院病人页 zaiYuanBingRen），
// 断言导出按钮文案为「导出」且无回归文案「导出123123」，并截图。
// 登录链抄自 dfhis-e2e-reuse scripts/DFHIS-32076/e2e/probe.js（已验证 keeper）。
const { chromium } = require('playwright-core')

async function main () {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-web-security', '--disable-site-isolation-trials']
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  await context.addInitScript(() => {
    try {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-zhuyuanhsz', '//localhost:8017')
    } catch (e) {}
  })
  const hits8017 = []
  const page = await context.newPage()
  page.on('request', req => { if (req.url().includes('localhost:8017')) hits8017.push(req.url()) })
  page.on('pageerror', err => console.log('PAGEERROR:', String(err).slice(0, 200)))

  await page.goto('http://192.168.1.151:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  const inputs = page.locator('input')
  await inputs.nth(0).fill('DBA')
  await inputs.nth(1).fill(process.env.E2E_PASSWORD)
  await inputs.nth(2).click()
  await page.waitForTimeout(2000)
  await page.getByText('病区护士站', { exact: false }).first().click()
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  // 等选择病区弹窗
  const deadline = Date.now() + 150000
  while (Date.now() < deadline) {
    const has = await page.evaluate(() => (document.body.innerText || '').includes('选择病区')).catch(() => false)
    if (has) break
    await page.waitForTimeout(1500)
  }
  await page.getByPlaceholder('请输入名称或者拼音').first().fill('综合外一')
  await page.waitForTimeout(2000)
  await page.getByText('综合外一病区', { exact: true }).first().click()
  await page.waitForTimeout(1500)
  await page.getByRole('button', { name: '确定' }).first().click()
  await page.waitForTimeout(6000)
  // 直开需求页面路由 /apps/12/zaiYuanBingRen（手术室-病人列表表格页）
  await page.goto('http://192.168.1.151:8015/apps/12/zaiYuanBingRen', { waitUntil: 'domcontentloaded', timeout: 60000 })
  // 等 zaiYuanBingRen 页面渲染（综合查询输入框 placeholder 出现）
  const dl2 = Date.now() + 120000
  let ready = false
  while (Date.now() < dl2) {
    ready = await page.evaluate(() => !!document.querySelector('input[placeholder*="病案号"]')).catch(() => false)
    if (ready) break
    await page.waitForTimeout(1500)
  }
  await page.waitForTimeout(1000)
  let btnText = ''
  btnText = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'))
    const b = btns.find(x => (x.innerText || '').includes('导出'))
    return b ? b.innerText.trim() : ''
  }).catch(() => '')
  const bodyText = await page.evaluate(() => document.body.innerText || '')
  const url = page.url()
  await page.screenshot({ path: 'shots/DFHIS-32945-daocu-button.png', fullPage: false })
  // 按钮区域特写
  const btn = page.locator('button', { hasText: '导出' }).first()
  const btnShot = 'shots/DFHIS-32945-daocu-button-close.png'
  if (await btn.count()) { try { await btn.screenshot({ path: btnShot }) } catch (e) {} }

  const pass = ready && btnText === '导出' && !bodyText.includes('导出123123') && hits8017.length > 0
  console.log('RESULT=' + JSON.stringify({
    pageReady: ready,
    exportButtonText: btnText,
    hasRegressionText: bodyText.includes('导出123123'),
    pageUrl: url,
    grayHits8017: hits8017.length,
    sample8017Url: (hits8017[0] || '').slice(0, 120),
    pass
  }))
  await browser.close()
  process.exit(pass ? 0 : 2)
}

main().catch(e => { console.error('FATAL:', String(e).slice(0, 300)); process.exit(1) })
