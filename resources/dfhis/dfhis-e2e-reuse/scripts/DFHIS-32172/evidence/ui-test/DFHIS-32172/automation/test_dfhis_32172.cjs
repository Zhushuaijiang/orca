const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32172'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const outcomePath = path.join(workRoot, 'reports', 'case-outcomes.json')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const localBuiEntry = 'http://localhost:8035'
const hostBuiEntry = 'http://host.docker.internal:8035'

function xml (value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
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

async function firstVisible (locators) {
  for (const locator of locators) {
    const count = Math.min(await locator.count().catch(() => 0), 30)
    for (let index = 0; index < count; index += 1) {
      const candidate = locator.nth(index)
      if (await candidate.isVisible().catch(() => false)) return candidate
    }
  }
  return null
}

async function firstVisibleAcrossFrames (page, locatorFactories) {
  for (const frame of page.frames()) {
    const locator = await firstVisible(locatorFactories.map(factory => factory(frame)))
    if (locator) return locator
  }
  return null
}

async function login (page) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForTimeout(15_000)
  const username = await firstVisibleAcrossFrames(page, [
    frame => frame.getByPlaceholder('请输入账户/账号'),
    frame => frame.getByPlaceholder('请输入账号'),
    frame => frame.locator('input[placeholder*="账户"]')
  ])
  const password = await firstVisibleAcrossFrames(page, [
    frame => frame.getByPlaceholder('请输入您的密码'),
    frame => frame.getByPlaceholder('请输入密码'),
    frame => frame.locator('input[type="password"]')
  ])
  if (!username || !password) {
    const frameState = await Promise.all(page.frames().map(async frame => ({
      url: safeUrl(frame.url()),
      text: redactText(await frame.locator('body').innerText().catch(() => ''))
    })))
    fs.writeFileSync(path.join(networkDir, 'frame-state.json'), `${JSON.stringify(frameState, null, 2)}\n`)
    throw new Error('152 主壳登录输入框不可见；已记录跨 frame 诊断')
  }
  await username.fill(process.env.DFHIS_USERNAME || '')
  await password.fill(process.env.DFHIS_PASSWORD || '')

  const systemInput = await firstVisibleAcrossFrames(page, [
    frame => frame.getByPlaceholder('请选择系统'),
    frame => frame.locator('input[placeholder*="系统"]')
  ])
  if (systemInput) {
    await systemInput.click()
    const doctorStation = await firstVisibleAcrossFrames(page, [
      frame => frame.getByText(/病区医生站/),
      frame => frame.getByText(/日间手术室/),
      frame => frame.getByText(/病区护士站/)
    ])
    if (!doctorStation) throw new Error('登录系统列表中未找到临床站点')
    await doctorStation.click()
  }

  const loginButton = await firstVisibleAcrossFrames(page, [
    frame => frame.getByRole('button', { name: /登\s*录/ }),
    frame => frame.getByText(/登\s*录/, { exact: true })
  ])
  if (!loginButton) throw new Error('登录按钮不可见')
  await loginButton.click()
  await page.waitForTimeout(3000)

  const departmentDialog = await firstVisibleAcrossFrames(page, [
    frame => frame.getByText('选择科室', { exact: true }),
    frame => frame.getByText('选择病区', { exact: true }),
    frame => frame.getByText('选择开单科室', { exact: true })
  ])
  if (departmentDialog) {
    const option = await firstVisibleAcrossFrames(page, [
      frame => frame.getByText(/测试住院科室/),
      frame => frame.getByText(/测试病区/),
      frame => frame.getByText(/麻醉科/)
    ])
    if (!option) throw new Error('科室选择弹窗中没有可用测试科室')
    await option.click()
    const confirm = await firstVisibleAcrossFrames(page, [
      frame => frame.getByRole('button', { name: /确\s*定/ }),
      frame => frame.getByRole('button', { name: /进\s*入/ })
    ])
    if (confirm) await confirm.click()
  }
  await page.waitForTimeout(4000)
}

async function openConsultationQuery (page) {
  const menu = await firstVisibleAcrossFrames(page, [frame => frame.getByText('菜单', { exact: true }), frame => frame.getByRole('button', { name: '菜单' })])
  if (!menu) throw new Error('业务主界面未找到“菜单”入口')
  await menu.click()
  await page.waitForTimeout(800)
  const consultation = await firstVisibleAcrossFrames(page, [frame => frame.getByText('会诊查询', { exact: true }), frame => frame.getByText(/会诊查询/)])
  if (!consultation) throw new Error('当前账号菜单中没有“会诊查询”权限')
  await consultation.click()
  await page.waitForTimeout(5000)

  const queryField = await firstVisibleAcrossFrames(page, [
    frame => frame.getByPlaceholder('请输入患者姓名'),
    frame => frame.getByText('普通会诊', { exact: true }),
    frame => frame.getByText('会诊状态', { exact: true })
  ])
  if (!queryField) throw new Error('会诊查询页面未成功渲染')
}

