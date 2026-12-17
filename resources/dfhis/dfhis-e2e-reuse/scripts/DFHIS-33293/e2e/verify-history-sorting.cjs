const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core')

const BASE = process.env.E2E_BASE_URL || 'http://192.168.1.152:8015'
const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'code/df-web-zhuyuanhsz/dist')
const OUT = path.join(ROOT, 'evidence/ui')
const WARD = process.env.E2E_WARD || '胸外科病区'
const STAY_ID = process.env.E2E_STAY_ID || '159074'
const RECORD_ID = process.env.E2E_RECORD_ID || '1005'
const screenshotDir = path.join(OUT, 'screenshots')
let phase = 'bootstrap'
fs.mkdirSync(screenshotDir, { recursive: true })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const result = {
  status: 'FAIL',
  executionSurface: '152 真实门户与 API + 本地最终 dist 静态资源',
  triggerMode: null,
  localAssets: [],
  checks: {},
  pageErrors: [],
  screenshots: []
}

function password () {
  if (process.env.E2E_PASSWORD || process.env.DFHIS_PASSWORD) return process.env.E2E_PASSWORD || process.env.DFHIS_PASSWORD
  const content = fs.readFileSync(path.join(os.homedir(), '.dfhis-e2e-env'), 'utf8')
  const match = content.match(/^\s*(?:export\s+)?(?:E2E_PASSWORD|DFHIS_PASSWORD)\s*=\s*(.+?)\s*$/m)
  if (!match) throw new Error('E2E password is unavailable')
  return match[1].trim().replace(/^(['"])(.*)\1$/, '$2')
}

function contentType (file) {
  const extension = path.extname(file)
  return ({ '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.ico': 'image/x-icon' })[extension] || 'application/octet-stream'
}

async function installFinalBundle (context) {
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    const pathname = url.pathname
    const portalAsset = url.origin === new URL(BASE).origin && /^\/apps\/12(?:\/|$)/.test(pathname)
    const childPortAsset = url.port === '8016'
    if (!portalAsset && !childPortAsset) return route.continue()
    let relative
    if (portalAsset) {
      const isEntry = ['/apps/12', '/apps/12/', '/apps/12/index.html'].includes(pathname)
      const isAsset = /^\/apps\/12\/(?:js|css|img|images|fonts)\//.test(pathname) || /^\/apps\/12\/(?:config\.json|favicon\.ico)$/.test(pathname)
      if (!isEntry && !isAsset) return route.continue()
      relative = isEntry ? 'index.html' : decodeURIComponent(pathname.slice('/apps/12/'.length))
    } else {
      const isEntry = pathname === '/' || pathname === '/index.html'
      const isAsset = /^\/(?:js|css|img|images|fonts)\//.test(pathname) || /^\/(?:config\.json|favicon\.ico)$/.test(pathname)
      if (!isEntry && !isAsset) return route.continue()
      relative = isEntry ? 'index.html' : decodeURIComponent(pathname.slice(1))
    }
    const file = path.resolve(DIST, relative)
    if (!file.startsWith(DIST + path.sep) || !fs.existsSync(file)) {
      result.checks.missingAsset = relative
      return route.abort()
    }
    result.localAssets.push(relative)
    await route.fulfill({ status: 200, contentType: contentType(file), body: fs.readFileSync(file) })
  })
}

async function selectWard (page) {
  for (let i = 0; i < 20; i++) {
    const dialog = page.locator('.df-dialog__wrapper:visible,.el-dialog__wrapper:visible').filter({ hasText: /选择病区|选择科室/ }).first()
    if (await dialog.isVisible().catch(() => false)) {
      await dialog.getByText(WARD, { exact: false }).first().click({ force: true })
      await sleep(500)
      await dialog.getByRole('button', { name: /确定|确认/ }).last().click({ force: true })
      await sleep(1800)
      return true
    }
    await sleep(500)
  }
  return false
}

async function clearOverlays (page) {
  await page.evaluate(() => document.querySelectorAll('.df-utils-message-wrapper,.el-message,.v-modal').forEach(element => element.remove())).catch(() => {})
}

async function restorePatientContext (page) {
  return page.evaluate(() => {
    const root = document.querySelector('#app') && document.querySelector('#app').__vue__
    if (!root || !root.$store) return false
    let pageVm = null
    const walk = (vm, depth) => {
      if (pageVm || depth > 8) return
      if (vm.patientControlInfo && vm.patientControlInfo.bingRenZyId) {
        pageVm = vm
        return
      }
      vm.$children.forEach(child => walk(child, depth + 1))
    }
    walk(root, 0)
    if (!pageVm) return false
    const patient = pageVm.patientControlInfo
    pageVm.$store.commit('config/SET_PATIENT', { menZhenZyBz: '2', patient, bingRenXx: { bingRenXx: patient, mzJiuZhenXx: {}, zyBingRenXx: patient }, menZhenBingRenXx: {}, bingRenZyXx: patient })
    pageVm.$store.commit('config/SET_ACTIVE_PATIENT', Object.assign({}, patient, { zyBingRenXx: patient, bingRenXx: patient }))
    return true
  })
}

async function openHistory (page) {
  await clearOverlays(page)
  const historyEntry = page.getByText('历史病历', { exact: true }).last()
  if (await historyEntry.isVisible().catch(() => false)) {
    await historyEntry.click({ force: true })
    result.triggerMode = 'visible-ui-click'
    return
  }
  const invoked = await page.evaluate(() => {
    const root = document.querySelector('#app') && document.querySelector('#app').__vue__
    if (!root) return false
    let found = false
    const walk = (vm, depth) => {
      if (found || depth > 12) return
      if (vm.$refs && vm.$refs.liShiBingLi && typeof vm.openLiShiBingLi === 'function') {
        vm.openLiShiBingLi()
        found = true
        return
      }
      vm.$children.forEach(child => walk(child, depth + 1))
    }
    walk(root, 0)
    return found
  })
  if (!invoked) throw new Error('历史病历入口不可见，且未找到真实父组件方法')
  result.triggerMode = 'real-component-openLiShiBingLi'
}

function historyDialog (page) {
  return page.locator('.df-dialog__wrapper:visible,.el-dialog__wrapper:visible').filter({ hasText: /^历史病历/ }).last()
}

async function readTimes (page) {
  const dialog = historyDialog(page)
  await dialog.waitFor({ state: 'visible', timeout: 30000 })
  await sleep(1000)
  return dialog.evaluate(element => {
    const table = element.querySelector('.df-table,.el-table')
    if (!table) return { error: 'table missing' }
    const headers = Array.from(table.querySelectorAll('.df-table__header th,.el-table__header th'))
    const timeIndex = headers.findIndex(header => (header.innerText || '').trim() === '测量时间')
    const rows = Array.from(table.querySelectorAll('.df-table__body tbody tr,.el-table__body tbody tr'))
    return {
      timeIndex,
      times: rows.map(row => row.cells[timeIndex] ? row.cells[timeIndex].innerText.trim() : ''),
      rowCount: rows.length,
      sortable: Boolean(headers[timeIndex] && headers[timeIndex].querySelector('.caret-wrapper'))
    }
  })
}

function summarize (observed) {
  return {
    timeIndex: observed.timeIndex,
    rowCount: observed.rowCount,
    sortable: observed.sortable,
    firstTimes: observed.times ? observed.times.slice(0, 3) : [],
    lastTimes: observed.times ? observed.times.slice(-3) : [],
    error: observed.error
  }
}

function assertTimes (observed, order) {
  if (observed.error) throw new Error(observed.error)
  if (observed.rowCount < 2 || observed.timeIndex < 0 || observed.times.some(value => !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))) {
    throw new Error('历史病历缺少至少两条完整测量时间记录')
  }
  if (order === 'initial') {
    if (!observed.sortable) throw new Error('测量时间列不可排序')
    return
  }
  const expected = [...observed.times].sort()
  if (order === 'descending') expected.reverse()
  if (JSON.stringify(observed.times) !== JSON.stringify(expected)) throw new Error(`测量时间不是${order}`)
}

