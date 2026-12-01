const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const { chromium } = require('playwright-core')

const workRoot = path.join(process.env.TEST_ARTIFACT_ROOT, process.env.TEST_WORK_ITEM_ID)
const outDir = path.join(workRoot, 'evidence')
const reportDir = path.join(workRoot, 'reports')
const distDir = path.join(workRoot, 'dist')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const localOrigin = 'http://127.0.0.1:8036'
fs.mkdirSync(outDir, { recursive: true })
fs.mkdirSync(reportDir, { recursive: true })

const outcomes = []
const localAssets = []
const mountErrors = []
const parameterOverrides = []
let failure = null
let server
let browser
let context

function addOutcome (id, status, reason) {
  outcomes.push({ id, status, reason })
}

async function firstVisible (locators) {
  for (const locator of locators) {
    const count = Math.min(await locator.count().catch(() => 0), 40)
    for (let i = 0; i < count; i++) {
      const candidate = locator.nth(i)
      if (await candidate.isVisible().catch(() => false)) return candidate
    }
  }
  return null
}

async function acrossFrames (page, factories) {
  for (const frame of page.frames()) {
    const hit = await firstVisible(factories.map(factory => factory(frame)))
    if (hit) return hit
  }
  return null
}

function contentType (file) {
  if (file.endsWith('.js')) return 'application/javascript'
  if (file.endsWith('.css')) return 'text/css'
  if (file.endsWith('.json')) return 'application/json'
  if (file.endsWith('.png')) return 'image/png'
  if (file.endsWith('.jpg') || file.endsWith('.jpeg')) return 'image/jpeg'
  if (file.endsWith('.svg')) return 'image/svg+xml'
  if (file.endsWith('.woff2')) return 'font/woff2'
  if (file.endsWith('.woff')) return 'font/woff'
  if (file.endsWith('.ttf')) return 'font/ttf'
  return 'application/octet-stream'
}

function startStaticServer () {
  server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, localOrigin).pathname)
    const relative = pathname.replace(/^\/+/, '')
    let file = path.resolve(distDir, relative || 'index.html')
    if (file !== distDir && !file.startsWith(distDir + path.sep)) {
      res.writeHead(403).end()
      return
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html')
    if (!fs.existsSync(file)) file = path.join(distDir, 'index.html')
    if (!fs.existsSync(file)) {
      res.writeHead(404).end()
      return
    }
    localAssets.push(relative || 'index.html')
    res.writeHead(200, { 'Content-Type': contentType(file) })
    fs.createReadStream(file).pipe(res)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(8036, '127.0.0.1', resolve)
  })
}

async function widenDates (page) {
  const end = new Date()
  const pad = value => String(value).padStart(2, '0')
  const endText = `${end.getFullYear()}-${pad(end.getMonth() + 1)}-${pad(end.getDate())} 23:59:59`
  for (const frame of page.frames()) {
    const inputs = frame.locator('.df-search-bar input, form input, .df-search-bar-item input')
    const count = await inputs.count().catch(() => 0)
    const dateInputs = []
    for (let i = 0; i < count && dateInputs.length < 2; i++) {
      const input = inputs.nth(i)
      const value = await input.inputValue().catch(() => '')
      if (/^\d{4}-\d{2}-\d{2}/.test(value)) dateInputs.push(input)
    }
    if (dateInputs.length < 2) continue
    try {
      await dateInputs[0].fill('2026-07-01 00:00:00')
      await dateInputs[0].press('Tab')
      await dateInputs[1].fill(endText)
      await dateInputs[1].press('Tab')
      return (await dateInputs[0].inputValue()).startsWith('2026-07-01')
    } catch (_) {}
  }
  return false
}

async function selectCompletedReceive (page) {
  const completed = await acrossFrames(page, [frame => frame.getByText('已会诊', { exact: true })])
  const receive = await acrossFrames(page, [frame => frame.getByText('接收', { exact: true })])
  if (completed && receive) {
    await completed.click()
    await receive.click()
    return 'radio-buttons'
  }
  for (const frame of page.frames()) {
    const changed = await frame.evaluate(async () => {
      const candidates = []
      for (const element of document.querySelectorAll('*')) {
        const vm = element.__vue__
        if (vm?.$options?.name === 'PutongHuiZhen' && vm.$el?.isConnected && typeof vm.querySearch === 'function') candidates.push(vm)
      }
      const vm = candidates.find(item => item.$el.offsetParent !== null)
      if (!vm) return false
      vm.radio = '1'
      vm.radioFq = '0'
      await vm.querySearch()
      return true
    }).catch(() => false)
    if (changed) return 'component-querySearch'
  }
  return null
}

