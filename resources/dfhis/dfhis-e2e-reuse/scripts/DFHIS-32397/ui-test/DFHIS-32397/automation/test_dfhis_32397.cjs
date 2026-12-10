/**
 * DFHIS-32397 预检分诊 MEWS 评分收缩压传入
 * 152 已发布 df-web-pishisy（皮试输液 xiTongId=27）。只打开 MEWS 弹窗，不点保存/暂存。
 */
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32397'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const baseUrl = (process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/').replace(/\/$/, '')
const EXPECT_COMMIT = process.env.DFHIS_EXPECT_COMMIT || '93912ba'

const cases = []
function recordCase (id, name, fn) { cases.push({ id, name, fn, status: 'pending', detail: '' }) }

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

function writeJUnit (duration) {
  const failed = cases.filter(c => c.status === 'failed').length
  const skipped = cases.filter(c => c.status === 'skipped').length
  const body = cases.map(c => {
    const fail = c.status === 'failed' ? `<failure message="${xml(c.detail)}"></failure>` : ''
    const skip = c.status === 'skipped' ? `<skipped message="${xml(c.detail)}"></skipped>` : ''
    return `<testcase classname="dfhis.ui" name="${xml(c.id + ' ' + c.name)}" time="0">${fail}${skip}</testcase>`
  }).join('')
  fs.writeFileSync(reportPath, `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="${cases.length}" failures="${failed}" errors="0" skipped="${skipped}" time="${duration.toFixed(3)}">${body}</testsuite>\n`)
}

async function shot (page, name) {
  await page.screenshot({ path: path.join(screenshotDir, name), fullPage: true }).catch(() => {})
}

async function dismissOverlays (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .el-loading-mask').forEach((el) => el.remove())
  }).catch(() => {})
}

async function bizRoot (page, needles) {
  for (let i = 0; i < 20; i++) {
    for (const f of page.frames()) {
      try {
        const text = await f.evaluate(() => document.body ? (document.body.innerText || '') : '')
        if (needles.some((n) => text.includes(n))) return f
      } catch {}
    }
    const text = await page.evaluate(() => document.body ? (document.body.innerText || '') : '')
    if (needles.some((n) => text.includes(n))) return page
    await page.waitForTimeout(500)
  }
  return page
}

async function visibleText (root) {
  return root.evaluate(() => document.body ? (document.body.innerText || '') : '')
}

async function clickVisibleText (root, text) {
  const ok = await root.evaluate((text) => {
    const els = Array.from(document.querySelectorAll('button, span, div, a, label, li, .el-tabs__item'))
      .filter((el) => (el.innerText || '').trim() === text && el.offsetParent !== null)
    if (!els.length) return false
    els[els.length - 1].click()
    return true
  }, text)
  if (!ok) throw new Error('未找到可点击文本: ' + text)
}

async function login (page) {
  if (!process.env.DFHIS_USERNAME || !process.env.DFHIS_PASSWORD) {
    throw new Error('BLOCKED: 缺少 DFHIS_USERNAME/DFHIS_PASSWORD')
  }
  await page.goto(baseUrl + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 30000 })
  await page.fill('input[placeholder="请输入账户/账号"]', process.env.DFHIS_USERNAME)
  await page.fill('input[placeholder="请输入您的密码"], input[type="password"]', process.env.DFHIS_PASSWORD)
  await page.click('input[placeholder="请选择系统"]')
  await page.waitForSelector('input[placeholder*="系统名称"], .applicationPop, .app-item', { timeout: 15000 })
  await page.waitForTimeout(800)
  const search = page.locator('input[placeholder*="系统名称"], input[placeholder*="输入码"]').first()
  if (await search.count()) {
    await search.fill('急诊预检分诊')
    await page.waitForTimeout(1000)
  }
  const appItem = page.locator('.app-item, li.app-item, .applicationPop li').filter({ hasText: '急诊预检分诊' }).first()
  if (await appItem.count()) {
    await appItem.scrollIntoViewIfNeeded().catch(() => {})
    await appItem.click({ force: true })
  } else {
    const alt = page.getByText(/急诊预检分诊|皮试输液|270103/).first()
    if (!(await alt.count())) throw new Error('系统列表未找到急诊预检分诊/皮试输液/270103')
    await alt.click({ force: true })
  }
  await page.waitForFunction(() => {
    const input = document.querySelector('input[placeholder="请选择系统"]')
    const v = input && input.value ? input.value : ''
    return /急诊|皮试|2701/.test(v)
  }, { timeout: 10000 }).catch(() => {})
  const selected = await page.inputValue('input[placeholder="请选择系统"]').catch(() => '')
  if (!/急诊|皮试|2701/.test(selected)) {
    throw new Error('系统未选中，当前值=' + selected)
  }
  await page.waitForTimeout(400)
  const loginBtn = page.locator('button:has-text("登 录"), button:has-text("登录")').first()
  await loginBtn.click({ force: true, timeout: 15000 })
  await page.waitForFunction(() => {
    const t = document.body ? (document.body.innerText || '') : ''
    return t.includes('选择科室') || t.includes('选择院区') || t.includes('菜单') || t.includes('预检')
  }, { timeout: 20000 }).catch(() => {})
  await page.waitForTimeout(1500)
  await confirmDeptIfNeeded(page)
}

