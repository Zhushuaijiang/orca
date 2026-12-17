const fs = require('fs')
const path = require('path')
const {chromium} = require('playwright-core')

const OUT = path.resolve(__dirname, '../evidence')
fs.mkdirSync(OUT, {recursive: true})
const password = process.env.E2E_PASSWORD || process.env.DFHIS_PASSWORD || (() => {
  const envFile = path.join(require('os').homedir(), '.dfhis-e2e-env')
  const credentialFile = process.env.DFHIS_E2E_CREDENTIAL_FILE || path.join(__dirname, '.cred')
  if (fs.existsSync(credentialFile)) return fs.readFileSync(credentialFile, 'utf8').trim()
  if (fs.existsSync(envFile)) {
    const line = fs.readFileSync(envFile, 'utf8').split(/\r?\n/).find(x => x.startsWith('DFHIS_PASSWORD='))
    if (line) return line.slice('DFHIS_PASSWORD='.length).trim().replace(/^['"]|['"]$/g, '')
  }
  throw new Error('E2E_PASSWORD is required')
})()
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function main () {
  const browser = await chromium.launch({channel: 'chrome', headless: true})
  const context = await browser.newContext({viewport: {width: 1680, height: 1000}})
  await context.addInitScript(() => {
    try {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-zhuyuanhsz', '//127.0.0.1:8045')
      window.chrome = window.chrome || {}
      window.chrome.isDfHisLauncherStart = false
    } catch (_) {}
  })
  const page = await context.newPage()
  page.on('dialog', dialog => dialog.dismiss().catch(() => {}))
  const localRequests = []
  const queryRequests = []
  const errors = []
  page.on('request', request => {
    if (request.url().includes('127.0.0.1:8045')) localRequests.push(request.url())
    if (request.url().toLowerCase().includes('getlistdaiqinglingyizhuzx')) {
      let body = {}
      try { body = JSON.parse(request.postData() || '{}') } catch (_) {}
      queryRequests.push({geiYaoFsLxList: body.geiYaoFsLxList, hasField: Object.prototype.hasOwnProperty.call(body, 'geiYaoFsLxList')})
    }
  })
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  const result = {verdict: 'RUNNING', localRequests: 0, queryRequests, errors}
  try {
    await page.goto('http://192.168.1.151:8015/login', {waitUntil: 'domcontentloaded', timeout: 60000})
    await page.locator('input').first().waitFor({timeout: 60000})
    await page.getByPlaceholder('请输入账户/账号').fill('DBA')
    await page.getByPlaceholder('请输入您的密码').fill(password)
    await page.getByPlaceholder('请选择系统').click({force: true})
    let picked = false
    for (let i = 0; i < 30 && !picked; i++) {
      await sleep(700)
      picked = await page.locator('.app-item:visible').filter({hasText: '病区护士站'}).first().click().then(() => true).catch(() => false)
      if (!picked) picked = await page.locator('.el-select-dropdown:visible li').filter({hasText: '病区护士站'}).first().click().then(() => true).catch(() => false)
      if (i % 6 === 5) await page.getByPlaceholder('请选择系统').click({force: true}).catch(() => {})
    }
    if (!picked) throw new Error('未选择病区护士站')
    await page.getByRole('button', {name: /登\s*录/}).click()
    await sleep(7000)
    const department = process.env.E2E_DEPARTMENT || '测试病区'
    for (let i = 0; i < 6; i++) {
      const dialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({hasText: '选择病区'}).first()
      if (!await dialog.isVisible().catch(() => false)) break
      result.departmentDialogText = (await dialog.innerText().catch(() => '')).slice(0, 1200)
      await page.screenshot({path: path.join(OUT, 'department-dialog.png'), fullPage: true}).catch(() => {})
      const departmentRow = dialog.locator('tr.df-table__row:visible').filter({hasText: department}).first()
      const selected = await departmentRow.count() > 0
      if (selected) await departmentRow.click({force: true})
      result.departmentRowSelected = selected
      if (!selected) {
        result.departmentDiagnostic = await dialog.evaluate(() => ({
          rows: [...document.querySelectorAll('tr')].filter(el => el.getClientRects().length).slice(0, 5).map(el => ({
            text: el.innerText,
            html: el.outerHTML.slice(0, 800),
            vue: !!el.__vue__,
            parentVue: !!el.parentElement?.__vue__,
            methods: el.__vue__ ? Object.keys(el.__vue__).filter(key => typeof el.__vue__[key] === 'function').slice(0, 40) : []
          }))
        }))
        throw new Error('未选中病区行')
      }
      await sleep(500)
      await dialog.getByRole('button', {name: /确\s*定/}).last().click({force: true}).catch(() => {})
      await sleep(3000)
    }
    result.department = department
    await page.goto('http://192.168.1.151:8015/apps/12/yaoPinQingLing?ms=tkyz', {waitUntil: 'domcontentloaded', timeout: 60000})
    let workPage = page
    let mounted = false
    for (let i = 0; i < 45; i++) {
      await sleep(1000)
      const pages = [page, ...page.frames().filter(f => f !== page.mainFrame())]
      for (const frame of pages) {
        const count = await frame.getByPlaceholder('请选择给药方式').count().catch(() => 0)
        if (count > 0) {workPage = frame; mounted = true; break}
      }
      if (mounted) break
    }
    result.url = page.url()
    result.localRequests = localRequests.length
    result.mounted = mounted
    if (!mounted) {
      result.bodyText = (await page.locator('body').innerText().catch(() => '')).slice(0, 1500)
      result.frames = page.frames().map(f => f.url())
      throw new Error('药品请领页未挂载或未出现给药方式筛选')
    }
    result.patientSelection = {skipped: 'ms=tkyz 跨科室查询无需选择患者'}
    await sleep(2500)
    const select = workPage.getByPlaceholder('请选择给药方式').first()
    await select.focus()
    await workPage.keyboard.press('ArrowDown')
    await sleep(1000)
    result.options = await workPage.locator('.df-select-dropdown:visible li, .el-select-dropdown:visible li').allInnerTexts().catch(() => [])
    result.dropdownHtml = await workPage.locator('body').evaluate(body => [...body.querySelectorAll('[class*="select-dropdown"]')]
      .filter(el => el.getClientRects().length).map(el => el.outerHTML.slice(0, 1500)))
    const firstOption = workPage.locator('.df-select-dropdown:visible li, .el-select-dropdown:visible li').first()
    if (await firstOption.count()) await firstOption.click({force: true})
    const secondOption = workPage.locator('.df-select-dropdown:visible li, .el-select-dropdown:visible li').filter({hasText: '雾化吸入'}).first()
    result.secondOptionCount = await secondOption.count()
    if (await secondOption.count()) await secondOption.click({force: true})
    await sleep(1000)
    const queryButton = workPage.getByRole('button', {name: '查询'}).first()
    result.afterBothOptions = await queryButton.evaluate(button => {
      let element = button
      while (element) {
        if (element.__vue__ && element.__vue__.formData) return element.__vue__.formData.geiYaoFsLxList
        element = element.parentElement
      }
      return null
    })
    await page.screenshot({path: path.join(OUT, 'drug-request-options.png'), fullPage: true})
    const reopenedDepartment = workPage.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({hasText: '选择病区'}).first()
    if (await reopenedDepartment.isVisible().catch(() => false)) {
      const row = reopenedDepartment.locator('tr.df-table__row:visible').filter({hasText: department}).first()
      if (await row.count()) await row.click({force: true})
      await reopenedDepartment.getByRole('button', {name: /确\s*定/}).last().click({force: true})
      await sleep(3000)
    }
    result.componentState = await queryButton.evaluate(button => {
      let element = button
      let vm = null
      while (element && !vm) {
        if (element.__vue__ && element.__vue__.formData && typeof element.__vue__.queryDatas === 'function') vm = element.__vue__
        element = element.parentElement
      }
      return vm ? {
        formData: vm.formData,
        bingQuId: vm.bingQuId,
        bingRenZyIds: vm.bingRenZyIds,
        isOtherBingqu: vm.isOtherBingqu,
        queryType: typeof vm.queryDatas
      } : null
    })
    await queryButton.evaluate(button => {
      let element = button
      while (element) {
        if (element.__vue__ && typeof element.__vue__.queryDatas === 'function') {
          element.__vue__.queryDatas()
          return
        }
        element = element.parentElement
      }
      throw new Error('未找到查询组件')
    })
    await sleep(5000)
    result.afterMultiState = await queryButton.evaluate(button => {
      let element = button
      while (element) {
        if (element.__vue__ && element.__vue__.formData) return element.__vue__.formData.geiYaoFsLxList
        element = element.parentElement
      }
      return null
    })
    await queryButton.evaluate(button => {
      let element = button
      while (element) {
        if (element.__vue__ && element.__vue__.formData) {
          element.__vue__.formData.geiYaoFsLxList = []
          element.__vue__.queryDatas()
          return
        }
        element = element.parentElement
      }
    })
    await sleep(3000)
    await page.screenshot({path: path.join(OUT, 'drug-request-filter-final.png'), fullPage: true})
    result.queryRequests = queryRequests
    result.localAssetEvidence = localRequests.slice(0, 12)
    const multiSelected = queryRequests.some(item => Array.isArray(item.geiYaoFsLxList) && item.geiYaoFsLxList.includes(1) && item.geiYaoFsLxList.includes(11))
    const emptyStates = queryRequests.filter(item => Array.isArray(item.geiYaoFsLxList) && item.geiYaoFsLxList.length === 0)
    result.verdict = localRequests.length > 0 && multiSelected && emptyStates.length >= 2 ? 'PASS' : 'FAIL'
  } catch (error) {
    result.verdict = 'FAIL'
    result.error = error.message
    await page.screenshot({path: path.join(OUT, 'drug-request-filter-failure.png'), fullPage: true}).catch(() => {})
  } finally {
    fs.writeFileSync(path.join(OUT, 'drug-request-filter-result.json'), JSON.stringify(result, null, 2))
    await browser.close()
  }
  console.log(JSON.stringify(result, null, 2))
  if (result.verdict !== 'PASS') process.exitCode = 1
}
main()
