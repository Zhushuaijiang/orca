const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32148'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const localAppUrl = 'http://192.168.200.178:8082/'

function xml (value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function safeUrl (value) {
  try {
    const url = new URL(value)
    return `${url.origin}${url.pathname}`
  } catch {
    return '<invalid-url>'
  }
}

function redactText (value) {
  let result = String(value)
  for (const name of ['DFHIS_USERNAME', 'DFHIS_PASSWORD']) {
    const secret = process.env[name]
    if (secret) result = result.replaceAll(secret, `<${name.toLowerCase()}-redacted>`)
  }
  return result.slice(0, 1200)
}

function writeJUnit (cases, duration) {
  const failed = cases.filter(item => item.status === 'failed').length
  const skipped = cases.filter(item => ['blocked', 'skipped'].includes(item.status)).length
  const body = cases.map(item => {
    const failure = item.status === 'failed'
      ? `<failure message="${xml(item.message)}">${xml(item.message)}</failure>`
      : ''
    const skippedNode = ['blocked', 'skipped'].includes(item.status)
      ? `<skipped message="${xml(item.message)}"/>`
      : ''
    return `<testcase classname="dfhis.ui" name="${xml(item.name)}" time="0">${failure}${skippedNode}</testcase>`
  }).join('')
  fs.writeFileSync(reportPath, `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="${cases.length}" failures="${failed}" errors="0" skipped="${skipped}" time="${duration.toFixed(3)}">${body}</testsuite>\n`)
}

async function fulfillData (route, returnData) {
  await route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ returnCode: 1, returnMessage: '成功', returnData })
  })
}

