/**
 * DFHIS-32357 沙箱验证：152 登录 + canShuXxWh/getList 批量取值
 * 只读：不点击保存/提交/收费/发药。
 */
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = process.env.TEST_WORK_ITEM_ID || 'DFHIS-32357'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportPath = path.join(workRoot, 'reports', 'results.xml')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const username = process.env.DFHIS_USERNAME || 'DBA'

const cases = []
function recordCase(id, name, status, detail) {
  cases.push({ id, name, status, detail: String(detail || '') })
}

function xml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function redactText(value) {
  let result = String(value)
  for (const name of ['DFHIS_USERNAME', 'DFHIS_PASSWORD']) {
    const secret = process.env[name]
    if (secret) result = result.replaceAll(secret, `<${name.toLowerCase()}-redacted>`)
  }
  return result.slice(0, 1500)
}

function writeJUnit(duration) {
  const failed = cases.filter((c) => c.status === 'failed').length
  const skipped = cases.filter((c) => c.status === 'skipped').length
  const body = cases
    .map((c) => {
      const fail = c.status === 'failed' ? `<failure message="${xml(c.detail)}"></failure>` : ''
      const skip = c.status === 'skipped' ? `<skipped message="${xml(c.detail)}"></skipped>` : ''
      return `<testcase classname="dfhis.ui" name="${xml(c.id + ' ' + c.name)}" time="0">${fail}${skip}</testcase>`
    })
    .join('')
  fs.writeFileSync(
    reportPath,
    `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="${cases.length}" failures="${failed}" errors="0" skipped="${skipped}" time="${duration.toFixed(3)}">${body}</testsuite>\n`
  )
}

function isGetList(url) {
  return /canShuXxWh\/getList(?!CanShu)/i.test(String(url || ''))
}