async function captureDialog (page, name) {
  const dialog = historyDialog(page)
  await dialog.evaluate(element => {
    const table = element.querySelector('.df-table,.el-table')
    const headers = Array.from(table.querySelectorAll('.df-table__header th,.el-table__header th'))
    const timeIndex = headers.findIndex(header => (header.innerText || '').trim() === '测量时间')
    table.querySelectorAll('.df-table__body tbody tr,.el-table__body tbody tr').forEach(row => {
      Array.from(row.cells).forEach((cell, index) => {
        if (index > 0 && index !== timeIndex) cell.innerText = '已脱敏'
      })
    })
  })
  const target = path.join(screenshotDir, `${name}.png`)
  await dialog.locator('.df-table,.el-table').first().screenshot({ path: target })
  result.screenshots.push(path.relative(ROOT, target))
}

async function clickSort (page, order) {
  const dialog = historyDialog(page)
  const before = await readTimes(page)
  const expected = [...before.times].sort()
  if (order === 'descending') expected.reverse()
  const header = dialog.locator('.df-table__header th,.el-table__header th').filter({ hasText: /^测量时间$/ }).first()
  await header.locator(`.sort-caret.${order}`).click({ force: true })
  let latest
  for (let i = 0; i < 20; i++) {
    await sleep(250)
    latest = await readTimes(page)
    if (JSON.stringify(latest.times) === JSON.stringify(expected)) return
  }
  throw new Error(`点击后未稳定为${order}`)
}

