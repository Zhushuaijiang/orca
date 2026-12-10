const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32047'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const ITEM_NAME = '测试检查计价项目'

function xml(value) {
  return String(value)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}
function safeUrl(value) {
  try { const url = new URL(value); return `${url.origin}${url.pathname}` } catch { return '<invalid-url>' }
}
function redactText(value) {
  let result = String(value)
  for (const name of ['DFHIS_USERNAME', 'DFHIS_PASSWORD']) {
    const secret = process.env[name]
    if (secret) result = result.replaceAll(secret, `<${name.toLowerCase()}-redacted>`)
  }
  return result.slice(0, 1000)
}
function writeJUnit({ duration, error }) {
  const failure = error ? `<failure message="${xml(error.message)}">${xml(error.stack || error.message)}</failure>` : ''
  const failed = error ? 1 : 0
  fs.writeFileSync(reportPath, `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}-stage1" tests="1" failures="${failed}" errors="0" skipped="0" time="${duration.toFixed(3)}"><testcase classname="dfhis.ui" name="stage1_zhushuju_jianchajjxm" time="${duration.toFixed(3)}">${failure}</testcase></testsuite>\n`)
}
async function shot(page, name) {
  await page.screenshot({ path: path.join(screenshotDir, name), fullPage: false })
  console.log(`[shot] ${name}`)
}

// 编辑抽屉所在的 frame（包含 .jianChaXmDrawer）
async function findEditFrame(page) {
  for (const f of page.frames()) {
    const n = await f.locator('.jianChaXmDrawer').count().catch(() => 0)
    if (n > 0) return f
  }
  return null
}

// 打开「测试检查计价项目」的编辑抽屉：行首 ⋯ 下拉 → 编辑
async function openEditDrawer(page) {
  const f0 = await findEditFrame(page)
  if (!f0) throw new Error('未找到检查计价项目页面 frame')
  const row = f0.locator(`tr.dx-data-row:has-text("${ITEM_NAME}")`).first()
  await row.scrollIntoViewIfNeeded()
  await row.locator('.df-button-list .df-dropdown button').first().click()
  await page.waitForTimeout(1500)
  const editLi = f0.locator('.df-dropdown-menu li.df-dropdown-menu__item:visible').filter({ hasText: '编辑' }).first()
  if (!(await editLi.count())) throw new Error('⋯ 下拉中未出现「编辑」项')
  await editLi.click()
  // 等抽屉真正展开（df-ofh 消失）
  await f0.waitForFunction(() => {
    const d = document.querySelector('.jianChaXmDrawer')
    return d && !String(d.className).includes('df-ofh')
  }, { timeout: 15_000 })
  await page.waitForTimeout(800)
  return f0
}

// 关闭编辑抽屉（取消；若弹出「离开页面」确认则点确定）
async function closeEditDrawer(page, f) {
  await clickDrawerButton(f, '取消')
  await page.waitForTimeout(1200)
  const boxes = f.locator('.df-message-box:visible, .el-message-box:visible')
  if (await boxes.count()) {
    const btns = boxes.first().locator('button')
    const n = await btns.count()
    for (let i = 0; i < n; i++) {
      const t = (await btns.nth(i).innerText().catch(() => '')).replace(/\s+/g, '')
      if (t === '确定') { await btns.nth(i).click(); break }
    }
    await page.waitForTimeout(800)
  }
  await f.waitForFunction(() => {
    const d = document.querySelector('.jianChaXmDrawer')
    return d && String(d.className).includes('df-ofh')
  }, { timeout: 8000 }).catch(() => {})
  await page.waitForTimeout(500)
}

