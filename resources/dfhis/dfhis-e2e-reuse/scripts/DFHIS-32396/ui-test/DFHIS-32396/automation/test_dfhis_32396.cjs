/**
 * DFHIS-32396 病例库导出：不得把错误 JSON 存成 Excel。
 * 152 病历质控 xiTongId=21。导出为只读下载。
 */
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32396'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const baseUrl = (process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/').replace(/\/$/, '')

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
  return result.slice(0, 1200)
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
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach((el) => el.remove())
  }).catch(() => {})
}

async function bizRoot (page, needles) {
  for (let i = 0; i < 24; i++) {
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

function isExcelFile (buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 8) return false
  // xlsx/zip
  if (buf[0] === 0x50 && buf[1] === 0x4b) return true
  // xls OLE compound document
  return buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0
}

function isErrorJson (buf) {
  const text = Buffer.isBuffer(buf) ? buf.slice(0, 400).toString('utf8') : String(buf)
  return text.includes('businessStackTraces') || text.includes('"returnCode"')
}

async function confirmDeptIfNeeded (page) {
  const hasDept = await page.getByText(/选择科室|选择院区/, { exact: false }).count()
  if (!hasDept) return
  const candidates = ['测试住院科室', '皮肤科门诊', '综合外一病区', '测试病区']
  for (const name of candidates) {
    const row = page.getByText(name, { exact: true }).first()
    if (await row.count()) {
      await row.click({ force: true })
      break
    }
  }
  await page.waitForTimeout(400)
  const confirm = page.getByRole('button', { name: '确定' }).last()
  if (await confirm.count()) await confirm.click({ force: true })
  await page.waitForTimeout(1500)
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
  await page.waitForTimeout(600)
  const search = page.locator('input[placeholder*="系统名称"], input[placeholder*="输入码"]').first()
  if (await search.count()) {
    await search.fill('病历质控')
    await page.waitForTimeout(800)
  }
  let appItem = page.locator('.app-item, li.app-item, .applicationPop li').filter({ hasText: /病历质控|运营管理/ }).first()
  if (!(await appItem.count())) {
    if (await search.count()) {
      await search.fill('运营管理')
      await page.waitForTimeout(800)
    }
    appItem = page.locator('.app-item, li.app-item, .applicationPop li').filter({ hasText: /运营管理|病历质控|2101/ }).first()
  }
  if (await appItem.count()) {
    await appItem.scrollIntoViewIfNeeded().catch(() => {})
    await appItem.click({ force: true })
  } else {
    const alt = page.getByText(/病历质控|运营管理系统|210101/).first()
    if (!(await alt.count())) throw new Error('系统列表未找到病历质控/运营管理系统')
    await alt.click({ force: true })
  }
  await page.waitForTimeout(400)
  const selected = await page.inputValue('input[placeholder="请选择系统"]').catch(() => '')
  if (!/病历|运营|质控|2101/.test(selected)) {
    throw new Error('系统未选中，当前值=' + selected)
  }
  const loginBtn = page.locator('button:has-text("登 录"), button:has-text("登录")').first()
  await loginBtn.click({ force: true, timeout: 15000 })
  await page.waitForFunction(() => {
    const t = document.body ? (document.body.innerText || '') : ''
    return t.includes('选择科室') || t.includes('选择院区') || t.includes('菜单') || t.includes('病例库') || t.includes('病历库')
  }, { timeout: 25000 }).catch(() => {})
  await page.waitForTimeout(1200)
  await confirmDeptIfNeeded(page)
}

async function openBingLiKu (page, route) {
  await dismissOverlays(page)
  await page.goto(baseUrl + route, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(4000)
  await confirmDeptIfNeeded(page)
  await dismissOverlays(page)
  await page.waitForTimeout(2500)
}

async function fillChuYuanRange (root, start, end) {
  const item = root.locator('.bingliku-form-item, .df-form-item, .el-form-item').filter({ hasText: '出院日期' }).first()
  if (!(await item.count())) throw new Error('未找到出院日期')
  const inputs = item.locator('input:visible')
  const n = await inputs.count()
  if (n < 2) throw new Error('出院日期输入框不足, count=' + n)
  await inputs.nth(0).click({ force: true })
  await inputs.nth(0).fill('')
  await inputs.nth(0).type(start, { delay: 40 })
  await inputs.nth(1).click({ force: true })
  await inputs.nth(1).fill('')
  await inputs.nth(1).type(end, { delay: 40 })
  await inputs.nth(1).press('Enter').catch(() => {})
}

function captureAuthFrom (responses) {
  const hit = [...responses].reverse().find((item) => item.headers && item.url && /getBingLiKuBrXx|getList|canShu/.test(item.url))
  return hit ? hit.headers : null
}

async function main () {
  if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('Run through run_container_ui_test.py')
  for (const d of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) fs.mkdirSync(d, { recursive: true })
  const responses = []
  const fullResponses = []
  const consoleMessages = []
  const started = Date.now()
  let browser, context, failure
  const state = { queryTotal: null, exportUrl: '', exportMagic: '', authHeaders: null }

  recordCase('C0', '登录病历质控', async (page) => {
    await login(page)
    await shot(page, '01-after-login.png')
    const text = await visibleText(page)
    if (!/菜单|病例库|病历库|选择科室/.test(text)) {
      throw new Error('登录后未见工作站界面: ' + text.slice(0, 200))
    }
  })

  recordCase('C1', '打开病例库全院页', async (page) => {
    await openBingLiKu(page, '/apps/21/bingRenCx/bingLiKu')
    const root = await bizRoot(page, ['出院日期', '抽查方案', '导出'])
    const text = await visibleText(root)
    await shot(page, '02-bingliku.png')
    if (!text.includes('出院日期') && !text.includes('导出')) {
      throw new Error('病例库页未挂载: ' + text.slice(0, 240))
    }
  })

  recordCase('C2', '按8月出院日期查询', async (page) => {
    const root = await bizRoot(page, ['出院日期', '查询'])
    await fillChuYuanRange(root, '2026-08-01', '2026-08-31')
    const queryBtn = root.getByRole('button', { name: '查询' }).first()
    const queryResp = page.waitForResponse((r) => /getBingLiKuBrXx/.test(r.url()) && r.request().method() === 'POST', { timeout: 30000 }).catch(() => null)
    if (await queryBtn.count()) await queryBtn.click({ force: true })
    else await root.getByText('查询', { exact: true }).first().click({ force: true })
    const resp = await queryResp
    await page.waitForTimeout(2000)
    await shot(page, '03-after-query.png')
    if (resp) {
      const json = await resp.json().catch(() => null)
      const data = json && (json.returnData || json.data || json)
      state.queryTotal = data && (data.totalRows || (data.list && data.list.length) || 0)
      state.authHeaders = resp.request().headers()
    }
    const text = await visibleText(root)
    if (/暂无数据/.test(text) && !state.queryTotal) state.queryTotal = 0
  })

  recordCase('C3', '点导出得到Excel文件而非英文错误JSON', async (page) => {
    if (state.queryTotal === 0) {
      const err = new Error('SKIP: 8月出院查询无数据，无法点导出')
      err.skip = true
      throw err
    }
    const root = await bizRoot(page, ['导出'])
    const exportResp = page.waitForResponse(
      (r) => /exportBingLiKuBrXx|bingLiKuBrXxExport/.test(r.url()) && r.request().method() === 'POST',
      { timeout: 90000 }
    )
    const exportBtn = root.getByRole('button', { name: '导出' }).first()
    if (await exportBtn.count()) await exportBtn.click({ force: true })
    else await root.getByText('导出', { exact: true }).first().click({ force: true })
    const resp = await exportResp
    state.exportUrl = safeUrl(resp.url())
    const buf = Buffer.from(await resp.body())
    fs.writeFileSync(path.join(networkDir, 'ui-export.bin'), buf.slice(0, 4096))
    const head = buf.slice(0, 180).toString('utf8')
    state.exportMagic = buf.slice(0, 4).toString('hex')
    await page.waitForTimeout(1500)
    await shot(page, '04-after-export.png')
    if (isErrorJson(buf) || head.includes('businessStackTraces')) {
      throw new Error('导出响应仍是错误JSON: url=' + state.exportUrl + ' head=' + head)
    }
    if (!isExcelFile(buf)) {
      throw new Error('导出响应不是Excel文件。url=' + state.exportUrl + ' magic=' + state.exportMagic + ' head=' + head)
    }
  })

  recordCase('C4', 'df-office旧导出接口直接验证', async (page) => {
    const headers = state.authHeaders || {}
    const payload = {
      chuYuanRqBegin: '2026-08-01 00:00:00',
      chuYuanRqEnd: '2026-08-31 23:59:59',
      pageIndex: 1,
      pageSize: 20
    }
    const resp = await page.request.post(baseUrl + '/api/df-office/export/exportBingLiKuBrXx', {
      headers: {
        ...headers,
        'content-type': 'application/json'
      },
      data: payload,
      timeout: 90000
    })
    const buf = Buffer.from(await resp.body())
    fs.writeFileSync(path.join(networkDir, 'df-office-export.bin'), buf.slice(0, 4096))
    const disposition = resp.headers()['content-disposition'] || ''
    const head = buf.slice(0, 220).toString('utf8')
    const note = {
      status: resp.status(),
      disposition,
      magic: buf.slice(0, 4).toString('hex'),
      head: head.slice(0, 180)
    }
    fs.writeFileSync(path.join(networkDir, 'df-office-export-meta.json'), JSON.stringify(note, null, 2))
    if (head.includes('businessStackTraces') && /attachment/i.test(disposition)) {
      throw new Error('旧接口仍把错误JSON伪装成附件: ' + JSON.stringify(note))
    }
    if (isExcelFile(buf)) return
    if (head.includes('businessStackTraces') && !/attachment/i.test(disposition)) return
    if (resp.ok() && !isExcelFile(buf)) {
      throw new Error('旧接口成功响应不是Excel文件: ' + JSON.stringify(note))
    }
  })

  recordCase('C5', '病历库病历查询页可挂载', async (page) => {
    await openBingLiKu(page, '/apps/21/bingRenCx/bingLiKuBlCx')
    const root = await bizRoot(page, ['查询', '导出', '病历'])
    const text = await visibleText(root)
    await shot(page, '05-bingliku-blcx.png')
    if (!/查询|导出|病历/.test(text)) {
      throw new Error('病历查询页未挂载: ' + text.slice(0, 240))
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
      recordVideo: { dir: videoDir, size: { width: 1600, height: 900 } },
      acceptDownloads: true
    })
    await context.addInitScript(() => {
      window.chrome = { ...window.chrome, isDfHisLauncherStart: false }
    })
    const page = await context.newPage()
    page.on('response', (response) => {
      const rec = { status: response.status(), url: safeUrl(response.url()) }
      responses.push(rec)
      if (/getBingLiKuBrXx|exportBingLiKuBrXx|bingLiKuBrXxExport/.test(response.url())) {
        fullResponses.push({ ...rec, method: response.request().method() })
      }
    })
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
        c.detail = 'C0 登录失败，后续用例跳过'
        continue
      }
      try {
        await c.fn(page)
        c.status = 'passed'
        c.detail = 'ok'
      } catch (err) {
        if (err && err.skip) {
          c.status = 'skipped'
          c.detail = redactText(err.message)
        } else {
          c.status = 'failed'
          c.detail = redactText(err && err.message ? err.message : String(err))
          await shot(page, `fail-${c.id}.png`)
          if (c.id === 'C0') loginFailed = true
        }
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
    fs.writeFileSync(path.join(networkDir, 'export-responses.json'), `${JSON.stringify(fullResponses, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'console.json'), `${JSON.stringify(consoleMessages, null, 2)}\n`)
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    writeJUnit((Date.now() - started) / 1000)
    if (failure) {
      console.error(redactText(failure.stack || failure.message))
      process.exit(1)
    }
  }
}

main().catch((error) => {
  console.error(redactText(error.stack || error.message))
  process.exit(1)
})