;(async () => {
  let browser
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true })
    const context = await browser.newContext({ viewport: { width: 1600, height: 950 } })
    await installFinalBundle(context)
    await context.addInitScript(() => {
      window.chrome = window.chrome || {}
      window.chrome.isDfHisLauncherStart = false
      const push = history.pushState.bind(history)
      const replace = history.replaceState.bind(history)
      const block = url => {
        try {
          const target = new URL(url, location.href).pathname
          return /hu-li-ji-lu-dan/.test(location.pathname) && /bingRenLieBiao|yiZhuChuLi/.test(target)
        } catch (error) { return false }
      }
      history.pushState = function (state, title, url) { if (block(url)) return; return push(state, title, url) }
      history.replaceState = function (state, title, url) { if (block(url)) return; return replace(state, title, url) }
    })
    const page = await context.newPage()
    result.checks.childRequests = []
    page.on('request', request => {
      const url = new URL(request.url())
      if ((url.port === '8016' || url.pathname.startsWith('/apps/12')) && result.checks.childRequests.length < 100) {
        result.checks.childRequests.push(`${url.origin}${url.pathname} (${request.resourceType()})`)
      }
    })
    page.on('pageerror', error => result.pageErrors.push({
      phase,
      message: String(error.message || error).slice(0, 300),
      stack: String(error.stack || '').slice(0, 1500)
    }))
    page.on('response', async response => {
      if (!response.url().includes('getHuLiJlByConditions') || response.request().method() !== 'POST') return
      const body = await response.json().catch(() => null)
      const data = body && (body.returnData || body.data || body)
      if (data && Array.isArray(data.list)) {
        const page = {
          totalRows: Number(data.totalRows),
          pageCount: Number(data.pageCount),
          pageIndex: Number(data.pageIndex),
          pageSize: Number(data.pageSize),
          returnedRows: data.list.length
        }
        result.checks.historyPage = page
        result.checks.historyPages = result.checks.historyPages || []
        result.checks.historyPages.push(page)
      }
    })

    phase = 'login'
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })
    const account = page.getByPlaceholder(/请输入(账户|账号)/).first()
    await account.waitFor({ state: 'visible', timeout: 60000 })
    await account.fill(process.env.E2E_ACCOUNT || 'DBA')
    await account.press('Tab')
    await sleep(2200)
    await page.getByPlaceholder(/请输入.*密码/).first().fill(password())
    await page.getByPlaceholder(/请选择系统/).first().click({ force: true })
    let picked = false
    for (let i = 0; i < 30 && !picked; i++) {
      await sleep(600)
      picked = await page.locator('.app-item:visible').filter({ hasText: '病区护士站' }).first().click().then(() => true).catch(() => false)
      if (!picked) picked = await page.locator('.el-select-dropdown:visible li').filter({ hasText: '病区护士站' }).first().click().then(() => true).catch(() => false)
      if (!picked && i % 8 === 7) await page.getByPlaceholder(/请选择系统/).first().click({ force: true }).catch(() => {})
    }
    if (!picked) throw new Error('病区护士站不可选')
    await page.getByRole('button', { name: /登\s*录/ }).first().click()
    await sleep(5000)
    await selectWard(page)
    await page.locator('.portal-menu-button').first().waitFor({ state: 'visible', timeout: 90000 })

    const deep = `${BASE}/apps/12/hu-li-ji-lu-dan-table?menZhenZyBz=2&bingRenZyId=${STAY_ID}&huLiDjId=${RECORD_ID}`
    phase = 'page-init'
    await page.goto(deep, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await sleep(9000)
    await selectWard(page)
    await clearOverlays(page)
    result.checks.patientContextRestored = await restorePatientContext(page)
    await sleep(1800)
    phase = 'open-history'
    await openHistory(page)
    phase = 'history-query'

    const initial = await readTimes(page)
    result.checks.initial = summarize(initial)
    assertTimes(initial, 'initial')
    assertTimes(initial, 'descending')
    phase = 'sorting'
    await captureDialog(page, 'DFHIS-33293-history-descending')

    await clickSort(page, 'ascending')
    const asc = await readTimes(page)
    result.checks.ascending = summarize(asc)
    assertTimes(asc, 'ascending')
    await captureDialog(page, 'DFHIS-33293-history-ascending')

    await clickSort(page, 'descending')
    const desc = await readTimes(page)
    result.checks.descending = summarize(desc)
    assertTimes(desc, 'descending')
    result.checks.localAssetCount = result.localAssets.length
    result.checks.finalBundleLoaded = result.localAssets.some(file => /^js\/app\./.test(file))
    if (!result.checks.finalBundleLoaded) throw new Error('未加载本地最终 app bundle')
    const historyPages = result.checks.historyPages || []
    const firstHistoryPage = historyPages[0]
    result.checks.allHistoryPagesLoaded = Boolean(firstHistoryPage) &&
      firstHistoryPage.totalRows === initial.rowCount &&
      new Set(historyPages.map(page => page.pageIndex)).size === firstHistoryPage.pageCount
    if (!result.checks.allHistoryPagesLoaded) throw new Error('历史病历未按 totalRows 加载全部页面')
    const targetPhases = ['open-history', 'history-query', 'sorting']
    result.checks.targetPhaseErrorCount = result.pageErrors.filter(item => targetPhases.includes(item.phase)).length
    if (result.checks.targetPhaseErrorCount) throw new Error('历史病历打开或排序阶段存在运行时错误')
    result.status = 'PASS'
    await context.close()
  } catch (error) {
    result.error = error.message
  } finally {
    if (browser) await browser.close()
    result.localAssets = [...new Set(result.localAssets)]
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2))
    console.log(JSON.stringify({ status: result.status, triggerMode: result.triggerMode, checks: result.checks, error: result.error }))
  }
  process.exit(result.status === 'PASS' ? 0 : 1)
})()