// 等待「保存成功」通知 + 列表刷新回填编辑抽屉
async function waitSaved(page, f) {
  let ok = false
  const deadline = Date.now() + 8000
  while (Date.now() < deadline) {
    const hit = await f.locator('.df-notification:visible, .el-notification:visible, .df-notify:visible, [class*="notification"]:visible')
      .filter({ hasText: '保存成功' }).count().catch(() => 0)
    if (hit > 0) { ok = true; break }
    await page.waitForTimeout(300)
  }
  if (!ok) {
    const diag = await f.evaluate(() => {
      const drawer = document.querySelector('.jianChaXmDrawer')
      const msgs = [...document.querySelectorAll('.df-message, .el-message, .df-message-box, .el-message-box')].map((m) => (m.innerText || '').replace(/\s+/g, '|').slice(0, 80))
      const nameInput = [...drawer.querySelectorAll('.df-form-item')].find((it) => it.innerText.includes('计价项目名称1'))?.querySelector('input')
      const errTexts = [...drawer.querySelectorAll('.df-form-item__error, .el-form-item__error')].map((e) => (e.innerText || '').trim()).filter(Boolean)
      return { nameValue: nameInput ? nameInput.value : null, errorTexts: errTexts, messages: msgs }
    }).catch((e) => ({ err: String(e).slice(0, 150) }))
    console.log('[save-diag]', JSON.stringify(diag))
    throw new Error('保存后未出现「保存成功」通知（可能被校验阻断）: ' + JSON.stringify(diag))
  }
  await page.waitForTimeout(2500)
}

// 时限 df-col（同时含时限输入框与单位下拉）
function timeoutCol(f) {
  return f.locator('.df-col').filter({ has: f.locator('.df-form-item__label', { hasText: '超时未报告提醒时限' }) }).first()
}

async function readTimeout(f) {
  return await timeoutCol(f).locator('input').first().inputValue()
}
async function readUnit(f) {
  return await timeoutCol(f).locator('input').nth(1).inputValue()
}

async function fillTimeout(page, f, value, unit) {
  const col = timeoutCol(f)
  await col.scrollIntoViewIfNeeded()
  const input = col.locator('input').first()
  await input.click()
  await input.fill(String(value))
  await input.blur()
  await page.waitForTimeout(300)
}

async function selectUnit(page, f, unit) {
  const col = timeoutCol(f)
  const unitInput = col.locator('input').nth(1)
  await unitInput.click()
  await page.waitForTimeout(1200)
  const opt = f.locator('.df-select-dropdown:visible li, .df-select-dropdown:visible .df-select-dropdown__item').filter({ hasText: unit }).first()
  if (!(await opt.count())) throw new Error('单位下拉未找到选项 ' + unit)
  await opt.click()
  await page.waitForTimeout(600)
}

async function clickDrawerButton(f, text) {
  const btns = f.locator('.jianChaXmDrawer .buttons button')
  const n = await btns.count()
  for (let i = 0; i < n; i++) {
    const t = (await btns.nth(i).innerText().catch(() => '')).replace(/\s+/g, '')
    if (t === text) { await btns.nth(i).click(); return }
  }
  throw new Error(`抽屉底部未找到「${text}」按钮`)
}

