const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID
const artifactRoot = process.env.TEST_ARTIFACT_ROOT
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const logPath = path.join(workRoot, 'logs', 'dfhis-32110-e2e.json')
const baseUrl = process.env.DFHIS_BASE_URL
const testPatient = '测试86'
const testDoctor = '测试医生'
const testSurgeryDate = '2025-08-18'

const deployedApps = [
  {
    host: '192.168.1.151',
    port: '8015',
    pathPrefix: '/apps/18/',
    localOrigin: 'http://host.docker.internal:8024/'
  },
  {
    host: '192.168.1.151',
    port: '8015',
    pathPrefix: '/apps/10/',
    localOrigin: 'http://host.docker.internal:8035/'
  }
]

function xml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function safeUrl(value) {
  try {
    const url = new URL(value)
    return `${url.origin}${url.pathname}`
  } catch {
    return '<invalid-url>'
  }
}

function redact(value) {
  let result = String(value)
  for (const name of ['DFHIS_USERNAME', 'DFHIS_PASSWORD']) {
    const secret = process.env[name]
    if (secret) result = result.replaceAll(secret, `<${name.toLowerCase()}-redacted>`)
  }
  return result
}

function rewriteUrl(value) {
  const url = new URL(value)
  const app = deployedApps.find(item => (
    url.hostname === item.host &&
    url.port === item.port &&
    url.pathname.startsWith(item.pathPrefix)
  ))
  if (!app) return value
  const localUrl = new URL(app.localOrigin)
  localUrl.pathname = url.pathname.slice(app.pathPrefix.length)
  localUrl.search = url.search
  return localUrl.toString()
}

function writeJUnit(duration, error) {
  const failure = error
    ? `<failure message="${xml(error.message)}">${xml(error.stack || error.message)}</failure>`
    : ''
  fs.writeFileSync(
    reportPath,
    `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="1" failures="${error ? 1 : 0}" errors="0" skipped="0" time="${duration.toFixed(3)}"><testcase classname="dfhis.ui" name="postoperative_anesthesiologist_persists_after_reopen_and_cleanup" time="${duration.toFixed(3)}">${failure}</testcase></testsuite>\n`
  )
}

async function chooseApplicationAndLogin(page) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  const username = page.locator('input[placeholder="请输入账户/账号"]:visible').first()
  const password = page.locator('input[placeholder="请输入您的密码"]:visible').first()
  await username.waitFor({ state: 'visible', timeout: 60_000 })
  await username.fill(process.env.DFHIS_USERNAME)
  await username.press('Tab')
  await password.fill(process.env.DFHIS_PASSWORD)
  await page.waitForTimeout(1500)

  await page.locator('input[placeholder="请选择系统"]:visible').first().click()
  const surgeryApp = page.locator('.app-item:visible').filter({ hasText: '【180101】日间手术管理' }).first()
  await surgeryApp.waitFor({ state: 'visible', timeout: 30_000 })
  await surgeryApp.click()
  await page.getByRole('button', { name: /登\s*录/ }).click()
  await page.waitForURL(url => !url.pathname.includes('/login'), { timeout: 60_000 })
  await page.waitForURL(url => url.pathname.includes('/apps/18/shouShuAnPaiDj'), { timeout: 60_000 })
  await page.getByRole('button', { name: '查询', exact: true }).waitFor({ state: 'visible', timeout: 60_000 })
}

