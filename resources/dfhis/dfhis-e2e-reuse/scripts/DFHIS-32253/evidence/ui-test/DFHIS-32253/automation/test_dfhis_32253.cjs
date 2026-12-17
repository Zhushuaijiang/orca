const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32253'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const localEntry = 'http://host.docker.internal:8023/'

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
  } catch (error) {
    return '<invalid-url>'
  }
}

function redactText (value) {
  let result = String(value)
  for (const name of ['DFHIS_USERNAME', 'DFHIS_PASSWORD']) {
    const secret = process.env[name]
    if (secret) result = result.replaceAll(secret, `<${name.toLowerCase()}-redacted>`)
  }
  return result.slice(0, 1000)
}

function writeJUnit (duration, cases, failure) {
  const rows = cases.map(item => {
    const failed = item.status === 'failed'
      ? `<failure message="${xml(item.error || 'failed')}">${xml(item.error || '')}</failure>`
      : ''
    return `<testcase classname="dfhis.ui.infusion" name="${item.id}" time="${item.duration.toFixed(3)}">${failed}</testcase>`
  }).join('')
  const content = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="${cases.length}" failures="${failure ? 1 : 0}" errors="0" skipped="0" time="${duration.toFixed(3)}">${rows}</testsuite>\n`
  fs.writeFileSync(reportPath, content)
}

async function selectSystemAndLogin (page) {
  const username = process.env.DFHIS_USERNAME
  const password = process.env.DFHIS_PASSWORD
  assert.ok(username && password, 'DFHIS 登录凭据未注入')

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  const accountInput = page.getByPlaceholder(/账户|账号/).first()
  await accountInput.waitFor({ state: 'visible', timeout: 60_000 })
  await accountInput.fill(username)
  await page.getByPlaceholder(/密码/).first().fill(password)

  const systemInput = page.getByPlaceholder('请选择系统').first()
  await systemInput.click()
  const systemOption = page.locator('li:visible').filter({ hasText: '门诊护士站' }).last()
  await systemOption.waitFor({ state: 'visible', timeout: 30_000 })
  await systemOption.scrollIntoViewIfNeeded()
  await systemOption.click()

  const loginButton = page.locator('button:visible').filter({ hasText: /登\s*录/ }).last()
  await loginButton.click()
  await page.locator(':text-is("菜单"):visible').last().waitFor({ state: 'visible', timeout: 90_000 })

  const departmentDialog = page.locator('.df-dialog__wrapper:visible').filter({ hasText: '选择科室' }).last()
  const needsDepartment = await departmentDialog.waitFor({ state: 'visible', timeout: 5_000 })
    .then(() => true)
    .catch(() => false)
  if (needsDepartment) {
    const department = departmentDialog.getByText('康复科门诊', { exact: true }).last()
    await department.waitFor({ state: 'visible', timeout: 30_000 })
    await department.click()
    await departmentDialog.getByRole('button', { name: '确定', exact: true }).click()
    await departmentDialog.waitFor({ state: 'hidden', timeout: 30_000 })
  }
}

async function openInfusionMenu (page) {
  await page.locator(':text-is("菜单"):visible').last().click()
  const infusionMenu = page.locator(':text-is("输液管理"):visible').last()
  await infusionMenu.waitFor({ state: 'visible', timeout: 30_000 })
  await infusionMenu.scrollIntoViewIfNeeded()
  await infusionMenu.click()
  await page.waitForFunction(() => {
    const container = document.querySelector('#apps-27')
    const root = container && container.querySelector('#micro-app')
    return Boolean(container && root && container.getBoundingClientRect().width > 0 && root.childElementCount > 0)
  }, null, { timeout: 90_000 })
}

async function switchToV2 (page) {
  const routeSnapshot = await page.evaluate(() => ({
    href: window.location.href,
    hash: window.location.hash,
    pathname: window.location.pathname,
    search: window.location.search,
    historyState: window.history.state
  }))
  fs.writeFileSync(path.join(networkDir, 'route-before-v2.json'), `${JSON.stringify(routeSnapshot, null, 2)}\n`)
  assert.ok(windowRouteContains(routeSnapshot, '/shuYeGuanLi'), `门户路由中未找到输液管理路径：${JSON.stringify(routeSnapshot)}`)
  const v2Url = routeSnapshot.href.replace('/shuYeGuanLi', '/shuYeGuanLiV2')
  await page.goto(v2Url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForFunction(() => window.location.pathname.includes('/shuYeGuanLiV2'), null, { timeout: 30_000 })
  await page.locator('#apps-27').getByText('医嘱关联费用', { exact: true }).waitFor({ state: 'visible', timeout: 60_000 })
}

function windowRouteContains (snapshot, route) {
  return [snapshot.href, snapshot.hash, snapshot.pathname, snapshot.search, JSON.stringify(snapshot.historyState)]
    .some(item => String(item || '').includes(route))
}

async function main () {
  if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('必须通过 UI 沙箱运行')
  for (const directory of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) {
    fs.mkdirSync(directory, { recursive: true })
  }

  const responses = []
  const consoleMessages = []
  const cases = []
  const started = Date.now()
  let browser
  let context
  let failure

  async function runCase (id, action) {
    const caseStarted = Date.now()
    try {
      await action()
      cases.push({ id, status: 'passed', duration: (Date.now() - caseStarted) / 1000 })
    } catch (error) {
      cases.push({ id, status: 'failed', duration: (Date.now() - caseStarted) / 1000, error: error.message })
      throw error
    }
  }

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
    await context.addInitScript(({ entry }) => {
      window.chrome = { ...window.chrome, isDfHisLauncherStart: false }
      window.sessionStorage.setItem('devDebug', 'test')
      window.sessionStorage.setItem('df-web-pishisy', entry)
    }, { entry: localEntry })
    const page = await context.newPage()
    page.on('response', response => responses.push({ status: response.status(), url: safeUrl(response.url()) }))
    page.on('console', message => {
      if (['warning', 'error'].includes(message.type())) {
        consoleMessages.push({ type: message.type(), text: redactText(message.text()) })
      }
    })
    page.on('pageerror', error => consoleMessages.push({ type: 'pageerror', text: redactText(error.message) }))

    await selectSystemAndLogin(page)
    await runCase('UI-001', async () => {
      await openInfusionMenu(page)
      await page.locator('#apps-27 #micro-app').waitFor({ state: 'visible', timeout: 30_000 })
      const localAssets = responses.filter(item => item.status < 400 && item.url.startsWith(localEntry))
      assert.ok(localAssets.length >= 2, '未观察到本地 8023 子应用资源请求')
      assert.ok(localAssets.some(item => /\.(js|css)$/.test(item.url)), '未观察到本地子应用 JS/CSS 资源')
    })
    await runCase('UI-002', async () => {
      await page.locator('#apps-27').getByRole('button', { name: '执行输液卡' }).waitFor({ state: 'visible' })
      assert.equal(await page.locator('#apps-27').getByRole('button', { name: '审核', exact: true }).count(), 0)
    })
    await runCase('UI-003', async () => {
      await switchToV2(page)
      const labels = await page.locator('#apps-27 .v2-actions__flow button').allTextContents()
      assert.deepEqual(labels.map(item => item.trim()), ['审核', '打印', '配药', '开始执行', '巡视', '完成输液', '打印执行单'])
    })
    await runCase('UI-004', async () => {
      assert.equal(await page.locator('#apps-27 .fee-section').count(), 2)
      await page.locator('#apps-27').getByText('本科室其他费用', { exact: true }).waitFor({ state: 'visible' })
    })
    await runCase('UI-005', async () => {
      assert.equal(await page.locator('#apps-27').getByRole('button', { name: '完成输液', exact: true }).isDisabled(), true)
      const measurements = await page.locator('#apps-27').evaluate(root => ({
        appWidth: Math.round(root.getBoundingClientRect().width),
        appHeight: Math.round(root.getBoundingClientRect().height),
        feeSectionCount: root.querySelectorAll('.fee-section').length,
        pageHorizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
      }))
      assert.equal(measurements.pageHorizontalOverflow, false)
      fs.writeFileSync(path.join(networkDir, 'dom-measurements.json'), `${JSON.stringify(measurements, null, 2)}\n`)
    })
    await page.screenshot({ path: path.join(screenshotDir, 'infusion-management-v2.png'), fullPage: true })
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    const page = context && context.pages()[0]
    if (page) await page.screenshot({ path: path.join(screenshotDir, 'scenario-failed.png'), fullPage: true }).catch(() => {})
  } finally {
    fs.writeFileSync(path.join(networkDir, 'responses.json'), `${JSON.stringify(responses, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'console.json'), `${JSON.stringify(consoleMessages, null, 2)}\n`)
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    writeJUnit((Date.now() - started) / 1000, cases, failure)
  }
  if (failure) throw failure
}

main().catch(error => {
  console.error(error.stack || error.message || String(error))
  process.exitCode = 1
})
