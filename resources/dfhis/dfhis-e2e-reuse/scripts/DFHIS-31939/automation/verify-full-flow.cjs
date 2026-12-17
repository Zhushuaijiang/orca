const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { chromium } = require('playwright-core')

const root = path.join(process.env.TEST_ARTIFACT_ROOT || '/artifacts', process.env.TEST_WORK_ITEM_ID || 'DFHIS-31939')
const report = { kind: 'business-delete-save-retest', cases: [], bffRequests: [], authRequests: [], noClinicalWrites: true, originalSaveScenario: 'not_executed' }
let browser, page, phase = 'login'
const record = (name, status, detail) => report.cases.push({ name, status, detail })
const escape = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')
async function main() {
  assert.equal(process.env.DFHIS_UI_SANDBOX, '1')
  fs.mkdirSync(path.join(root, 'reports'), { recursive: true })
  fs.mkdirSync(path.join(root, 'evidence/screenshots'), { recursive: true })
  browser = await chromium.launch({ headless: true, executablePath: process.env.HIS_CHROME_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-web-security', '--disable-site-isolation-trials'] })
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  await context.addInitScript(() => { window.chrome = { ...window.chrome, isDfHisLauncherStart: false } })
  page = await context.newPage()
  page.on('response', async response => {
    const url = new URL(response.url())
    if (url.pathname.endsWith('/Login/danDianDl')) {
      const item = { path: url.pathname, status: response.status() }
      try { const body = await response.json(); item.returnCode = body.returnCode; item.message = body.returnMessage } catch {}
      report.authRequests.push(item)
    }
    if (!url.pathname.includes('/winbff-linchuangmz/')) return
    const item = { path: url.pathname, status: response.status() }
    try { const body = await response.json(); item.returnCode = body.returnCode } catch {}
    report.bffRequests.push(item)
  })
  await page.goto(process.env.DFHIS_BASE_URL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.getByPlaceholder(/请输入(账户|账号)/).first().fill(process.env.DFHIS_USERNAME)
  await page.getByPlaceholder(/请输入.*密码/).first().fill(process.env.DFHIS_PASSWORD)
  await page.getByPlaceholder('请选择系统').first().click()
  const system = page.locator('.applicationPop .app-item:visible,.el-select-dropdown:visible li').filter({ hasText: /门.*诊医生站/ }).first()
  await system.waitFor({ state: 'visible', timeout: 30000 })
  await system.click()
  assert.ok(await page.getByPlaceholder('请选择系统').first().inputValue())
  await page.getByRole('button', { name: /登\s*录/ }).first().click()
  phase = 'department'
  const dialog = page.locator('.df-dialog:visible,.el-dialog:visible').filter({ hasText: /选择科室/ }).first()
  await dialog.waitFor({ state: 'visible', timeout: 30000 })
  const department = '测试门诊科室'
  const filter = dialog.locator('input:visible').last()
  if (await filter.count()) await filter.fill(department)
  const dept = dialog.getByText(department, { exact: true }).first()
  await dept.waitFor({ state: 'visible', timeout: 10000 })
  await dept.click()
  await dialog.getByRole('button', { name: /确\s*定/ }).last().click()
  await dialog.waitFor({ state: 'hidden', timeout: 30000 })
  record('199 门诊医生站真实登录和科室选择', 'passed')
  phase = 'outpatient-list'
  let ready = false
  for (let attempt = 0; attempt < 40 && !ready; attempt++) {
    for (const frame of page.frames()) {
      const registration = frame.getByRole('button', { name: '诊间挂号', exact: true }).first()
      if (await registration.isVisible().catch(() => false)) { ready = true; break }
      const list = frame.getByText('病人列表', { exact: true }).first()
      if (attempt === 2 && await list.isVisible().catch(() => false)) await list.click()
    }
    if (!ready) await page.waitForTimeout(1000)
  }
  assert.ok(ready, '门诊病人列表未在时限内挂载')
  record('线上门诊子应用和病人列表挂载', 'passed')
  await page.waitForTimeout(2500)
  assert.ok(report.bffRequests.some(r => r.status === 200 && r.returnCode === 1), '未观察到 BFF 成功业务响应')
  record('线上 BFF 查询响应成功', 'passed')
  // Capture only the non-clinical top navigation area.
  await page.screenshot({ path: path.join(root, 'evidence/screenshots/outpatient-navigation.png'), clip: { x: 0, y: 0, width: 1600, height: 60 } })
  await require('./business-flow.cjs')({page,context,root,report})
  phase = 'complete'
}
main().catch(async error => {
  if (page) {
    report.diagnostic = {
      path: new URL(page.url()).pathname,
      placeholders: await page.locator('input:visible').evaluateAll(items => items.map(x => x.getAttribute('placeholder'))),
      dialogTitles: await page.locator('.el-dialog__title:visible,.df-dialog__title:visible,.el-message-box__title:visible').allTextContents(),
      messages: await page.locator('.el-message__content:visible,.el-notification__content:visible,.el-message-box__message:visible').allTextContents()
    }
    if (/login/.test(page.url())) await page.screenshot({ path: path.join(root, 'evidence/screenshots/login-diagnostic.png'), mask: [page.locator('input')] })
  }
  record('当前只读检查阶段', 'blocked', phase + ': ' + String(error.message).split('\n')[0].slice(0, 200))
  process.exitCode = 1
}).finally(async () => {
  if (browser) await browser.close()
  report.phase = phase
  fs.mkdirSync(path.join(root, 'reports'), { recursive: true })
  fs.writeFileSync(path.join(root, 'reports/result.json'), JSON.stringify(report, null, 2))
  const failures = report.cases.filter(c => c.status !== 'passed').length
  fs.writeFileSync(path.join(root, 'reports/results.xml'), '<testsuite name="deployment-smoke" tests="' + report.cases.length + '" failures="' + failures + '">' + report.cases.map(c => '<testcase name="' + escape(c.name) + '">' + (c.status === 'passed' ? '' : '<failure message="' + escape(c.detail) + '"/>') + '</testcase>').join('') + '</testsuite>')
  console.log(JSON.stringify(report))
})
