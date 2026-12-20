const fs = require('fs')
const path = require('path')
const { chromium } = (process.env.PLAYWRIGHT_PATH ? require(process.env.PLAYWRIGHT_PATH) : require('../_portable_e2e_env.cjs').loadPlaywright())

const BASE = 'http://127.0.0.1:9147'
const CHILD = 'http://127.0.0.1:8129'
const OUT = path.join(__dirname, 'runtime')
const result = {
  status: 'running',
  triggerMode: 'real-login-and-patient-double-click',
  syntheticReadonlyResponses: true,
  businessWrites: 0,
  localAssets: 0,
  calls: { visits: [], prescriptions: [] },
  consoleErrors: [],
  assertions: {}
}

function envelope (data) {
  return JSON.stringify({ returnCode: 1, returnMessage: '', returnData: data })
}

function order (fees, extra = {}) {
  return { dtoMzYiZhuFyList: fees, ...extra }
}

function fee (jieSuanJe, extra = {}) {
  return { jieSuanJe, ...extra }
}

async function findWorkSurface (page) {
  for (const frame of page.frames()) {
    if (frame.url().startsWith('chrome-error://')) continue
    const found = await Promise.race([
      frame.locator('.mzBingRenlb').count().then(count => count > 0).catch(() => false),
      new Promise(resolve => setTimeout(() => resolve(false), 3000))
    ])
    if (found) return frame
  }
  return page
}

async function selectDepartmentIfNeeded (page) {
  for (let i = 0; i < 4; i++) {
    const dialog = page.locator('.df-dialog:visible, .el-dialog:visible').filter({ hasText: '选择科室' }).last()
    if (!await dialog.count()) return
    const row = dialog.locator('.df-table__row:visible, .el-table__row:visible, tr:visible').first()
    if (await row.count()) await row.click()
    const ok = dialog.getByRole('button', { name: /确\s*定/ }).last()
    if (await ok.count()) await ok.click()
    await page.waitForTimeout(1500)
  }
}

