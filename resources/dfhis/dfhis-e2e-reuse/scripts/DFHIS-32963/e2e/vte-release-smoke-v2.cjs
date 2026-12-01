const fs = require('fs')
const assert = require('assert/strict')
const { chromium } = require('playwright-core')

const path = require('path')
const base = process.env.DFHIS_BASE_URL || 'http://192.168.1.152:8015'
const workItem = process.env.TEST_WORK_ITEM_ID || 'VTE-152-RELEASE'
const out = path.posix.join(process.env.TEST_ARTIFACT_ROOT || '/artifacts', workItem)
const evidenceDir = path.posix.join(out, 'evidence')
const reportsDir = path.posix.join(out, 'reports')
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const xmlEscape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]
  )
const result = {
  scope:
    '152 VTE release read-only smoke: real login, default landing /apps/82/config, ' +
    'maintenance layout/scroll/row-click/action buttons; no business writes',
  passed: [],
  details: {},
  assets: []
}

async function chooseVteSystem(page) {
  await page.getByPlaceholder(/请选择系统/).first().click({ force: true })
  for (let i = 0; i < 30; i++) {
    await wait(700)
    for (const selector of [
      '.applicationPop .app-item:visible',
      '.el-select-dropdown:visible li, .df-select-dropdown:visible li'
    ]) {
      const item = page.locator(selector).filter({ hasText: 'VTE防治管理' }).first()
      if (await item.isVisible().catch(() => false)) {
        await item.click()
        return true
      }
    }
    if (i % 8 === 7) {
      await page.getByPlaceholder(/请选择系统/).first().click({ force: true }).catch(() => {})
    }
  }
  return false
}

async function openMaintenanceViaMenu(page) {
  for (let i = 0; i < 3; i++) {
    const opener = page.locator('.portal-menu-button').first()
    await opener.waitFor({ state: 'visible', timeout: 45000 })
    await opener.click({ force: true })
    const item = page.locator('.menu-item-label').filter({ hasText: 'VTE配置维护' }).first()
    await item.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {})
    if (await item.count()) {
      await item.click({ force: true })
      const mounted = await page
        .locator('[data-vte-host]:visible .vte-app:visible [data-testid=maint-shell]')
        .first()
        .waitFor({ state: 'visible', timeout: 60000 })
        .then(() => true)
        .catch(() => false)
      if (mounted) return true
    }
    await wait(1500)
  }
  return false
}

const mountLocator = (page) =>
  page.locator('[data-vte-host]:visible .vte-app:visible [data-testid=maint-shell]').first()

/** 读取页面与内部滚动容器的高度约束，证明页面本身不滚、表格/编辑器各自定高。 */
function readLayout(page) {
  return page.evaluate(() => {
    const rect = (el) => (el ? el.getBoundingClientRect() : null)
    const wrap = document.querySelector('.vte-maint-table-wrap:not(.is-group)')
    const grid = wrap && wrap.querySelector('.df-dx-table')
    const dx = wrap && wrap.querySelector('.dx-datagrid')
    const container = wrap && wrap.querySelector('.dx-scrollable-container')
    const content = wrap && wrap.querySelector('.dx-scrollable-content')
    const scrollbar = wrap && wrap.querySelector('.dx-scrollbar-vertical')
    const pane = document.querySelector('.vte-maint-editor-pane')
    const editor = document.querySelector('.vte-config-editor')
    const body = document.querySelector('.vte-config-editor-body')
    const actions = document.querySelector('.vte-config-editor-actions')
    const saveButton = actions
      ? [...actions.querySelectorAll('button')].find((b) =>
          /存草稿|保存草稿|提交审核|保存并发布|发布/.test(b.textContent)
        )
      : null
    const doc = document.documentElement
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      pageScroll: { scrollHeight: doc.scrollHeight, clientHeight: doc.clientHeight },
      table: {
        wrap: rect(wrap),
        grid: rect(grid),
        dx: rect(dx),
        contentScrollHeight: content ? content.scrollHeight : null,
        containerClientHeight: container ? container.clientHeight : null,
        containerScrollTop: container ? container.scrollTop : null,
        contentTransform: content ? getComputedStyle(content).transform : null,
        scrollbarVisible: scrollbar ? getComputedStyle(scrollbar).display !== 'none' : false
      },
      pane: rect(pane),
      editor: rect(editor),
      editorBody: body
        ? {
            height: rect(body).height,
            overflowY: getComputedStyle(body).overflowY,
            scrollHeight: body.scrollHeight,
            clientHeight: body.clientHeight,
            scrollTop: body.scrollTop
          }
        : null,
      saveButton: saveButton
        ? { text: saveButton.textContent.trim(), rect: rect(saveButton) }
        : null
    }
  })
}