async function openAcceptedMdt (page) {
  const detail = await acrossFrames(page, [
    frame => frame.locator('tr', { hasText: 'MDT' }).filter({ hasText: /已接收|已接受/ }).locator('button', { hasText: '详情' })
  ])
  if (detail) {
    await detail.click()
    return 'row-detail-button'
  }
  const diagnostics = []
  for (const frame of page.frames()) {
    const opened = await frame.evaluate(async () => {
      const components = []
      for (const element of document.querySelectorAll('*')) {
        if (element.__vue__) components.push(element.__vue__)
      }
      const vm = components.find(item => item.$options?.name === 'HuiZhenChaXun' && item.$el?.isConnected && (typeof item.handleDeltailClick === 'function' || typeof item.openHuiZhenSq === 'function'))
      const list = components.find(item => item.$options?.name === 'PutongHuiZhen' && item.$el?.isConnected && Array.isArray(item.puTongHuiZhenData))
      const rows = list?.puTongHuiZhenData || []
      const typeStatusCounts = {}
      rows.forEach(item => {
        const key = `${item.huiZhenLx}:${item.shenQingDanZt===2}`
        typeStatusCounts[key] = (typeStatusCounts[key] || 0) + 1
      })
      if (!vm || !list) return { found: false, reason: 'page-or-list-vm-not-found', pageFound: !!vm, listFound: !!list, rowCount: rows.length, typeStatusCounts }
      const row = rows.find(item => Number(item.huiZhenLx) === 3 && (Number(item.shenQingDanZt===2) === 2 || item.shenQingDanZt===2 === true))
      if (!row) return { found: false, reason: 'accepted-mdt-not-found', rowCount: rows.length, typeStatusCounts }
      if (typeof vm.handleDeltailClick === 'function') await vm.handleDeltailClick(row)
      else await vm.openHuiZhenSq(row)
      return { found: true, rowCount: rows.length, typeStatusCounts }
    }).catch(error => ({ found: false, reason: error.message }))
    if (opened.found) return 'component-openHuiZhenSq'
    diagnostics.push(opened)
  }
  fs.writeFileSync(path.join(outDir, 'accepted-mdt-search.json'), JSON.stringify(diagnostics, null, 2))
  return null
}

async function readDialog (page) {
  for (const frame of page.frames()) {
    const result = await frame.evaluate(() => {
      const footers = [...document.querySelectorAll('.dialog-footer')].filter(element => {
        const rect = element.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0
      })
      const footer = footers.find(element => element.innerText.includes('取消接受')) || footers[0]
      if (!footer) return null
      const labels = [...footer.querySelectorAll('button')].filter(button => {
        const rect = button.getBoundingClientRect()
        return rect.width > 0 && rect.height > 0 && getComputedStyle(button).visibility !== 'hidden'
      }).map(button => button.innerText.trim()).filter(Boolean)
      let component = null
      for (const element of document.querySelectorAll('*')) {
        const vm = element.__vue__
        if (vm?.$options?.name === 'DfHuiZhenSq' && Array.isArray(vm.buttons) && vm.huiZhenForm) {
          component = {
            huiZhenLx: vm.huiZhenForm.huiZhenLx,
            shenQingDanZt: vm.huiZhenForm.shenQingDanZt,
            shuXieMs: vm.shuXieMs,
            MDThzyjTxms: vm.MDThzyjTxms,
            componentButtons: vm.filterButtons.filter(button => button.visible !== false).map(button => button.label)
          }
          break
        }
      }
      return { labels, component }
    }).catch(() => null)
    if (result) return { frame, ...result }
  }
  return null
}

