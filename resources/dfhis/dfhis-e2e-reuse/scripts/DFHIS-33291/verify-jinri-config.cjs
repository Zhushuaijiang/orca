const fs = require('fs')
const path = require('path')
const { chromium } = (process.env.PLAYWRIGHT_PATH ? require(process.env.PLAYWRIGHT_PATH) : require('../_portable_e2e_env.cjs').loadPlaywright())

const BASE = 'http://127.0.0.1:9147'
const CHILD = 'http://127.0.0.1:8130'
const OUT = path.join(__dirname, 'runtime-config')
const result = { status: 'running', businessWrites: 0, localAssets: 0, assertions: {}, errors: [] }
const customSetting = [
  { field: 'yaoPin', title: '药品', visible: 0, sortNum: 8, site: 'Right', getType: 'field', showTitle: 1, showField: 1 },
  { field: 'jianCha', title: '检查', visible: 1, sortNum: 9, site: 'Right', getType: 'field', showTitle: 1, showField: 1 }
]

function envelope (data) {
  return JSON.stringify({ returnCode: 1, returnMessage: '', returnData: data })
}

async function main () {
  fs.mkdirSync(OUT, { recursive: true })
  const tokens = JSON.parse(fs.readFileSync(path.join(OUT, 'token-dump.json'), 'utf8'))
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1680, height: 950 } })
  await context.addInitScript(payload => {
    Object.entries(payload).forEach(([key, value]) => {
      if (key.startsWith('s:')) sessionStorage.setItem(key.slice(2), value)
    })
  }, tokens)
  await context.route('**/apps/80/**', async route => {
    const url = new URL(route.request().url())
    if (/^\/apps\/80\/[^/]+$/.test(url.pathname) && !url.pathname.includes('.')) return route.continue()
    try {
      const response = await route.fetch({ url: CHILD + url.pathname.replace(/^\/apps\/80\/?/, '/') + url.search })
      result.localAssets += 1
      await route.fulfill({ response })
    } catch (error) {
      await route.continue()
    }
  })
  await context.route('**/api/gy-biaodan/biaoDanZjk/getZuJianKuaiLbTree**', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope([{
        id: 'root-1',
        zuJianKuaiBm: '_gy_xiTongPz',
        zuJianKuaiMc: '系统配置',
        ziLeiBies: [{ id: 'category-1', zuJianKuaiBm: '_gy_bingRen_title', zuJianKuaiMc: '病人抬头' }]
      }])
    })
  })
  await context.route('**/api/gy-biaodan/biaoDanZjk/getPage**', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope({
        list: [
          { id: 'mz-1', biaoDanZjkBm: '_MZ_BINGREN_TITLE', biaoDanZjkMc: '门诊病人抬头' },
          { id: 'zy-1', biaoDanZjkBm: '_ZY_BINGREN_TITLE', biaoDanZjkMc: '住院病人抬头' }
        ],
        totalRows: 2
      })
    })
  })
  await context.route('**/api/gy-biaodan/biaoDanZjk/getBiaoDanZjkNr**', async route => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: envelope(JSON.stringify(customSetting)) })
  })

  const page = await context.newPage()
  page.on('pageerror', error => result.errors.push(String(error.stack || error.message || error).slice(0, 1200)))
  page.on('console', message => {
    if (message.type() === 'error') result.errors.push(`[console] ${message.text()}`.slice(0, 1200))
  })
  try {
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    for (let i = 0; i < 20; i++) {
      if (await page.evaluate(() => document.getElementById('app')?.children.length > 0)) break
      await page.waitForTimeout(1000)
    }
    await page.evaluate(() => {
      history.pushState({}, '', '/apps/80/xiTongPz')
      dispatchEvent(new PopStateEvent('popstate'))
    })
    await page.waitForTimeout(6000)
    const root = page.locator('.layout-left [role="treeitem"]').filter({ hasText: '系统配置' }).first()
    await root.waitFor({ state: 'visible', timeout: 30000 })
    await root.click()
    const category = page.locator('.layout-left [role="treeitem"]').filter({ hasText: '病人抬头' }).first()
    await category.waitFor({ state: 'visible', timeout: 30000 })
    await category.click()
    const today = page.locator('[role="treeitem"]').filter({ hasText: '今日药费' }).first()
    await today.waitFor({ state: 'visible', timeout: 30000 })
    result.assertions.todayTreeVisible = await today.isVisible()
    await today.click()
    await page.waitForTimeout(1000)
    const values = await page.locator('input').evaluateAll(elements => elements.map(element => element.value))
    result.assertions.formHasTodayTitle = values.includes('今日药费')
    result.assertions.formHasTodayField = values.includes('jinRiYaoFei')
    result.assertions.originalDrugHidden = await page.locator('[role="treeitem"]').filter({ hasText: '药品' }).first().isVisible()
    result.assertions.localAssetsUsed = result.localAssets > 0
    await today.screenshot({ path: path.join(OUT, 'jinri-config-field.png') })
    result.targetErrors = result.errors.filter(text => /jinRiYaoFei|mergeMenZhenSetting|defaultSettings|bingRenTitleSettings|apps\/80|LOADING_SOURCE_CODE|Unexpected token|CORS|bootstrap/i.test(text))
    result.hostNoise = result.errors.filter(text => !result.targetErrors.includes(text))
    const passed = Object.values(result.assertions).every(Boolean) && result.targetErrors.length === 0
    result.status = passed ? 'passed' : 'failed'
  } catch (error) {
    result.status = 'failed'
    result.error = error.message
    try {
      result.debugTreeText = await page.locator('[role="tree"]').evaluateAll(elements => elements.map(element => element.innerText))
      await page.screenshot({ path: path.join(OUT, 'jinri-config-failed.png'), fullPage: true })
    } catch (e) {}
  } finally {
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2))
    await context.close()
    await browser.close()
  }
}

main().then(() => {
  console.log(JSON.stringify(result, null, 2))
  if (result.status !== 'passed') process.exitCode = 1
}).catch(error => {
  console.error(error)
  process.exitCode = 1
})
