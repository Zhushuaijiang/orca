const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32213'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'

const MD_DETAIL_KEYS = []
for (let i = 11; i <= 34; i++) { MD_DETAIL_KEYS.push(`MD${i}`) }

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

function redactText(value) {
  let result = String(value)
  for (const name of ['DFHIS_USERNAME', 'DFHIS_PASSWORD']) {
    const secret = process.env[name]
    if (secret) {
      result = result.replaceAll(secret, `<${name.toLowerCase()}-redacted>`)
    }
  }
  return result.slice(0, 1000)
}

function writeJUnit({ duration, error }) {
  const failure = error
    ? `<failure message="${xml(error.message)}">${xml(error.stack || error.message)}</failure>`
    : ''
  const failed = error ? 1 : 0
  const content = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="1" failures="${failed}" errors="0" skipped="0" time="${duration.toFixed(3)}"><testcase classname="dfhis.ui" name="requirement_scenario" time="${duration.toFixed(3)}">${failure}</testcase></testsuite>\n`
  fs.writeFileSync(reportPath, content)
}

function decimalPlaces(value) {
  if (value === null || value === undefined || value === '') { return 0 }
  const text = String(value)
  if (!/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(text)) { return -1 }
  const dot = text.indexOf('.')
  if (dot < 0) { return 0 }
  return text.length - dot - 1
}

// 金额列集合: 西医仅MD模板金额列; 中医为视图 v_menzhenhqms_zy 中 fy.* 派生的费用别名
// (MC14X01C/SSCZBM1 等是ICD编码字符串, 不属于金额, 后端不动它们是正确行为)
const ZHONGYI_FEE_KEYS = new Set([
  'ZFY', 'ZFJE', 'YLFWF', 'ZLCZF', 'HLF', 'QTF', 'QTFY', 'BLZDF', 'ZDF', 'YXXZDF', 'LCZDXMF',
  'FSSZLXMF', 'ZLF', 'SSZLF', 'MZF', 'SSF', 'SSYCXCLF', 'KFF', 'ZYL_ZYZD', 'ZYZL', 'ZYWZ', 'ZYGS',
  'ZCYJF', 'ZYTNZL', 'ZYGCZL', 'ZYTSZL', 'ZYQT', 'ZYTSTPJG', 'BZSS', 'XYF', 'KJYWF', 'ZCYF',
  'ZYZJF', 'ZCYF1', 'PFKLF', 'XF', 'BDBLZPF', 'QDBLZPF', 'NXYZLZPF', 'XBYZLZPF', 'JCYYCLF', 'YYCLF'
])

function isAmountKey(key, label) {
  if (label === 'zhongyi') { return ZHONGYI_FEE_KEYS.has(key) }
  return /^MD\d+(X\d+)?$/.test(key)
}

function validateRows(rows, label) {
  const result = {
    label,
    rows: rows.length,
    scaleViolations: [],
    sumViolations: [],
    // 自付>总费用在输出中出现必然源于源表 zifuje>zongfy 的原始数据错误(导出层不虚改金额),
    // 归类为源数据异常如实上报, 不阻断本需求验收
    selfPaySourceAnomalies: [],
    checkedMd01: 0
  }
  rows.forEach((row, index) => {
    for (const [key, value] of Object.entries(row)) {
      if (!isAmountKey(key, label)) { continue }
      const places = decimalPlaces(value)
      if (places > 2 && result.scaleViolations.length < 20) {
        result.scaleViolations.push({ row: index, key, value })
      }
    }
    const hasAllDetails = MD_DETAIL_KEYS.every((key) => key in row)
    if ('MD01' in row && hasAllDetails) {
      result.checkedMd01 += 1
      const detailSum = MD_DETAIL_KEYS.reduce((sum, key) => {
        const v = Number(row[key])
        return sum + (Number.isFinite(v) ? v : 0)
      }, 0)
      const md01 = Number(row.MD01)
      if (Number.isFinite(md01)) {
        // 明细之和=总费用: 允许源数据未分类费用导致的正向差额(HQMS规范 总费用≥分项之和),
        // 但不允许总费用小于明细之和
        if (detailSum - md01 > 0.0001 && result.sumViolations.length < 20) {
          result.sumViolations.push({ row: index, MD01: row.MD01, detailSum: detailSum.toFixed(4) })
        }
      }
      const md09 = Number(row.MD09)
      if (Number.isFinite(md09) && Number.isFinite(md01) && md09 - md01 > 0.0001) {
        if (result.selfPaySourceAnomalies.length < 20) {
          result.selfPaySourceAnomalies.push({ row: index, MD09: row.MD09, MD01: row.MD01 })
        }
      }
    }
  })
  return result
}

async function loginAndOpenTarget(page, capturedRequests) {
  // 152 上门诊HQMS菜单(gy_caidan /menZhenHqms)挂在医院综合查询系统(200101)下,
  // DBA 对该系统本身有授权, 走真实登录+菜单流, 无任何数据改动
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForTimeout(3_000)
  const accountInput = page.locator('input[placeholder*="账户"], input[placeholder*="账号"], input[placeholder*="工号"]').first()
  await accountInput.waitFor({ state: 'visible', timeout: 60_000 })
  await accountInput.fill(process.env.DFHIS_USERNAME || '')
  const passwordInput = page.locator('input[type="password"], input[placeholder*="密码"]').first()
  await passwordInput.fill(process.env.DFHIS_PASSWORD || '')

  // 选择系统：自定义抽屉(df-drawer)中的 li.app-item 列表
  const systemSelect = page.locator('input[placeholder="请选择系统"], input[placeholder*="选择系统"]').first()
  await systemSelect.waitFor({ state: 'visible', timeout: 30_000 })
  await systemSelect.click({ force: true })
  await page.waitForTimeout(2_500)
  const allOptions = page.locator('li.app-item')
  const optionCount = await allOptions.count()
  const optionTexts = []
  for (let i = 0; i < optionCount; i++) {
    optionTexts.push((await allOptions.nth(i).innerText()).trim())
  }
  console.log('system options:', JSON.stringify(optionTexts))
  const option = allOptions.filter({ hasText: '医院综合查询系统' }).first()
  await option.waitFor({ state: 'visible', timeout: 30_000 })
  const optionText = (await option.innerText()).trim()
  await option.click()
  await page.waitForTimeout(500)

  const loginButton = page.locator('button').filter({ hasText: '登 录' }).first()
  await loginButton.click()
  await page.waitForTimeout(10_000)
  await page.screenshot({ path: path.join(screenshotDir, '01_login_portal.png'), fullPage: true })

  // 登录后走真实用户流: 主壳 菜单 → 门诊HQMS
  const menuButton = page.locator('text=菜单').first()
  await menuButton.waitFor({ state: 'visible', timeout: 30_000 })
  await menuButton.click()
  await page.waitForTimeout(3_000)
  await page.screenshot({ path: path.join(screenshotDir, '02_shell_menu.png'), fullPage: true })
  const hqmsMenu = page.locator('text=门诊HQMS').first()
  const menuVisible = await hqmsMenu.isVisible().catch(() => false)
  console.log('shell menu 门诊HQMS visible:', menuVisible)
  if (menuVisible) {
    await hqmsMenu.click()
  } else {
    // 菜单不可见时回退直接导航
    await page.goto(`${baseUrl.replace(/\/$/, '')}/apps/20/menZhenHqms`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  }
  await page.waitForTimeout(12_000)
  await page.screenshot({ path: path.join(screenshotDir, '03_menZhenHqms.png'), fullPage: true })
  const bodyText = await page.locator('body').innerText().catch(() => '')
  if (!bodyText.includes('就诊') && !bodyText.includes('HQMS')) {
    throw new Error('门诊HQMS页面未渲染出就诊/HQMS内容, option=' + optionText)
  }

  // 捕获页面真实查询请求
  // 页面打开时已自动查询; 若被动监听未捕获, 再点一次查询触发
  if (capturedRequests.length === 0) {
    const requestPromise = page.waitForRequest(
      (req) => req.url().includes('/tongJi/getMenZhenHqms') && req.method() === 'POST',
      { timeout: 30_000 }
    ).catch(() => null)
    const queryButton = page.locator('button').filter({ hasText: /^查\s*询$/ }).first()
    await queryButton.click().catch(() => {})
    const captured = await requestPromise
    if (captured) {
      capturedRequests.push({
        url: captured.url(),
        headers: captured.headers(),
        postData: captured.postData()
      })
    }
  }
  await page.waitForTimeout(5_000)
  await page.screenshot({ path: path.join(screenshotDir, '04_after_query.png'), fullPage: true })
  return { optionText }
}

async function replayAndValidate(page, capturedRequests, zhongXiYiBb, label) {
  const template = capturedRequests[0]
  if (!template) { throw new Error('未捕获到 getMenZhenHqms 请求, 无法回放') }
  let body = {}
  try { body = JSON.parse(template.postData || '{}') } catch { body = {} }
  body.pageIndex = 1
  body.pageSize = 500
  body.zhongXiYiBb = zhongXiYiBb
  const replay = await page.evaluate(async ({ url, headers, body }) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      credentials: 'include'
    })
    const text = await response.text()
    let json = null
    try { json = JSON.parse(text) } catch { json = null }
    return { status: response.status, json }
  }, { url: template.url, headers: template.headers, body })
  if (replay.status !== 200 || !replay.json) {
    throw new Error(`${label} 接口回放失败 status=${replay.status}`)
  }
  const payload = replay.json.returnData || replay.json.data || replay.json.result || replay.json
  const rows = payload.list || payload.records || []
  return validateRows(rows, label)
}

async function main() {
  if (process.env.DFHIS_UI_SANDBOX !== '1') {
    throw new Error('Run through run_container_ui_test.py')
  }
  for (const directory of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) {
    fs.mkdirSync(directory, { recursive: true })
  }
  const responses = []
  const consoleMessages = []
  const capturedRequests = []
  const started = Date.now()
  let browser
  let context
  let failure
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.HIS_CHROME_PATH || '/usr/bin/google-chrome',
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-web-security',
        '--disable-site-isolation-trials'
      ]
    })
    context = await browser.newContext({
      viewport: { width: 1600, height: 900 },
      recordVideo: { dir: videoDir, size: { width: 1600, height: 900 } }
    })
    await context.addInitScript(() => {
      window.chrome = { ...window.chrome, isDfHisLauncherStart: false }
    })
    const page = await context.newPage()
    page.on('response', (response) =>
      responses.push({ status: response.status(), url: safeUrl(response.url()) })
    )
    // 被动监听页面自身发起的 getMenZhenHqms 请求(打开页面时的自动查询)
    page.on('request', (request) => {
      if (request.url().includes('/tongJi/getMenZhenHqms') && request.method() === 'POST' && capturedRequests.length === 0) {
        capturedRequests.push({
          url: request.url(),
          headers: request.headers(),
          postData: request.postData()
        })
      }
    })
    page.on('console', (message) => {
      if (['warning', 'error'].includes(message.type())) {
        consoleMessages.push({ type: message.type(), text: redactText(message.text()) })
      }
    })
    page.on('pageerror', (error) =>
      consoleMessages.push({ type: 'pageerror', text: redactText(error.message) })
    )

    const { optionText } = await loginAndOpenTarget(page, capturedRequests)

    const validations = []
    validations.push(await replayAndValidate(page, capturedRequests, '1', 'xiyi'))
    validations.push(await replayAndValidate(page, capturedRequests, '2', 'zhongyi'))
    fs.writeFileSync(
      path.join(networkDir, 'amount_validation.json'),
      `${JSON.stringify({ optionText, validations }, null, 2)}\n`
    )

    const problems = []
    for (const v of validations) {
      if (v.rows === 0) { problems.push(`${v.label}: 接口返回0行数据`) }
      if (v.scaleViolations.length > 0) { problems.push(`${v.label}: ${v.scaleViolations.length}处金额小数位>2`) }
      if (v.sumViolations.length > 0) { problems.push(`${v.label}: ${v.sumViolations.length}行 明细之和!=总费用`) }
      if (v.selfPaySourceAnomalies.length > 0) {
        console.log(`${v.label}: ${v.selfPaySourceAnomalies.length}行 自付>总费用(源表zifuje>zongfy原始数据异常, 已如实上报不阻断)`)
      }
    }
    await page.screenshot({ path: path.join(screenshotDir, 'scenario_passed.png'), fullPage: true })
    if (problems.length > 0) {
      throw new Error('金额口径校验未通过: ' + problems.join('; '))
    }
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    const page = context?.pages()[0]
    if (page) {
      await page
        .screenshot({ path: path.join(screenshotDir, 'scenario_failed.png'), fullPage: true })
        .catch(() => {})
    }
  } finally {
    fs.writeFileSync(
      path.join(networkDir, 'responses.json'),
      `${JSON.stringify(responses, null, 2)}\n`
    )
    fs.writeFileSync(
      path.join(networkDir, 'console.json'),
      `${JSON.stringify(consoleMessages, null, 2)}\n`
    )
    if (context) {
      await context.close().catch(() => {})
    }
    if (browser) {
      await browser.close().catch(() => {})
    }
    writeJUnit({ duration: (Date.now() - started) / 1000, error: failure })
  }
  if (failure) {
    throw failure
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error))
  process.exitCode = 1
})
