const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')

const root = path.join(process.env.TEST_ARTIFACT_ROOT || '/artifacts', 'DFHIS-32118')
for (const dir of ['reports', 'evidence/screenshots', 'evidence/network']) fs.mkdirSync(path.join(root, dir), { recursive: true })
const cases = []
const network = []
const errors = []
const observation = { package: 'app.33380a14.js', limitation: 'No Save/Submit or business database write; deployed backend is not this branch.' }
const pass = name => cases.push({ name, status: 'passed' })
const safeText = value => {
  let text = String(value)
  for (const key of ['DFHIS_USERNAME', 'DFHIS_PASSWORD']) if (process.env[key]) text = text.split(process.env[key]).join('[redacted]')
  return text.slice(0, 600)
}
function staticServer () {
  const types = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf' }
  return http.createServer((request, response) => {
    let filename = decodeURIComponent(new URL(request.url, 'http://localhost').pathname).replace(/^\/apps\/71\/?/, '')
    if (!filename || !path.extname(filename)) filename = 'index.html'
    const target = path.resolve(root, 'dist', filename)
    if (!target.startsWith(path.join(root, 'dist') + path.sep)) { response.writeHead(403); return response.end() }
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('Content-Type', types[path.extname(target)] || 'application/octet-stream')
    if (!fs.existsSync(target)) { response.writeHead(404); return response.end() }
    fs.createReadStream(target).pipe(response)
  })
}
async function loginAndOpenTarget (page) {
  await page.goto(process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  const username = page.getByPlaceholder(/请输入账户\/账号/).last()
  await username.fill(process.env.DFHIS_USERNAME)
  await username.blur()
  await page.getByPlaceholder('请输入您的密码').fill(process.env.DFHIS_PASSWORD)
  await page.getByPlaceholder('请选择系统').click()
  const filter = page.getByPlaceholder('请输入系统名称/系统ID/输入码')
  await filter.waitFor({ state: 'visible', timeout: 30000 })
  await filter.fill('模板编辑器')
  await page.locator('.app-item').filter({ hasText: '模板编辑器' }).first().click()
  await page.getByRole('button', { name: /登\s*录/ }).click()
  await page.getByText('菜单', { exact: true }).first().waitFor({ state: 'visible', timeout: 60000 })
  await page.getByText('菜单', { exact: true }).first().click()
  await page.getByText('模板维护', { exact: true }).first().click()
  const app = page.locator('#apps-71')
  await app.waitFor({ state: 'visible', timeout: 60000 })
  await app.locator('.df-tree-node').first().waitFor({ state: 'visible', timeout: 60000 })
  assert(page.url().includes('moBanWh'), 'Concrete template-maintenance route must be active')
  return app
}
async function openNewTemplate (page, app) {
  const preferred = app.locator('.df-tree-node').filter({ hasText: '测试文书' }).first()
  const fallback = app.locator('.df-tree-node:has(.df-tree--operations-open-icon)')
  const targets = await preferred.count() ? [preferred] : Array.from({ length: Math.min(await fallback.count(), 5) }, (_, i) => fallback.nth(i))
  for (const target of targets) {
    await target.hover()
    await target.locator('.df-tree--operations-open-icon').first().click()
    const add = page.locator('.df-tree--poper__more-operations:visible').getByText('新增模板', { exact: true })
    if (await add.isVisible().catch(() => false)) { await add.click(); break }
    await page.keyboard.press('Escape')
  }
  const dialog = page.locator('.df-dialog:visible, .el-dialog:visible').filter({ hasText: '使用范围' }).last()
  await dialog.waitFor({ state: 'visible', timeout: 30000 })
  return dialog
}
async function scopeState (page) {
  return page.evaluate(() => {
    let component = document.querySelector('.scope-editor').__vue__
    while (component && !component.internalScopes) component = component.$parent
    if (!component) throw new Error('Actual scope editor instance unavailable')
    return { scopes: JSON.parse(JSON.stringify(component.internalScopes)), active: component.activeCampusId }
  })
}
async function main () {
  if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('Use the isolated UI runner')
  const server = staticServer()
  await new Promise(resolve => server.listen(8100, '127.0.0.1', resolve))
  let browser, context, page, failure
  let dictionary = []
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.HIS_CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] })
    context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
    await context.addInitScript(() => {
      window.chrome = { ...window.chrome, isDfHisLauncherStart: false }
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-mobanbjq', '//127.0.0.1:8100/apps/71/')
    })
    page = await context.newPage()
    page.on('response', async response => {
      const url = new URL(response.url())
      network.push({ url: `${url.origin}${url.pathname}`, status: response.status() })
      if (url.pathname.endsWith('/biaoZhunKs/getList')) {
        const data = await response.json().catch(() => ({}))
        dictionary = data.returnData || data.data || []
      }
    })
    page.on('pageerror', error => errors.push({ message: safeText(error.message), stack: safeText(error.stack) }))
    page.on('requestfailed', request => {
      const url = new URL(request.url())
      network.push({ url: `${url.origin}${url.pathname}`, failure: request.failure()?.errorText })
    })
    const app = await loginAndOpenTarget(page)
    assert(network.some(item => item.url.includes('127.0.0.1:8100/apps/71/js/app.33380a14.js') && item.status === 200), 'Final local bundle must load')
    pass('real login, template-maintenance route and final local child bundle')
    const dialog = await openNewTemplate(page, app)
    const editor = dialog.locator('.scope-editor')
    await editor.scrollIntoViewIfNeeded()
    await editor.locator('.campus-pane .scope-row').first().getByText('指定科室', { exact: true }).click()
    const rows = editor.locator('.department-pane .scope-row')
    await rows.first().waitFor({ state: 'visible', timeout: 30000 })
    assert(Array.isArray(dictionary) && dictionary.length > 0, 'Real standard-department dictionary must be available')
    const names = await rows.locator('.ellipsis:first-of-type').allTextContents()
    const visibleName = (await rows.first().locator('.ellipsis').first().innerText()).trim()
    const firstStandard = dictionary.find(item => item.biaoZhunKsMc === visibleName)
    assert(firstStandard, 'Rendered department must come from standard dictionary')
    assert.equal(await rows.count(), dictionary.length)
    pass('specified department list uses the live standard dictionary')
    await rows.first().locator('.df-checkbox').click()
    let state = await scopeState(page)
    assert.deepEqual(state.scopes.find(scope => scope.yuanQuId === state.active).keShiIdList, [firstStandard.biaoZhunKsId])
    const firstCampus = state.active
    pass('checkbox selection stores the standard id')
    const search = editor.getByPlaceholder('输入标准科室名称/编码查询')
    await search.fill(firstStandard.biaoZhunKsId)
    assert((await rows.first().innerText()).includes(firstStandard.biaoZhunKsMc))
    await search.fill('')
    pass('standard-id search retains matching standard name')
    const campusRows = editor.locator('.campus-pane .scope-row')
    if (await campusRows.count() > 1) {
      const secondCampus = campusRows.nth(1)
      if (!await secondCampus.getByText('指定科室', { exact: true }).isVisible()) {
        await secondCampus.locator('.df-checkbox').click()
      }
      await campusRows.nth(1).getByText('指定科室', { exact: true }).click()
      await rows.nth(1).locator('.df-checkbox').click()
      state = await scopeState(page)
      assert.deepEqual(state.scopes.find(scope => scope.yuanQuId === firstCampus).keShiIdList, [firstStandard.biaoZhunKsId])
      assert.equal(state.scopes.find(scope => scope.yuanQuId === state.active).keShiIdList.length, 1)
      await campusRows.first().locator('.ellipsis').click()
      pass('campuses retain independent standard selections')
    } else cases.push({ name: 'campuses retain independent standard selections', status: 'blocked', prerequisite: 'Only one enabled campus in this environment; component regression covers two campuses.' })
    observation.route = new URL(page.url()).pathname
    observation.standardDictionaryCount = dictionary.length
    observation.selectedStandardId = firstStandard.biaoZhunKsId
    await rows.first().waitFor({ state: 'visible' })
    state = await scopeState(page)
    assert.deepEqual(state.scopes.find(scope => scope.yuanQuId === firstCampus).keShiIdList, [firstStandard.biaoZhunKsId])
    await page.waitForFunction(() => document.querySelector('.department-pane .scope-row input[type="checkbox"]')?.checked === true)
    observation.renderedSelectionChecked = true
    observation.editor = await editor.boundingBox()
    observation.dialog = await dialog.boundingBox()
    await page.screenshot({ path: path.join(root, 'evidence/screenshots/DFHIS-32118-standard-scope.png'), fullPage: false, animations: 'disabled' })
    await campusRows.first().getByText('全院', { exact: true }).click()
    state = await scopeState(page)
    assert.deepEqual(state.scopes.find(scope => scope.yuanQuId === firstCampus).keShiIdList, [])
    pass('whole-campus mode clears the selected standard ids')
  } catch (error) {
    failure = error
    cases.push({ name: 'remaining UI verification', status: 'failed', reason: safeText(error.message) })
    if (page) await page.screenshot({ path: path.join(root, 'evidence/screenshots/DFHIS-32118-ui-failed.png') }).catch(() => {})
  } finally {
    fs.writeFileSync(path.join(root, 'reports/observations.json'), JSON.stringify({ cases, observation, errors }, null, 2))
    fs.writeFileSync(path.join(root, 'evidence/network/responses.json'), JSON.stringify(network, null, 2))
    const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
    const xml = cases.map(item => `<testcase name="${escape(item.name)}">${item.status === 'failed' ? `<failure message="${escape(item.reason)}"/>` : item.status === 'blocked' ? `<skipped message="${escape(item.prerequisite)}"/>` : ''}</testcase>`).join('')
    fs.writeFileSync(path.join(root, 'reports/results.xml'), `<testsuite name="standard-scope" tests="${cases.length}" failures="${failure ? 1 : 0}">${xml}</testsuite>`)
    if (context) await context.close()
    if (browser) await browser.close()
    await new Promise(resolve => server.close(resolve))
  }
  if (failure) throw failure
}
main().catch(error => { console.error(safeText(error.stack)); process.exitCode = 1 })
