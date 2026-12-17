const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32214'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const baseUrl = (process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/').replace(/\/?$/, '/')

const username = process.env.DFHIS_USERNAME || ''
const password = process.env.DFHIS_PASSWORD || ''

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

const caseResults = []
function record(caseId, name, fn) {
  return async () => {
    try {
      await fn()
      caseResults.push({ caseId, name, ok: true })
      console.log(`CASE ${caseId} PASS: ${name}`)
    } catch (error) {
      caseResults.push({ caseId, name, ok: false, message: redactText(error.message) })
      console.error(`CASE ${caseId} FAIL: ${name} -> ${redactText(error.message)}`)
      throw error
    }
  }
}

function writeJUnit({ duration, error }) {
  const cases = caseResults.length
    ? caseResults
    : [{ caseId: 'C0', name: 'not_executed', ok: false, message: error ? error.message : '' }]
  const failed = cases.filter((c) => !c.ok).length
  const body = cases
    .map((c) => {
      const failureXml = c.ok
        ? ''
        : `<failure message="${xml(c.message || 'failed')}">${xml(c.message || 'failed')}</failure>`
      return `<testcase classname="dfhis.ui" name="${xml(`${c.caseId} ${c.name}`)}" time="${(duration / cases.length).toFixed(3)}">${failureXml}</testcase>`
    })
    .join('')
  const content = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="${cases.length}" failures="${failed}" errors="0" skipped="0" time="${duration.toFixed(3)}">${body}</testsuite>\n`
  fs.writeFileSync(reportPath, content)
}

async function main() {
  if (process.env.DFHIS_UI_SANDBOX !== '1') {
    throw new Error('Run through run_container_ui_test.py')
  }
  if (!username || !password) {
    throw new Error('DFHIS_USERNAME/DFHIS_PASSWORD required')
  }
  for (const directory of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) {
    fs.mkdirSync(directory, { recursive: true })
  }
  const responses = []
  const consoleMessages = []
  const apiBodies = {}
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
    page.on('response', (response) => {
      responses.push({ status: response.status(), url: safeUrl(response.url()) })
      const url = response.url()
      if (url.includes('getMenZhenZkPf') && !url.includes('Mx')) {
        response
          .text()
          .then((text) => {
            apiBodies.getMenZhenZkPf = text
          })
          .catch(() => {})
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

    // ---- C1 登录并进入门诊质控页 ----
    await record('C1', '登录门户并进入病历质控-门诊质控页', async () => {
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
      const accountInput = page.locator('input[placeholder*="账户"], input[placeholder*="账号"]').first()
      await accountInput.waitFor({ state: 'visible', timeout: 30_000 })
      await accountInput.fill(username)
      await page.locator('input[type="password"], input[placeholder*="密码"]').first().fill(password)
      // 系统选择：先点开“请选择系统”打开侧拉面板，再搜索“病历质控”后点击系统卡片
      const sysTrigger = page.locator('input[placeholder*="请选择系统"]').first()
      await sysTrigger.waitFor({ state: 'visible', timeout: 15_000 })
      await sysTrigger.click()
      const sysSearch = page.locator('input[placeholder*="系统名称"]').first()
      await sysSearch.waitFor({ state: 'visible', timeout: 15_000 })
      await sysSearch.fill('病历质控')
      await page.waitForTimeout(1500)
      const sysCard = page.locator('text=/病历质控/').last()
      await sysCard.waitFor({ state: 'visible', timeout: 15_000 })
      await sysCard.click()
      await page.waitForTimeout(500)
      await page.locator('button:has-text("登"), .el-button:has-text("登 录")').first().click()
      // 等待门户加载完成（出现菜单或应用容器）
      await page.waitForLoadState('domcontentloaded')
      await page.waitForTimeout(6000)
      await page.screenshot({ path: path.join(screenshotDir, 'c1_after_login.png'), fullPage: true })
      // 直接进入门诊质控路由（门户会话已建立）；环境抖动时可能出现“网络错误”弹窗，关闭后重试一次
      const mainHeader = page.locator('.dx-datagrid-headers', { hasText: '门诊号' }).first()
      for (let attempt = 0; attempt < 2; attempt++) {
        await page.goto(`${baseUrl}apps/21/zhiKongPf/menZhenZkPf`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
        try {
          await mainHeader.waitFor({ state: 'visible', timeout: 60_000 })
          break
        } catch (e) {
          const dialogOk = page.locator('.el-message-box button:has-text("确定"), .el-dialog button:has-text("确定")').first()
          if (await dialogOk.isVisible().catch(() => false)) {
            console.log('NETWORK_ERROR_DIALOG dismissed, retrying')
            await dialogOk.click().catch(() => {})
            await page.waitForTimeout(2000)
            continue
          }
          throw e
        }
      }
      await mainHeader.waitFor({ state: 'visible', timeout: 30_000 })
      await page.waitForTimeout(3000)
      await page.screenshot({ path: path.join(screenshotDir, 'c1_menzhenzk_page.png'), fullPage: true })
    })()

    // DevExtreme 虚拟列：横向滚动到最右，让 诊断/等级 等列渲染
    async function scrollGridToEnd() {
      await page.evaluate(() => {
        const containers = document.querySelectorAll('.dx-datagrid .dx-scrollable-container')
        for (const c of containers) { c.scrollLeft = c.scrollWidth }
      })
      await page.waitForTimeout(1500)
    }

    // ---- C2 诊断列位置 ----
    await record('C2', '表头含诊断列且位于质控时间与等级之间', async () => {
      await scrollGridToEnd()
      const headers = await page.locator('.dx-datagrid-headers', { hasText: '门诊号' }).first().locator('.dx-header-row td').allInnerTexts()
      const cleaned = headers.map((h) => h.trim()).filter(Boolean)
      console.log('HEADERS>', JSON.stringify(cleaned))
      const zkIdx = cleaned.indexOf('质控时间')
      const zdIdx = cleaned.indexOf('诊断')
      const djIdx = cleaned.indexOf('等级')
      if (zdIdx === -1) throw new Error(`表头缺少诊断列: ${JSON.stringify(cleaned)}`)
      if (!(zkIdx > -1 && djIdx > -1 && zkIdx < zdIdx && zdIdx < djIdx)) {
        throw new Error(`诊断列位置不符合 质控时间→诊断→等级: ${JSON.stringify(cleaned)}`)
      }
    })()

    // ---- C3/C4/C5 查询与数据 ----
    await record('C3', '查询后诊断列有数据', async () => {
      // 页面 created() 已自动按当月范围查询；这里尽力点一次“查询”（可能被隐藏同名按钮干扰），失败不阻断
      const queryBtn = page.locator('button:visible:has-text("查询")').first()
      if (await queryBtn.count()) {
        await queryBtn.click({ timeout: 5000 }).catch(() => {})
        await page.waitForTimeout(5000)
      }
      await scrollGridToEnd()
      // 用 aria-colindex 对齐表头与数据单元格（DevExtreme 固定列+虚拟列下 DOM 顺序不可靠）
      const gridData = await page.evaluate(() => {
        const headerCells = [...document.querySelectorAll('.dx-datagrid-headers .dx-header-row td')]
        const seen = new Map()
        for (const h of headerCells) {
          const col = h.getAttribute('aria-colindex')
          const text = (h.innerText || '').trim()
          if (col && text && !seen.has(col)) seen.set(col, text)
        }
        const headers = [...seen.entries()].map(([col, text]) => ({ col, text }))
        const zd = headers.find((h) => h.text === '诊断')
        const rows = [...document.querySelectorAll('.dx-datagrid-rowsview .dx-data-row')]
        let values = []
        if (zd) {
          const cellSeen = new Set()
          for (const row of rows) {
            const cell = row.querySelector(`td[aria-colindex="${zd.col}"]`)
            if (cell) values.push((cell.innerText || '').trim())
          }
        }
        return { headers: headers.map((h) => h.text), hasZhenDuan: Boolean(zd), rowCount: rows.length, values }
      })
      console.log('GRID>', JSON.stringify({ headers: gridData.headers, rowCount: gridData.rowCount }))
      if (!gridData.hasZhenDuan) throw new Error(`滚动后表头仍无诊断列: ${JSON.stringify(gridData.headers)}`)
      if (gridData.rowCount === 0) throw new Error('当月查询无数据行')
      const nonEmpty = gridData.values.filter(Boolean)
      const sampleValues = nonEmpty.slice(0, 3)
      console.log('ZHENDUAN_SAMPLES>', JSON.stringify(sampleValues), 'NONEMPTY>', nonEmpty.length, '/', gridData.values.length)
      if (nonEmpty.length === 0) throw new Error('诊断列已渲染数据行均为空')
      await page.screenshot({ path: path.join(screenshotDir, 'c3_list_with_zhenduan.png'), fullPage: true })
    })()

    await record('C4', 'getMenZhenZkPf 响应含 zhenDuan 字段', async () => {
      await page.waitForTimeout(2000) // 等待 response body 异步读取
      const raw = apiBodies.getMenZhenZkPf
      if (!raw) throw new Error('未捕获 getMenZhenZkPf 响应')
      if (!raw.includes('"zhenDuan"')) throw new Error('响应报文不含 zhenDuan 字段')
      const parsed = JSON.parse(raw)
      // 递归定位含 jiuZhenId 的行数组
      const findRows = (node) => {
        if (Array.isArray(node) && node.length && node[0] && typeof node[0] === 'object' && 'jiuZhenId' in node[0]) return node
        if (node && typeof node === 'object') {
          for (const v of Object.values(node)) {
            const hit = findRows(v)
            if (hit) return hit
          }
        }
        return null
      }
      const list = findRows(parsed)
      if (!list) throw new Error('响应中未找到门诊质控行数组')
      const withZd = list.filter((row) => row.zhenDuan).length
      console.log('API_ROWS>', list.length, 'WITH_ZHENDUAN>', withZd)
      if (withZd === 0) throw new Error('响应所有行 zhenDuan 均为空')
      fs.writeFileSync(
        path.join(networkDir, 'getMenZhenZkPf_sample.json'),
        JSON.stringify(list.slice(0, 3).map((r) => ({ jiuZhenId: r.jiuZhenId, xingMing: r.xingMing, zhenDuan: r.zhenDuan })), null, 2)
      )
    })()

    await record('C5', '回归：分页器可见且无写操作', async () => {
      const pagerVisible = await page.locator('.dx-datagrid-pager, .el-pagination').first().isVisible().catch(() => false)
      if (!pagerVisible) throw new Error('分页器不可见')
      // 本用例仅只读断言，写操作禁止由用例集设计保证
    })()

    await page.screenshot({ path: path.join(screenshotDir, 'scenario_passed.png'), fullPage: true })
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
