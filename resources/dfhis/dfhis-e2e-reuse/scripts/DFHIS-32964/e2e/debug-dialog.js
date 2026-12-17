// DFHIS-32964 调试：齿轮点击后弹窗 DOM 形态侦查
const { chromium } = require('playwright-core')
const path = require('path')
const SHOTS = path.join(__dirname, '..', 'evidence')
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function main () {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--disable-site-isolation-trials'] })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  await context.addInitScript(() => {
    try {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-zhuyuanhsz', '//localhost:8017')
    } catch (e) {}
  })
  const page = await context.newPage()
  page.on('pageerror', e => console.log('PAGEERROR:', String(e).slice(0, 200)))
  page.on('console', m => { if (m.type() === 'error') console.log('CERR:', m.text().slice(0, 200)) })

  await page.goto('http://192.168.1.151:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  const inputs = page.locator('input')
  await inputs.nth(0).fill('DBA')
  await inputs.nth(1).fill(process.env.E2E_PASSWORD || process.env.DFHIS_PASSWORD)
  await inputs.nth(2).click()
  await page.waitForTimeout(2000)
  await page.getByText('病区护士站', { exact: false }).first().click()
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /登\s*录/ }).click()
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
  await page.goto('http://192.168.1.151:8015/apps/12/yiZhuDaYinKaGuanLi', { waitUntil: 'domcontentloaded', timeout: 60000 })
  const dl = Date.now() + 120000
  while (Date.now() < dl) {
    const ok = await page.evaluate(() => !!document.querySelector('i[title="表单界面设置"]'))
    if (ok) break
    await sleep(2000)
  }
  await sleep(2500)
  // 切治疗卡
  await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('[class*=df-tabs__item], [role=tab]'))
      .filter(e => (e.innerText || '').trim() === '治疗卡' && e.offsetParent)
    if (els.length) els[els.length - 1].click()
  })
  await sleep(3000)
  await page.screenshot({ path: path.join(SHOTS, 'debug-before-gear.png') })
  console.log('[gear]', await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('i[title="表单界面设置"]')).filter(e => e.offsetParent)
    if (els.length) { els[els.length - 1].click(); return true }
    return false
  }))
  await sleep(4000)
  await page.screenshot({ path: path.join(SHOTS, 'debug-after-gear.png') })
  const info = await page.evaluate(() => {
    const out = { titleInBody: (document.body.innerText || '').includes('住院医嘱查询条件设置'), dialogs: [] }
    const els = Array.from(document.querySelectorAll('[class*=dialog], [class*=modal], [class*=Dialog]'))
    for (const e of els.slice(0, 80)) {
      const cs = getComputedStyle(e)
      out.dialogs.push({
        cls: (e.className && e.className.toString ? e.className.toString() : '').slice(0, 80),
        tag: e.tagName,
        visible: e.offsetParent !== null || cs.position === 'fixed',
        display: cs.display,
        z: cs.zIndex,
        txt: (e.innerText || '').slice(0, 40).replace(/\n/g, '|')
      })
    }
    return out
  })
  console.log(JSON.stringify(info, null, 1).slice(0, 4000))
  await browser.close()
}
main().catch(e => { console.error('FATAL:', String(e).slice(0, 300)); process.exit(1) })
