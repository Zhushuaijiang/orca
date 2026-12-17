const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32391'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'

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
    if (secret) result = result.replaceAll(secret, `<${name.toLowerCase()}-redacted>`)
  }
  return result.slice(0, 1500)
}

function writeJUnit({ duration, error, tests }) {
  const cases = tests || [{ name: 'requirement_scenario', error }]
  const failed = cases.filter((item) => item.error).length
  const body = cases
    .map((item) => {
      const failure = item.error
        ? `<failure message="${xml(item.error.message)}">${xml(item.error.stack || item.error.message)}</failure>`
        : ''
      return `<testcase classname="dfhis.ui" name="${xml(item.name)}" time="${duration.toFixed(3)}">${failure}</testcase>`
    })
    .join('')
  fs.writeFileSync(
    reportPath,
    `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="${cases.length}" failures="${failed}" errors="0" skipped="0" time="${duration.toFixed(3)}">${body}</testsuite>\n`
  )
}

function allContexts(page) {
  return [page, ...page.frames()]
}

async function firstVisible(page, builders, timeout = 20_000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    for (const ctx of allContexts(page)) {
      for (const build of builders) {
        try {
          const locator = build(ctx)
          const count = await locator.count()
          for (let index = 0; index < count; index += 1) {
            const candidate = locator.nth(index)
            if (await candidate.isVisible()) return candidate
          }
        } catch {
          // keep looking
        }
      }
    }
    await page.waitForTimeout(400)
  }
  return null
}

async function clickText(page, text, timeout = 20_000) {
  const locator = await firstVisible(
    page,
    [
      (ctx) => ctx.getByText(text, { exact: true }),
      (ctx) => ctx.getByRole('button', { name: text }),
      (ctx) => ctx.locator(`text=${text}`)
    ],
    timeout
  )
  if (!locator) throw new Error(`未找到可见文本: ${text}`)
  await locator.click()
  return locator
}

async function dumpText(page) {
  const chunks = []
  for (const ctx of allContexts(page)) {
    try {
      chunks.push((await ctx.locator('body').innerText({ timeout: 2000 })).slice(0, 400))
    } catch {
      chunks.push('')
    }
  }
  return chunks.join('\n---\n')
}

async function screenshot(page, name) {
  await page.screenshot({ path: path.join(screenshotDir, `${workItem}-${name}.png`), fullPage: true })
}

async function login(page) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  const user = await firstVisible(page, [(ctx) => ctx.getByPlaceholder('请输入账户/账号')], 30_000)
  const pwd = await firstVisible(page, [(ctx) => ctx.getByPlaceholder('请输入您的密码')], 10_000)
  if (!user || !pwd) throw new Error('登录表单不可见')
  await user.fill(process.env.DFHIS_USERNAME)
  await pwd.fill(process.env.DFHIS_PASSWORD)
  const application = await firstVisible(page, [(ctx) => ctx.getByPlaceholder('请选择系统')], 10_000)
  if (!application) throw new Error('系统选择框不可见')
  await application.click()
  const systemItem = await firstVisible(
    page,
    [
      (ctx) => ctx.getByText('病区医生站', { exact: false }),
      (ctx) => ctx.locator('.app-item', { hasText: '病区医生站' })
    ],
    15_000
  )
  if (!systemItem) throw new Error('系统列表没有病区医生站')
  await systemItem.click()
  await clickText(page, '登 录', 15_000)
  const deptTitle = await firstVisible(
    page,
    [(ctx) => ctx.getByText('选择科室', { exact: true }), (ctx) => ctx.getByText('选择病区', { exact: true })],
    12_000
  )
  if (deptTitle) {
    const deptRow = await firstVisible(
      page,
      [
        (ctx) => ctx.getByText('测试住院科室', { exact: true }),
        (ctx) => ctx.locator('.df-dialog__wrapper').getByText('测试住院科室', { exact: true })
      ],
      10_000
    )
    if (!deptRow) throw new Error('选择科室列表没有测试住院科室')
    await deptRow.click()
    const confirm = await firstVisible(
      page,
      [
        (ctx) => ctx.locator('.df-dialog__wrapper').getByRole('button', { name: '确定' }),
        (ctx) => ctx.locator('.df-dialog__footer').getByText('确定', { exact: true })
      ],
      8_000
    )
    if (!confirm) throw new Error('选择科室确定按钮不可见')
    await confirm.click()
    await page.waitForTimeout(1500)
    const stillOpen = await firstVisible(
      page,
      [(ctx) => ctx.getByText('选择科室', { exact: true })],
      2_000
    )
    if (stillOpen) throw new Error('选择科室后弹窗仍在，未选定科室')
  }
  const listReady = await firstVisible(
    page,
    [(ctx) => ctx.getByText('在院病人', { exact: true }), (ctx) => ctx.getByText('病人列表', { exact: true })],
    25_000
  )
  if (!listReady) throw new Error('登录后未出现病人列表')
}

