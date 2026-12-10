const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32215'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://127.0.0.1/'
const USERNAME = process.env.DFHIS_USERNAME || ''
const PASSWORD = process.env.DFHIS_PASSWORD || ''

const PATIENT_NAME = '测试202636'
const ZHUYUAN_HAO = '00001189'
const HUIZHENDAN_BH = '11733'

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
    if (secret) {
      result = result.replaceAll(secret, `<${name.toLowerCase()}-redacted>`)
    }
  }
  return result.slice(0, 1000)
}

function writeJUnit ({ duration, error, assertions }) {
  const failure = error
    ? `<failure message="${xml(error.message)}">${xml(error.stack || error.message)}</failure>`
    : ''
  const failed = error ? 1 : 0
  const testcases = assertions
    .map((a) => {
      const f = a.pass ? '' : `<failure message="assert ${xml(a.name)}">${xml(`expected: ${a.expected}, got: ${a.actual}`)}</failure>`
      return `<testcase classname="dfhis.ui" name="${xml(a.name)}" time="0">${f}</testcase>`
    })
    .join('')
  const content = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="${assertions.length}" failures="${failed}" errors="0" skipped="0" time="${duration.toFixed(3)}">${testcases}</testsuite>\n`
  fs.writeFileSync(reportPath, content)
}

async function shot (page, name) {
  await page.screenshot({ path: path.join(screenshotDir, `${name}.png`), fullPage: true })
    .catch(() => {})
}

async function login (page) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.waitForTimeout(4000)
  await shot(page, '01_login')

  const account = page.getByPlaceholder(/账户|账号/).first()
  await account.waitFor({ state: 'visible', timeout: 30_000 })
  await account.fill(USERNAME)
  const pwd = page.getByPlaceholder(/密码/).first()
  await pwd.fill(PASSWORD)
  await shot(page, '02_login_account_pwd_filled')

  // 选择系统：病区医生站（系统框是 placeholder="请选择系统" 的 readonly input，点击弹出应用抽屉 applicationPop）
  const trigger = page.locator('input[placeholder="请选择系统"]').first()
  const clicked = await trigger.click({ timeout: 12_000 }).then(() => true).catch((e) => {
    console.log('[login] click os err:', e.message)
    return false
  })
  console.log('[login] system trigger clicked =', clicked)
  await page.waitForTimeout(3000)
  await shot(page, '03_login_system_open')
  const drawerState = await page.evaluate(() => {
    const d = document.querySelector('.df-drawer__wrapper.applicationPop')
    const appMenu = document.querySelector('.applicationPop .df-drawer__container')
    return {
      drawerDisplay: d ? getComputedStyle(d).display : 'absent',
      drawerText: appMenu ? appMenu.textContent.slice(0, 500) : 'no container',
      bodyTextHasHz: document.body.textContent.includes('病区医生站')
    }
  })
  console.log('[login] after click drawer:', JSON.stringify(drawerState))
  // 抽屉/下拉打开后点击“病区医生站”（用坐标方式定位可见节点，避免匹配文本树的歧义）
  const hzTarget = await page.evaluate(() => {
    const hits = [...document.querySelectorAll('*')].filter((e) => {
      const t = (e.textContent || '').trim()
      return t.includes('病区医生站') && (e.offsetWidth || e.offsetHeight) && !e.querySelector('*')
    })
    const el = hits[0] || [...document.querySelectorAll('*')].find((e) => (e.textContent || '').includes('病区医生站') && (e.offsetWidth || e.offsetHeight))
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, text: (el.textContent || '').trim().slice(0, 30) }
  })
  console.log('[login] 病区医生站 target:', JSON.stringify(hzTarget))
  if (hzTarget) {
    await page.mouse.click(hzTarget.cx, hzTarget.cy)
  } else {
    console.log('[login] 病区医生站 element not visible for click')
  }
  await page.waitForTimeout(1500)
  const selectedCount = await page.evaluate(() => {
    return [...document.querySelectorAll('*')].filter((e) => e.textContent && e.textContent.trim() === '病区医生站').length
  })
  console.log('[login] nodes with exact text 病区医生站 after selection:', selectedCount)
  // 若抽屉仍开着，按 Esc 关闭
  await page.keyboard.press('Escape').catch(() => {})
  await page.waitForTimeout(1000)
  await shot(page, '04_login_filled')

  const loginBtn = page.locator('button, .el-button, .dx-button').filter({ hasText: /登\s*录/ }).first()
  const disabled = await loginBtn.isDisabled().catch(() => true)
  console.log('[login] login button disabled =', disabled)
  if (disabled) {
    throw new Error('登录按钮未启用：账号/密码/系统选择未生效')
  }
  await loginBtn.click()
  await page.waitForTimeout(12000)
  let afterUrl = ''
  try { afterUrl = page.url() } catch (e) { afterUrl = 'target crashed: ' + e.message }
  console.log('[login] after login url:', afterUrl)
  await shot(page, '05_after_login').catch(async () => {
    try {
      const p2 = context.pages()[0]
      if (p2) await p2.screenshot({ path: path.join(screenshotDir, '05_after_login.png'), fullPage: true }).catch(() => {})
    } catch (e) { console.log('[login] after-login screenshot failed:', e.message) }
  })
}

async function clickText (page, text, exact = true) {
  const target = await page.evaluate((t) => {
    const all = [...document.querySelectorAll('*')]
    const visible = (e) => (e.offsetWidth || e.offsetHeight || e.getClientRects().length)
    let el = all.find((e) => visible(e) && (e.textContent || '').trim() === t) ||
      all.filter((e) => visible(e) && !e.querySelector('*') && (e.textContent || '').trim() === t)[0]
    if (!el) {
      const cans = all.filter((e) => visible(e) && (e.textContent || '').includes(t))
        .sort((a, b) => (a.textContent || '').length - (b.textContent || '').length)
      el = cans[0]
    }
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { cx: r.left + Math.min(r.width, 200) / 2, cy: r.top + Math.min(r.height, 40) / 2 }
  }, text)
  if (!target) { console.log('[click] not found:', text); return false }
  await page.mouse.click(target.cx, target.cy)
  console.log('[click] clicked:', text, JSON.stringify(target))
  return true
}

async function openConsultationSearch (page) {
  // 1) 处理“选择科室”对话框：选 测试住院科室 -> 确定
  if (await page.locator('text=选择科室').first().count()) {
    await clickText(page, '测试住院科室')
    await page.waitForTimeout(1200)
    await clickText(page, '确定')
    await page.waitForTimeout(4000)
    await shot(page, '06_after_dept_select')
  }
  // 2) 顶部 菜单 -> 会诊查询
  await clickText(page, '菜单')
  await page.waitForTimeout(2000)
  await shot(page, '07_menu_open')
  await clickText(page, '会诊查询')
  await page.waitForTimeout(5000)
  await shot(page, '08_consultation_page')
  const filterProbe = await page.evaluate(() => {
    const inp = [...document.querySelectorAll('input')].map((i) => ({
      cls: (i.className || '').toString().slice(0, 40),
      ph: i.placeholder || '',
      val: (i.value || '').slice(0, 20)
    }))
    const btns = [...document.querySelectorAll('button, [class*="button"], [class*="btn"], [role="button"]')].map((b) => ({
      cls: (b.className || '').toString().slice(0, 40),
      text: (b.textContent || '').trim().slice(0, 12)
    }))
    return { inp: inp.slice(0, 25), btns: btns.slice(0, 25) }
  })
  console.log('[probe] filter inputs:', JSON.stringify(filterProbe.inp))
  console.log('[probe] filter buttons:', JSON.stringify(filterProbe.btns))
  return page.locator('input[placeholder*="请输入患者姓名"], input[placeholder*="患者姓名"]').first()
}

async function main () {
  if (process.env.DFHIS_UI_SANDBOX !== '1') {
    throw new Error('Run through run_container_ui_test.py')
  }
  for (const directory of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) {
    fs.mkdirSync(directory, { recursive: true })
  }
  const responses = []
  const consoleMessages = []
  const assertions = []
  const started = Date.now()
  let browser
  let context
  let failure
  let prtPrintRequest = null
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
    page.on('request', (request) => {
      if (/prtPrint/i.test(request.url())) {
        prtPrintRequest = { url: request.url(), postData: request.postData() }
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

    await login(page)

    const nameInput = await openConsultationSearch(page)
    // 放宽申请时间范围到 2026-03 以命中历史已完成会诊 11733（日期框为 df-input__inner，值为 yyyy-MM-dd）
    const dateSet = await page.evaluate(() => {
      const inputs = [...document.querySelectorAll('input.df-input__inner, input[value*="2026-"]')]
      const dateOnes = inputs.filter((i) => /^\d{4}-\d{2}-\d{2}$/.test((i.value || '').trim()))
      const targets = [['2026-03-01', '2026-03-31'], ['2026-08-25', '2026-08-27'], ['2026-03-01', '2026-03-09']]
      for (const [start, end] of targets) {
        const si = dateOnes.find((i) => i.value.trim() === start)
        const ei = dateOnes.find((i) => i.value.trim() === end)
        if (si && ei) { return { start, end } }
      }
      return null
    })
    console.log('[search] date range to set:', JSON.stringify(dateSet))
    if (dateSet) {
      await clickText(page, dateSet.start)
      await page.keyboard.press('Control+A').catch(() => {})
      await page.keyboard.type('2026-03-01').catch(() => {})
      await page.waitForTimeout(800)
      await clickText(page, dateSet.end)
      await page.keyboard.press('Control+A').catch(() => {})
      await page.keyboard.type('2026-03-31').catch(() => {})
      await page.waitForTimeout(1200)
    } else {
      console.log('[search] date box not found; keeping default range')
    }
    await shot(page, '08b_date_range_set')
    await nameInput.fill(PATIENT_NAME)
    // 查询按钮为 .df-button（非 button 标签），用宽选择器
    const okQuery = await clickText(page, '查询')
    console.log('[search] 查询 clicked via clickText =', okQuery)
    await page.waitForTimeout(10000)
    await shot(page, '06_search_result')

    // 打开已完成会诊（按会诊单号或患者名定位行）
    const hzText = HUIZHENDAN_BH
    let row = null
    for (const probe of [hzText, PATIENT_NAME]) {
      row = page.locator('.dx-data-row, .el-table__row, .ant-table-row, table tr').filter({ hasText: probe }).first()
      if (await row.count()) break
    }
    let rowFound = row ? await row.count() : 0
    if (!rowFound) {
      console.log('[open] row not found by text; trying row with status 已完成')
      row = page.locator('.dx-data-row, .el-table__row, .ant-table-row, table tr').filter({ hasText: '已完成' }).first()
      rowFound = await row.count()
    }
    if (!rowFound) {
      throw new Error(`未找到会诊单 ${hzText} 所在行`)
    }
    await row.dblclick().catch(async () => { await row.click() })
    await page.waitForTimeout(5000)
    await shot(page, '07_consultation_dialog')

    // 点击 打印（对话框页脚或行内）
    const printPromise = page.waitForResponse(
      (r) => /prtPrint/i.test(r.url()),
      { timeout: 60_000 }
    )
    try {
      await page.locator('button, .el-button, .dx-button, .df-btn').filter({ hasText: /打\s*印/ }).last().click({ timeout: 15_000 })
    } catch (e) {
      // 可能是行内打印按钮
      await row.locator('button, .el-button, .dx-button').filter({ hasText: /打\s*印/ }).first().click({ timeout: 15_000 }).catch(() => {})
    }
    await page.waitForTimeout(6000)
    await shot(page, '08_after_print_click')
    const response = await printPromise
    console.log('[print] response url:', safeUrl(response.url()))

    if (!prtPrintRequest) {
      throw new Error('未捕获到 prtPrint 请求')
    }
    fs.writeFileSync(
      path.join(networkDir, 'prtPrint_request'),
      `URL: ${prtPrintRequest.url}\n\nPOST_DATA:\n${redactText(prtPrintRequest.postData || '')}\n`
    )

    // 解析 Detail[0] 并断言回填
    let detail0 = {}
    try {
      const payload = JSON.parse(prtPrintRequest.postData || '{}')
      const dataRoot = payload.Detail ? payload : (payload.data || payload)
      detail0 = (dataRoot.Detail && dataRoot.Detail[0]) || {}
    } catch (e) {
      console.log('[parse] prtPrint postData is not JSON:', redactText(prtPrintRequest.postData).slice(0, 300))
    }
    const check = (field, expectNonEmpty) => {
      const val = detail0[field]
      const pass = expectNonEmpty ? val !== null && val !== undefined && val !== '' : val !== null && val !== undefined
      assertions.push({ name: `Detail[0].${field}${expectNonEmpty ? ' 非空' : ''}`, pass, expected: expectNonEmpty ? '非空' : '存在', actual: String(val) })
      console.log(`[assert] Detail[0].${field} =`, String(val))
    }
    check('huiZhenYs', true)
    check('huiZhenYsXm', true)
    check('huiZhenSj', true)

    // 打印预览截图
    await shot(page, '09_print_preview')
    const preview = await page.locator('text=会诊').first().count()
    await page.screenshot({ path: path.join(screenshotDir, 'scenario_passed.png'), fullPage: true })

    const allPass = assertions.every((a) => a.pass)
    if (!allPass) {
      throw new Error('打印入参回填断言未全部通过')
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
    if (prtPrintRequest) {
      fs.writeFileSync(path.join(networkDir, 'prtPrint_request.json'), redactText(prtPrintRequest.postData || ''))
    }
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
    writeJUnit({ duration: (Date.now() - started) / 1000, error: failure, assertions })
  }
  if (failure) {
    throw failure
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error))
  process.exitCode = 1
})