async function main () {
  fs.mkdirSync(OUT, { recursive: true })
  const tokens = JSON.parse(fs.readFileSync(path.join(OUT, 'token-dump.json'), 'utf8'))
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1680, height: 950 } })
  await context.addInitScript(payload => {
    Object.entries(payload).forEach(([key, value]) => {
      if (key.startsWith('s:')) sessionStorage.setItem(key.slice(2), value)
    })
  }, tokens)

  await context.route('**/apps/04/**', async route => {
    const url = new URL(route.request().url())
    if (/^\/apps\/04\/[^/]+$/.test(url.pathname) && !url.pathname.includes('.')) return route.continue()
    const local = CHILD + url.pathname.replace(/^\/apps\/04\/?/, '/') + url.search
    try {
      const response = await route.fetch({ url: local })
      result.localAssets += 1
      await route.fulfill({ response })
    } catch (error) {
      await route.continue()
    }
  })

  await context.route('**/api/gy-jichufw/system/getDate**', async route => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: envelope('2026-11-23 12:00:00') })
  })

  await context.route('**/api/lc-menzhenjz/bingRenXx/getJiuZhenXxByConditions**', async route => {
    let body = {}
    try { body = JSON.parse(route.request().postData() || '{}') } catch (e) {}
    if (body.fetchZhenDuan !== -1 || !Array.isArray(body.bingRenIds)) return route.continue()
    result.calls.visits.push(body)
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope({ list: [{ jiuZhenId: 'jz-a' }, { jiuZhenId: 'jz-b' }], totalRows: 2, pageIndex: 1, pageSize: 999 })
    })
  })

  await context.route('**/api/lc-menzhenjz/menZhenBl/pageChuFangByConditions**', async route => {
    let body = {}
    try { body = JSON.parse(route.request().postData() || '{}') } catch (e) {}
    if (!['jz-a', 'jz-b'].includes(body.jiuZhenId)) return route.continue()
    result.calls.prescriptions.push(body)
    const data = body.jiuZhenId === 'jz-a'
      ? [{ chuFangLx: 1, dtoMzYiZhuList: [
        order([fee(20, {shouFeiBz: 1})]),
        order([fee(6)], { ziBeiBz: 1 }),
        order([fee(100)], { dtoState: 2 }),
        order([fee(100)], { yiZhuDqZt: 0 })
      ] }]
      : [{ chuFangLx: 2, dtoMzYiZhuList: [
        order([fee(30, {shouFeiBz: 0})]),
        order([fee(8)], { waiPeiBz: 1 })
      ] }]
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: envelope({ list: data, totalRows: data.length, pageIndex: 0, pageSize: 999 })
    })
  })

  const page = await context.newPage()
  page.on('pageerror', error => {
    const text = String(error.message || error)
    if (/jinRiYaoFei|getJinRi|pageChuFangByConditions/.test(text)) result.consoleErrors.push(text.slice(0, 300))
  })
  page.on('console', message => {
    const text = message.text() || ''
    if (message.type() === 'error' && /jinRiYaoFei|getJinRi|pageChuFangByConditions/.test(text)) result.consoleErrors.push(text.slice(0, 300))
  })

  try {
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    for (let i = 0; i < 20; i++) {
      const children = await page.evaluate(() => document.getElementById('app')?.children.length || 0)
      if (children > 0) break
      await page.waitForTimeout(1000)
    }
    await page.evaluate(() => {
      history.pushState({}, '', '/apps/04/mzBingRenLb')
      dispatchEvent(new PopStateEvent('popstate'))
    })
    await page.waitForTimeout(5000)
    await selectDepartmentIfNeeded(page)

    const surface = await findWorkSurface(page)
    let rows = surface.locator('.mzBingRenlb .dx-data-row:visible')
    for (let i = 0; i < 20 && !await rows.count(); i++) {
      await page.waitForTimeout(1500)
      await selectDepartmentIfNeeded(page)
      rows = surface.locator('.mzBingRenlb .dx-data-row:visible')
    }
    result.assertions.patientRows = await rows.count()
    if (!result.assertions.patientRows) throw new Error('门诊病人列表没有可打开的行')
    await rows.first().dblclick()

    const fieldWrapper = page.locator('.df-patient-info-item-wrapper[title="今日药费: 50"]:visible').first()
    let fieldFound = false
    for (let i = 0; i < 40; i++) {
      if (await fieldWrapper.isVisible()) {
        fieldFound = true
        break
      }
      await page.waitForTimeout(1000)
    }
    result.assertions.todayAmount50 = fieldFound
    result.assertions.todayKey = await fieldWrapper.locator('.df-patient-info-item-key').innerText().catch(() => '')
    result.assertions.todayValue = await fieldWrapper.locator('.df-patient-info-item-value').innerText().catch(() => '')
    result.assertions.existingFields = {}
    for (const name of ['药品', '检查', '合计']) {
      result.assertions.existingFields[name] = await page.locator(`.df-patient-info-item-wrapper[title^="${name}:"]:visible`).count()
    }
    result.assertions.twoVisits = result.calls.visits.length === 1
    result.assertions.twoPrescriptionQueries = result.calls.prescriptions.map(item => item.jiuZhenId).sort().join(',') === 'jz-a,jz-b'
    result.assertions.noDoctorDeptSettlementFilter = result.calls.visits.every(item => !item.jiuZhenKsId && !item.jiuZhenYsId && item.shouFeiBz === undefined)
    result.assertions.localAssetsUsed = result.localAssets > 0

    await fieldWrapper.scrollIntoViewIfNeeded()
    await fieldWrapper.screenshot({ path: path.join(OUT, 'jinri-yaofei-50.png') })

    const passed = result.assertions.todayAmount50 &&
      result.assertions.todayKey.replace(/\s/g, '') === '今日药费:' &&
      result.assertions.todayValue.trim() === '50' &&
      Object.values(result.assertions.existingFields).every(count => count > 0) &&
      result.assertions.twoVisits &&
      result.assertions.twoPrescriptionQueries &&
      result.assertions.noDoctorDeptSettlementFilter &&
      result.assertions.localAssetsUsed &&
      result.consoleErrors.length === 0
    result.status = passed ? 'passed' : 'failed'
  } catch (error) {
    result.status = 'failed'
    result.error = error.message
    try {
      result.debugTitles = await page.locator('.df-patient-info-item-wrapper[title]').evaluateAll(elements => elements.map(element => element.getAttribute('title')).filter(Boolean))
      await page.screenshot({ path: path.join(OUT, 'jinri-yaofei-failed.png'), fullPage: true })
    } catch (e) {}
  } finally {
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2))
    await context.close()
    await browser.close()
  }
}

main().then(() => {
  console.log(JSON.stringify({ status: result.status, assertions: result.assertions, localAssets: result.localAssets, calls: result.calls, consoleErrors: result.consoleErrors, error: result.error }, null, 2))
  if (result.status !== 'passed') process.exitCode = 1
}).catch(error => {
  console.error(error)
  process.exitCode = 1
})
