// DFHIS-32076 决定性运行时探针：完成选病区→病人列表→开下拉→点打印儿童腕带，全程抓 console/pageerror/8017 请求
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
  const hits = []
  await context.route('**/*jiChuZd/getByDaiMaLbs**', async route => {
    try {
      const resp = await route.fetch()
      const json = await resp.json()
      const arr = (json.returnData || {})['10333'] || []
      if (Array.isArray(arr) && !arr.some(i => i && i.daiMaId === '9001')) {
        arr.push({ daiMaId: '9001', daiMaMc: '儿童腕带', ziFu1: '儿童腕带打印', ziFu2: 'printErTongWanDai', shunXuHao: 7 })
      }
      return route.fulfill({ response: resp, body: JSON.stringify(json) })
    } catch (e) { return route.continue() }
  })
  const page = await context.newPage()
  page.on('request', req => { if (req.url().includes('localhost:8017')) hits.push(req.url()) })
  page.on('console', msg => console.log('CONSOLE[' + msg.type() + ']:', msg.text().slice(0, 300)))
  page.on('pageerror', err => console.log('PAGEERROR:', String(err).slice(0, 300)))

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
  await page.getByText('病人列表').first().click().catch(e => console.log('点病人列表失败', String(e).slice(0, 120)))
  const dl2 = Date.now() + 120000
  while (Date.now() < dl2) {
    const has = await page.evaluate(() => (document.body.innerText || '').includes('在院病人')).catch(() => false)
    if (has) break
    await page.waitForTimeout(1500)
  }
  await page.getByText('08床', { exact: false }).first().click()
  await page.waitForTimeout(2000)
  await page.getByRole('button', { name: '打印' }).first().click()
  await page.waitForTimeout(1500)
  await page.screenshot({ path: 'shots/probe-dropdown.png' })
  console.log('--- 点击 打印儿童腕带 ---')
  await page.getByText('打印儿童腕带', { exact: false }).first().click()
  // 立即连续采样消息条
  for (let i = 0; i < 15; i++) {
    const msg = await page.evaluate(() => {
      const els = document.querySelectorAll('.df-message, .el-message, [class*=message]')
      return Array.from(els).map(e => (e.innerText || '').trim()).filter(Boolean).join(' | ')
    }).catch(() => '')
    if (msg) console.log(`MSG[${i}]:`, msg.slice(0, 300))
    await page.waitForTimeout(300)
  }
  await page.screenshot({ path: 'shots/probe-after-click.png' })
  console.log('--- 8017 请求 ---')
  console.log(hits.join('\n'))
  await browser.close()
}
main().catch(e => { console.error(e); process.exit(1) })