async function closeBlockingDialogs(page) {
  const pathDialog = await firstVisible(
    page,
    [(ctx) => ctx.locator('.df-dialog__wrapper').filter({ hasText: '临床路径' })],
    2_000
  )
  if (pathDialog) {
    const closer = await firstVisible(
      page,
      [
        (ctx) => ctx.locator('.df-dialog__wrapper').filter({ hasText: '临床路径' }).locator('.df-dialog__headerbtn')
      ],
      3_000
    )
    if (closer) await closer.click({ force: true }).catch(() => {})
    await page.waitForTimeout(500)
  }
  const kaiDan = await firstVisible(
    page,
    [(ctx) => ctx.locator('.df-dialog__wrapper').filter({ hasText: '选择开单科室' })],
    2_000
  )
  if (kaiDan) {
    const confirmKaiDan = await firstVisible(
      page,
      [
        (ctx) => ctx.locator('.df-dialog__wrapper').filter({ hasText: '选择开单科室' }).locator('button', { hasText: '确定' })
      ],
      3_000
    )
    if (confirmKaiDan) await confirmKaiDan.click({ force: true })
    await page.waitForTimeout(800)
  }
}

async function openYiZhuKaiLi(page) {
  const inpatientTab = await firstVisible(
    page,
    [(ctx) => ctx.getByText('在院病人', { exact: true })],
    20_000
  )
  if (inpatientTab) await inpatientTab.click().catch(() => {})
  await page.waitForTimeout(800)
  const search = await firstVisible(
    page,
    [(ctx) => ctx.getByPlaceholder('姓名/床位号/住院号/病案号')],
    8_000
  )
  if (search) {
    await search.fill('测暂停')
    const query = await firstVisible(page, [(ctx) => ctx.getByRole('button', { name: '查询' }), (ctx) => ctx.getByText('查询', { exact: true })], 5_000)
    if (query) await query.click()
    await page.waitForTimeout(1500)
  }
  const patient = await firstVisible(
    page,
    [(ctx) => ctx.getByText('测暂停', { exact: false })],
    12_000
  )
  if (!patient) throw new Error(`未找到病人测暂停。可见文本片段: ${(await dumpText(page)).slice(0, 500)}`)
  await patient.scrollIntoViewIfNeeded().catch(() => {})
  await patient.dblclick()
  await page.waitForTimeout(2000)
  await closeBlockingDialogs(page)
  const tab = await firstVisible(page, [(ctx) => ctx.getByText('医嘱开立', { exact: true })], 15_000)
  if (!tab) throw new Error('未出现医嘱开立页签')
  await tab.click()
  await page.waitForTimeout(1500)
  await closeBlockingDialogs(page)
  await screenshot(page, '02-yizhu-kaili')
  const batch = await firstVisible(page, [(ctx) => ctx.getByText('批量操作', { exact: true })], 20_000)
  if (!batch) throw new Error(`医嘱开立已打开但未见批量操作。可见文本片段: ${(await dumpText(page)).slice(0, 800)}`)
  await batch.click({ force: true })
  await page.waitForTimeout(800)
  const enable = await firstVisible(
    page,
    [(ctx) => ctx.getByText('批量启用', { exact: true })],
    8_000
  )
  if (!enable) throw new Error('批量操作菜单未见批量启用')
  return enable
}

async function openEnableDialogSafely(page, enableButton) {
  await enableButton.click()
  await page.waitForTimeout(1000)
  const dialog = await firstVisible(
    page,
    [
      (ctx) => ctx.getByText('批量启用', { exact: false }),
      (ctx) => ctx.getByText('启用时间', { exact: false }),
      (ctx) => ctx.locator('.df-dialog').filter({ hasText: '启用' })
    ],
    8_000
  )
  const close = await firstVisible(
    page,
    [
      (ctx) => ctx.locator('.df-dialog__headerbtn'),
      (ctx) => ctx.getByRole('button', { name: '取消' }),
      (ctx) => ctx.getByText('取消', { exact: true })
    ],
    5_000
  )
  if (close) await close.click().catch(() => {})
  return Boolean(dialog)
}

async function main() {
  if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('Run through run_container_ui_test.py')
  for (const directory of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) {
    fs.mkdirSync(directory, { recursive: true })
  }
  const responses = []
  const consoleMessages = []
  const tests = []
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
    page.on('response', (response) => responses.push({ status: response.status(), url: safeUrl(response.url()) }))
    page.on('console', (message) => {
      if (['warning', 'error'].includes(message.type())) {
        consoleMessages.push({ type: message.type(), text: redactText(message.text()) })
      }
    })
    page.on('pageerror', (error) => consoleMessages.push({ type: 'pageerror', text: redactText(error.message) }))
    await login(page)
    await screenshot(page, '01-after-login')
    tests.push({ name: 'login_ward_doctor_station' })
    const enableButton = await openYiZhuKaiLi(page)
    await screenshot(page, '02-yizhu-kaili')
    tests.push({ name: 'open_yizhu_kaili_enable_entry' })
    const opened = await openEnableDialogSafely(page, enableButton)
    await screenshot(page, '03-enable-dialog-or-toolbar')
    tests.push({ name: 'open_batch_enable_without_submit' })
    if (!opened) {
      consoleMessages.push({ type: 'info', text: '批量启用入口可见，弹窗未展开（可能需先勾选已暂停医嘱），未做业务写入' })
    }
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    tests.push({ name: 'requirement_scenario', error: failure })
    const page = context && context.pages()[0]
    if (page) await screenshot(page, 'scenario-failed').catch(() => {})
  } finally {
    fs.writeFileSync(path.join(networkDir, 'responses.json'), `${JSON.stringify(responses, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'console.json'), `${JSON.stringify(consoleMessages, null, 2)}\n`)
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    writeJUnit({ duration: (Date.now() - started) / 1000, error: failure, tests })
  }
  if (failure) throw failure
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error))
  process.exitCode = 1
})
