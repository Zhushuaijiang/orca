const assert = require('assert')
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')

const artifactRoot = path.resolve(__dirname, '..')
const screenshotDir = path.join(artifactRoot, 'evidence', 'screenshots')
const screenshotPath = path.join(screenshotDir, 'DFHIS-32111-检验报告目录按分类分组.png')
const resultPath = path.join(artifactRoot, 'reports', 'grouped-catalogue-result.json')
const junitPath = path.join(artifactRoot, 'reports', 'results.xml')

const reports = [
  {
    jiLuId: 'record-1', baoGaoDanId: 'report-1', jianYanBgFlMc: '免疫组', jianChaMd: '甲状腺功能',
    shenHeSj: '2026-08-03 10:00:00', songJianRq: '2026-08-03 09:00:00', list: []
  },
  {
    jiLuId: 'record-2', baoGaoDanId: 'report-2', jianYanBgFlMc: '', jianChaMd: '血常规',
    shenHeSj: '2026-08-02 10:00:00', songJianRq: '2026-08-02 09:00:00', list: []
  },
  {
    jiLuId: 'record-3', baoGaoDanId: 'report-3', jianYanBgFlMc: '免疫组', jianChaMd: '乙肝五项',
    shenHeSj: '2026-08-01 10:00:00', songJianRq: '2026-08-01 09:00:00', list: []
  },
  {
    jiLuId: 'record-4', baoGaoDanId: 'report-4', jianYanBgFlMc: '生化组', jianChaMd: '肝功能',
    shenHeSj: '2026-08-04 10:00:00', songJianRq: '2026-08-04 09:00:00', list: []
  }
]

async function main () {
  fs.mkdirSync(screenshotDir, { recursive: true })
  const requests = []
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  await context.addInitScript(() => {
    sessionStorage.setItem('tokenInfo', JSON.stringify({
      authorization: 'Bearer UI-TEST',
      requestHeaders: {
        dangQianYhId: 'ui-test-user',
        dangQianYhMc: 'UI测试',
        yuanQuId: '1',
        yingYongId: '00'
      },
      jueSeList: []
    }))
    sessionStorage.setItem('token', 'Bearer UI-TEST')
  })
  await context.route('**/api/**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ returnCode: 1, returnData: [] })
  }))
  await context.route('**/api/cdr/jianYanBg/getBingRenZhuYuanBg**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ returnCode: 1, returnData: reports })
  }))
  await context.route('**/api/cdr/jianYanBg/getJianYanBgGroupByBingRenZyId**', route => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ returnCode: 1, returnData: [] })
  }))

  const page = await context.newPage()
  page.on('request', request => {
    if (request.url().includes('/api/')) requests.push(request.url())
  })
  try {
    await page.goto('http://127.0.0.1:8080/?bingRenZyId=ui-test-patient#/TestReportView', { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForTimeout(3_000)
    await page.getByRole('button', { name: '目录' }).click()
    await page.locator('.test-report-catalog').waitFor({ state: 'visible', timeout: 15_000 })
    const labels = await page.locator('.test-report-catalog .title-list > li').allTextContents()
    const normalized = labels.map(value => value.replace(/\s+/g, ' ').trim())
    assert.deepStrictEqual(normalized, [
      '免疫组', '甲状腺功能2026-08-03 10:00', '乙肝五项2026-08-01 10:00',
      '未分组', '血常规2026-08-02 10:00',
      '生化组', '肝功能2026-08-04 10:00'
    ])
    await page.locator('.test-report-catalog').getByText('乙肝五项', { exact: true }).click()
    const activeText = await page.locator('.test-report-catalog .title-list > li.active').textContent()
    assert.match(activeText || '', /乙肝五项/)
    await page.screenshot({ path: screenshotPath, fullPage: true })
    const result = { status: 'passed', screenshotPath, labels: normalized, requests }
    fs.writeFileSync(resultPath, JSON.stringify(result, null, 2))
    fs.writeFileSync(junitPath, '<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="DFHIS-32111" tests="1" failures="0" errors="0" skipped="0">\n  <testcase classname="检验报告目录" name="按分类分组、空值归未分组、组内时间倒序并支持点击定位"/>\n</testsuite>\n')
    console.log(JSON.stringify(result, null, 2))
  } catch (error) {
    const failurePath = path.join(screenshotDir, 'DFHIS-32111-检验报告目录按分类分组-失败.png')
    await page.screenshot({ path: failurePath, fullPage: true }).catch(() => {})
    fs.writeFileSync(resultPath, JSON.stringify({
      status: 'failed',
      error: String(error.stack || error),
      screenshotPath: failurePath,
      requests
    }, null, 2))
    fs.writeFileSync(junitPath, '<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="DFHIS-32111" tests="1" failures="1" errors="0" skipped="0">\n  <testcase classname="检验报告目录" name="按分类分组、空值归未分组、组内时间倒序并支持点击定位">\n    <failure message="浏览器验证失败"/>\n  </testcase>\n</testsuite>\n')
    throw error
  } finally {
    await context.close()
    await browser.close()
  }
}

main().catch(error => {
  console.error(error.stack || error)
  process.exit(1)
})