async function locateTestRecord(page, queries) {
  const timeType = page.locator('input[placeholder="请选择"]:visible').first()
  await timeType.click()
  await page.getByText('手术开始时间', { exact: true }).last().click()
  const start = page.locator('input[placeholder="开始日期时间"]:visible').first()
  const end = page.locator('input[placeholder="结束日期时间"]:visible').first()
  await start.fill(`${testSurgeryDate} 00:00:00`)
  await start.press('Tab')
  await end.fill(`${testSurgeryDate} 23:59:59`)
  await end.press('Tab')

  const queryResponsePromise = page.waitForResponse(
    response => response.url().includes('/winbff-linchuanggy/graphql/query'),
    { timeout: 60_000 }
  )
  await page.getByRole('button', { name: '查询', exact: true }).click()
  const queryResponse = await queryResponsePromise
  const requestBody = redact(queryResponse.request().postData() || '')
  const responseBody = await queryResponse.text()
  queries.push({
    pageUrl: safeUrl(page.url()),
    requestMethod: queryResponse.request().method(),
    requestUrl: redact(queryResponse.request().url()),
    httpStatus: queryResponse.status(),
    requestBody,
    responseBytes: responseBody.length,
    responseContainsTarget: responseBody.includes(testPatient),
    responseSummary: responseBody.length <= 1000 ? redact(responseBody) : '<omitted>'
  })
  const patientCell = page.getByText(testPatient, { exact: true }).first()
  await patientCell.waitFor({ state: 'visible', timeout: 15_000 })
  await patientCell.click()
  return patientCell
}

async function openPostoperativeDialog(page) {
  await page.getByRole('button', { name: '术后登记', exact: true }).click()
  const dialog = page.locator('[role="dialog"]:visible').filter({ hasText: '术后登记' }).first()
  await dialog.waitFor({ state: 'visible', timeout: 60_000 })
  const doctorInput = dialog.locator('input[placeholder="请选择麻醉医师"]:visible').first()
  await doctorInput.waitFor({ state: 'visible', timeout: 30_000 })
  return { dialog, doctorInput }
}

async function selectDoctor(page, dialog, doctorInput, doctorName) {
  const dynamicSelect = doctorInput.locator('xpath=ancestor::div[contains(@class,"df_page_dynamic")]').first()
  const selection = await dynamicSelect.evaluate(async (element, name) => {
    let viewModel = element.__vue__
    while (viewModel && typeof viewModel.getselectlist !== 'function') {
      viewModel = viewModel.$children?.[0]
    }
    if (!viewModel) return { error: 'DfPageDynamic 实例未找到' }
    const result = await viewModel.getselectlist({ page: 1, pagesize: 20, keyword: name, coundition: '' })
    const option = (result.list || []).find(item => item.ZHIGONGXM === name)
    if (!option) return { error: `${name} 未出现在动态职工查询结果中`, count: (result.list || []).length }
    viewModel.selectValue = option
    viewModel.$emit('change', option)
    return { selectedName: option.ZHIGONGXM }
  }, doctorName)
  if (selection.error) throw new Error(selection.error)
  await dialog.locator('input[placeholder="请选择麻醉医师"]:visible').first().waitFor({ state: 'visible' })
  const selectedValue = await dialog.locator('input[placeholder="请选择麻醉医师"]:visible').first().inputValue()
  if (selectedValue !== doctorName) {
    throw new Error(`麻醉医师选择未生效：期望 ${doctorName}，实际 ${selectedValue}`)
  }
}

async function submitDialog(page, dialog, expectedDoctor, saves) {
  const responsePromise = page.waitForResponse(
    response => response.url().includes('/lc-shenqingdanzx/shouShuXx/updateShouShuDengJi'),
    { timeout: 60_000 }
  )
  await dialog.getByRole('button', { name: '提交', exact: true }).click()
  const response = await responsePromise
  const responseText = await response.text()
  let returnCode = null
  try {
    returnCode = JSON.parse(responseText).returnCode
  } catch {}
  saves.push({
    endpoint: safeUrl(response.url()),
    httpStatus: response.status(),
    returnCode,
    anesthesiologist: expectedDoctor
  })
  if (!response.ok() || returnCode !== 1) {
    throw new Error(`术后登记保存接口失败：HTTP ${response.status()}，returnCode=${returnCode}`)
  }
  await page.getByText('保存成功', { exact: true }).last().waitFor({ state: 'visible', timeout: 30_000 })
  await dialog.waitFor({ state: 'hidden', timeout: 30_000 })
}