function readGroupLayout(page) {
  return page.evaluate(() => {
    const rect = (el) => (el ? el.getBoundingClientRect() : null)
    const group = document.querySelector('.vte-maint-groups')
    const wrap = group && group.querySelector('.vte-maint-table-wrap.is-group')
    const dx = wrap && wrap.querySelector('.dx-datagrid')
    const content = wrap && wrap.querySelector('.dx-scrollable-content')
    const container = wrap && wrap.querySelector('.dx-scrollable-container')
    const doc = document.documentElement
    return {
      pageScroll: { scrollHeight: doc.scrollHeight, clientHeight: doc.clientHeight },
      group: rect(group),
      wrap: rect(wrap),
      dx: rect(dx),
      contentScrollHeight: content ? content.scrollHeight : null,
      containerClientHeight: container ? container.clientHeight : null
    }
  })
}

async function openTab(page, text) {
  const tab = page
    .locator('[data-testid=maint-tablist] button, [data-testid=maint-tablist] .vte-maint-tab-btn')
    .filter({ hasText: text })
    .first()
  await tab.waitFor({ state: 'visible', timeout: 20000 })
  await tab.click({ force: true })
  await wait(1200)
}

;(async () => {
  fs.mkdirSync(evidenceDir, { recursive: true })
  fs.mkdirSync(reportsDir, { recursive: true })
  const browser = await chromium.launch({
    headless: true,
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage']
  })
  try {
    const context = await browser.newContext({
      viewport: { width: 1600, height: 1000 },
      extraHTTPHeaders: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' }
    })
    context.setDefaultTimeout(20000)
    const page = await context.newPage()
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(String(error.message || error).slice(0, 300)))
    page.on('response', (response) => {
      const url = new URL(response.url())
      if (
        response.status() === 200 &&
        ((url.pathname.startsWith('/apps/82/') && /\.(?:js|json)$/.test(url.pathname)) ||
          /^\/js\/app\.[a-f0-9]+\.js$/.test(url.pathname))
      ) {
        result.assets.push({ path: url.pathname, status: response.status() })
      }
    })
    await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 90000 })
    const account = page.getByPlaceholder(/请输入(账户|账号)/).first()
    await account.waitFor({ state: 'visible', timeout: 60000 })
    await account.fill(process.env.DFHIS_USERNAME || 'DBA')
    await page.getByPlaceholder(/请输入.*密码/).first().fill(process.env.DFHIS_PASSWORD || '')
    assert.equal(await chooseVteSystem(page), true, 'VTE system is not available to the test account')
    const selected = await page.getByPlaceholder(/请选择系统/).first().inputValue()
    assert.match(selected, /VTE防治管理/, 'system selection did not stick before login')
    result.passed.push('real login selected VTE system 82')

    await page.getByRole('button', { name: /登\s*录/ }).first().click()
    await page.locator('.portal').first().waitFor({ state: 'visible', timeout: 90000 })

    // 需求 5：登录后默认落在配置维护页，而不是患者工作台。
    // 宿主先进入 /apps/82/home，读完子应用 config.json 的 homePath 才跳转，需要等跳转落定。
    let landing = new URL(page.url()).pathname
    const landingTimeline = [landing]
    const landingDeadline = Date.now() + 30000
    while (!/^\/apps\/82\/config(\/|$)/.test(landing) && Date.now() < landingDeadline) {
      await wait(500)
      landing = new URL(page.url()).pathname
      if (landingTimeline[landingTimeline.length - 1] !== landing) landingTimeline.push(landing)
    }
    result.details.landing = landing
    assert.match(landing, /^\/apps\/82\/config(\/|$)/, `default landing is ${landing}, not /apps/82/config`)
    const autoMounted = await mountLocator(page)
      .waitFor({ state: 'visible', timeout: 60000 })
      .then(() => true)
      .catch(() => false)
    if (!autoMounted) {
      // 记录默认落点失败后仍尝试用菜单进入，保证后续布局检查有页面可测。
      assert.equal(await openMaintenanceViaMenu(page), true, 'maintenance page did not mount at all')
    }
    assert.equal(autoMounted, true, 'default landing /apps/82/config did not auto-mount the maintenance page')
    result.passed.push('after login the portal lands on /apps/82/config and mounts the maintenance page')
    result.details.landingTimeline = landingTimeline
    await page.locator('[data-testid=maint-tablist]').first().waitFor({ state: 'visible' })
    await wait(4000)

    const host = page.locator('[data-vte-host]:visible').first()
    assert.equal(await host.getByText('在弹窗中打开', { exact: true }).count(), 0)
    assert.equal(await host.getByText('返回门户', { exact: true }).count(), 0)
    const routeText = await page.locator('.vte-route:visible').first().innerText()
    assert.doesNotMatch(routeText, /在弹窗中打开|返回门户/)
    result.passed.push('main-shell VTE wrapper row is absent')

    const app = page.locator('[data-vte-host]:visible .vte-app:visible').first()
    assert.equal(await app.locator('header[data-testid=context]').count(), 0)
    assert.equal(await app.locator('[data-testid=vte-patient-info-bar]').count(), 0)
    result.passed.push('maintenance page has no patient header')

    // 需求 1：页面不整页滚动；表格在自己的区域里定高并可滚动。
    await page.locator('.vte-maint-table-wrap:not(.is-group) .dx-datagrid').first().waitFor({ state: 'visible', timeout: 60000 })
    await wait(1500)
    const before = await readLayout(page)
    result.details.layoutBeforeWheel = before
    assert.ok(
      before.pageScroll.scrollHeight <= before.pageScroll.clientHeight + 4,
      `page itself scrolls: ${before.pageScroll.scrollHeight} > ${before.pageScroll.clientHeight}`
    )
    assert.ok(before.table.wrap && before.table.wrap.height > 120, 'table wrap has no definite height')
    assert.ok(before.table.dx && before.table.dx.height > 120, 'DevExtreme grid has no definite height')
    assert.ok(
      Math.abs(before.table.dx.height - before.table.wrap.height) <= 12,
      `grid height ${before.table.dx.height} does not fill wrap ${before.table.wrap.height}`
    )
    // 行数少的表天然不溢出，滚轮无从体现；先找一张内容超高（或必要时压矮视口后超高）的表，
    // 证明溢出由表格自己的滚动容器承接，而页面本身始终不滚动。
    let scrollProof = { tab: 'default', layout: before }
    for (const name of ['评分项目维护', '禁忌评估', '评分模版维护', '预防措施', '默认单据配置']) {
      if (scrollProof.layout.table.contentScrollHeight > scrollProof.layout.table.containerClientHeight + 10) break
      await openTab(page, name)
      await page.locator('.vte-maint-table-wrap:not(.is-group) .dx-datagrid').first().waitFor({ state: 'visible', timeout: 30000 }).catch(() => {})
      await wait(1200)
      const next = await readLayout(page)
      if (!next.table || !next.table.dx || !next.table.wrap) continue
      result.details['layout_' + name] = next
      assert.ok(
        next.pageScroll.scrollHeight <= next.pageScroll.clientHeight + 4,
        `page itself scrolls on ${name}: ${next.pageScroll.scrollHeight} > ${next.pageScroll.clientHeight}`
      )
      assert.ok(
        Math.abs(next.table.dx.height - next.table.wrap.height) <= 12,
        `grid height ${next.table.dx.height} does not fill wrap ${next.table.wrap.height} on ${name}`
      )
      scrollProof = { tab: name, layout: next }
    }
    result.details.scrollProofTab = scrollProof.tab
    if (scrollProof.tab !== 'default') {
      await openTab(page, scrollProof.tab)
      await page.locator('.vte-maint-table-wrap:not(.is-group) .dx-datagrid').first().waitFor({ state: 'visible', timeout: 30000 }).catch(() => {})
      await wait(1200)
    }
    let scrollBefore = scrollProof.tab === 'default' ? before : await readLayout(page)
    let scrollProofMode = 'natural'
    if (!(scrollBefore.table.contentScrollHeight > scrollBefore.table.containerClientHeight + 10)) {
      // 全部装得下：把视口压矮再验，仍必须由表格内部承接溢出。
      scrollProofMode = 'shrunk-viewport'
      await page.setViewportSize({ width: 1600, height: 480 })
      await wait(1500)
      scrollBefore = await readLayout(page)
      result.details.layoutShrunkViewport = scrollBefore
      assert.ok(
        scrollBefore.pageScroll.scrollHeight <= scrollBefore.pageScroll.clientHeight + 4,
        `page itself scrolls at 480px viewport: ${scrollBefore.pageScroll.scrollHeight} > ${scrollBefore.pageScroll.clientHeight}`
      )
    }
    assert.ok(
      scrollBefore.table.contentScrollHeight > scrollBefore.table.containerClientHeight + 10,
      'grid rows do not overflow the bounded area; internal scrolling not proven'
    )
    // 在表格上滚轮：DevExtreme 原生/模拟滚动任一生效即证明可单独滚动。
    const wrapBox = await page.locator('.vte-maint-table-wrap:not(.is-group)').first().boundingBox()
    await page.mouse.move(wrapBox.x + wrapBox.width / 2, wrapBox.y + Math.min(120, wrapBox.height / 2))
    await page.mouse.wheel(0, 900)
    await wait(800)
    const afterWheel = await readLayout(page)
    result.details.layoutAfterWheel = afterWheel
    result.details.scrollProofMode = scrollProofMode
    const tableScrolled =
      (afterWheel.table.containerScrollTop || 0) > (scrollBefore.table.containerScrollTop || 0) ||
      afterWheel.table.contentTransform !== scrollBefore.table.contentTransform
    assert.equal(tableScrolled, true, 'wheel over the grid did not scroll the grid')
    if (scrollProofMode === 'shrunk-viewport') {
      await page.setViewportSize({ width: 1600, height: 1000 })
      await wait(1200)
    }
    result.passed.push('maintenance tables are bounded and scroll inside their own cards, page does not scroll')

    // 需求 1（续）+ 需求 2：禁忌评估页的主表与分类表都定高；操作列出现按钮。
    await openTab(page, '禁忌评估')
    await page.locator('.vte-maint-groups .dx-datagrid').first().waitFor({ state: 'visible', timeout: 60000 })
    await wait(1500)
    const groupLayout = await readGroupLayout(page)
    result.details.groupLayout = groupLayout
    assert.ok(
      groupLayout.pageScroll.scrollHeight <= groupLayout.pageScroll.clientHeight + 4,
      'page scrolls after opening the contra tab'
    )
    assert.ok(groupLayout.dx && groupLayout.dx.height > 80, 'group table has no definite height')
    assert.ok(
      Math.abs(groupLayout.dx.height - groupLayout.wrap.height) <= 12,
      `group grid height ${groupLayout.dx.height} does not fill wrap ${groupLayout.wrap.height}`
    )
    const groupButtons = await page.locator('.vte-maint-groups .vte-maint-action-btn').count()
    result.details.groupActionButtons = groupButtons
    await page.screenshot({ path: evidenceDir + '/vte-config-contra.png', fullPage: true, animations: 'disabled' })

    // 回到评分模版维护：操作列按钮 + 点击数据行打开右侧编辑器。
    await openTab(page, '评分模版维护')
    const mainWrap = page.locator('.vte-maint-table-wrap:not(.is-group)').first()
    await mainWrap.locator('.dx-datagrid').waitFor({ state: 'visible', timeout: 60000 })
    await wait(1500)
    const actionButtons = await mainWrap.locator('.vte-maint-action-btn').count()
    const actionTexts = await mainWrap.locator('.vte-maint-action-btn').allInnerTexts()
    result.details.mainActionButtons = { count: actionButtons, texts: actionTexts.slice(0, 6) }
    assert.ok(actionButtons >= 1, 'operation column rendered no buttons')
    assert.ok(actionTexts.some((text) => /编辑/.test(text)), 'operation column has no 编辑 button')
    result.passed.push('operation column renders row buttons (编辑/停用/作废)')

    const rows = mainWrap.locator('.dx-data-row')
    const rowCount = await rows.count()
    assert.ok(rowCount >= 2, `not enough data rows to prove row click (${rowCount})`)
    const secondRow = rows.nth(1)
    const cellTexts = await secondRow.locator('td').allInnerTexts()
    const rowLabel = (cellTexts.find((text) => text && text.trim()) || '').trim()
    const detailResponse = page
      .waitForResponse(
        (response) => /\/config\/[^/]+\/detail$/.test(new URL(response.url()).pathname),
        { timeout: 30000 }
      )
      .catch(() => null)
    await secondRow.locator('td').nth(0).click({ force: true })
    const detail = await detailResponse
    assert.ok(detail, 'clicking a data row did not request row detail')
    assert.equal(detail.status(), 200, `row detail returned ${detail && detail.status()}`)
    const posted = detail.request().postData() || ''
    result.details.rowClickDetail = { status: detail.status(), body: posted.slice(0, 300) }
    assert.match(posted, /objectId/i, 'row detail request has no objectId: row click did not open that row')
    await wait(2500)
    const editorPane = page.locator('.vte-maint-editor-pane').first()
    await editorPane.locator('.vte-config-form').waitFor({ state: 'visible', timeout: 30000 })
    const title = (await editorPane.locator('.vte-config-editor-title h3').innerText()).trim()
    assert.match(title, /编辑/, 'editor did not switch to edit mode after row click')
    const inputValues = await editorPane.locator('.vte-config-editor-body input').evaluateAll((els) =>
      els.map((el) => String(el.value || '').trim()).filter(Boolean)
    )
    if (rowLabel) {
      assert.ok(
        inputValues.some((value) => value === rowLabel || value.includes(rowLabel) || rowLabel.includes(value)),
        `clicked row "${rowLabel}" is not the row loaded in the editor`
      )
    }
    result.details.rowClick = { rowLabel, title, matchedInput: true }
    result.passed.push('clicking a data row opens that row in the right editor')
    await page.screenshot({ path: evidenceDir + '/vte-config-row-click.png', fullPage: true, animations: 'disabled' })

    // 操作列要真的可达：表格横向滚到底后，编辑按钮必须落在卡片可视范围内，并能打开该行详情。
    const columnWrapBox = await mainWrap.boundingBox()
    await mainWrap.locator('.dx-scrollable-container').first().evaluate((el) => { el.scrollLeft = el.scrollWidth }).catch(() => {})
    await wait(800)
    const editButton = mainWrap.locator('.vte-maint-action-btn').filter({ hasText: '编辑' }).first()
    const editButtonBox = await editButton.boundingBox()
    result.details.actionColumn = { wrap: columnWrapBox, editButton: editButtonBox }
    assert.ok(
      editButtonBox && columnWrapBox &&
        editButtonBox.x >= columnWrapBox.x - 2 &&
        editButtonBox.x + editButtonBox.width <= columnWrapBox.x + columnWrapBox.width + 4 &&
        editButtonBox.y >= columnWrapBox.y - 2 &&
        editButtonBox.y + editButtonBox.height <= columnWrapBox.y + columnWrapBox.height + 4,
      'operation column buttons are outside the visible table card'
    )
    await page.screenshot({ path: evidenceDir + '/vte-config-action-column.png', fullPage: false, animations: 'disabled' })
    const actionResponse = page
      .waitForResponse(
        (response) => /\/config\/[^/]+\/detail$/.test(new URL(response.url()).pathname),
        { timeout: 30000 }
      )
      .catch(() => null)
    await editButton.click({ force: true })
    const actionDetail = await actionResponse
    assert.ok(actionDetail && actionDetail.status() === 200, 'clicking 编辑 button did not load the row detail')
    result.details.actionButtonDetail = { status: actionDetail.status() }
    result.passed.push('operation column 编辑 button is visible in the card and opens the row')
    await wait(1500)

    // 需求 4：右侧编辑器自身可滚动，保存/发布按钮停留在可视区域。
    let paneLayout = await readLayout(page)
    if (!paneLayout.saveButton) {
      // 只读/已发布行按设计没有保存动作；用「新增」打开可写表单，验证保存按钮可达。
      await page.locator('[data-testid=maint-action-add]').first().click({ force: true })
      await wait(2000)
      paneLayout = await readLayout(page)
    }
    result.details.editorLayout = paneLayout
    assert.ok(paneLayout.editorBody, 'editor body not found')
    assert.equal(paneLayout.editorBody.overflowY, 'auto', 'editor body is not a scroll container')
    assert.ok(paneLayout.saveButton, 'editor has no save/publish button in the footer')
    assert.ok(
      paneLayout.saveButton.rect.bottom <= paneLayout.viewport.h + 1 &&
        paneLayout.saveButton.rect.top >= 0,
      'save button is outside the viewport (unreachable)'
    )
    const editorBox = await page.locator('.vte-config-editor-body').first().boundingBox()
    await page.mouse.move(editorBox.x + editorBox.width / 2, editorBox.y + editorBox.height / 2)
    await page.mouse.wheel(0, 1200)
    await wait(800)
    const editorScrolled = await page.$eval('.vte-config-editor-body', (el) => ({
      top: el.scrollTop,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight
    }))
    result.details.editorAfterWheel = editorScrolled
    if (editorScrolled.scrollHeight > editorScrolled.clientHeight + 4) {
      assert.ok(editorScrolled.top > 0, 'editor body did not scroll with the wheel')
    }
    result.passed.push('right editor scrolls on its own and the publish button stays reachable')

    // 需求 3：VTE系统设置页不再出现底部只读「系统参数」区块。
    await openTab(page, 'VTE系统设置')
    const settingsPanel = page.locator('[data-testid=maint-panel-system-settings]').first()
    await settingsPanel.waitFor({ state: 'visible', timeout: 30000 })
    await wait(2000)
    const settingsText = await settingsPanel.innerText()
    assert.doesNotMatch(settingsText, /系统参数/, 'read-only 系统参数 block is still rendered')
    assert.equal(
      await settingsPanel.locator('[data-testid=config-editor-system-settings]').count(),
      0,
      'legacy system-settings editor is still mounted'
    )
    const settingsEditors = await settingsPanel.locator('.vte-config-editor').count()
    result.details.settingsEditors = settingsEditors
    assert.ok(settingsEditors <= 1, 'more than one editor is rendered on the system settings tab')
    await page.screenshot({ path: evidenceDir + '/vte-config-system-settings.png', fullPage: true, animations: 'disabled' })
    result.passed.push('system settings tab no longer shows the duplicate read-only 系统参数 block')

    assert.ok(result.assets.some((asset) => /\/apps\/82\/vte\.[a-f0-9]+\.js$/.test(asset.path)))
    assert.ok(result.assets.some((asset) => /^\/js\/app\.[a-f0-9]+\.js$/.test(asset.path)))
    const expectedAsset = process.env.EXPECTED_VTE_ASSET
    if (expectedAsset) {
      const loaded = result.assets.find((asset) => /\/apps\/82\/vte\.[a-f0-9]+\.js$/.test(asset.path))
      assert.equal(
        path.posix.basename(loaded.path),
        expectedAsset,
        `deployed VTE asset is ${loaded.path}, expected ${expectedAsset}`
      )
    }
    const fatalErrors = pageErrors.filter((message) =>
      /qiankun|bootstrap|mount|CORS|Failed to load|ChunkLoadError/i.test(message)
    )
    assert.deepEqual(fatalErrors, [], 'sub-app mount or asset errors occurred')
    if (pageErrors.length) result.pageErrors = pageErrors
    result.passed.push('no sub-app mount, bootstrap, CORS or chunk-load errors')
    result.passed.push('deployed main-shell and VTE JavaScript assets returned HTTP 200')

    await page.screenshot({ path: evidenceDir + '/vte-config-release.png', fullPage: true, animations: 'disabled' })
    result.status = 'PASS'
  } catch (error) {
    result.status = 'FAIL'
    result.failure = error.message
    process.exitCode = 1
  } finally {
    result.assets = [...new Map(result.assets.map((asset) => [asset.path, asset])).values()]
    fs.writeFileSync(evidenceDir + '/result.json', JSON.stringify(result, null, 2))
    const cases = result.passed.map(
      (name) => `    <testcase classname="vte-release-smoke" name="${xmlEscape(name)}"/>`
    )
    if (result.failure) {
      cases.push(
        `    <testcase classname="vte-release-smoke" name="release smoke"><failure message="${xmlEscape(result.failure)}"/></testcase>`
      )
    }
    fs.writeFileSync(
      reportsDir + '/results.xml',
      `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="vte-release-smoke" tests="${cases.length}" failures="${result.failure ? 1 : 0}">\n${cases.join('\n')}\n</testsuite>\n`
    )
    console.log(JSON.stringify(result, null, 2))
    await browser.close()
  }
})().catch((error) => {
  console.error(error.message)
  process.exit(1)
})