async function main () {
  if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('必须通过隔离 UI runner 执行')
  if (!process.env.DFHIS_USERNAME || !process.env.DFHIS_PASSWORD) throw new Error('缺少隔离传入的登录凭据')
  for (const directory of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) {
    fs.mkdirSync(directory, { recursive: true })
  }

  const cases = [
    { name: 'UI-01_worktree_micro_app_mount', status: 'blocked', message: '前置用例未执行' },
    { name: 'UI-02_daily_report_tabs', status: 'blocked', message: '前置用例未执行' },
    { name: 'UI-03_prepayment_details', status: 'blocked', message: '前置用例未执行' },
    { name: 'UI-04_settlement_payment_details', status: 'blocked', message: '前置用例未执行' },
    { name: 'UI-05_unreported_daily_report_details', status: 'blocked', message: '前置用例未执行' },
    { name: 'UI-06_layout_and_console', status: 'blocked', message: '前置用例未执行' }
  ]
  const responses = []
  const consoleMessages = []
  const mappedRequests = []
  const businessRequests = []
  const started = Date.now()
  let browser
  let context
  let page
  let failure
  let reportFixtureMode = 'reported'

  const pass = (index) => Object.assign(cases[index], { status: 'passed', message: '' })
  const fail = (index, error) => Object.assign(cases[index], {
    status: 'failed',
    message: error instanceof Error ? error.message : String(error)
  })

  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.HIS_CHROME_PATH || '/usr/bin/google-chrome',
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-web-security', '--disable-site-isolation-trials']
    })
    context = await browser.newContext({
      viewport: { width: 1600, height: 900 },
      recordVideo: { dir: videoDir, size: { width: 1600, height: 900 } }
    })
    await context.addInitScript(() => {
      window.chrome = { ...window.chrome, isDfHisLauncherStart: false }
    })
    page = await context.newPage()
    page.on('response', response => responses.push({ status: response.status(), url: safeUrl(response.url()) }))
    page.on('console', message => {
      if (['warning', 'error'].includes(message.type())) {
        consoleMessages.push({ type: message.type(), text: redactText(message.text()) })
      }
    })
    page.on('pageerror', error => consoleMessages.push({ type: 'pageerror', text: redactText(error.message) }))

    await page.route('**/apps/23/**', async route => {
      const original = new URL(route.request().url())
      const marker = '/apps/23/'
      const suffix = original.pathname.includes(marker) ? original.pathname.split(marker)[1] : ''
      const localUrl = new URL(`${suffix}${original.search}`, localAppUrl).toString()
      const response = await route.fetch({ url: localUrl })
      mappedRequests.push({ original: safeUrl(original.toString()), local: safeUrl(localUrl), status: response.status() })
      await route.fulfill({ response })
    })
    await page.route('**/api/jj-guahao/riBao/getRiBao1List**', async route => {
      businessRequests.push({ endpoint: 'getRiBao1List', body: route.request().postData() })
      if (reportFixtureMode === 'unreported') {
        await fulfillData(route, [{
          riBaoId: 'RB-UI-UNREPORTED', riBaoBm: 'UI-UNREPORTED', riBaoRq: '2026-08-25T08:00:00',
          yingYongId: '230101', kaiShiSj: '2026-08-25T00:00:00', jieShuSj: '2026-08-25T08:00:00',
          caoZuoYuan: 'DBA', baoBiaoLx: '10', tiJiaoBz: 0, shenHeBz: 0
        }])
        return
      }
      await fulfillData(route, [{
        riBaoId: 'RB-UI-001', riBaoBm: 'UI001', riBaoRq: '2026-08-25T08:00:00',
        kaiShiSj: '2026-08-25T00:00:00', jieShuSj: '2026-08-25T08:00:00',
        caoZuoYuan: 'DBA', baoBiaoLx: '10', tiJiaoBz: 1, shenHeBz: 0
      }])
    })
    await page.route('**/api/jj-guahao/riBao/getRiBao2MxList**', route => fulfillData(route, []))
    await page.route('**/api/jj-guahao/riBao/getYuJiaoKuanMxByRiBaoIdList**', async route => {
      businessRequests.push({ endpoint: 'getYuJiaoKuanMxByRiBaoIdList', body: route.request().postData() })
      await fulfillData(route, [{
        yuJiaoKiD: 'YJK-UI-001', riBaoId: 'RB-UI-001', zhangHuMc: '测试患者',
        jieZhiHao: 'CARD-UI-001', jiaoYiLx: 1, tuiKuanBz: 0, zhiFuFs: '1',
        jiaoKuanJe: 100.50, shouKuanRq: '2026-08-25T08:10:00', shouKuanRen: 'DBA'
      }])
    })
    await page.route('**/api/jj-guahao/riBao/getJieSuanMxByRiBaoIdList**', async route => {
      businessRequests.push({ endpoint: 'getJieSuanMxByRiBaoIdList', body: route.request().postData() })
      await fulfillData(route, [{
        jieSuanId: 'JS-UI-001', riBaoId: 'RB-UI-001', shouFeiId: 'SF-UI-001',
        xingMing: '测试患者', jiuZhenKh: 'CARD-UI-001', shouFeiRq: '2026-08-25T08:20:00',
        shouFeiRen: 'DBA', feiYongHj: 88.60, shiFuJe: 88.60
      }])
    })
    await page.route('**/api/jj-guahao/shouFei/getListZhiFuDanByShouFeiId**', async route => {
      businessRequests.push({ endpoint: 'getListZhiFuDanByShouFeiId', query: new URL(route.request().url()).search })
      await fulfillData(route, [{ zhiFuFs: '1', jinE: 88.60, jiaoYiLsh: 'PAY-UI-001', zhangHuMc: '测试账户' }])
    })

    try {
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
      await page.getByPlaceholder('请输入账户/账号').fill(process.env.DFHIS_USERNAME)
      await page.getByPlaceholder('请输入您的密码').fill(process.env.DFHIS_PASSWORD)
      await page.getByPlaceholder('请选择系统').click()
      const filter = page.getByPlaceholder('请输入系统名称/系统ID/输入码')
      await filter.waitFor({ state: 'visible', timeout: 20_000 })
      await filter.fill('挂号收费')
      const appItem = page.locator('.app-item').filter({ hasText: '挂号收费' }).first()
      await appItem.waitFor({ state: 'visible', timeout: 20_000 })
      await appItem.click()
      await page.getByRole('button', { name: '登 录', exact: true }).click()
      await page.waitForURL(url => !url.pathname.includes('/login'), { timeout: 60_000 })
      await page.getByText('菜单', { exact: true }).first().click()
      const incomeDailyMenu = page.getByText('收入日报', { exact: true }).first()
      await incomeDailyMenu.waitFor({ state: 'visible', timeout: 60_000 })
      await incomeDailyMenu.click()
      const personalDailyReportMenu = page.getByText('个人已日报查询', { exact: true }).first()
      await personalDailyReportMenu.waitFor({ state: 'visible', timeout: 30_000 })
      await personalDailyReportMenu.click()
      await page.getByText('日报日期', { exact: true }).first().waitFor({ state: 'visible', timeout: 30_000 })
      if (!mappedRequests.some(item => item.original.includes('/apps/23/') && item.status === 200)) {
        throw new Error('未观察到 worktree 子应用 entry/asset 映射请求')
      }
      pass(0)
    } catch (error) {
      fail(0, error)
      throw error
    }

    try {
      await page.getByRole('button', { name: '查询', exact: true }).first().click()
      await page.locator('#apps-23 .dx-data-row').first().waitFor({ state: 'visible', timeout: 30_000 })
      for (const label of ['日报', '预交款', '结算']) {
        await page.getByText(label, { exact: true }).last().waitFor({ state: 'visible' })
      }
      pass(1)
    } catch (error) {
      fail(1, error)
      throw error
    }

    try {
      await page.getByText('预交款', { exact: true }).last().click()
      await page.getByText('测试患者', { exact: true }).last().waitFor({ state: 'visible', timeout: 20_000 })
      await page.getByText('充值', { exact: true }).waitFor({ state: 'visible' })
      const request = businessRequests.find(item => item.endpoint === 'getYuJiaoKuanMxByRiBaoIdList')
      if (!request || JSON.stringify(JSON.parse(request.body)) !== JSON.stringify({ riBaoIdList: ['RB-UI-001'] })) {
        throw new Error('预交款请求未严格使用选中日报ID')
      }
      await page.screenshot({ path: path.join(screenshotDir, 'DFHIS-32148-prepayment-details.png'), fullPage: true })
      pass(2)
    } catch (error) {
      fail(2, error)
      throw error
    }

    try {
      await page.getByText('结算', { exact: true }).last().click()
      const settlementRow = page.locator('#apps-23 .dx-data-row').filter({ hasText: '测试患者' }).last()
      await settlementRow.waitFor({ state: 'visible', timeout: 20_000 })
      const request = businessRequests.find(item => item.endpoint === 'getJieSuanMxByRiBaoIdList')
      if (!request || JSON.stringify(JSON.parse(request.body)) !== JSON.stringify({ riBaoIdList: ['RB-UI-001'] })) {
        throw new Error('结算请求未严格使用选中日报ID')
      }
      await settlementRow.locator('.dx-datagrid-group-closed, .dx-master-detail-button').first().click()
      await page.getByText('PAY-UI-001', { exact: true }).waitFor({ state: 'visible', timeout: 20_000 })
      await page.screenshot({ path: path.join(screenshotDir, 'DFHIS-32148-settlement-payment-details.png'), fullPage: true })
      pass(3)
    } catch (error) {
      fail(3, error)
      throw error
    }

    try {
      reportFixtureMode = 'unreported'
      await page.getByText('菜单', { exact: true }).first().click()
      await page.getByText('收入日报', { exact: true }).first().click()
      const generateDailyReportMenu = page.getByText('门诊日报', { exact: true }).first()
      await generateDailyReportMenu.waitFor({ state: 'visible', timeout: 30_000 })
      await generateDailyReportMenu.click()
      await page.getByText('预交款', { exact: true }).last().waitFor({ state: 'visible', timeout: 30_000 })
      await page.getByText('预交款', { exact: true }).last().click()
      await page.getByText('测试患者', { exact: true }).last().waitFor({ state: 'visible', timeout: 20_000 })
      await page.getByText('结算', { exact: true }).last().click()
      await page.locator('#apps-23 .dx-data-row').filter({ hasText: '测试患者' }).last().waitFor({ state: 'visible', timeout: 20_000 })
      const expected = {
        riBaoIdList: [],
        yingYongId: '230101',
        caoZuoYuan: 'DBA',
        kaiShiSj: '2026-08-25T00:00:00',
        jieShuSj: '2026-08-25T08:00:00'
      }
      for (const endpoint of ['getYuJiaoKuanMxByRiBaoIdList', 'getJieSuanMxByRiBaoIdList']) {
        const requests = businessRequests.filter(item => item.endpoint === endpoint)
        const request = requests[requests.length - 1]
        if (!request || JSON.stringify(JSON.parse(request.body)) !== JSON.stringify(expected)) {
          throw new Error(`${endpoint} 未携带完整未日报范围`)
        }
      }
      await page.screenshot({ path: path.join(screenshotDir, 'DFHIS-32148-unreported-details.png'), fullPage: true })
      pass(4)
    } catch (error) {
      fail(4, error)
      throw error
    }

    try {
      const tabLabels = await Promise.all(['日报', '预交款', '结算'].map(async label => {
        const locator = page.getByText(label, { exact: true }).last()
        return { label, rect: await locator.boundingBox() }
      }))
      const gridRect = await page.locator('#apps-23 .ming-xi-grid:visible').boundingBox()
      if (tabLabels.some(item => !item.rect || item.rect.width <= 0 || item.rect.height <= 0) || !gridRect) {
        throw new Error('标签或明细表格几何信息不可见')
      }
      const blockingErrors = consoleMessages.filter(item => item.type === 'pageerror' && /TypeError|ReferenceError|SyntaxError/.test(item.text))
      if (blockingErrors.length) throw new Error(`目标页面脚本错误: ${blockingErrors[0].text}`)
      fs.writeFileSync(path.join(networkDir, 'geometry.json'), `${JSON.stringify({ tabLabels, gridRect }, null, 2)}\n`)
      pass(5)
    } catch (error) {
      fail(5, error)
      throw error
    }
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    if (page) await page.screenshot({ path: path.join(screenshotDir, 'DFHIS-32148-scenario-failed.png'), fullPage: true }).catch(() => {})
  } finally {
    fs.writeFileSync(path.join(networkDir, 'responses.json'), `${JSON.stringify(responses, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'console.json'), `${JSON.stringify(consoleMessages, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'mapped-worktree-requests.json'), `${JSON.stringify(mappedRequests, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'business-requests.json'), `${JSON.stringify(businessRequests, null, 2)}\n`)
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    writeJUnit(cases, (Date.now() - started) / 1000)
  }
  if (failure) throw failure
}

main().catch(error => {
  console.error(error.stack || error.message || String(error))
  process.exitCode = 1
})
