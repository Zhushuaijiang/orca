/* DFHIS-33056: Enter-select drug, then verify scroll/focus without saving. */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const ROOT = process.env.E2E_OUTPUT_DIR || __dirname
fs.mkdirSync(path.join(ROOT, 'shots'), { recursive: true })
const MODE = process.env.MODE || 'sp20'
const BASE = process.env.BASE_URL || 'http://192.168.1.151:8015'
const PORT = process.env.APP_PORT || ''
const DEPARTMENT = process.env.DEPARTMENT_NAME || '皮肤科门诊'
const TEST_CARD_NO = process.env.TEST_CARD_NO || ''
const ACCOUNT = process.env.DFHIS_USERNAME || 'DBA'
function readPassword () {
  if (process.env.DFHIS_PASSWORD) return process.env.DFHIS_PASSWORD
  const credentialFile = BASE.includes('192.168.199.')
    ? process.env.DFHIS_PORTAL_CREDENTIAL_FILE
    : process.env.DFHIS_CREDENTIAL_FILE
  if (!credentialFile) throw new Error('set DFHIS_PASSWORD or the environment-specific credential file variable')
  const text = fs.readFileSync(credentialFile, 'utf8')
  if (!BASE.includes('192.168.199.')) return text.trim()
  const match = text.match(/(?:^|\n)\s*(?:export\s+)?DFHIS_PASSWORD\s*=\s*([^\r\n]+)/)
  if (!match) throw new Error('portal credential field not found')
  return match[1].trim().replace(/^(['"])(.*)\1$/, '$2')
}
const PASSWORD = readPassword()
const DRUG = process.env.DRUG_KEYWORD || '银杏叶提取物片'
const ENTER_TIMING = process.env.ENTER_TIMING || 'selected'
const REPORT = path.join(ROOT, `${MODE}-drug-enter.result.json`)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const report = { mode: MODE, base: BASE, port: PORT, steps: [], reads: {}, screenshots: [], failedRequests: [] }

async function frameWith (page, predicate, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      try { if (await predicate(frame)) return frame } catch (error) {}
    }
    await sleep(500)
  }
  return null
}

const FIND_GRID = () => {
  for (const grid of Array.from(document.querySelectorAll('.dx-datagrid'))) {
    const heads = Array.from(grid.querySelectorAll('.dx-header-row td')).map(td => (td.innerText || '').replace(/\s+/g, ''))
    if (heads.some(text => text.includes('剂量')) && heads.some(text => text.includes('给药方式'))) return grid
  }
  return null
}

const READ_STATE = `(() => {
  const findGrid = ${FIND_GRID.toString()}
  const grid = findGrid()
  if (!grid) return { error: 'no xcy grid' }
  let el = grid
  let vm = null
  while (el) { if (el.__vue__) { vm = el.__vue__; break } el = el.parentElement }
  while (vm && !(typeof vm.switchToEditingSlot === 'function' && Array.isArray(vm.tableData))) vm = vm.$parent
  const container = document.querySelector('.container')
  const active = document.activeElement
  const rect = grid.getBoundingClientRect()
  return {
    rows: vm ? vm.tableData.map((row, index) => ({ index, id: row.yiZhuId, name: row.yiZhuMc, dose: row.daYinJl, frequency: row.pinCi })) : [],
    editingCellKey: vm && vm.editingCellKey,
    virtualCellConfig: vm && vm.virtualCellConfig && { column: vm.virtualCellConfig.column, rowIndex: vm.virtualCellConfig.rowIndex },
    scrollTop: container ? Math.round(container.scrollTop) : null,
    gridTop: Math.round(rect.top),
    active: active ? { tag: active.tagName, value: active.value, placeholder: active.placeholder, inVirtual: !!active.closest('.virtual-cell'), text: (active.innerText || '').slice(0, 60) } : null,
    positionEvents: window.__df33056PositionEvents || [],
    scrollIntoViewEvents: window.__df33056ScrollIntoViewEvents || [],
    scrollEvents: window.__df33056ScrollEvents || []
  }
})()`

async function main () {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--disable-site-isolation-trials'] })
  const context = await browser.newContext({ viewport: { width: Number(process.env.VIEWPORT_WIDTH || 1280), height: Number(process.env.VIEWPORT_HEIGHT || 686) } })
  await context.addInitScript(port => {
    try {
      if (port) {
        sessionStorage.setItem('devDebug', 'test')
        sessionStorage.setItem('df-web-menzhenysz', '//localhost:' + port)
      } else {
        sessionStorage.removeItem('devDebug')
        sessionStorage.removeItem('df-web-menzhenysz')
      }
    } catch (error) {}
    window.__df33056ScrollIntoViewEvents = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (...args) {
      window.__df33056ScrollIntoViewEvents.push({ at: Date.now(), id: this.id || '', cls: String(this.className || '').slice(0, 100), stack: String(new Error('scrollIntoView').stack || '').slice(0, 1600) })
      return original.apply(this, args)
    }
  }, PORT)
  const page = await context.newPage()
  const pendingResponseReads = []
  page.setDefaultTimeout(25000)
  page.on('response', response => {
    if (response.status() >= 400) report.failedRequests.push({ status: response.status(), url: response.url().split('?')[0] })
    if (/\/js\/[^/]+\.js(?:$|\?)/.test(response.url()) && response.status() === 200) {
      const read = response.body().then(body => {
        const text = body.toString('utf8')
        const signatures = ['focusRequestSeq', 'canRecoverEditorFocus', '_editingRequestSeq', 'startVirtualCellFollowLoop'].filter(name => text.includes(name))
        if (signatures.length) {
          report.codeSignatures = report.codeSignatures || []
          report.codeSignatures.push({ url: response.url(), signatures })
        }
      }).catch(() => {})
      pendingResponseReads.push(read)
    }
  })
  page.on('pageerror', error => { report.pageErrors = (report.pageErrors || []).concat(error.message) })
  const save = () => fs.writeFileSync(REPORT, JSON.stringify(report, null, 2))
  const shot = async name => {
    const filename = `${MODE}-${name}.jpg`
    await page.screenshot({ path: path.join(ROOT, 'shots', filename), type: 'jpeg', quality: 70 }).catch(() => {})
    report.screenshots.push(filename)
  }
  const step = async (name, fn) => {
    const started = Date.now()
    try {
      const value = await fn()
      report.steps.push({ name, ok: true, ms: Date.now() - started })
      console.log('OK', name, value === undefined ? '' : JSON.stringify(value).slice(0, 500))
      save()
      return value
    } catch (error) {
      report.steps.push({ name, ok: false, ms: Date.now() - started, error: error.message })
      console.log('FAIL', name, error.message)
      await shot('failed-' + name)
      save()
      throw error
    }
  }

  try {
    await step('login', async () => {
      await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
      const inputs = page.locator('input')
      await inputs.first().waitFor({ timeout: 120000 })
      await inputs.nth(0).fill(ACCOUNT)
      await inputs.nth(1).fill(PASSWORD)
      await inputs.nth(2).click()
      await sleep(4000)
      const systemItem = page.locator('.applicationPop .app-item:visible, .el-select-dropdown:visible li').filter({ hasText: /门.*诊医生站/ }).first()
      if (await systemItem.isVisible().catch(() => false)) await systemItem.click()
      else await page.getByText(/门.*诊医生站/).last().click()
      await sleep(1000)
      await page.getByRole('button', { name: /登\s*录/ }).click()
      await sleep(5000)
    })
    await step('department', async () => {
      const pick = async () => {
        const dept = page.getByText(DEPARTMENT, { exact: true }).first()
        if (await dept.isVisible().catch(() => false)) {
          await dept.click()
          await page.getByRole('button', { name: '确定' }).first().click().catch(() => {})
          await sleep(6000)
          return true
        }
        return false
      }
      if (await pick()) return true
      const choose = page.getByText('请选择', { exact: true }).first()
      if (await choose.isVisible().catch(() => false)) { await choose.click(); await sleep(2000); return pick() }
      return false
    })
    const patientFrame = await step('patient-list', async () => {
      const filterFrame = await frameWith(page, async candidate => await candidate.getByText('全院', { exact: true }).first().isVisible().catch(() => false), 20000)
      if (filterFrame) {
        await filterFrame.getByText('全院', { exact: true }).first().click()
        await sleep(5000)
      }
      const frame = await frameWith(page, async candidate => await candidate.locator('.dx-data-row').count() > 0, 20000)
      if (!frame) throw new Error('patient list has no rows after selecting all-hospital filter')
      return frame
    })
    if (TEST_CARD_NO) {
      await step('filter-test-patient', async () => {
        const search = patientFrame.getByPlaceholder('请输入就诊卡号或姓名').first()
        await search.fill(TEST_CARD_NO)
        await search.press('Enter')
        await sleep(4500)
      })
    }
    const rows = await step('choose-patient', async () => await patientFrame.evaluate(() => Array.from(document.querySelectorAll('.dx-data-row')).filter(row => row.offsetParent !== null && row.getBoundingClientRect().height > 0).map((row, index) => ({ index, text: (row.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 140) }))))
    const preferred = rows.find(row => /测试/.test(row.text) && /检查中|保留中/.test(row.text)) || rows.find(row => /检查中|保留中/.test(row.text)) || rows[0]
    if (!preferred) throw new Error('no editable patient candidate')
    report.reads.patient = preferred
    await step('open-patient', async () => {
      const receive = patientFrame.getByText('接诊', { exact: true }).first()
      if (await receive.isVisible().catch(() => false)) {
        await receive.click()
        await sleep(2500)
        const dialog = patientFrame.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '接诊' }).first()
        if (await dialog.isVisible().catch(() => false)) {
          await dialog.getByRole('button', { name: '确定' }).last().click().catch(() => {})
        }
        await sleep(11000)
        return 'receive-action'
      }
      const point = await patientFrame.evaluate(index => {
        const rows = Array.from(document.querySelectorAll('.dx-data-row')).filter(row => row.offsetParent !== null && row.getBoundingClientRect().height > 0)
        const rect = rows[index].getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      }, preferred.index)
      await page.mouse.dblclick(point.x, point.y)
      await sleep(13000)
      return 'double-click'
    })
    await step('preview-check', async () => {
      const preview = await patientFrame.evaluate(() => (document.body.innerText || '').includes('预览模式')).catch(() => false)
      if (!preview) return 'not preview'
      await patientFrame.getByText('接诊', { exact: true }).first().click({ timeout: 10000 }).catch(() => {})
      await sleep(2000)
      const confirm = patientFrame.getByRole('button', { name: '确定' }).first()
      if (await confirm.isVisible().catch(() => false)) await confirm.click().catch(() => {})
      await sleep(7000)
      return 'accepted'
    })
    const workFrame = await step('find-prescription-grid', async () => {
      const frame = await frameWith(page, async candidate => await candidate.evaluate(`(${FIND_GRID.toString()})() !== null`))
      if (!frame) throw new Error('prescription grid not found')
      return frame
    })
    await step('install-probes', async () => {
      const probe = await workFrame.evaluate(`(() => {
        window.__df33056PositionEvents = []
        window.__df33056ScrollEvents = []
        const grid = (${FIND_GRID.toString()})()
        let el = grid
        let vm = null
        while (el) { if (el.__vue__) { vm = el.__vue__; break } el = el.parentElement }
        while (vm && !(typeof vm.handlePositionClick === 'function' && Array.isArray(vm.menZhenBlModuleList))) vm = vm.$parent
        if (vm && !vm.__df33056PositionWrapped) {
          const original = vm.handlePositionClick
          vm.handlePositionClick = function (...args) {
            window.__df33056PositionEvents.push({ at: Date.now(), args, stack: String(new Error('handlePositionClick').stack || '').slice(0, 1600) })
            return original.apply(this, args)
          }
          vm.__df33056PositionWrapped = true
        }
        const container = document.querySelector('.container')
        if (container && !container.__df33056ScrollWrapped) {
          container.addEventListener('scroll', () => window.__df33056ScrollEvents.push({ at: Date.now(), top: Math.round(container.scrollTop) }))
          container.__df33056ScrollWrapped = true
        }
        return { pageVmFound: !!vm, containerFound: !!container }
      })()`)
      report.reads.probeInstall = probe
      return probe
    })
    await step('scroll-prescription', async () => {
      await workFrame.evaluate(`(() => { (${FIND_GRID.toString()})().scrollIntoView({ block: 'center' }); return true })()`)
      await sleep(1200)
      report.reads.beforeEdit = await workFrame.evaluate(READ_STATE)
      await shot('before-drug')
      return { scrollTop: report.reads.beforeEdit.scrollTop, rows: report.reads.beforeEdit.rows }
    })
    await step('ensure-empty-row', async () => {
      let state = await workFrame.evaluate(READ_STATE)
      let target = state.rows.find(row => !row.name)
      if (target) return target
      const lastIndex = Math.max(0, state.rows.length - 1)
      const clicked = await workFrame.evaluate(index => {
        const grid = Array.from(document.querySelectorAll('.dx-datagrid')).find(item => (item.innerText || '').includes('给药方式'))
        let el = grid
        let vm = null
        while (el) { if (el.__vue__) { vm = el.__vue__; break } el = el.parentElement }
        while (vm && !(typeof vm.switchToEditingSlot === 'function' && Array.isArray(vm.tableData))) vm = vm.$parent
        const scope = (vm && vm.$el) || grid
        const buttons = Array.from(scope.querySelectorAll('button, .df-button, a, span')).filter(el => el.offsetParent !== null && (el.innerText || '').trim() === '新增')
        const button = buttons[buttons.length - 1]
        if (button) { button.click(); return true }
        return false
      }, lastIndex)
      if (!clicked) throw new Error('no empty row and row add action not found')
      await sleep(2000)
      state = await workFrame.evaluate(READ_STATE)
      target = state.rows.find(row => !row.name)
      if (!target) throw new Error('empty row not created')
      return target
    })
    await step('open-drug-editor', async () => {
      const state = await workFrame.evaluate(READ_STATE)
      const target = state.rows.find(row => !row.name)
      if (!target) throw new Error('no target empty row')
      report.reads.targetRow = target
      const point = await workFrame.evaluate(index => {
        const grid = Array.from(document.querySelectorAll('.dx-datagrid')).find(item => (item.innerText || '').includes('给药方式'))
        let el = grid
        let vm = null
        while (el) { if (el.__vue__) { vm = el.__vue__; break } el = el.parentElement }
        while (vm && !(typeof vm.switchToEditingSlot === 'function' && Array.isArray(vm.tableData))) vm = vm.$parent
        const cell = vm.dxTableRefInstance.getCellElement(index, 'yiZhuMc')
        cell.scrollIntoView({ block: 'center' })
        const rect = cell.getBoundingClientRect()
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
      }, target.index)
      await page.mouse.click(point.x, point.y)
      await sleep(1200)
      const editor = await workFrame.evaluate(READ_STATE)
      report.reads.drugEditor = editor
      if (!editor.virtualCellConfig || editor.virtualCellConfig.column !== 'yiZhuMc') throw new Error('drug virtual editor not active')
      return editor.virtualCellConfig
    })
    await step('type-drug-keyword', async () => {
      const input = await workFrame.evaluateHandle(() => {
        const editor = Array.from(document.querySelectorAll('.virtual-cell')).find(el => el.offsetParent !== null && el.getBoundingClientRect().width > 0)
        return editor && editor.querySelector('input')
      })
      const element = input.asElement()
      if (!element) throw new Error('drug input not found')
      await element.click()
      await page.keyboard.press('Control+A')
      await page.keyboard.type(DRUG, { delay: 120 })
      await sleep(ENTER_TIMING === 'loading' ? 1000 : 3500)
      report.reads.drugOptions = await workFrame.evaluate(() => Array.from(document.querySelectorAll('.df-select-dropdown, .el-select-dropdown, .dx-overlay-content')).filter(el => el.offsetParent !== null).map(el => (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500)).filter(Boolean))
      if (ENTER_TIMING === 'loading' && !report.reads.drugOptions.length) {
        await workFrame.waitForFunction(() => Array.from(document.querySelectorAll('.df-select-dropdown, .el-select-dropdown, .dx-overlay-content')).some(el => el.offsetParent !== null), undefined, { timeout: 15000 })
        report.reads.drugOptions = await workFrame.evaluate(() => Array.from(document.querySelectorAll('.df-select-dropdown, .el-select-dropdown, .dx-overlay-content')).filter(el => el.offsetParent !== null).map(el => (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500)).filter(Boolean))
      }
      if (ENTER_TIMING !== 'loading' && !report.reads.drugOptions.some(text => /名称与规格|内部编码/.test(text) && !text.startsWith('无数据'))) {
        const includeWithoutStock = workFrame.getByText('包含无库存', { exact: true }).last()
        if (await includeWithoutStock.isVisible().catch(() => false)) {
          await includeWithoutStock.click()
          await sleep(ENTER_TIMING === 'loading' ? 500 : 12000)
          report.reads.drugOptionsIncludingEmptyStock = await workFrame.evaluate(() => Array.from(document.querySelectorAll('.df-select-dropdown, .el-select-dropdown, .dx-overlay-content')).filter(el => el.offsetParent !== null).map(el => (el.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500)).filter(Boolean))
        }
      }
      if (ENTER_TIMING === 'loading') {
        await element.click()
        await sleep(50)
      } else if ((report.reads.drugOptionsIncludingEmptyStock || report.reads.drugOptions).some(text => /名称与规格|内部编码/.test(text) && !text.startsWith('无数据'))) {
        await element.click()
        await sleep(600)
        await page.keyboard.press('ArrowDown')
        await sleep(600)
      }
      await shot('drug-options')
      return report.reads.drugOptionsIncludingEmptyStock || report.reads.drugOptions
    })
    await step('enter-select-drug', async () => {
      await workFrame.evaluate(() => {
        window.__df33056PositionEvents = []
        window.__df33056ScrollIntoViewEvents = []
        window.__df33056ScrollEvents = []
      })
      report.reads.beforeEnter = await workFrame.evaluate(READ_STATE)
      await page.keyboard.press('Enter')
      await sleep(2200)
      report.reads.afterEnter = await workFrame.evaluate(READ_STATE)
      await shot('after-drug-enter')
      return {
        beforeScrollTop: report.reads.beforeEnter.scrollTop,
        afterScrollTop: report.reads.afterEnter.scrollTop,
        rows: report.reads.afterEnter.rows,
        virtualCellConfig: report.reads.afterEnter.virtualCellConfig,
        positionEvents: report.reads.afterEnter.positionEvents,
        scrollIntoViewEvents: report.reads.afterEnter.scrollIntoViewEvents
      }
    })
    const before = report.reads.beforeEnter
    const after = report.reads.afterEnter
    report.verdict = {
      selectedDrug: !!after.rows[report.reads.targetRow.index] && !!after.rows[report.reads.targetRow.index].name,
      scrollDelta: after.scrollTop - before.scrollTop,
      stayedAtPrescription: Math.abs(after.gridTop - before.gridTop) < 250,
      focusedInput: after.active && after.active.tag === 'INPUT',
      activeColumn: after.virtualCellConfig && after.virtualCellConfig.column,
      explicitPositionCalls: after.positionEvents,
      explicitScrollCalls: after.scrollIntoViewEvents
    }
    console.log('VERDICT', JSON.stringify(report.verdict))
    save()
  } catch (error) {
    report.failed = error.message
    save()
    process.exitCode = 1
  } finally {
    await Promise.all(pendingResponseReads)
    save()
    await browser.close()
  }
}

main()
