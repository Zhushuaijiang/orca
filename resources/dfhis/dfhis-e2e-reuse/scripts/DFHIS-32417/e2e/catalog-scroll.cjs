/* DFHIS-32417 病历夹-检验报告右侧目录滚动验证（本地 dev server + mock API，只读） */
const { chromium } = require('playwright-core')
const os = require('os')
const path = require('path')
const fs = require('fs')

const BASE = process.env.CDR_BASE || 'http://localhost:8324'
const OUT = path.resolve(__dirname, '../evidence')

function findChromium () {
  const dir = path.join(os.homedir(), 'Library/Caches/ms-playwright')
  const candidates = fs.readdirSync(dir).filter(d => d.startsWith('chromium-')).sort().reverse()
  for (const c of candidates) {
    for (const p of [
      path.join(dir, c, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'),
      path.join(dir, c, 'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium')
    ]) { if (fs.existsSync(p)) return p }
  }
  const shells = fs.readdirSync(dir).filter(d => d.startsWith('chromium_headless_shell-')).sort().reverse()
  for (const c of shells) {
    for (const p of [
      path.join(dir, c, 'chrome-headless-shell-mac-arm64/chrome-headless-shell'),
      path.join(dir, c, 'chrome-headless-shell-mac/chrome-headless-shell')
    ]) { if (fs.existsSync(p)) return p }
  }
  throw new Error('no chromium found')
}

const COUNT = Number(process.env.REPORT_COUNT || 40)
const reports = Array.from({ length: COUNT }, (_, i) => ({
  jiLuId: 'JL' + i,
  baoGaoDanId: 'BGD' + i,
  jianChaMd: `检验项目${String(i + 1).padStart(2, '0')}（血常规/生化/免疫）`,
  shenHeSj: `2026-09-${String((i % 28) + 1).padStart(2, '0')} 10:00:00`,
  weiJiZhiBz: 0,
  menZhenZyBz: '2',
  yangBenLxMc: '静脉全血',
  yangBenHao: '87935' + i,
  kaiDanRenXm: '张三',
  zhiXingRenXm: '李四',
  shenHeRenXm: '王五',
  songJianRq: '2026-09-01 08:00:00',
  weiShengWuBz: 0,
  list: [
    { zhongWenMc: '白细胞', jianYanJg: '10.62', yiChangBz: 'H', dangWei: '10^9/L', canKaoFw: '3.5~9.5' },
    { zhongWenMc: '红细胞', jianYanJg: '4.17', yiChangBz: '', dangWei: '10^12/L', canKaoFw: '3.8~5.8' }
  ]
}))

;(async () => {
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true })
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })

  await page.addInitScript(() => {
    sessionStorage.setItem('tokenInfo', JSON.stringify({ authorization: 'mock-token', requestHeaders: {} }))
    sessionStorage.setItem('token', 'mock-token')
  })

  page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 300)))
  page.on('console', m => { if (m.type() === 'error') console.log('[console.error]', m.text().slice(0, 300)) })
  page.on('response', async r => {
    if (r.url().includes('jianYanBg')) console.log('[api]', r.status(), r.url())
  })
  page.on('requestfailed', r => console.log('[reqfail]', r.url(), r.failure() && r.failure().errorText))
  page.on('request', r => { if (r.url().includes('cdr/')) console.log('[req]', r.url()) })

  // 兜底：所有 /api/** 返回空成功信封，避免真实后端 401 弹窗（先注册，优先级最低）
  await page.route('**/api/**', route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ returnCode: 1, returnData: {}, returnMessage: '' }) }))
  await page.route('**/cdr/jianYanBg/getBingRenZhuYuanBg**', route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ returnCode: 1, returnData: reports, returnMessage: '' }) }))
  await page.route('**/cdr/jianYanBg/getJianYanBgGroupByBingRenZyId**', route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ returnCode: 1, returnData: {
      jianYanBgGroupNameList: ['血常规'],
      jianYanBgGroupValueListMap: { '血常规': [{ xianShiMc: '白细胞', yingWenMc: 'WBC', jianYanBgMxList: [{ jianYanJg: '10.62', yiChangBz: 'H' }] }] }
    }, returnMessage: '' }) }))

  await page.goto(`${BASE}/?menZhenZyBz=2&bingRenZyId=mock001#/TestReportView`, { waitUntil: 'networkidle', timeout: 60000 })

  await page.waitForSelector('.catalog-btn', { timeout: 30000 })
  await page.evaluate(() => { document.querySelector('.catalog-btn').click() })
  await page.waitForTimeout(1500)
  const dbg = await page.evaluate(() => ({
    catalog: !!document.querySelector('.test-report-catalog'),
    lis: document.querySelectorAll('.title-list li').length,
    wrapperHtmlLen: document.querySelector('.test-report-wrapper') ? document.querySelector('.test-report-wrapper').innerHTML.length : -1,
    empty: !!document.querySelector('.empty-wrapper')
  }))
  console.log('DBG', JSON.stringify(dbg))
  const probe = await page.evaluate(async () => {
    try {
      const r = await fetch('/cdr/jianYanBg/getBingRenZhuYuanBg?bingRenZyId=mock001&whetherWeiJiZhi=1', { method: 'POST' })
      const t = await r.text()
      return { status: r.status, body: t.slice(0, 120) }
    } catch (e) { return { error: String(e) } }
  })
  console.log('PROBE', JSON.stringify(probe))
  await page.screenshot({ path: path.join(OUT, 'debug.png') })
  await page.waitForSelector('.test-report-catalog .title-list li', { timeout: 30000 })
  await page.waitForTimeout(600)

  const metrics = await page.evaluate(() => {
    const ul = document.querySelector('.test-report-catalog .title-list')
    const r = ul.getBoundingClientRect()
    return {
      count: ul.querySelectorAll('li').length,
      clientHeight: ul.clientHeight,
      scrollHeight: ul.scrollHeight,
      overflowY: getComputedStyle(ul).overflowY,
      top: Math.round(r.top),
      bottom: Math.round(r.bottom),
      viewportH: window.innerHeight
    }
  })
  console.log('METRICS', JSON.stringify(metrics))

  await page.screenshot({ path: path.join(OUT, 'catalog-scroll-top.png') })

  // 滚动到底部，验证最后一条可见
  await page.evaluate(() => {
    const ul = document.querySelector('.test-report-catalog .title-list')
    ul.scrollTop = ul.scrollHeight
  })
  await page.waitForTimeout(400)
  const bottom = await page.evaluate(() => {
    const ul = document.querySelector('.test-report-catalog .title-list')
    const lis = [...ul.querySelectorAll('li')].filter(el => el.offsetParent !== null)
    const last = lis[lis.length - 1]
    const lr = last.getBoundingClientRect()
    const ur = ul.getBoundingClientRect()
    return { scrollTop: ul.scrollTop, visibleCount: lis.length, lastText: last.textContent.trim().slice(0, 20), lastVisible: lr.bottom <= ur.bottom + 1 && lr.top >= ur.top - 1 }
  })
  console.log('BOTTOM', JSON.stringify(bottom))
  await page.screenshot({ path: path.join(OUT, 'catalog-scroll-bottom.png') })

  const pass = metrics.overflowY === 'auto' &&
    (metrics.scrollHeight > metrics.clientHeight
      ? (bottom.scrollTop > 0 && bottom.lastVisible)
      : bottom.scrollTop === 0 && bottom.lastVisible)
  console.log(pass ? 'RESULT PASS' : 'RESULT FAIL')
  await browser.close()
  process.exit(pass ? 0 : 1)
})().catch(e => { console.error('E2E ERROR', e.message); process.exit(2) })
