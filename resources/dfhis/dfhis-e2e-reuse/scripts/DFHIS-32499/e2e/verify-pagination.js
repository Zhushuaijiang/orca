/* DFHIS-32499 本地 UI 几何验证：职工管理页底部分页在 125% 缩放视口（1536x864 CSS）下是否完整可见
 * 链路：门户登录 → 顶部"菜单"弹层 → 主数据管理/用户权限 → 职工管理 → 测量分页/搜索栏/容器几何
 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const E2E = __dirname
const SHOTS = path.resolve(E2E, 'shots')
const DEBUG = path.join(E2E, 'debug')
fs.mkdirSync(SHOTS, { recursive: true })
fs.mkdirSync(DEBUG, { recursive: true })

const BASE = 'http://localhost:9000'
const USERNAME = 'DBA'
const LABEL = process.env.RUN_LABEL || 'run'
const VIEWPORT = { width: Number(process.env.VIEW_W || 1536), height: Number(process.env.VIEW_H || 864) } // 默认 1920x1080 @125% 缩放后的 CSS 视口
const password = fs.readFileSync(path.join(E2E, '.credentials'), 'utf8').trim()
if (!password) { console.error('FATAL: empty credentials'); process.exit(2) }

const consoleMsgs = []
const pageErrors = []
const result = { label: LABEL, viewport: VIEWPORT, steps: {}, geometry: {}, assertions: {}, consoleErrors: [], pageErrors: [] }

async function shot (page, name, clip) {
  const p = path.join(SHOTS, `${LABEL}-${name}`)
  await page.screenshot({ path: p, ...(clip ? { clip } : {}) }).catch(() => {})
  return p
}

async function removeOverlays (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal, .el-loading-mask').forEach(el => el.remove())
  }).catch(() => {})
}

function measure (page) {
  return page.evaluate(() => {
    const out = { viewport: { w: window.innerWidth, h: window.innerHeight }, found: {} }
    const pag = document.querySelector('.b-box .df-pagination') || document.querySelector('.df-pagination')
    const search = document.querySelector('.df-search')
    const bbox = document.querySelector('.b-box')
    const slotButtons = document.querySelector('.df-search-bar-slot-buttons')
    const grid = document.querySelector('.b-box .dx-datagrid')

    const rect = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1), left: +r.left.toFixed(1), right: +r.right.toFixed(1), width: +r.width.toFixed(1), height: +r.height.toFixed(1) }
    }

    out.found.pagination = !!pag
    out.found.search = !!search
    out.found.bBox = !!bbox
    out.found.grid = !!grid
    out.pagination = rect(pag)
    out.search = rect(search)
    out.bBox = rect(bbox)
    out.slotButtons = rect(slotButtons)
    out.grid = rect(grid)
    out.paginationText = pag ? (pag.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120) : null
    out.paginationPageCount = pag ? pag.querySelectorAll('.df-pager__item, .number, li').length : 0

    if (pag) {
      const p = out.pagination
      const vh = window.innerHeight
      const visibleTop = Math.max(p.top, 0)
      const visibleBottom = Math.min(p.bottom, vh)
      const visible = Math.max(0, visibleBottom - visibleTop)
      out.paginationVisible = { visiblePx: +visible.toFixed(1), fraction: +(visible / p.height).toFixed(3), bottomOverflowPx: +(p.bottom - vh).toFixed(1) }
    }

    if (search && slotButtons) {
      out.searchBar = {
        height: out.search.height,
        buttonsOffsetTopWithinSearch: +(out.slotButtons.top - out.search.top).toFixed(1),
        wrapsToSecondRow: (out.slotButtons.top - out.search.top) > 45
      }
    }

    if (bbox) {
      let el = bbox.parentElement
      while (el && el !== document.body) {
        if (String(el.className || '').includes('df-col')) break
        el = el.parentElement
      }
      out.column = rect(el)
      if (out.column) out.bBoxBottomOverflowPx = +(out.bBox.bottom - out.column.bottom).toFixed(1)
    }

    const chain = []
    if (pag) {
      let el = pag.parentElement
      while (el && el !== document.body) {
        const cs = getComputedStyle(el)
        if (['hidden', 'auto', 'scroll'].includes(cs.overflowY)) {
          chain.push({ cls: String(el.className || '').slice(0, 60), overflowY: cs.overflowY, rect: rect(el), scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight })
        }
        el = el.parentElement
      }
    }
    out.clippingAncestors = chain
    return out
  })
}

async function resetShellScroll (page) {
  return page.evaluate(() => {
    const info = []
    document.querySelectorAll('.microapp-viewport, .main-view-item, .df-web-zhushuju').forEach(el => {
      el.scrollTop = 0
      info.push({ cls: String(el.className || '').slice(0, 40), scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight })
    })
    return info
  })
}

async function login (page) {
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(3000)
  const userInput = page.locator('input[placeholder="请输入账户/账号"]:visible').first()
  await userInput.waitFor({ state: 'visible', timeout: 30000 })
  await userInput.fill(USERNAME)
  await userInput.press('Enter')
  await page.waitForTimeout(1500)
  await page.locator('input[placeholder="请输入您的密码"]:visible').first().fill(password)
  await page.locator('input[placeholder="请选择系统"]:visible').first().click()
  await page.waitForTimeout(4000)
  await page.locator('li.app-item', { hasText: '190101' }).first().click()
  await page.waitForTimeout(500)
  await page.locator('button:has-text("登 录"), .df-button:has-text("登 录")').first().click()
  await page.waitForURL('**/apps/19/**', { timeout: 60000 }).catch(() => {})
  await page.waitForTimeout(6000)
}

async function openZhiGongGl (page) {
  await page.locator('.portal-menu-button').first().click()
  await page.waitForTimeout(2000)
  const item = page.locator('.menu-popover .menu-item-label', { hasText: /职工管理/ }).first()
  await item.waitFor({ state: 'visible', timeout: 30000 })
  await item.click()
  await page.waitForTimeout(5000)
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const ctx = await browser.newContext({ viewport: VIEWPORT, locale: 'zh-CN' })
  const page = await ctx.newPage()
  page.on('console', m => { if (m.type() === 'error') consoleMsgs.push(m.text().slice(0, 200)) })
  page.on('pageerror', e => pageErrors.push(String(e).slice(0, 400)))

  try {
    await login(page)
    result.steps.loginDone = true
    await shot(page, '01-shell-home.png')

    await openZhiGongGl(page)
    result.steps.pageUrl = page.url()
    await removeOverlays(page)

    await page.waitForSelector('.df-search', { timeout: 60000 })
    await page.waitForSelector('.b-box .dx-datagrid', { timeout: 90000 })
    await page.waitForSelector('.b-box .df-pagination', { timeout: 60000 })
    await page.waitForTimeout(6000)
    await removeOverlays(page)
    result.steps.pageReady = true

    // 固定为业务用户首次打开页面的滚动状态：壳层滚动容器 scrollTop=0
    result.steps.shellScrollReset = await resetShellScroll(page)
    await page.waitForTimeout(800)
    await resetShellScroll(page)

    const geo = await measure(page)
    result.geometry = geo
    result.assertions.paginationRendered = !!(geo.found && geo.found.pagination)
    result.assertions.gridRendered = !!(geo.found && geo.found.grid)
    result.assertions.paginationFullyVisible = !!(geo.paginationVisible && geo.paginationVisible.fraction >= 0.99 && geo.paginationVisible.bottomOverflowPx <= 1)
    result.assertions.bBoxAlignedToColumn = typeof geo.bBoxBottomOverflowPx === 'number' && Math.abs(geo.bBoxBottomOverflowPx) <= 2
    result.assertions.searchBarWraps = !!(geo.searchBar && geo.searchBar.wrapsToSecondRow)

    await shot(page, '02-page-full.png')
    await shot(page, '03-bottom-crop.png', { x: 0, y: Math.max(0, VIEWPORT.height - 260), width: VIEWPORT.width, height: 260 })
    await shot(page, '04-table-area.png', { x: 0, y: 60, width: VIEWPORT.width, height: Math.max(120, (geo.grid ? geo.grid.height + 130 : 500)) > VIEWPORT.height - 60 ? VIEWPORT.height - 60 : Math.max(120, (geo.grid ? geo.grid.height + 130 : 500)) })
    result.steps.postShotScroll = await page.evaluate(() => Array.from(document.querySelectorAll('.microapp-viewport, .main-view-item')).map(el => ({ cls: el.className.slice(0, 30), scrollTop: el.scrollTop })))
    const geo2 = await measure(page)
    result.geometryAfterShots = { pagination: geo2.pagination, paginationVisible: geo2.paginationVisible, bBox: geo2.bBox, column: geo2.column, bBoxBottomOverflowPx: geo2.bBoxBottomOverflowPx }
    result.steps.done = true
  } catch (e) {
    result.steps.error = String(e).slice(0, 800)
    await shot(page, '99-error.png').catch(() => {})
  } finally {
    result.consoleErrors = consoleMsgs.slice(0, 20)
    result.pageErrors = pageErrors.slice(0, 10)
    fs.writeFileSync(path.join(E2E, `result-${LABEL}.json`), JSON.stringify(result, null, 2))
    await browser.close().catch(() => {})
  }
  console.log(JSON.stringify({
    label: LABEL,
    assertions: result.assertions,
    searchBar: result.geometry.searchBar,
    bBoxBottomOverflowPx: result.geometry.bBoxBottomOverflowPx,
    pagination: result.geometry.pagination,
    paginationVisible: result.geometry.paginationVisible,
    error: result.steps.error || null
  }, null, 2))
})()