async function main() {
  if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('Run through run_container_ui_test.py')
  for (const directory of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) fs.mkdirSync(directory, { recursive: true })
  const responses = []
  const consoleMessages = []
  const started = Date.now()
  let browser, context, failure
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.HIS_CHROME_PATH || '/usr/bin/google-chrome',
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-web-security', '--disable-site-isolation-trials']
    })
    context = await browser.newContext({ viewport: { width: 1600, height: 900 }, recordVideo: { dir: videoDir, size: { width: 1600, height: 900 } } })
    await context.addInitScript(() => { window.chrome = { ...window.chrome, isDfHisLauncherStart: false } })
    const page = await context.newPage()
    page.on('response', (r) => responses.push({ status: r.status(), url: safeUrl(r.url()) }))
    page.on('console', (m) => { if (['warning', 'error'].includes(m.type())) consoleMessages.push({ type: m.type(), text: redactText(m.text()) }) })
    page.on('pageerror', (e) => consoleMessages.push({ type: 'pageerror', text: redactText(e.message) }))

    const user = process.env.DFHIS_USERNAME
    const pass = process.env.DFHIS_PASSWORD
    if (!user || !pass) throw new Error('DFHIS_USERNAME/DFHIS_PASSWORD required')

    // ---- 登录 基础配置管理系统 ----
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
    await page.waitForTimeout(3000)
    await shot(page, '01-login-page.png')
    await page.locator('input[placeholder*="账户"], input[placeholder*="账号"]').first().fill(user)
    await page.locator('input[placeholder*="密码"]').first().fill(pass)
    await page.locator('input[placeholder*="请选择系统"]').first().click()
    await page.waitForTimeout(2500)
    const sysSearch = page.locator('input[placeholder*="系统名称"]').first()
    if (await sysSearch.count()) { await sysSearch.fill('基础配置'); await page.waitForTimeout(1500) }
    await page.locator('text=基础配置').first().click()
    await page.waitForTimeout(1000)
    const okBtn = page.locator('.el-dialog:visible button:has-text("确 定"), .el-dialog:visible button:has-text("确定")').first()
    if (await okBtn.count()) await okBtn.click()
    await page.waitForTimeout(1000)
    await page.locator('button:has-text("登"), .el-button:has-text("登 录")').first().click()
    await page.waitForTimeout(6000)
    console.log('[url]', page.url())

    // ---- 菜单 → 检查计价项目 ----
    await page.locator('text=菜单').first().click()
    await page.waitForTimeout(2500)
    const menuSearch = page.locator('input[placeholder*="搜索"]:visible, input[placeholder*="菜单"]:visible').first()
    if (await menuSearch.count()) { await menuSearch.fill('检查计价项目'); await page.waitForTimeout(2000) }
    await page.locator('text=检查计价项目').first().click()
    await page.waitForTimeout(5000)
    console.log('[url]', page.url())

    // ===== 步骤1/19：编辑抽屉显示「超时未报告提醒时限」+「单位」字段布局 =====
    const f = await openEditDrawer(page)
    await timeoutCol(f).scrollIntoViewIfNeeded()
    await page.waitForTimeout(600)
    await shot(page, '08-step1-edit-drawer-timeout-field.png')

    // ===== 步骤2a：填 38 / 时，保存（保存成功后抽屉自动切回编辑并回填最新值） =====
    await fillTimeout(page, f, 38)
    await selectUnit(page, f, '时')
    await shot(page, '09-step2-fill-38-shi.png')
    await clickDrawerButton(f, '保存')
    await shot(page, '10-step2-saved-38-shi.png')
    await waitSaved(page, f)

    // ===== 步骤2b：关闭抽屉，重开本项目编辑，回显 38 / 时 =====
    await closeEditDrawer(page, f)
    const f1 = await openEditDrawer(page)
    await timeoutCol(f1).scrollIntoViewIfNeeded()
    await page.waitForTimeout(600)
    const v1 = await readTimeout(f1)
    const u1 = await readUnit(f1)
    console.log('[huixian-38shi]', JSON.stringify({ value: v1, unit: u1 }))
    await shot(page, '11-step2-huixian-38-shi.png')
    if (String(v1) !== '38') throw new Error(`回显时限应为38，实际=${v1}`)
    if (!String(u1).includes('时')) throw new Error(`回显单位应为时，实际=${u1}`)

    // ===== 步骤2c：改 2 / 天，保存 =====
    await fillTimeout(page, f1, 2)
    await selectUnit(page, f1, '天')
    await shot(page, '12-step2-fill-2-tian.png')
    await clickDrawerButton(f1, '保存')
    await shot(page, '13-step2-saved-2-tian.png')
    await waitSaved(page, f1)

    // ===== 步骤2d：关闭抽屉，重开本项目编辑，回显 2 / 天 =====
    await closeEditDrawer(page, f1)
    const f2 = await openEditDrawer(page)
    await timeoutCol(f2).scrollIntoViewIfNeeded()
    await page.waitForTimeout(600)
    const v2 = await readTimeout(f2)
    const u2 = await readUnit(f2)
    console.log('[huixian-2tian]', JSON.stringify({ value: v2, unit: u2 }))
    await shot(page, '14-step2-huixian-2-tian.png')
    if (String(v2) !== '2') throw new Error(`回显时限应为2，实际=${v2}`)
    if (!String(u2).includes('天')) throw new Error(`回显单位应为天，实际=${u2}`)

    await shot(page, 'scenario_passed.png')
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    const p = context?.pages()[0]
    if (p) await p.screenshot({ path: path.join(screenshotDir, 'scenario_failed.png'), fullPage: false }).catch(() => {})
  } finally {
    fs.writeFileSync(path.join(networkDir, 'responses.json'), JSON.stringify(responses, null, 2) + '\n')
    fs.writeFileSync(path.join(networkDir, 'console.json'), JSON.stringify(consoleMessages, null, 2) + '\n')
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    writeJUnit({ duration: (Date.now() - started) / 1000, error: failure })
  }
  if (failure) throw failure
}
main().catch((error) => { console.error(error.stack || error.message || String(error)); process.exitCode = 1 })
