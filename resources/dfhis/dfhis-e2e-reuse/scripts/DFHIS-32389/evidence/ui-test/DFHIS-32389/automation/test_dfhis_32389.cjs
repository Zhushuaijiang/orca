const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32389'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const inWardPatients = ['测暂停', '测试测试', '测试质控20']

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
            const item = locator.nth(index)
            if (await item.isVisible()) return item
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
      chunks.push((await ctx.locator('body').innerText({ timeout: 2000 })).slice(0, 500))
    } catch {
      chunks.push('')
    }
  }
  return chunks.join('\n---\n')
}

async function screenshot(page, name) {
  await page.screenshot({ path: path.join(screenshotDir, `${workItem}-${name}.png`), fullPage: true })
}

async function clearOverlays(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach((el) => el.remove())
  }).catch(() => {})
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
        (ctx) => ctx.getByText('综合外一病区', { exact: true }),
        (ctx) => ctx.getByText('测试住院科室', { exact: true }),
        (ctx) => ctx.getByText('测试病区', { exact: true })
      ],
      10_000
    )
    if (!deptRow) throw new Error('选择科室列表没有综合外一病区/测试住院科室/测试病区')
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
  }
  const listReady = await firstVisible(
    page,
    [(ctx) => ctx.getByText('在院病人', { exact: true }), (ctx) => ctx.getByText('病人列表', { exact: true })],
    25_000
  )
  if (!listReady) throw new Error(`登录后未出现病人列表。可见文本: ${(await dumpText(page)).slice(0, 500)}`)
  const cards = await firstVisible(
    page,
    [(ctx) => ctx.getByText('查询', { exact: true }), (ctx) => ctx.getByText('待入科/安床', { exact: false })],
    20_000
  )
  if (!cards) throw new Error('登录后病人列表工具栏未就绪')
}

async function openInWardYiZhu(page) {
  await clearOverlays(page)
  const inpatientTab = await firstVisible(page, [(ctx) => ctx.getByText('在院病人', { exact: true })], 8_000)
  if (inpatientTab) await inpatientTab.click().catch(() => {})
  let patient = null
  for (const name of inWardPatients) {
    patient = await firstVisible(
      page,
      [
        (ctx) => ctx.getByText(name, { exact: true }),
        (ctx) => ctx.locator('div').filter({ hasText: new RegExp(`^${name}`) }).first()
      ],
      12_000
    )
    if (patient) break
  }
  if (!patient) throw new Error(`未找到在院病人。可见文本片段: ${(await dumpText(page)).slice(0, 600)}`)
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await patient.scrollIntoViewIfNeeded().catch(() => {})
    await patient.dblclick()
    await page.waitForTimeout(1500)
    await clearOverlays(page)
    const tab = await firstVisible(page, [(ctx) => ctx.getByText('医嘱开立', { exact: true })], 6_000)
    if (tab) {
      await tab.click()
      await page.waitForTimeout(1500)
      return
    }
    const dismiss = await firstVisible(
      page,
      [(ctx) => ctx.getByText('放弃', { exact: true }), (ctx) => ctx.getByText('取消', { exact: true })],
      1_200
    )
    if (dismiss) await dismiss.click().catch(() => {})
  }
  throw new Error(`未进入医嘱开立。可见文本片段: ${(await dumpText(page)).slice(0, 800)}`)
}

async function closeKaiDanDialog(page) {
  const dialog = await firstVisible(
    page,
    [(ctx) => ctx.getByText('选择开单科室', { exact: true })],
    3_000
  )
  if (!dialog) return
  const cancel = await firstVisible(
    page,
    [
      (ctx) => ctx.locator('.df-dialog__wrapper').getByRole('button', { name: '取消' }),
      (ctx) => ctx.locator('.df-dialog__footer').getByText('取消', { exact: true })
    ],
    4_000
  )
  if (cancel) await cancel.click()
  await page.waitForTimeout(500)
}

async function assertCheXiaoEnabled(page) {
  await closeKaiDanDialog(page)
  const orderCell = await firstVisible(
    page,
    [
      (ctx) => ctx.locator('.dx-data-row').first(),
      (ctx) => ctx.getByText('常规心电图检查', { exact: false }),
      (ctx) => ctx.getByText('静脉采血', { exact: false })
    ],
    12_000
  )
  if (!orderCell) throw new Error(`医嘱列表没有目标行。可见文本: ${(await dumpText(page)).slice(0, 600)}`)
  await orderCell.click({ button: 'right', force: true })
  await page.waitForTimeout(800)
  const cheXiao = await firstVisible(
    page,
    [
      (ctx) => ctx.getByText('撤销', { exact: true }),
      (ctx) => ctx.locator('.dx-menu-item').filter({ hasText: '撤销' })
    ],
    8_000
  )
  if (!cheXiao) throw new Error(`右键菜单没有撤销。可见文本: ${(await dumpText(page)).slice(0, 600)}`)
  const disabled = await cheXiao.evaluate((el) => {
    const item = el.closest('.dx-menu-item') || el
    return item.classList.contains('dx-state-disabled')
      || item.classList.contains('dx-menu-item-disabled')
      || item.getAttribute('aria-disabled') === 'true'
  })
  if (disabled) {
    throw new Error('撤销菜单仍处于禁用状态（yingYongId 或 ruKeBz 未满足）')
  }
  await page.keyboard.press('Escape').catch(() => {})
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
    await openInWardYiZhu(page)
    await screenshot(page, '02-yizhu-kaili')
    tests.push({ name: 'open_yizhu_kaili' })
    await assertCheXiaoEnabled(page)
    await screenshot(page, '03-chexiao-menu-enabled')
    tests.push({ name: 'chexiao_menu_enabled_without_click' })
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
