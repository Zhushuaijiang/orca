/* DFHIS-32318 本地 UI 验证：收费项目编辑弹窗 国家医疗服务项目代码 回显 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const E2E = __dirname
const SHOTS = path.resolve(E2E, '../evidence/screenshots')
const DEBUG = path.join(E2E, 'debug')
fs.mkdirSync(SHOTS, { recursive: true })
fs.mkdirSync(DEBUG, { recursive: true })

const BASE = 'http://localhost:9000'
const USERNAME = 'DBA'
const TARGET_NAME = process.env.TARGET_NAME || '螺旋CT单次多排扫描加增强扫描'
const password = fs.readFileSync(path.join(E2E, '.credentials'), 'utf8').trim()
if (!password) { console.error('FATAL: empty credentials'); process.exit(2) }

const consoleMsgs = []
const pageErrors = []
const result = { steps: {}, assertions: {}, consoleErrors: [], pageErrors: [] }

async function shot (page, name) {
  const p = path.join(DEBUG, name)
  await page.screenshot({ path: p, fullPage: false }).catch(() => {})
  return p
}

async function removeOverlays (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())
  }).catch(() => {})
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 2500, height: 1000 }, locale: 'zh-CN' })
  const page = await ctx.newPage()
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) consoleMsgs.push(`[${m.type()}] ${m.text().slice(0, 300)}`) })
  page.on('pageerror', e => pageErrors.push(String(e).slice(0, 500)))

  // 1. 打开门户深链（未登录会 redirect 到 /login）
  await page.goto(`${BASE}/apps/19/feiYongGl/shouFeiXm`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {})
  result.steps.landedUrl = page.url()
  await shot(page, '01-landed.png')

  // 2. 登录
  const userInput = page.locator('input[placeholder="请输入账户/账号"]:visible').first()
  await userInput.waitFor({ state: 'visible', timeout: 30000 })
  await userInput.click()
  await userInput.fill(USERNAME)
  await userInput.press('Enter') // 触发 yonghuChange 拉取用户信息并跳到密码框
  await page.waitForTimeout(1500)

  const pwdInput = page.locator('input[placeholder="请输入您的密码"]:visible').first()
  await pwdInput.fill(password)
  await page.waitForTimeout(300)

  // 选择系统
  const sysInput = page.locator('input[placeholder="请选择系统"]:visible').first()
  await sysInput.click()
  await page.waitForTimeout(4000)
  await shot(page, '02-system-drawer.png')
  const drawerDump = await page.evaluate(() => {
    const drawers = Array.from(document.querySelectorAll('.el-drawer, .applicationPop'))
    return {
      drawerCount: drawers.length,
      drawerTexts: drawers.map(d => d.textContent.slice(0, 300)),
      appItems: Array.from(document.querySelectorAll('li.app-item')).map(li => li.textContent.trim()),
      loadingMasks: document.querySelectorAll('.el-loading-mask').length
    }
  })
  console.log('DRAWER DUMP:', JSON.stringify(drawerDump))
  const appItem = page.locator('li.app-item', { hasText: '190101' }).first()
  await appItem.waitFor({ state: 'visible', timeout: 30000 })
  await appItem.click()
  await page.waitForTimeout(500)

  await page.locator('button:has-text("登 录"), .df-button:has-text("登 录")').first().click()
  result.steps.loginClicked = true

  // 3. 等门户跳回子应用路由并挂载
  await page.waitForURL('**/apps/19/**', { timeout: 60000 })
  result.steps.afterLoginUrl = page.url()
  // qiankun 挂载：容器内出现子应用节点
  await page.waitForFunction(() => {
    const c = document.querySelector('#apps-19')
    return c && c.querySelector('div')
  }, { timeout: 90000 })
  await shot(page, '03-after-mount.png')

  // 3.5 挂载后再次深链到收费项目页（登录会把路由重置到 /apps/19/home）
  await page.goto(`${BASE}/apps/19/feiYongGl/shouFeiXm`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(5000)
  result.steps.afterDeepLinkUrl = page.url()
  await shot(page, '03b-deeplink.png')

  // 4. 收费项目 tab（index.vue 默认停在核算项目 tab）
  const feeTab = page.locator('.el-tabs__item, .df-tabs__item').filter({ hasText: /^\s*收费项目\s*$/ }).first()
  try {
    await feeTab.waitFor({ state: 'visible', timeout: 30000 })
    await feeTab.click()
  } catch (e) {
    await shot(page, '03c-no-tab.png')
    throw new Error('未找到收费项目 tab')
  }
  const searchInput = page.locator('input[placeholder="请输入项目名称/拼音码/标准编码/国家码查询"]:visible').first()
  await searchInput.waitFor({ state: 'visible', timeout: 30000 })
  result.steps.subAppPageReady = true
  await removeOverlays(page)

  // 5. 搜索目标项目
  await searchInput.click()
  await searchInput.fill(TARGET_NAME)
  await searchInput.press('Enter')
  await page.waitForTimeout(4000)
  await removeOverlays(page)
  await shot(page, '04-search-result.png')

  // 6. 读列表行：DevExtreme 网格，按“同一 content 表内索引”对齐表头与单元格（固定列会拆表）
  const rowData = await page.evaluate((targetName) => {
    const grids = Array.from(document.querySelectorAll('.dx-datagrid'))
    for (const g of grids) {
      const rowsViews = Array.from(g.querySelectorAll('.dx-datagrid-rowsview .dx-datagrid-content'))
      for (const content of rowsViews) {
        const rows = Array.from(content.querySelectorAll('.dx-data-row'))
        const row = rows.find(r => r.innerText.includes(targetName))
        if (!row) continue
        // 找该 content 对应的 header content（同一 scrollable/fixed 区域内）
        const area = content.closest('.dx-datagrid-rowsview') ? g : g
        const headerContents = Array.from(g.querySelectorAll('.dx-datagrid-headers .dx-datagrid-content'))
        const cells = Array.from(row.querySelectorAll('td')).map(td => td.innerText.trim())
        // 列数相同的 header content 才是同一张表（固定列拆表后列数不同）
        for (const hc of headerContents) {
          const headers = Array.from(hc.querySelectorAll('.dx-header-row td')).map(td => td.innerText.trim())
          if (headers.length !== cells.length) continue
          const codeIdx = headers.findIndex(h => h.includes('国家医疗服务项目代码'))
          const nameIdx = headers.findIndex(h => h === '项目名称')
          return {
            codeIdx, nameIdx,
            listCode: codeIdx !== -1 ? (cells[codeIdx] || '') : null,
            listName: nameIdx !== -1 ? cells[nameIdx] : null,
            headerCount: headers.length, cellCount: cells.length,
            headers, cells
          }
        }
        return { partial: true, cells }
      }
    }
    return null
  }, TARGET_NAME)
  result.steps.rowData = rowData
  if (!rowData) throw new Error('列表中未找到目标行: ' + TARGET_NAME)
  const listCode = rowData.listCode
  result.steps.listCode = listCode

  // 横向滚动到国家码列（dx-scrollable 为 transform 滚动，scrollLeft 无效，用 wheel 事件）
  if (rowData.codeIdx !== -1) {
    const gridBox = await page.locator('.dx-datagrid-rowsview').first().boundingBox()
    if (gridBox) {
      await page.mouse.move(gridBox.x + gridBox.width / 2, gridBox.y + 100)
      for (let i = 0; i < 14; i++) {
        const vis = await page.evaluate(() => {
          const tds = Array.from(document.querySelectorAll('.dx-datagrid-headers .dx-header-row td'))
          const td = tds.find(t => t.innerText.includes('国家医疗服务项目代码'))
          if (!td) return { found: false }
          const r = td.getBoundingClientRect()
          return { found: true, left: r.left, right: r.right, vw: window.innerWidth }
        })
        if (vis.found && vis.left > 250 && vis.right < vis.vw - 20) break
        await page.mouse.wheel(700, 0)
        await page.waitForTimeout(400)
      }
    }
    await page.waitForTimeout(600)
  }
  await shot(page, '04b-list-code-column.png')
  await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32318-shoufeixm-list.png') })

  // 滚回左侧
  await page.evaluate((targetName) => {
    const grids = Array.from(document.querySelectorAll('.dx-datagrid'))
    const g = grids.find(x => x.querySelector('.dx-datagrid-rowsview') && x.querySelector('.dx-datagrid-rowsview').innerText.includes(targetName))
    if (g) g.querySelectorAll('.dx-scrollable-container').forEach(c => { c.scrollLeft = 0 })
  }, TARGET_NAME)
  await page.waitForTimeout(800)

  // 7. 打开编辑弹窗：行内“更多”下拉 -> 编辑（按钮可能 hover 才可见，直接 JS 点击）
  const clicked = await page.evaluate((targetName) => {
    const grids = Array.from(document.querySelectorAll('.dx-datagrid'))
    const g = grids.find(x => x.querySelector('.dx-datagrid-rowsview') && x.querySelector('.dx-datagrid-rowsview').innerText.includes(targetName))
    if (!g) return 'no-grid'
    const rows = Array.from(g.querySelectorAll('.dx-data-row'))
    const row = rows.find(r => r.innerText.includes(targetName))
    if (!row) return 'no-row'
    const btn = row.querySelector('td .df-dropdown-selfdefine, td button.df-dropdown-selfdefine, td button')
    if (!btn) return 'no-btn'
    btn.click()
    return 'clicked'
  }, TARGET_NAME)
  result.steps.moreBtnClick = clicked
  const editItem = page.locator('.df-button-list-popper:visible li', { hasText: '编辑' }).first()
  await editItem.waitFor({ state: 'visible', timeout: 10000 })
  await editItem.click()
  // 等弹窗：国家医疗服务项目名称 label 出现（在不常用区域内，可能未展开）
  await page.waitForSelector('.buChangYongQu', { state: 'attached', timeout: 30000 })
  await page.waitForTimeout(1200)
  await shot(page, '05-dialog-opened.png')

  // 8. 展开不常用区域（如收起）
  const expanded = await page.evaluate(() => {
    const tip = document.querySelector('.buChangYongQu__tip')
    return tip ? tip.textContent.includes('点击收缩') : null
  })
  if (expanded === false) {
    await page.locator('.buChangYongQu__header').first().click()
    await page.waitForTimeout(600)
  }
  result.steps.buChangYongQuExpandedInitially = expanded

  // 9. DOM 断言：读控件实际值
  const dom = await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll('.el-form-item, .df-form-item'))
    function valOf (labelText) {
      const item = items.find(i => {
        const l = i.querySelector('.el-form-item__label, .df-form-item__label')
        return l && l.textContent.trim().startsWith(labelText)
      })
      if (!item) return { found: false }
      const inp = item.querySelector('input')
      return { found: true, value: inp ? inp.value : null, disabled: inp ? inp.disabled : null }
    }
    return {
      code: valOf('国家医疗服务项目代码'),
      name: valOf('国家医疗服务项目名称')
    }
  })
  result.assertions.dialogCodeControl = dom.code
  result.assertions.dialogNameControl = dom.name
  result.assertions.listCode = listCode
  const EXPECTED_CODE = '002103000020000-210300001f' // 152 库 gy_shoufeixm.guojiaxmdm, shoufeixmid=4765778
  result.assertions.expectedCodeFromDb = EXPECTED_CODE
  result.assertions.codeEchoMatchesDb = !!(dom.code.found && dom.code.value === EXPECTED_CODE)
  result.assertions.codeEchoMatchesList = listCode ? dom.code.value === listCode : null
  result.assertions.pass = result.assertions.codeEchoMatchesDb && (listCode ? result.assertions.codeEchoMatchesList : true)

  // 10. 弹窗截图（完整可见）
  const dialogEl = page.locator('.el-drawer, .el-dialog, .df-drawer, .df-dialog').filter({ hasText: '国家医疗服务项目代码' }).first()
  try {
    await dialogEl.screenshot({ path: path.join(SHOTS, 'DFHIS-32318-shoufeixm-edit-guojiaxmdm-echo.png'), timeout: 5000 })
  } catch (e) {
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32318-shoufeixm-edit-guojiaxmdm-echo.png') })
  }

  result.consoleErrors = consoleMsgs
  result.pageErrors = pageErrors
  fs.writeFileSync(path.join(E2E, 'result.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify({
    landedUrl: result.steps.landedUrl,
    afterLoginUrl: result.steps.afterLoginUrl,
    listCode,
    dialogCode: dom.code,
    dialogName: dom.name,
    assertions: result.assertions,
    consoleErrorCount: consoleMsgs.length,
    pageErrorCount: pageErrors.length
  }, null, 2))
  await browser.close()
  process.exit(result.assertions.pass ? 0 : 1)
})().catch(async e => {
  console.error('FAILED:', e.message)
  result.steps.error = e.message
  result.consoleErrors = consoleMsgs
  result.pageErrors = pageErrors
  fs.writeFileSync(path.join(E2E, 'result.json'), JSON.stringify(result, null, 2))
  process.exit(1)
})
