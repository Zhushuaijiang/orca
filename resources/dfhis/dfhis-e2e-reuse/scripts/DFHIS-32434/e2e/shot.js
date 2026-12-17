const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')

const BASE = 'http://localhost:9000'
const CHILD = 'http://localhost:8028'
const SHOT_DIR = path.resolve(__dirname, '../evidence/screenshots')
const cred = fs.readFileSync(path.join(__dirname, '.credentials.env'), 'utf8')
const USER = cred.match(/DFHIS_USER=(.*)/)[1].trim()
const PASS = cred.match(/DFHIS_PASS=(.*)/)[1].trim()
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function shot (page, name) {
  const file = path.join(SHOT_DIR, `DFHIS-32434-${name}.png`)
  await page.screenshot({ path: file })
  console.log('SHOT', file)
}

async function main () {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  const page = await ctx.newPage()
  page.setDefaultTimeout(30000)

  // ---- login main portal ----
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 60000 })
  await page.fill('input[placeholder="请输入账户/账号"]', USER)
  await page.locator('input[placeholder="请输入账户/账号"]').press('Enter')
  await page.fill('input[placeholder="请输入您的密码"]', PASS)
  const appInput = page.locator('input[placeholder="请选择系统"]').first()
  if (!(await appInput.inputValue().catch(() => ''))) {
    await appInput.click(); await sleep(800)
    const opt = page.locator('text=病区医生站').first()
    if (await opt.count()) await opt.click(); await sleep(500)
  }
  await page.locator('button:has-text("登 录")').first().click()
  await page.waitForFunction(`location.pathname.indexOf('/login') === -1`, null, { timeout: 60000 })
  await sleep(6000)

  // pick dept
  if (await page.evaluate(`document.body.innerText.indexOf('选择科室') > -1`)) {
    await page.evaluate(`(() => {
      const items = Array.from(document.querySelectorAll('*')).filter(e => e.children.length === 0 && e.textContent.trim() === '测试住院科室' && e.offsetParent !== null)
      if (items.length) items[0].click()
    })()`)
    await sleep(800)
    await page.evaluate(`(() => {
      const btns = Array.from(document.querySelectorAll('button')).filter(b => b.textContent.trim() === '确定' && b.offsetParent !== null)
      if (btns.length) btns[btns.length - 1].click()
    })()`)
    await sleep(5000)
  }
  console.log('main url=', page.url())

  // ---- extract token/userInfo/props from main page ----
  const boot = await page.evaluate(`(() => {
    const seen = new WeakSet()
    const safe = (v) => JSON.stringify(v, (k, val) => {
      if (val && typeof val === 'object') {
        if (seen.has(val)) return undefined
        seen.add(val)
      }
      if (typeof val === 'function') return undefined
      return val
    })
    const root = document.querySelector('#app').__vue__
    const st = root.$store
    const props = {
      erJiKu: st.state.appInfo && st.state.appInfo.erJiKu,
      activeAppId: st.state.appInfo && st.state.appInfo.activeAppId,
      activeApp: st.getters.activeApp,
      activeCaiDan: null,
      activePatient: null,
      keShiList: st.getters.dangQianYqKs,
      tabsList: [],
      yingYongList: st.state.yingYongList,
      gongZuoZhanXx: st.state.gongZuoZhanXx,
      yuanQuList: st.state.yuanQuList,
      activeYuanQu: st.state.activeYuanQu,
      windowInfo: st.getters.windowInfo,
      yiLiaoZuList: st.state.yiLiaoZuList,
      zhiGongDA: st.state.zhiGongDA,
      caYongHuXx: st.state.caYongHuXx,
      isDfHisLauncherStart: false,
      gymkAddress: '',
      maoDianLx: (st.state.appInfo && st.state.appInfo.maoDianLx) || []
    }
    return JSON.stringify({
      token: sessionStorage.getItem('token'),
      userInfo: sessionStorage.getItem('userInfo'),
      props: JSON.parse(safe(props))
    })
  })()`)
  const bootObj = JSON.parse(boot)
  console.log('token?', !!bootObj.token, 'userInfo?', !!bootObj.userInfo, 'activeApp=', bootObj.props.activeApp && (bootObj.props.activeApp.yingYongMc || bootObj.props.activeApp.yingYongId), 'windowInfo=', JSON.stringify(bootObj.props.windowInfo).slice(0, 100))

  // ---- open child standalone ----
  const page2 = await ctx.newPage()
  page2.setDefaultTimeout(30000)
  page2.on('pageerror', e => console.log('[child pageerror]', (e.stack || String(e)).slice(0, 2000)))
  await page2.goto(`${CHILD}/apps/10/home?mode=previewlite`, { waitUntil: 'domcontentloaded' })
  // wait for entry script to register listener: poll until window.Vue undefined but listener ready - just wait for app.js loaded
  await page2.waitForFunction(`!!document.querySelector('#micro-app')`, null, { timeout: 60000 })
  await sleep(12000) // webpack bundle eval
  // 独立运行时 loadWebBui 会误判 bui 地址为自身 /apps/00/，用内置调试开关指向真实 bui dev server
  // ysz_isCross 强制保持跨域调试模式，避免 DFhelper 代理在 window.top===window 下自递归爆栈
  await page2.evaluate(`sessionStorage.setItem('buiDebuggerUrl', 'http://localhost:8034'); window.ysz_isCross = true`)

  // post mounted
  await page2.evaluate(`window.postMessage(${JSON.stringify({ type: 'mounted', token: bootObj.token, userInfo: bootObj.userInfo, props: bootObj.props })}, '*')`)
  console.log('posted mounted')
  // wait child vue mount
  let mounted = false
  for (let i = 0; i < 30; i++) {
    mounted = await page2.evaluate(`(() => { const ma = document.querySelector('#micro-app'); return !!(ma && ma.__vue__) })()`).catch(() => false)
    if (mounted) break
    await sleep(2000)
  }
  console.log('child vue mounted:', mounted)
  if (!mounted) {
    await shot(page2, 'debug-child-not-mounted')
    throw new Error('child did not mount')
  }

  // route to antimicrobialExUse
  await page2.evaluate(`window.postMessage({ type: 'route', fullPath: '/antimicrobialExUse?mode=previewlite' }, '*')`)
  console.log('posted route')
  let pageReady = false
  for (let i = 0; i < 30; i++) {
    pageReady = await page2.evaluate(`document.body.innerText.indexOf('申请时间') > -1 && !!document.querySelector('.dx-datagrid')`).catch(() => false)
    if (pageReady) break
    await sleep(2000)
  }
  console.log('antimicrobial page ready:', pageReady, 'url=', page2.url())
  if (!pageReady) {
    await shot(page2, 'debug-page-not-ready')
    throw new Error('antimicrobial page not ready')
  }
  await sleep(5000) // let initial query finish

  // widen date range and search via page component
  const setRes = await page2.evaluate(`(() => {
    const grid = document.querySelector('.dx-datagrid')
    let el = grid
    while (el && !el.__vue__) el = el.parentElement
    let vm = el && el.__vue__
    while (vm && !(vm.formData && Array.isArray(vm.formData.dateRange))) vm = vm.$parent
    if (!vm) return 'no-formData'
    vm.formData.dateRange = ['2024-01-01 00:00:00', vm.formData.dateRange[1]]
    vm.searchTableData()
    return 'ok'
  })()`)
  console.log('set dateRange:', setRes)
  await sleep(6000)

  const rowsInfo = await page2.evaluate(`(() => {
    const rows = Array.from(document.querySelectorAll('.dx-datagrid-rowsview .dx-data-row'))
    return rows.map(r => {
      const cells = Array.from(r.querySelectorAll('td')).map(td => td.textContent.trim())
      return { no: cells[0], status: cells[1], name: cells[4], start: cells[5] }
    })
  })()`)
  console.log('rows:', JSON.stringify(rowsInfo))
  if (!rowsInfo.length) {
    await shot(page2, 'debug-empty-grid')
    throw new Error('grid empty')
  }

  async function focusRow (idx) {
    await page2.evaluate(`(() => {
      document.querySelectorAll('.df-utils-message-wrapper,.el-message,.v-modal').forEach(e => e.remove())
      const rows = document.querySelectorAll('.dx-datagrid-rowsview .dx-data-row')
      const r = rows[${idx}]
      if (!r) return
      const td = r.querySelectorAll('td')[4] || r.querySelector('td')
      td.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      td.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      td.click()
    })()`)
    await sleep(1200)
    return page2.evaluate(`(() => {
      const focused = document.querySelector('.dx-datagrid-rowsview .dx-row-focused')
      if (!focused) return { focused: false }
      const btns = Array.from(focused.querySelectorAll('.df-button--text')).map(b => {
        const cs = getComputedStyle(b.querySelector('span') || b)
        return { text: b.textContent.trim(), disabled: b.classList.contains('is-disabled'), color: cs.color }
      })
      const normalRow = document.querySelector('.dx-datagrid-rowsview .dx-data-row:not(.dx-row-focused)')
      const normalBtns = normalRow ? Array.from(normalRow.querySelectorAll('.df-button--text')).map(b => {
        const cs = getComputedStyle(b.querySelector('span') || b)
        return { text: b.textContent.trim(), disabled: b.classList.contains('is-disabled'), color: cs.color }
      }) : []
      return { focused: true, status: focused.querySelectorAll('td')[1] && focused.querySelectorAll('td')[1].textContent.trim(), btns, normalBtns }
    })()`)
  }

  const idxAudited = rowsInfo.findIndex(r => r.status === '审批通过' || r.status === '审批不通过')
  const idxUnaudited = rowsInfo.findIndex(r => r.status === '未审核')
  console.log('idxAudited=', idxAudited, 'idxUnaudited=', idxUnaudited)

  if (idxAudited >= 0) {
    console.log('audited row:', JSON.stringify(await focusRow(idxAudited)))
    await shot(page2, 'focused-audited-row')
  }
  if (idxUnaudited >= 0) {
    console.log('unaudited row:', JSON.stringify(await focusRow(idxUnaudited)))
    await shot(page2, 'focused-unaudited-row')
  } else {
    console.log('NO unaudited row in list')
  }

  await browser.close()
}
main().catch(e => { console.error('FATAL', e.message); process.exit(1) })