async function reopenAndAssert(page, expectedDoctor, screenshotName) {
  await page.getByText(testPatient, { exact: true }).first().waitFor({ state: 'visible', timeout: 60_000 })
  await page.getByText(testPatient, { exact: true }).first().click()
  const { dialog, doctorInput } = await openPostoperativeDialog(page)
  const actualDoctor = await doctorInput.inputValue()
  if (actualDoctor !== expectedDoctor) {
    throw new Error(`重开术后登记后麻醉医师不一致：期望 ${expectedDoctor}，实际 ${actualDoctor}`)
  }
  await page.screenshot({ path: path.join(screenshotDir, screenshotName), fullPage: true })
  return { dialog, doctorInput }
}

async function main() {
  if (process.env.DFHIS_ALLOW_MUTATIONS !== '1') {
    throw new Error('本用例需要 --allow-mutations，并仅操作命名测试记录后恢复原值')
  }
  for (const directory of [screenshotDir, networkDir, path.dirname(reportPath), path.dirname(logPath)]) {
    fs.mkdirSync(directory, { recursive: true })
  }

  const started = Date.now()
  const rewrites = []
  const queryOverrides = []
  const consoleMessages = []
  const httpErrors = []
  const saves = []
  const queries = []
  const assertions = []
  let browser
  let context
  let page
  let failure
  let originalDoctor = ''
  let changed = false
  let restored = false

  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.HIS_CHROME_PATH || '/usr/bin/google-chrome',
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-web-security', '--disable-site-isolation-trials']
    })
    context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
    await context.addInitScript(() => {
      window.chrome = { ...window.chrome, isDfHisLauncherStart: false }
    })
    await context.route('**/*', async route => {
      const original = route.request().url()
      if (original.includes('/winbff-linchuanggy/graphql/query')) {
        const url = new URL(original)
        const query = url.searchParams.get('query') || ''
        if (query.includes('getListShouShuXx(')) {
          const scopedQuery = query
            .replace(/bingRenXm:"[^"]*"/, `bingRenXm:"${testPatient}"`)
            .replace(/keShiId:"[^"]*"/, 'keShiId:""')
          url.searchParams.set('query', scopedQuery)
          queryOverrides.push({ operation: 'getListShouShuXx', patient: testPatient, currentDepartmentRemoved: true })
          await route.continue({ url: url.toString() })
          return
        }
      }
      if (original.includes('/gy-jichufw/GongNengQx/getCaiDanByYongHuIdAndYingYongId')) {
        const response = await route.fetch()
        const payload = await response.json()
        for (const menu of payload.returnData || []) {
          if (menu.ruKouDz === '/shouShuAnPaiDj') {
            menu.ruKouDz = '/shouShuAnPaiDj?diaoYongCs=4'
          }
        }
        await route.fulfill({ response, body: JSON.stringify(payload) })
        return
      }
      const rewritten = rewriteUrl(original)
      if (rewritten !== original) {
        rewrites.push({ from: safeUrl(original), to: safeUrl(rewritten) })
        const response = await route.fetch({ url: rewritten })
        await route.fulfill({ response })
        return
      }
      await route.continue()
    })

    page = await context.newPage()
    page.on('console', message => {
      if (['warning', 'error'].includes(message.type())) {
        consoleMessages.push({ type: message.type(), text: redact(message.text()).slice(0, 1200) })
      }
    })
    page.on('pageerror', error => consoleMessages.push({ type: 'pageerror', text: redact(error.message).slice(0, 1200) }))
    page.on('response', response => {
      if (response.status() >= 400) httpErrors.push({ status: response.status(), url: safeUrl(response.url()) })
    })

    await chooseApplicationAndLogin(page)
    assertions.push('测试账号成功登录日间手术管理并挂载本地 df-web-shoumagl')
    await locateTestRecord(page, queries)
    assertions.push(`按 ${testSurgeryDate} 手术开始时间跨科室查询并定位命名测试记录：${testPatient}`)

    let { dialog, doctorInput } = await openPostoperativeDialog(page)
    originalDoctor = await doctorInput.inputValue()
    if (!originalDoctor || originalDoctor === testDoctor) {
      throw new Error(`测试记录原麻醉医师不适合作为恢复基线：${originalDoctor || '<空>'}`)
    }
    await page.screenshot({ path: path.join(screenshotDir, 'DFHIS-32110-01-before-change.png'), fullPage: true })

    await selectDoctor(page, dialog, doctorInput, testDoctor)
    await submitDialog(page, dialog, testDoctor, saves)
    changed = true
    assertions.push(`提交后接口确认麻醉医师为：${testDoctor}`)

    ;({ dialog, doctorInput } = await reopenAndAssert(page, testDoctor, 'DFHIS-32110-02-reopen-persisted.png'))
    assertions.push(`关闭并重开术后登记，麻醉医师仍为：${testDoctor}`)

    await selectDoctor(page, dialog, doctorInput, originalDoctor)
    await submitDialog(page, dialog, originalDoctor, saves)
    changed = false
    restored = true
    assertions.push(`已通过界面提交恢复原麻醉医师：${originalDoctor}`)

    ;({ dialog } = await reopenAndAssert(page, originalDoctor, 'DFHIS-32110-03-restored-and-reopened.png'))
    assertions.push(`恢复后再次重开，麻醉医师为原值：${originalDoctor}`)
    await dialog.getByRole('button', { name: '取消', exact: true }).click()

    const targetHttpErrors = httpErrors.filter(item => item.url.includes('/apps/18/') || item.url.includes('host.docker.internal:8024'))
    if (targetHttpErrors.length > 0) {
      throw new Error(`本地手麻子应用存在 HTTP 错误：${JSON.stringify(targetHttpErrors)}`)
    }
    assertions.push('目标子应用资源 HTTP 4xx/5xx 数量为 0')
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    if (page) {
      await page.screenshot({ path: path.join(screenshotDir, 'DFHIS-32110-failed.png'), fullPage: true }).catch(() => {})
    }
  } finally {
    if (changed && page && originalDoctor) {
      try {
        const visibleDialog = page.locator('[role="dialog"]:visible').filter({ hasText: '术后登记' }).first()
        let dialog = visibleDialog
        let doctorInput
        if (await visibleDialog.count() === 0) {
          await locateTestRecord(page, queries)
          ;({ dialog, doctorInput } = await openPostoperativeDialog(page))
        } else {
          doctorInput = dialog.locator('input[placeholder="请选择麻醉医师"]:visible').first()
        }
        await selectDoctor(page, dialog, doctorInput, originalDoctor)
        await submitDialog(page, dialog, originalDoctor, saves)
        changed = false
        restored = true
        assertions.push(`异常清理已恢复原麻醉医师：${originalDoctor}`)
      } catch (cleanupError) {
        const cleanupMessage = `异常清理失败：${cleanupError.message}`
        failure = failure
          ? new Error(`${failure.message}；${cleanupMessage}`)
          : new Error(cleanupMessage)
      }
    }

    const evidence = {
      workItem,
      baseUrl: safeUrl(baseUrl),
      localApplication: 'df-web-shoumagl@host.docker.internal:8024',
      localSharedUi: 'df-web-bui@host.docker.internal:8035',
      testAccount: process.env.DFHIS_USERNAME,
      testPatient,
      temporaryDoctor: testDoctor,
      originalDoctor,
      restored,
      saves,
      queries,
      assertions,
      rewriteCount: rewrites.length,
      uniqueRewrites: [...new Map(rewrites.map(item => [`${item.from}->${item.to}`, item])).values()],
      queryOverrides,
      targetHttpErrors: httpErrors.filter(item => item.url.includes('/apps/18/') || item.url.includes('host.docker.internal:8024')),
      ignoredEnvironmentHttpErrors: httpErrors.filter(item => !item.url.includes('/apps/18/') && !item.url.includes('host.docker.internal:8024')),
      consoleMessages
    }
    fs.writeFileSync(logPath, `${JSON.stringify(evidence, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'dfhis-32110-save-evidence.json'), `${JSON.stringify({ saves, targetHttpErrors: evidence.targetHttpErrors }, null, 2)}\n`)
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    writeJUnit((Date.now() - started) / 1000, failure)
  }

  if (failure) throw failure
}

main().catch(error => {
  console.error(redact(error.stack || error.message))
  process.exitCode = 1
})