async function login(page) {
  if (!process.env.DFHIS_USERNAME || !process.env.DFHIS_PASSWORD) {
    throw new Error('缺少隔离传入的登录凭据')
  }
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.goto(`${baseUrl.replace(/\/$/, '')}/login`, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await page.locator('input.form-input[placeholder="请输入账户/账号"]').fill(username)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(2000)
  await page.locator('input.form-input[placeholder="请选择系统"]').click()
  await page.waitForSelector('.applicationPop', { timeout: 20_000 })
  await page.evaluate(() => {
    const item = Array.from(document.querySelectorAll('.applicationPop li.app-item')).find((node) =>
      (node.innerText || '').includes('门诊医生站')
    )
    if (!item) throw new Error('门诊医生站系统选项不可见')
    item.click()
  })
  await page.locator('input.form-input[type="password"]').fill(process.env.DFHIS_PASSWORD)
  await page.locator('button').filter({ hasText: '登 录' }).first().click()
  await page.waitForFunction(
    () => {
      const text = document.body.innerText || ''
      return (
        text.includes('选择科室') ||
        text.includes('病人姓名') ||
        text.includes('工作台') ||
        text.includes('菜单') ||
        /负载均衡没有可供客户端使用的服务：gy-jichufw/.test(text)
      )
    },
    { timeout: 60_000 }
  )
  const bodyText = await page.evaluate(() => document.body.innerText || '')
  if (bodyText.includes('负载均衡没有可供客户端使用的服务：gy-jichufw')) {
    throw new Error('登录后出现 gy-jichufw 无实例')
  }
  const dept = page.locator('.df-dialog__wrapper .df-card').first()
  if (await dept.count()) {
    await dept.click()
    await page.getByRole('button', { name: '确定', exact: true }).click().catch(() => {})
    await page.waitForTimeout(1500)
  }
}

async function main() {
  if (process.env.DFHIS_UI_SANDBOX !== '1') {
    throw new Error('Run through run_container_ui_test.py')
  }
  for (const directory of [screenshotDir, videoDir, networkDir, path.dirname(reportPath)]) {
    fs.mkdirSync(directory, { recursive: true })
  }

  const responses = []
  const getListCalls = []
  const consoleMessages = []
  const started = Date.now()
  let browser
  let context
  let page
  let lastGetList = null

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
    page = await context.newPage()
    page.on('request', (request) => {
      const url = request.url()
      if (isGetList(url) && request.method() === 'POST') {
        lastGetList = {
          url,
          headers: request.headers(),
          postData: request.postData() || '[]'
        }
      }
    })
    page.on('requestfinished', async (request) => {
      const url = request.url()
      const timing = request.timing()
      const durationMs = timing && timing.responseEnd >= 0 ? timing.responseEnd : null
      let status = null
      try {
        const response = await request.response()
        status = response ? response.status() : null
      } catch {
        status = null
      }
      responses.push({ status, url: url.split('?')[0], durationMs })
      if (isGetList(url)) {
        getListCalls.push({ status, url: url.split('?')[0], durationMs, method: request.method() })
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
    await page.screenshot({ path: path.join(screenshotDir, 'c1_login.png'), fullPage: true })
    const loginText = await page.evaluate(() => document.body.innerText || '')
    if (/负载均衡没有可供客户端使用的服务：gy-jichufw/.test(loginText)) {
      recordCase('C1', '登录可用', 'failed', '登录后 gy-jichufw 无实例')
    } else if (
      loginText.includes('选择科室') ||
      loginText.includes('病人姓名') ||
      loginText.includes('工作台') ||
      loginText.includes('菜单')
    ) {
      recordCase('C1', '登录可用', 'passed', '登录后进入工作台/科室选择')
    } else {
      recordCase('C1', '登录可用', 'failed', '登录后未见工作台或科室选择')
    }

    const slow = getListCalls.filter((c) => c.durationMs != null && c.durationMs >= 10000)
    const okCalls = getListCalls.filter((c) => c.status === 200 && c.durationMs != null && c.durationMs < 2000)
    if (!getListCalls.length) {
      recordCase('C2', '登录过程 getList', 'skipped', '登录过程未捕获 canShuXxWh/getList，改走 C3 主动调用')
    } else if (slow.length) {
      recordCase('C2', '登录过程 getList', 'failed', `存在 ≥10s 的 getList：${JSON.stringify(slow)}`)
    } else if (okCalls.length) {
      recordCase(
        'C2',
        '登录过程 getList',
        'passed',
        `捕获 ${getListCalls.length} 次，200且<2s 的 ${okCalls.length} 次，样例 ${JSON.stringify(okCalls.slice(0, 3))}`
      )
    } else {
      recordCase('C2', '登录过程 getList', 'failed', `getList 未同时满足 200 且 <2s：${JSON.stringify(getListCalls)}`)
    }

    if (slow.length) {
      recordCase('C4', 'getList 无分钟级耗时', 'failed', JSON.stringify(slow))
    } else {
      recordCase('C4', 'getList 无分钟级耗时', 'passed', `捕获 ${getListCalls.length} 次，无 ≥10s`)
    }

    if (!lastGetList) {
      recordCase('C3', '主动批量 getList', 'blocked', '未捕获到可复用的 getList 请求')
    } else {
      const probe = await page.evaluate(async ({ url, headers, postData }) => {
        let payload = []
        try {
          payload = JSON.parse(postData || '[]')
        } catch {
          payload = []
        }
        if (!Array.isArray(payload)) payload = []
        payload = payload.slice(0, 20)
        payload.push({ yingYongId: '00', canShuId: '__DFHIS_32357_NOT_EXISTS__', defaultValue: 'DEF_MISS' })
        const startedAt = Date.now()
        const response = await fetch(url, {
          method: 'POST',
          headers: Object.assign({}, headers, { 'content-type': 'application/json' }),
          body: JSON.stringify(payload)
        })
        const text = await response.text()
        return {
          status: response.status,
          durationMs: Date.now() - startedAt,
          requestCount: payload.length,
          text: String(text || '').slice(0, 2000)
        }
      }, lastGetList)
      const probeSafe = {
        status: probe.status,
        durationMs: probe.durationMs,
        requestCount: probe.requestCount,
        text: redactText(probe.text)
      }
      fs.writeFileSync(path.join(networkDir, 'getlist-probe.json'), `${JSON.stringify(probeSafe, null, 2)}\n`)
      let parsed = null
      try {
        parsed = JSON.parse(probe.text)
      } catch {
        parsed = null
      }
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && (parsed.returnData || parsed.data || parsed.result)
      const rows = Array.isArray(list) ? list : []
      const valued = rows.filter((row) => row && row.canShuId && row.canShuZhi != null && String(row.canShuZhi).length > 0)
      const miss = rows.find((row) => row && row.canShuId === '__DFHIS_32357_NOT_EXISTS__')
      if (probe.status !== 200) {
        recordCase('C3', '主动批量 getList', 'failed', `HTTP ${probe.status} ${probe.durationMs}ms`)
      } else if (probe.durationMs >= 2000) {
        recordCase('C3', '主动批量 getList', 'failed', `耗时 ${probe.durationMs}ms >= 2s`)
      } else if (parsed && parsed.returnCode != null && Number(parsed.returnCode) !== 1) {
        recordCase('C3', '主动批量 getList', 'failed', `returnCode=${parsed.returnCode}`)
      } else if (!valued.length) {
        recordCase('C3', '主动批量 getList', 'failed', `未解析到带 canShuZhi 的列表，rows=${rows.length}`)
      } else if (miss && miss.canShuZhi !== 'DEF_MISS') {
        recordCase('C3', '主动批量 getList', 'failed', '未命中项未回退 defaultValue')
      } else {
        recordCase(
          'C3',
          '主动批量 getList',
          'passed',
          `HTTP 200，${probe.durationMs}ms，请求 ${probe.requestCount} 条，返回有值 ${valued.length} 条`
        )
      }
      if (probe.durationMs >= 10000) {
        const c4 = cases.find((c) => c.id === 'C4')
        if (c4) {
          c4.status = 'failed'
          c4.detail = `主动 getList ${probe.durationMs}ms`
        }
      }
    }

    await page.screenshot({ path: path.join(screenshotDir, 'c3_after_getlist.png'), fullPage: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (!cases.some((c) => c.id === 'C1')) {
      recordCase('C1', '登录可用', 'failed', redactText(message))
    }
    if (!cases.some((c) => c.id === 'C2')) {
      recordCase('C2', '登录过程 getList', 'failed', redactText(message))
    }
    if (!cases.some((c) => c.id === 'C3')) {
      recordCase('C3', '主动批量 getList', 'failed', redactText(message))
    }
    if (!cases.some((c) => c.id === 'C4')) {
      recordCase('C4', 'getList 无分钟级耗时', 'failed', redactText(message))
    }
    if (page) {
      await page.screenshot({ path: path.join(screenshotDir, 'scenario_failed.png'), fullPage: true }).catch(() => {})
    }
  } finally {
    fs.writeFileSync(path.join(networkDir, 'responses.json'), `${JSON.stringify(responses, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'getlist-calls.json'), `${JSON.stringify(getListCalls, null, 2)}\n`)
    fs.writeFileSync(path.join(networkDir, 'console.json'), `${JSON.stringify(consoleMessages, null, 2)}\n`)
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    writeJUnit((Date.now() - started) / 1000)
  }

  const failed = cases.filter((c) => c.status === 'failed')
  if (failed.length) {
    throw new Error(failed.map((c) => `${c.id}:${c.detail}`).join(' | '))
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error))
  process.exitCode = 1
})
