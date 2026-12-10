const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32118'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const geometryPath = path.join(workRoot, 'reports', 'geometry.json')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.200.178:9001/'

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
  return result.slice(0, 1000)
}

function writeJUnit ({ duration, error }) {
  const failure = error
    ? `<failure message="${xml(error.message)}">${xml(error.stack || error.message)}</failure>`
    : ''
  const failed = error ? 1 : 0
  const content = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="3" failures="${failed}" errors="0" skipped="0" time="${duration.toFixed(3)}"><testcase classname="dfhis.ui" name="real_shell_mount"/><testcase classname="dfhis.ui" name="scope_editor_visible"/><testcase classname="dfhis.ui" name="dialog_geometry">${failure}</testcase></testsuite>\n`
  fs.writeFileSync(reportPath, content)
}

async function proxyLocalApp (route) {
  const original = route.request().url()
  let rewritten = original
  if (original.startsWith('http://192.168.1.63:8020')) {
    rewritten = original.replace('http://192.168.1.63:8020', 'http://192.168.200.178:8021')
  } else if (original.startsWith('http://localhost:8034')) {
    rewritten = original.replace('http://localhost:8034', 'http://192.168.200.178:8034')
  }
  if (rewritten === original) return route.continue()
  const response = await route.fetch({ url: rewritten })
  return route.fulfill({ response })
}

async function loginAndOpenTarget (page) {
  await page.route('**/*', proxyLocalApp)
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  const username = page.getByPlaceholder(/请输入账户\/账号/).last()
  await username.fill(process.env.DFHIS_USERNAME || '')
  await username.blur()
  await page.getByPlaceholder('请输入您的密码').fill(process.env.DFHIS_PASSWORD || '')
  await page.getByPlaceholder('请选择系统').click()
  const filter = page.getByPlaceholder('请输入系统名称/系统ID/输入码')
  await filter.waitFor({ state: 'visible', timeout: 30_000 })
  await filter.fill('模板编辑器')
  await page.locator('.app-item').filter({ hasText: '模板编辑器' }).first().click()
  const loginButton = page.getByRole('button', { name: '登 录' })
  await loginButton.waitFor({ state: 'visible' })
  await loginButton.click()
  await page.getByText('菜单', { exact: true }).waitFor({ state: 'visible', timeout: 60_000 })
  await page.getByText('菜单', { exact: true }).click()
  await page.getByText('模板维护', { exact: true }).waitFor({ state: 'visible', timeout: 30_000 })
  await page.getByText('模板维护', { exact: true }).click()
  const root = page.locator('#apps-71')
  await root.waitFor({ state: 'visible', timeout: 60_000 })
  await page.waitForFunction(() => {
    const rootElement = document.querySelector('#apps-71')
    return rootElement && rootElement.childElementCount > 0 && rootElement.textContent.trim().length > 0
  }, null, { timeout: 60_000 })
  return root
}

async function openNewTemplateDialog (page, root) {
  const templateTypeNode = root.locator('.df-tree-node').filter({ hasText: '测试文书' }).first()
  const fallbackTypeNode = root.locator('.df-tree-node:has(.df-tree--operations-open-icon)').first()
  const targetNode = await templateTypeNode.count() ? templateTypeNode : fallbackTypeNode
  await targetNode.waitFor({ state: 'visible', timeout: 30_000 })
  await targetNode.hover()
  await targetNode.locator('.df-tree--operations-open-icon').click()
  const addTemplate = page.locator('.df-tree--poper__more-operations:visible').getByText('新增模板', { exact: true })
  await addTemplate.waitFor({ state: 'visible', timeout: 10_000 })
  await addTemplate.click()
  const dialog = page.getByText('新增模板', { exact: true }).locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " df-dialog ") or contains(concat(" ", normalize-space(@class), " "), " el-dialog ")][1]')
  await dialog.waitFor({ state: 'visible', timeout: 30_000 })
  return dialog
}

async function main () {
  if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('Run through run_container_ui_test.py')
  for (const directory of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) {
    fs.mkdirSync(directory, { recursive: true })
  }
  const responses = []
  const consoleMessages = []
  const started = Date.now()
  let browser
  let context
  let failure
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
    const page = await context.newPage()
    page.on('response', response => responses.push({ status: response.status(), url: safeUrl(response.url()) }))
    page.on('console', message => {
      if (['warning', 'error'].includes(message.type())) {
        consoleMessages.push({ type: message.type(), text: redactText(message.text()) })
      }
    })
    page.on('pageerror', error => consoleMessages.push({ type: 'pageerror', text: redactText(error.message) }))

    const root = await loginAndOpenTarget(page)
    const dialog = await openNewTemplateDialog(page, root)
    await dialog.getByText('使用范围', { exact: true }).waitFor({ state: 'visible' })
    if (await dialog.locator('.df-form-item__label, .el-form-item__label').filter({ hasText: /^院区$/ }).count()) {
      throw new Error('旧的单院区表单项仍然存在')
    }
    await dialog.getByText('全院', { exact: true }).first().waitFor({ state: 'visible' })
    await dialog.getByText('指定科室', { exact: true }).first().waitFor({ state: 'visible' })
    const box = await dialog.boundingBox()
    if (!box) throw new Error('无法测量模板属性弹窗')
    const geometry = {
      viewport: { width: 1600, height: 900 },
      dialog: box,
      widthRatio: box.width / 1600,
      heightRatio: box.height / 900,
      appRootChildren: await root.locator(':scope > *').count()
    }
    fs.writeFileSync(geometryPath, `${JSON.stringify(geometry, null, 2)}\n`)
    if (Math.abs(geometry.widthRatio - 0.9) > 0.03 || Math.abs(geometry.heightRatio - 0.8) > 0.03) {
      throw new Error(`弹窗几何不符合 90%×80%：${geometry.widthRatio.toFixed(3)}×${geometry.heightRatio.toFixed(3)}`)
    }
    await page.screenshot({ path: path.join(screenshotDir, 'DFHIS-32118-template-scope.png'), fullPage: true })
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    const page = context?.pages()[0]
    if (page) await page.screenshot({ path: path.join(screenshotDir, 'DFHIS-32118-failed.png'), fullPage: true }).catch(() => {})
  } finally {
    fs.writeFileSync(path.join(networkDir, 'responses.json'), `${JSON.stringify(responses, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'console.json'), `${JSON.stringify(consoleMessages, null, 2)}\n`)
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    writeJUnit({ duration: (Date.now() - started) / 1000, error: failure })
  }
  if (failure) throw failure
}

main().catch(error => {
  console.error(error.stack || error.message || String(error))
  process.exitCode = 1
})