async function run () {
  await startStaticServer()
  browser = await chromium.launch({
    headless: true,
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server']
  })
  context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  const page = await context.newPage()
  page.on('pageerror', error => {
    if (/bootstrap|mount|webpack/i.test(error.message)) mountErrors.push(error.message.slice(0, 300))
  })
  await page.route('**/api/gy-jichufw/canShuXxWh/getList*', async route => {
    const response = await route.fetch()
    try {
      const body = JSON.parse(await response.text())
      const visit = node => {
        if (Array.isArray(node)) {
          node.forEach(visit)
          return
        }
        if (!node || typeof node !== 'object') return
        if (node.canShuId === '会诊_多学科会诊模式') {
          node.canShuZhi = '2|1'
          parameterOverrides.push('会诊_多学科会诊模式=2|1')
        }
        if (node.canShuId === '会诊管理_MDT会诊会诊意见填写模式') {
          node.canShuZhi = '2'
          parameterOverrides.push('会诊管理_MDT会诊会诊意见填写模式=2')
        }
        Object.values(node).forEach(visit)
      }
      visit(body)
      await route.fulfill({ response, body: JSON.stringify(body) })
    } catch (_) {
      await route.fulfill({ response })
    }
  })
  const targetOrigin = new URL(baseUrl).origin
  await page.route(url => url.origin === targetOrigin && url.pathname.startsWith('/apps/00/'), async route => {
    const source = new URL(route.request().url())
    const relative = source.pathname.replace(/^\/apps\/00\/?/, '')
    const response = await route.fetch({ url: `${localOrigin}/${relative}${source.search}` })
    await route.fulfill({ response })
  })

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(12000)
  const user = await acrossFrames(page, [frame => frame.getByPlaceholder('请输入账户/账号'), frame => frame.getByPlaceholder('请输入账号'), frame => frame.locator('input[placeholder*="账户"]')])
  const password = await acrossFrames(page, [frame => frame.getByPlaceholder('请输入您的密码'), frame => frame.getByPlaceholder('请输入密码'), frame => frame.locator('input[type="password"]')])
  if (!user || !password) throw new Error('登录输入框不可见')
  if (!process.env.DFHIS_USERNAME || !process.env.DFHIS_PASSWORD) throw new Error('登录凭据环境变量缺失')
  await user.fill(process.env.DFHIS_USERNAME)
  await user.press('Tab')
  await password.fill(process.env.DFHIS_PASSWORD)
  const system = await acrossFrames(page, [frame => frame.getByPlaceholder('请选择系统'), frame => frame.locator('input[placeholder*="系统"]')])
  if (system) {
    await system.click()
    await page.waitForTimeout(2000)
    const option = await acrossFrames(page, [frame => frame.locator('li.app-item', { hasText: '病区医生站' }).first(), frame => frame.getByText('病区医生站', { exact: true })])
    if (!option) throw new Error('系统抽屉无病区医生站')
    await option.click()
  }
  const login = await acrossFrames(page, [frame => frame.getByRole('button', { name: /登\s*录/ }), frame => frame.getByText(/登\s*录/, { exact: true })])
  if (!login) throw new Error('登录按钮不可见')
  await login.click()
  await page.waitForTimeout(3000)
  const departmentDialog = await acrossFrames(page, [frame => frame.getByText('选择科室', { exact: true }), frame => frame.getByText('选择病区', { exact: true })])
  if (departmentDialog) {
    const department = await acrossFrames(page, [frame => frame.getByText('综合外科', { exact: false }), frame => frame.getByText('综合内一病区'), frame => frame.getByText('测试住院科室')])
    if (!department) throw new Error('无可用测试科室')
    await department.click()
    const confirm = await acrossFrames(page, [frame => frame.getByRole('button', { name: /确\s*定/ }), frame => frame.getByRole('button', { name: /进\s*入/ })])
    if (confirm) await confirm.click()
  }
  await page.waitForTimeout(5000)
  if (await acrossFrames(page, [frame => frame.getByPlaceholder('请输入您的密码'), frame => frame.locator('input[type="password"]')])) {
    const feedback = await acrossFrames(page, [frame => frame.locator('.df-message:visible, .el-message:visible, .df-message-box:visible, .el-message-box:visible')])
    const feedbackText = feedback ? await feedback.innerText().catch(() => '') : ''
    await page.screenshot({ path: path.join(outDir, 'login-rejected.png'), fullPage: true }).catch(() => {})
    throw new Error('登录未通过' + (feedbackText ? ': ' + feedbackText.replace(/\s+/g, ' ').slice(0, 160) : ''))
  }
  addOutcome('login', 'passed', '真实门户登录并选择病区医生站')

  const menu = await acrossFrames(page, [frame => frame.getByText('菜单', { exact: true }), frame => frame.getByRole('button', { name: '菜单' })])
  if (!menu) throw new Error('未找到菜单入口')
  await menu.click()
  const item = await acrossFrames(page, [frame => frame.getByText('会诊查询', { exact: true })])
  if (!item) throw new Error('菜单无会诊查询')
  await item.click()
  await page.waitForTimeout(6000)
  if (!localAssets.some(file => /\.js$/.test(file))) throw new Error('最终本地 BUI JS 未被加载')
  if (mountErrors.length) throw new Error('本地 BUI 挂载错误')
  addOutcome('local-dist', 'passed', `最终 dist 本地资源 ${localAssets.length} 个`)

  const filterMode = await selectCompletedReceive(page)
  if (!filterMode) throw new Error('会诊查询页及已会诊筛选组件未就绪')
  addOutcome('filters', 'passed', `已会诊+接收，mode=${filterMode}`)
  await page.waitForTimeout(2000)
  if (!await widenDates(page)) throw new Error('申请时间范围设置失败')
  const query = await acrossFrames(page, [frame => frame.getByRole('button', { name: /查\s*询/ }), frame => frame.locator('button', { hasText: '查询' })])
  if (query) await query.click()
  await page.waitForTimeout(4000)

  const openMode = await openAcceptedMdt(page)
  if (!openMode) throw new Error('当前接收列表无可见的已接受 MDT 单')
  await page.waitForTimeout(3000)
  if (!parameterOverrides.includes('会诊_多学科会诊模式=2|1') || !parameterOverrides.includes('会诊管理_MDT会诊会诊意见填写模式=2')) {
    throw new Error('申请单打开后未获得可构造的 MDT 目标参数')
  }
  addOutcome('parameters', 'passed', '仅浏览器响应构造 2|1 和 MDT 意见模式 2，未改数据库或服务端配置')
  const dialog = await readDialog(page)
  if (!dialog) throw new Error('会诊申请弹窗操作区不可见')
  if (Number(dialog.component?.huiZhenLx) !== 3 || Number(dialog.component?.shenQingDanZt) !== 2 || dialog.component?.shuXieMs !== '1' || dialog.component?.MDThzyjTxms !== true) {
    throw new Error('打开的单据不是 MDT 2|1 已接受且意见模式 2 的目标场景')
  }
  if (!dialog.labels.includes('取消接受')) throw new Error('已接受单未显示取消接受')
  if (dialog.labels.includes('接受') || dialog.labels.includes('接受并完成')) throw new Error('已接受单仍显示接受类按钮')
  const footer = dialog.frame.locator('.dialog-footer:visible').first()
  await footer.screenshot({ path: path.join(outDir, 'DFHIS-33260-accepted-mdt-footer.png') })
  addOutcome('accepted-mdt', 'passed', `openMode=${openMode}; buttons=${dialog.labels.join(',')}`)
  fs.writeFileSync(path.join(outDir, 'accepted-mdt-runtime.json'), JSON.stringify({
    openMode,
    visibleButtons: dialog.labels,
    component: dialog.component,
    localAssetCount: localAssets.length,
    businessWrites: 'none'
  }, null, 2))
}

;(async () => {
  try {
    await run()
  } catch (error) {
    failure = error
  } finally {
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    if (server) await new Promise(resolve => server.close(resolve))
    const result = failure ? 'failed' : 'passed'
    fs.writeFileSync(path.join(outDir, 'outcomes.json'), JSON.stringify(outcomes, null, 2))
    fs.writeFileSync(path.join(reportDir, 'results.xml'), `<?xml version="1.0" encoding="UTF-8"?><testsuite name="DFHIS-33260" tests="1" failures="${failure ? 1 : 0}"><testcase classname="ui" name="accepted-mdt-readonly">${failure ? '<failure message="UI verification failed"/>' : ''}</testcase></testsuite>\n`)
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({ result, error: failure ? failure.message : null, outcomes }, null, 2))
  }
  if (failure) {
    console.error('E2E FAILED:', failure.message)
    process.exit(1)
  }
  console.log('E2E PASSED', JSON.stringify(outcomes))
})()
