// DFHIS-32409 完整链路验证：
// cdr 病历夹(8080) 打开在院病人 → 点击「病案首页」→ iframe(本地 zhuyuanysz:8028) 渲染
// → 再次点击同一节点 → 断言第 2 次 getBingAnBingRenXxById 且 iframe 未重建
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright')

const E2E = __dirname
const SHOTS = path.join(E2E, 'screenshots')
const auth = JSON.parse(fs.readFileSync(path.join(E2E, 'auth.json'), 'utf8'))

const BING_REN_ZY_ID = '159075'
const BING_REN_ZYH = '202600031'
const CDR_ORIGIN = 'http://localhost:8080'
const ZYZ_ENTRY = 'http://localhost:8028/'

const TARGET_API = 'getBingAnBingRenXxById'
const apiHits = []
const consoleLogs = []
const pageErrors = []

function log (...a) { console.log(new Date().toISOString().slice(11, 19), ...a) }

let pageRef = null
;(async () => {
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ viewport: { width: 1680, height: 1000 }, ignoreHTTPSErrors: true })

  await context.addInitScript(({ auth, zyzEntry }) => {
    try {
      sessionStorage.setItem('token', auth.token)
      sessionStorage.setItem('tokenInfo', JSON.stringify(auth.tokenInfo))
      sessionStorage.setItem('userInfo', auth.userInfo)
      if (location.origin.includes(':8080')) {
        sessionStorage.setItem('zhuyuanyszEntry', zyzEntry)
      }
    } catch (e) { /* cross-origin init race safe to ignore */ }
  }, { auth, zyzEntry: ZYZ_ENTRY })

  const page = await context.newPage()
  pageRef = page
  page.on('request', req => {
    if (req.url().includes(TARGET_API)) {
      apiHits.push({ n: apiHits.length + 1, url: req.url(), method: req.method(), t: new Date().toISOString(), inIframe: req.frame() !== page.mainFrame() })
      log(`API hit #${apiHits.length} ${req.method()} ${req.url()} iframe=${req.frame() !== page.mainFrame()}`)
    }
  })
  page.on('console', msg => { const t = `[${msg.type()}] ${msg.text()}`; consoleLogs.push(t) })
  page.on('pageerror', err => pageErrors.push(String(err)))
  page.on('requestfailed', req => { consoleLogs.push(`[REQFAIL] ${req.method()} ${req.url()} ${req.failure() && req.failure().errorText}`); log('REQFAIL', req.url().slice(0, 140), req.failure() && req.failure().errorText) })
  page.on('response', async res => {
    if (res.url().includes(TARGET_API)) {
      let body = ''
      try { body = (await res.text()).slice(0, 300) } catch (e) {}
      consoleLogs.push(`[APIRESP] ${res.status()} ${res.url()} ${body}`)
      log('APIRESP', res.status(), res.url().slice(0, 120))
    }
  })

  // 1. 打开病历夹
  const url = `${CDR_ORIGIN}/?bingRenZyId=${BING_REN_ZY_ID}&bingRenZyh=${BING_REN_ZYH}#/app`
  log('open', url)
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 })

  // 2. 等树渲染出「病案首页」节点（默认展开住院节点）
  const nodeSelector = `.el-tree-node__content:has-text("病案首页")`
  await page.waitForSelector(nodeSelector, { timeout: 60000 })
  log('tree ready, 病案首页 node visible')

  // 3. 第一次点击病案首页
  await page.locator(nodeSelector).first().click()
  log('clicked 病案首页 #1')

  // 等 iframe 挂载且第 1 次接口返回、页面渲染出生日期
  const frame = await page.waitForEvent('frameattached', { timeout: 30000 }).catch(() => null)
  await page.waitForFunction(() => window.__hits0 !== undefined || true, null, { timeout: 1000 }).catch(() => {})
  // 等第 1 次 API
  const t0 = Date.now()
  while (apiHits.length < 1 && Date.now() - t0 < 60000) await page.waitForTimeout(200)
  if (apiHits.length < 1) throw new Error('首次 getBingAnBingRenXxById 未发出')

  const zyzFrame = page.frames().find(f => f.url().includes(':8028'))
  if (!zyzFrame) throw new Error('未找到 zhuyuanysz iframe')
  await zyzFrame.waitForSelector('text=出生日期', { timeout: 60000 })
  await page.waitForTimeout(1500)
  const birth1 = await zyzFrame.locator('text=出生日期').first().evaluate(el => el.parentElement ? el.parentElement.innerText : el.innerText).catch(() => '')
  log('iframe rendered, 出生日期区域文本:', JSON.stringify(birth1).slice(0, 120))
  await page.screenshot({ path: path.join(SHOTS, 'S1-first-click.png'), fullPage: false })
  log('S1 saved')

  // 4. 在 iframe 里塞标记变量，验证第二次点击后 iframe 未被重建
  await zyzFrame.evaluate(() => { window.__E2E_MARK_32409 = 'NOT_REBUILT' })

  // 5. 第二次点击同一节点
  await page.locator(nodeSelector).first().click()
  log('clicked 病案首页 #2')
  const t1 = Date.now()
  while (apiHits.length < 2 && Date.now() - t1 < 30000) await page.waitForTimeout(200)

  const zyzFrame2 = page.frames().find(f => f.url().includes(':8028'))
  const sameFrame = zyzFrame2 === zyzFrame
  const mark = await zyzFrame.evaluate(() => window.__E2E_MARK_32409).catch(e => 'EVAL_FAIL:' + e.message)
  await page.waitForTimeout(1200)
  await page.screenshot({ path: path.join(SHOTS, 'S2-second-click.png'), fullPage: false })
  log('S2 saved')

  const result = {
    apiHitCount: apiHits.length,
    apiHits,
    sameFrameObject: sameFrame,
    iframeMarkerAfterSecondClick: mark,
    iframeNotRebuilt: mark === 'NOT_REBUILT',
    birthAreaTextFirstRender: birth1,
    pass: apiHits.length >= 2 && mark === 'NOT_REBUILT',
    pageErrors: pageErrors.slice(0, 10)
  }
  fs.writeFileSync(path.join(E2E, 'network-log.json'), JSON.stringify({ apiHits, result }, null, 2))
  fs.writeFileSync(path.join(E2E, 'console.log.txt'), consoleLogs.join('\n'))
  log('RESULT', JSON.stringify({ pass: result.pass, apiHitCount: result.apiHitCount, iframeNotRebuilt: result.iframeNotRebuilt, sameFrameObject: sameFrame }))
  await browser.close()
  process.exit(result.pass ? 0 : 2)
})().catch(async e => {
  console.error('E2E_FAIL', e.message)
  try {
    if (pageRef) {
      await pageRef.screenshot({ path: path.join(SHOTS, 'FAIL.png') }).catch(() => {})
      for (const f of pageRef.frames()) {
        const txt = await f.evaluate(() => document.body && document.body.innerText.slice(0, 500)).catch(() => '<no access>')
        consoleLogs.push(`[FRAME ${f.url()}] ${txt}`)
      }
    }
  } catch (_) {}
  fs.writeFileSync(path.join(E2E, 'network-log.json'), JSON.stringify({ apiHits, error: e.message, pageErrors }, null, 2))
  fs.writeFileSync(path.join(E2E, 'console.log.txt'), consoleLogs.join('\n'))
  process.exit(1)
})
