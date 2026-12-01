const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32168'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const distRoot = path.join(workRoot, 'runtime', 'df-web-zhuyuansf-dist')
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'f1-route-mount.xml')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const username = process.env.DFHIS_USERNAME
const password = process.env.DFHIS_PASSWORD

function xml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function redact(value) {
  let result = String(value)
  for (const secret of [username, password]) {
    if (secret) result = result.replaceAll(secret, '<redacted>')
  }
  return result.slice(0, 1500)
}

function contentType(filePath) {
  const extension = path.extname(filePath)
  return {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2'
  }[extension] || 'application/octet-stream'
}

function createStaticServer() {
  return http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname)
    const candidate = path.normalize(path.join(distRoot, pathname))
    const safeCandidate = candidate.startsWith(distRoot) ? candidate : path.join(distRoot, 'index.html')
    const filePath = fs.existsSync(safeCandidate) && fs.statSync(safeCandidate).isFile()
      ? safeCandidate
      : path.join(distRoot, 'index.html')
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Content-Type', contentType(filePath))
    fs.createReadStream(filePath).pipe(response)
  })
}

async function main() {
  if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('Run through run_container_ui_test.py')
  if (!username || !password) throw new Error('缺少 DFHIS_USERNAME/DFHIS_PASSWORD')
  for (const directory of [screenshotDir, networkDir, path.dirname(reportPath)]) {
    fs.mkdirSync(directory, { recursive: true })
  }
  const started = Date.now()
  const server = createStaticServer()
  await new Promise((resolve, reject) => server.listen(18029, '0.0.0.0', resolve).once('error', reject))
  let browser
  let context
  let failure
  const consoleMessages = []
  const localAppResponses = []
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.HIS_CHROME_PATH || '/usr/bin/google-chrome',
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-web-security', '--disable-site-isolation-trials']
    })
    context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
    await context.addInitScript(() => {
      window.chrome = { ...window.chrome, isDfHisLauncherStart: false }
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-bui', '//192.168.1.151:8015/apps/00/')
      sessionStorage.setItem('df-web-ruyuanzbzx', '//192.168.1.151:8015/apps/15/')
      sessionStorage.setItem('df-web-zhuyuansf', '//127.0.0.1:18029/')
    })
    const page = await context.newPage()
    page.on('console', (message) => {
      if (['warning', 'error'].includes(message.type())) {
        consoleMessages.push({ type: message.type(), text: redact(message.text()) })
      }
    })
    page.on('pageerror', (error) => consoleMessages.push({ type: 'pageerror', text: redact(error.message) }))
    page.on('response', (response) => {
      if (response.url().startsWith('http://127.0.0.1:18029/')) {
        localAppResponses.push({ status: response.status(), path: new URL(response.url()).pathname })
      }
    })

    await page.goto(baseUrl, { waitUntil: 'networkidle', timeout: 60_000 })
    const inputs = page.locator('input')
    await inputs.first().waitFor({ state: 'visible', timeout: 30_000 })
    await page.getByPlaceholder('请输入账户/账号').fill(username)
    await page.getByPlaceholder('请输入您的密码').fill(password)
    await page.getByPlaceholder('请选择系统').click()
    await page.getByText('入院准备中心', { exact: false }).last().click()
    await page.getByText('登 录', { exact: true }).click()

    await page.getByText('菜单', { exact: true }).waitFor({ state: 'visible', timeout: 60_000 })
    await page.getByText('菜单', { exact: true }).click()
    await page.waitForTimeout(2_000)
    const menuText = (await page.locator('body').innerText()).replace(/\s+/g, ' ').trim()
    if (!menuText.includes('业务处理') || !menuText.includes('入院准备中心')) {
      throw new Error(`F1 阻断：入院准备中心已登录，但业务菜单不完整：${redact(menuText)}`)
    }
    await page.getByText('入院准备中心', { exact: true }).last().click()
    await page.getByText(/待登记\(\d+\)/).waitFor({ state: 'visible', timeout: 60_000 })
    const dataRows = page.locator('.dx-data-row')
    const rowCount = await dataRows.count()
    await page.evaluate(() => {
      window.globalEvent.emit('loadChildApp', {
        childDialogConfig: { fullscreen: true },
        dialogTitle: '预入院登记',
        appName: 'df-web-zhuyuansf',
        routeTo: { path: '/ruYuanDj', query: { yeWuLx: '12' } }
      })
    })

    await page.getByText('预入院登记', { exact: true }).last().waitFor({ state: 'visible', timeout: 60_000 })
    await page.locator('text=预入院登记').last().waitFor({ state: 'visible', timeout: 10_000 })
    const localEntryLoaded = localAppResponses.some((item) => item.status === 200 && item.path === '/')
    if (!localEntryLoaded) throw new Error('F1 失败：未观察到本次构建的 df-web-zhuyuansf 入口加载')

    const observed = {
      caseId: 'F1',
      currentPath: new URL(page.url()).pathname,
      selectedSystem: '入院准备中心',
      routeDialog: '预入院登记',
      targetApp: 'df-web-zhuyuansf',
      targetRoute: '/ruYuanDj',
      localBuildEntryLoaded: true,
      routeMode: 'synthetic-empty-query-no-patient',
      pendingRowCountObserved: rowCount,
      businessMutationTriggered: false
    }
    fs.writeFileSync(path.join(networkDir, 'f1-route-mount-observed.json'), `${JSON.stringify(observed, null, 2)}\n`)
    await page.screenshot({ path: path.join(screenshotDir, 'f1-pre-admission-route-mounted.png'), fullPage: true })
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    const page = context?.pages()[0]
    if (page) {
      await page.screenshot({ path: path.join(screenshotDir, 'f1-route-mount-failed.png'), fullPage: true }).catch(() => {})
    }
  } finally {
    fs.writeFileSync(path.join(networkDir, 'f1-local-app-responses.json'), `${JSON.stringify(localAppResponses, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'f1-console.json'), `${JSON.stringify(consoleMessages, null, 2)}\n`)
    await context?.close().catch(() => {})
    await browser?.close().catch(() => {})
    await new Promise((resolve) => server.close(resolve))
    const duration = (Date.now() - started) / 1000
    const failureXml = failure
      ? `<failure message="${xml(failure.message)}">${xml(failure.stack || failure.message)}</failure>`
      : ''
    fs.writeFileSync(
      reportPath,
      `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}.ui" tests="1" failures="${failure ? 1 : 0}" errors="0" skipped="0" time="${duration.toFixed(3)}"><testcase classname="dfhis.ui" name="F1_route_mount" time="${duration.toFixed(3)}">${failureXml}</testcase></testsuite>\n`
    )
  }
  if (failure) throw failure
}

main().catch((error) => {
  console.error(redact(error.stack || error.message || String(error)))
  process.exitCode = 1
})