async function inspectMdtIfAvailable (page, outcomes) {
  const mdt = page.getByText('MDT会诊', { exact: true })
  const visibleMdt = await firstVisible([mdt])
  if (!visibleMdt) {
    outcomes.push({ id: 'UI-004', status: 'blocked', reason: '152 当前查询结果无可安全读取的待处理 MDT 会诊数据' })
    return
  }
  await visibleMdt.dblclick()
  await page.waitForTimeout(2500)
  const dialog = page.getByText('会诊申请', { exact: true })
  if (!(await dialog.isVisible().catch(() => false))) {
    outcomes.push({ id: 'UI-004', status: 'blocked', reason: '现有 MDT 行无法以只读双击方式打开详情' })
    return
  }
  const fallbackTitle = page.getByText('我的会诊意见', { exact: true })
  if (await fallbackTitle.isVisible().catch(() => false)) throw new Error('MTD 当前受邀科室仍解析失败，标题回退为“我的会诊意见”')
  await page.screenshot({ path: path.join(screenshotDir, '04-mtd-current-department.png'), fullPage: true })
  outcomes.push({ id: 'UI-004', status: 'passed', reason: '只读打开 MTD 详情，当前受邀科室标题已明确解析；未执行保存或完成' })
}

async function main () {
  if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('Run through run_container_ui_test.py')
  for (const directory of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) fs.mkdirSync(directory, { recursive: true })
  const responses = []
  const consoleMessages = []
  const outcomes = []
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
    context = await browser.newContext({ viewport: { width: 1600, height: 900 }, recordVideo: { dir: videoDir, size: { width: 1600, height: 900 } } })
    await context.addInitScript((entry) => {
      window.chrome = { ...window.chrome, isDfHisLauncherStart: false }
      sessionStorage.setItem('buiDebuggerUrl', entry)
    }, localBuiEntry)
    const page = await context.newPage()
    for (const port of ['8034', '8035']) {
      await page.route(`http://localhost:${port}/**`, async route => {
        const targetUrl = route.request().url().replace(`http://localhost:${port}`, hostBuiEntry)
        const response = await route.fetch({ url: targetUrl })
        await route.fulfill({ response })
      })
    }
    page.on('response', response => responses.push({ status: response.status(), url: safeUrl(response.url()) }))
    page.on('console', message => {
      if (['warning', 'error'].includes(message.type())) consoleMessages.push({ type: message.type(), text: redactText(message.text()) })
    })
    page.on('pageerror', error => consoleMessages.push({ type: 'pageerror', text: redactText(error.message) }))

    await login(page)
    outcomes.push({ id: 'UI-001', status: 'passed', reason: '152 真实登录并进入临床站点' })
    await page.screenshot({ path: path.join(screenshotDir, '01-clinical-station.png'), fullPage: true })
    await openConsultationQuery(page)
    outcomes.push({ id: 'UI-002', status: 'passed', reason: '通过真实菜单进入会诊查询页面' })
    await page.screenshot({ path: path.join(screenshotDir, '02-consultation-query.png'), fullPage: true })

    const localBuiResponses = responses.filter(item => /localhost:803[45]/.test(item.url) && item.status < 400)
    if (!localBuiResponses.some(item => /\.(js|css)$/.test(item.url))) throw new Error('未证明本需求本地 BUI JS/CSS 已由页面加载')
    const fatalBuiErrors = consoleMessages.filter(item => /bootstrap|mount|dfbui|webpack.*error/i.test(item.text))
    if (fatalBuiErrors.length) throw new Error(`本地 BUI 挂载出现错误：${fatalBuiErrors[0].text}`)
    outcomes.push({ id: 'UI-003', status: 'passed', reason: '本地 BUI entry/JS/CSS 已加载且无 bootstrap/mount 错误' })
    await inspectMdtIfAvailable(page, outcomes)
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    const page = context?.pages()[0]
    if (page) await page.screenshot({ path: path.join(screenshotDir, 'scenario_failed.png'), fullPage: true }).catch(() => {})
  } finally {
    fs.writeFileSync(path.join(networkDir, 'responses.json'), `${JSON.stringify(responses, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'console.json'), `${JSON.stringify(consoleMessages, null, 2)}\n`)
    fs.writeFileSync(outcomePath, `${JSON.stringify(outcomes, null, 2)}\n`)
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    const duration = (Date.now() - started) / 1000
    const failureXml = failure ? `<failure message="${xml(failure.message)}">${xml(failure.stack || failure.message)}</failure>` : ''
    fs.writeFileSync(reportPath, `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="1" failures="${failure ? 1 : 0}" errors="0" skipped="0" time="${duration.toFixed(3)}"><testcase classname="dfhis.ui" name="consultation_query" time="${duration.toFixed(3)}">${failureXml}</testcase></testsuite>\n`)
  }
  if (failure) throw failure
}

main().catch(error => {
  console.error(error.stack || error.message || String(error))
  process.exitCode = 1
})
