// DFHIS-32964 探针：151 壳 + 灰度挂本地 8017 df-web-zhuyuanhsz（HEAD 45b8f023），
// 登录病区护士站 → 菜单导航「卡管理」→ 拦截 winbff-jichufsw/DongTaiCx/getShuJuList
// 倾倒「基础公用代码_卡片类型」字典（含 BIAOZHIWEI1），判定是否存在 BIAOZHIWEI1=2 卡。
// 登录链抄自 dfhis-e2e-reuse scripts/DFHIS-32076/e2e/probe.js（已验证 keeper）。
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const BASE = 'http://192.168.1.151:8015'
const SHOTS = path.join(__dirname, '..', 'evidence')
fs.mkdirSync(SHOTS, { recursive: true })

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
  let cardPayload = null
  await context.route('**DongTaiCx/getShuJuList**', async route => {
    try {
      const resp = await route.fetch()
      const body = await resp.text()
      const reqBody = route.request().postData() || ''
      if (reqBody.includes('基础公用代码_卡片类型')) {
        cardPayload = body
        fs.writeFileSync(path.join(SHOTS, 'probe-cardlist-raw.json'), body)
      }
      return route.fulfill({ response: resp, body })
    } catch (e) { return route.continue() }
  })
  const page = await context.newPage()
  page.on('request', req => { if (req.url().includes('localhost:8017')) hits.push(req.url()) })
  page.on('pageerror', err => console.log('PAGEERROR:', String(err).slice(0, 200)))

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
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
  await page.screenshot({ path: path.join(SHOTS, 'probe-01-workstation.png') })

  // 菜单导航「卡管理」：顶部菜单按钮 -> 面板内按文本匹配叶子
  const clickedMenu = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('*'))
      .filter(e => (e.innerText || '').trim() === '菜单' && e.offsetParent && (e.innerText || '').length < 10)
    if (els.length) { els[els.length - 1].click(); return true }
    return false
  })
  console.log('[nav] 顶部菜单按钮:', clickedMenu)
  await page.waitForTimeout(4000)
  await page.screenshot({ path: path.join(SHOTS, 'probe-02-menu-panel.png') })
  const clickLeaf = t => page.evaluate(txt => {
    const els = Array.from(document.querySelectorAll('*'))
      .filter(e => e.children.length === 0 && (e.innerText || '').trim() === txt && e.offsetParent)
    if (els.length) { const el = els[els.length - 1]; el.scrollIntoView({ block: 'center' }); el.click(); return true }
    return false
  }, t)
  let menuOk = await clickLeaf('卡管理')
  if (!menuOk) {
    // 尝试常见分组名展开后再点
    for (const grp of ['医嘱处理', '医嘱管理', '护理管理', '打印']) {
      await clickLeaf(grp)
      await page.waitForTimeout(2500)
      menuOk = await clickLeaf('卡管理')
      if (menuOk) { console.log('[nav] 展开分组:', grp); break }
    }
  }
  console.log('[nav] 菜单点击卡管理:', menuOk)
  await page.waitForTimeout(8000)
  if (!menuOk || !page.url().includes('yiZhuDaYinKaGuanLi')) {
    console.log('[nav] 菜单未命中，直达 /apps/12/yiZhuDaYinKaGuanLi')
    await page.goto(BASE + '/apps/12/yiZhuDaYinKaGuanLi', { waitUntil: 'domcontentloaded', timeout: 60000 })
  }
  // 等卡管理 df-tabs 渲染
  const dl = Date.now() + 120000
  let tabs = []
  while (Date.now() < dl) {
    tabs = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.df-tabs__item, [class*=df-tabs] [role=tab], .dx-tab'))
        .map(e => (e.innerText || '').trim()).filter(Boolean))
    if (tabs.length >= 2) break
    await page.waitForTimeout(2000)
  }
  await page.waitForTimeout(3000)
  await page.screenshot({ path: path.join(SHOTS, 'probe-03-kaguanli.png') })
  console.log('[tabs] 页签:', JSON.stringify(tabs))
  console.log('[url ]', page.url())

  // 倾倒卡类型字典
  if (!cardPayload) {
    // 页面可能已加载过（拦截前）——重载一次拿响应
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(8000)
  }
  let cards = []
  if (cardPayload) {
    try {
      const json = JSON.parse(cardPayload)
      const data = ((json.returnData || [])[0] || {}).data || (json[0] ? json[0].data || [] : [])
      cards = data.map(c => ({ DAIMAID: c.DAIMAID, DAIMAMC: c.DAIMAMC, BIAOZHIWEI1: c.BIAOZHIWEI1, ZIFU5: c.ZIFU5, ZIFU15: c.ZIFU15 || c.ziFu15 }))
    } catch (e) { console.log('[dump] 解析失败:', String(e).slice(0, 120)) }
  }
  fs.writeFileSync(path.join(SHOTS, 'probe-cardlist.json'), JSON.stringify(cards, null, 2))
  console.log('[cards]', JSON.stringify(cards))
  const b2 = cards.filter(c => String(c.BIAOZHIWEI1) === '2')
  console.log('[b2  ] BIAOZHIWEI1=2 卡:', JSON.stringify(b2))
  console.log('[gray] localhost:8017 请求数:', hits.length, hits[0] || '')
  await browser.close()
}
main().catch(e => { console.error('FATAL:', String(e).slice(0, 400)); process.exit(1) })