async function confirmDeptIfNeeded (page) {
  const hasDept = await page.getByText('选择科室', { exact: true }).count()
  if (!hasDept) return
  const dept = page.getByText('皮肤科门诊', { exact: true }).first()
  if (await dept.count()) {
    await dept.click({ force: true })
  } else {
    const row = page.locator('.el-dialog .el-table__row, .df-dialog .el-table__row, .el-dialog tr').nth(1)
    if (await row.count()) await row.click({ force: true })
  }
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: '确定' }).last().click({ force: true })
  await page.waitForTimeout(2500)
}

async function openYuJian (page, route) {
  await dismissOverlays(page)
  await page.goto(baseUrl + route, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(5000)
  await confirmDeptIfNeeded(page)
  await dismissOverlays(page)
  await page.waitForTimeout(3000)
  const container = await page.locator('#apps-27, #micro-app').first().count()
  return container
}

async function fillBloodPressure (page, sbp, dbp) {
  const box = page.locator('div').filter({ has: page.getByText('血压', { exact: true }) }).filter({ hasText: 'mmHg' }).last()
  const inputs = box.locator('input:visible')
  const n = await inputs.count()
  if (n < 2) throw new Error('血压输入框未找到, count=' + n)
  await inputs.nth(0).click({ force: true })
  await inputs.nth(0).fill(String(sbp))
  await inputs.nth(0).press('Tab').catch(() => {})
  await inputs.nth(1).click({ force: true })
  await inputs.nth(1).fill(String(dbp))
  await inputs.nth(1).press('Tab').catch(() => {})
  await page.waitForTimeout(500)
}

async function openMews (page) {
  const label = page.getByText('MEWS评分', { exact: true }).first()
  await label.click({ force: true }).catch(() => {})
  const host = label.locator('xpath=ancestor::div[contains(@style,"cursor") or contains(@class,"flexContent") or contains(@class,"divBox")][1]')
  if (await host.count()) await host.click({ force: true }).catch(() => {})
  const nearby = label.locator('xpath=following::input[1]')
  if (await nearby.count()) await nearby.click({ force: true }).catch(() => {})
  await page.waitForTimeout(1500)
  const dialog = page.locator('.df-dialog, .el-dialog, .df-dialog__wrapper').filter({ hasText: '收缩压' })
  if (!(await dialog.count())) throw new Error('MEWS 弹窗未打开')
}

async function main () {
  if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('Run through run_container_ui_test.py')
  for (const d of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) fs.mkdirSync(d, { recursive: true })
  const responses = []
  const consoleMessages = []
  const started = Date.now()
  let browser, context, failure
  const results = { usedRoute: '', dialogText: '' }

  recordCase('C0', '152 部署包包含 93912ba', async (page) => {
    const cfg = await page.request.get(baseUrl + '/apps/27/config.json', { timeout: 15000 })
    const body = await cfg.text()
    if (!body.toLowerCase().includes(EXPECT_COMMIT.toLowerCase())) {
      throw new Error('apps/27/config.json 未包含 ' + EXPECT_COMMIT + ': ' + body.slice(0, 300))
    }
    if (!body.includes('RC_2.16.1_250514')) {
      throw new Error('apps/27/config.json 未包含 RC_2.16.1_250514')
    }
  })

  recordCase('C1', '登录皮试输液并打开预检分诊', async (page) => {
    await login(page)
    await shot(page, '01-after-login.png')
    let mounted = await openYuJian(page, '/apps/27/yuJianFenZhenNew')
    results.usedRoute = '/apps/27/yuJianFenZhenNew'
    let root = await bizRoot(page, ['预检清单', '预检报告', 'MEWS评分'])
    let text = await visibleText(root)
    if (!text.includes('预检清单') && !text.includes('预检报告')) {
      mounted = await openYuJian(page, '/apps/27/yuJianFenZhen')
      results.usedRoute = '/apps/27/yuJianFenZhen'
      root = await bizRoot(page, ['预检清单', '预检报告', 'MEWS评分'])
      text = await visibleText(root)
    }
    await shot(page, '02-yujianfenzhen.png')
    if (!text.includes('预检清单') && !text.includes('预检报告')) {
      throw new Error('预检分诊未挂载, route=' + results.usedRoute + ' mounted=' + mounted + ' text=' + text.slice(0, 200))
    }
    const apps = await page.locator('#apps-27').count()
    if (!apps) throw new Error('未找到 #apps-27 容器')
  })

  recordCase('C2', '血压 50/100 打开 MEWS 头部显示 50/100', async (page) => {
    const root = await bizRoot(page, ['预检清单', '预检报告'])
    if ((await visibleText(root)).includes('预检报告')) {
      await clickVisibleText(root, '预检报告').catch(() => {})
      await page.waitForTimeout(1500)
    }
    await fillBloodPressure(page, 50, 100)
    await page.waitForTimeout(800)
    await shot(page, '02b-after-bp.png')
    await openMews(page)
    await page.waitForTimeout(1500)
    await shot(page, '03-mews-dialog.png')
    const dialog = page.locator('.df-dialog, .el-dialog').filter({ hasText: '收缩压' }).last()
    const text = (await dialog.innerText().catch(() => '')) || (await visibleText(page))
    results.dialogText = text.slice(0, 800)
    if (!text.includes('50/100') && !text.includes('50 / 100') && !text.includes('50/')) {
      throw new Error('MEWS 头部未显示 50/100，仍可能未传入收缩压: ' + text.slice(0, 400))
    }
  })

  recordCase('C3', '收缩压 <=70 高亮且分值含 3', async (page) => {
    const dialogRoot = page.locator('.df-dialog, .el-dialog').filter({ hasText: '收缩压' }).last()
    const text = await dialogRoot.innerText()
    const scoreMatch = text.match(/分值[:：]?\s*(\d+)/)
    const score = scoreMatch ? Number(scoreMatch[1]) : NaN
    const highlighted = await dialogRoot.evaluate(() => {
      const cells = Array.from(document.querySelectorAll('.changeCellBgc, td, .el-table__cell'))
      return cells.some((el) => /<=70/.test(el.innerText || '') && (
        (el.className || '').includes('changeCellBgc') ||
        /rgb\(254,\s*137,\s*93\)|#fe895d/i.test(window.getComputedStyle(el).backgroundColor + window.getComputedStyle(el).background)
      ))
    })
    if (!highlighted) {
      const orange = await dialogRoot.evaluate(() => {
        return Array.from(document.querySelectorAll('td, .el-table__cell, [class*=cell]')).some((el) => {
          const bg = window.getComputedStyle(el).backgroundColor
          return bg.includes('254') && (el.innerText || '').includes('70')
        })
      })
      if (!orange) throw new Error('<=70 未高亮, 分值=' + score + ' text=' + text.slice(0, 400))
    }
    if (!(score >= 3)) throw new Error('分值应至少含收缩压 3 分，实际=' + score)
  })

  recordCase('C4', '关闭弹窗且未点保存', async (page) => {
    const dialog = page.locator('.df-dialog, .el-dialog').filter({ hasText: '收缩压' }).last()
    if (await dialog.count()) {
      await dialog.getByRole('button', { name: '确定' }).click({ force: true }).catch(() => {})
    }
    await page.waitForTimeout(800)
    await shot(page, '04-after-close.png')
    const clicks = await page.evaluate(() => window.__dfhisSaveClicked || false)
    if (clicks) throw new Error('检测到保存点击')
  })

  recordCase('C5', '另一预检分诊入口可挂载', async (page) => {
    const other = results.usedRoute.includes('New') ? '/apps/27/yuJianFenZhen' : '/apps/27/yuJianFenZhenNew'
    await openYuJian(page, other)
    const root = await bizRoot(page, ['预检清单', '预检报告'])
    const text = await visibleText(root)
    await shot(page, '05-other-entry.png')
    if (!text.includes('预检清单') && !text.includes('预检报告')) {
      throw new Error('另一入口未挂载: ' + other)
    }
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
    const page = await context.newPage()
    page.on('response', (response) => responses.push({ status: response.status(), url: safeUrl(response.url()) }))
    page.on('console', (message) => {
      if (['warning', 'error'].includes(message.type())) {
        consoleMessages.push({ type: message.type(), text: redactText(message.text()) })
      }
    })
    page.on('pageerror', (error) => consoleMessages.push({ type: 'pageerror', text: redactText(error.message) }))

    let loginFailed = false
    for (const c of cases) {
      if (loginFailed && c.id !== 'C0') {
        c.status = 'skipped'
        c.detail = 'C1 登录失败，后续用例跳过'
        continue
      }
      try {
        await c.fn(page)
        c.status = 'passed'
        c.detail = 'ok'
      } catch (err) {
        c.status = 'failed'
        c.detail = redactText(err && err.message ? err.message : String(err))
        await shot(page, `fail-${c.id}.png`)
        if (c.id === 'C1') loginFailed = true
      }
    }
    await shot(page, 'scenario_final.png')
    if (cases.some((c) => c.status === 'failed')) {
      failure = new Error(cases.filter((c) => c.status === 'failed').map((c) => c.id + ':' + c.detail).join(' | '))
    }
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    const page = context && context.pages()[0]
    if (page) await shot(page, 'scenario_failed.png')
  } finally {
    fs.writeFileSync(path.join(networkDir, 'responses.json'), `${JSON.stringify(responses, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'console.json'), `${JSON.stringify(consoleMessages, null, 2)}\n`)
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    writeJUnit((Date.now() - started) / 1000)
  }
  if (failure) throw failure
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error))
  process.exitCode = 1
})
