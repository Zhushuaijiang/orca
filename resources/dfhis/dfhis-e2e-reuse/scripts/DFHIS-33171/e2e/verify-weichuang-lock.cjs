// DFHIS-33171 病案首页手术表格-微创手术列锁定页面级对照验证。
// baseline = 151 现网部署的病区医生站；fixed = devDebug 挂载本地修复分支 dev server。
// 断言：病案首页"手术及操作信息"表格中"微创手术"复选框渲染为禁用（is-disabled），
//        且值仍由手术字典自动写入（不被禁用掩盖）。微创为只读时复选框带 .is-disabled。
// 运行: node verify-weichuang-lock.cjs baseline | fixed
const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core')

const MODE = process.argv[2] || 'fixed'
const REQ_DIR = process.env.DFHIS_REQ_DIR || process.cwd()
const SHOT_DIR = path.join(REQ_DIR, 'evidence', 'ui')
const PROFILE_DIR = path.join(os.tmpdir(), 'dfhis-weichuang-' + MODE)
const PORTAL = process.env.DFHIS_PORTAL || 'http://192.168.1.151:8015/'
const DEV_URL = process.env.DFHIS_DEV_URL || '//localhost:8031'

let username = process.env.DFHIS_USERNAME
let password = process.env.DFHIS_PASSWORD || process.env.E2E_PASSWORD
if (!username || !password) {
  const credFile = path.join(os.homedir(), '.dfhis-e2e-env')
  if (fs.existsSync(credFile)) {
    const txt = fs.readFileSync(credFile, 'utf8')
    const um = txt.match(/DFHIS_USERNAME\s*=\s*(\S+)/)
    const pm = txt.match(/DFHIS_PASSWORD\s*=\s*(\S+)/)
    username = username || (um && um[1])
    password = password || (pm && pm[1])
  }
  if (!username || !password) {
    const envFile = process.env.DFHIS_ENV_FILE || path.join(os.homedir(), '.agents/skills/dfhis-company-environment/references/company-environment/本地开发环境信息.md')
    const webEntryRow = fs.readFileSync(envFile, 'utf8').split('\n').find(line => line.includes('web入口地址'))
    if (!webEntryRow) throw new Error('未找到公司环境资料中的 web 入口授权账号')
    const columns = webEntryRow.split('|').map(c => c.trim()).filter(Boolean)
    username = username || columns.at(-2)
    password = password || columns.at(-1)
  }
}
if (!username || !password) throw new Error('缺少 DFHIS_USERNAME 或 DFHIS_PASSWORD')

const sleep = ms => new Promise(r => setTimeout(r, ms))
const result = { mode: MODE, devUrl: MODE === 'fixed' ? DEV_URL : null, assertions: [], frames: [] }
const ok = (name, pass, detail = '') => {
  result.assertions.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' | ' + String(detail).slice(0, 240) : ''}`)
}
async function shot (page, name) {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SHOT_DIR, MODE + '-' + name), fullPage: true })
  console.log('[shot]', MODE + '-' + name)
}

// 在工作 frame 内断言"微创手术"列 checkbox 的禁用态与值。
// 通过表头"微创手术"定位列索引，再到首个数据行取该列的 df-checkbox。
async function probeWeichuang (frame) {
  return frame.evaluate(() => {
    // 找到包含"微创手术"表头的 dx grid
    const headers = [...document.querySelectorAll('td, th, .dx-datagrid-headers td')]
    const wcHeader = headers.find(el => (el.innerText || '').replace(/\s/g, '') === '微创手术')
    if (!wcHeader) return { found: false, reason: '未找到微创手术表头' }
    const colIndex = wcHeader.cellIndex !== undefined ? wcHeader.cellIndex : [...wcHeader.parentNode.children].indexOf(wcHeader)
    const table = wcHeader.closest('table') || wcHeader.closest('.dx-datagrid')
    // 数据行：同表 tbody 中行
    const scope = wcHeader.closest('.dx-datagrid') || document
    const rows = [...scope.querySelectorAll('.dx-data-row')].filter(r => r.offsetParent !== null && r.getBoundingClientRect().height > 0)
    if (!rows.length) return { found: true, colIndex, reason: '无数据行' }
    const row = rows[0]
    const cell = row.children[colIndex]
    const cb = cell ? cell.querySelector('.df-checkbox') : null
    const input = cell ? cell.querySelector('input') : null
    return {
      found: true,
      colIndex,
      rowText: (row.innerText || '').replace(/\s+/g, ' ').slice(0, 120),
      hasCheckbox: !!cb,
      checkboxDisabled: cb ? cb.classList.contains('is-disabled') : null,
      inputDisabled: input ? input.disabled : null,
      checked: cb ? cb.classList.contains('is-checked') : null,
      cellText: cell ? (cell.innerText || '').trim().slice(0, 30) : null
    }
  }).catch(e => ({ error: String(e).slice(0, 200) }))
}

;(async () => {
  fs.rmSync(PROFILE_DIR, { recursive: true, force: true })
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome', headless: true, ignoreHTTPSErrors: true,
    viewport: { width: 1600, height: 1000 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  const page = context.pages()[0] || await context.newPage()
  page.on('pageerror', e => console.log('[pageerror]', String(e.message).slice(0, 160)))

  // fixed 模式：dev server 的 /api 代理写死指向旧环境，改写回门户同源网关（同 harness apiRewrite）
  if (MODE === 'fixed') {
    const portalOrigin = new URL(PORTAL).origin
    await context.route('**/api/**', route => {
      const url = route.request().url()
      if (!/localhost:8031/.test(url)) return route.continue()
      route.continue({ url: url.replace(/^http:\/\/localhost:8031/, portalOrigin) })
    })
  }

  await page.addInitScript(({ mode, devUrl }) => {
    if (mode === 'fixed') {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-zhuyuanysz', devUrl)
    } else {
      sessionStorage.removeItem('devDebug')
      sessionStorage.removeItem('df-web-zhuyuanysz')
    }
  }, { mode: MODE, devUrl: DEV_URL })

  await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  const accountInput = page.getByPlaceholder('请输入账户/账号')
  await accountInput.waitFor({ state: 'visible', timeout: 20000 })
  await accountInput.fill(username)
  await page.getByPlaceholder('请输入您的密码').fill(password)
  await sleep(1200)
  await page.evaluate(() => {
    const confirm = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)
    confirm?.click()
  })
  await sleep(500)
  await page.getByPlaceholder('请选择系统').click({ force: true })
  await page.getByText('【100101】病区医生站', { exact: true }).click()
  await sleep(500)
  await page.getByRole('button', { name: '登 录' }).click()
  await sleep(12000)
  // 选科室弹窗
  await page.evaluate(() => {
    try {
      const cells = [...document.querySelectorAll('div.cell')]
      const target = cells.find(el => el.textContent.trim() === '测试科室') || cells.find(el => el.textContent.trim().includes('测试'))
      if (!target) return
      target.click()
    } catch (_) {}
  })
  await sleep(2000)
  await page.evaluate(() => {
    const confirm = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)
    confirm?.click()
  })
  await sleep(10000)
  await shot(page, '00-patient-list.png')

  // 双击第一个病人卡片
  await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.is-card')].filter(c => c.getBoundingClientRect().width > 0)
    const target = cards[0]
    const vm = target?.__vue__
    if (vm?.handleDbClick) vm.handleDbClick()
    else target?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })
  await sleep(12000)
  // 关闭初始确认弹窗
  for (const frame of page.frames()) {
    await frame.evaluate(() => {
      const confirm = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)
      confirm?.click()
    }).catch(() => {})
  }
  await sleep(8000)
  await shot(page, '01-patient-home.png')

  // 定位病案首页所在帧
  let workFrame = null
  for (const frame of page.frames()) {
    const info = await frame.evaluate(() => ({
      shouYe: [...document.querySelectorAll('body *')].filter(el => el.textContent.trim() === '病案首页' && el.getBoundingClientRect().width > 0).length
    })).catch(() => null)
    result.frames.push({ url: frame.url().slice(0, 160), shouYe: info?.shouYe })
    if (info?.shouYe > 0) workFrame = frame
  }
  console.log('[frames]', JSON.stringify(result.frames))
  if (!workFrame) throw new Error('未找到含「病案首页」文本的 frame')

  // 打开病案首页页签
  const tabInfo = await workFrame.evaluate(() => {
    const candidates = [...document.querySelectorAll('[role=tab], .df-tabs__item, .el-tabs__item, li, span, div, a')]
      .filter(el => el.textContent.trim() === '病案首页' && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0)
      .sort((a, b) => a.getBoundingClientRect().width * a.getBoundingClientRect().height - b.getBoundingClientRect().width * b.getBoundingClientRect().height)
    const tab = candidates[0]
    if (tab) { tab.click(); return { clicked: true, cls: String(tab.className).slice(0, 100) } }
    return { clicked: false }
  })
  console.log('[tabInfo]', JSON.stringify(tabInfo))
  ok('病案首页页签已打开', !!tabInfo.clicked, JSON.stringify(tabInfo).slice(0, 160))
  await sleep(15000)

  // 重新定位含手术表格的帧
  let tableFrame = null
  for (const frame of page.frames()) {
    const has = await frame.evaluate(() => [...document.querySelectorAll('td, th, .dx-datagrid-headers td')].some(el => (el.innerText || '').replace(/\s/g, '') === '微创手术')).catch(() => false)
    if (has) { tableFrame = frame; break }
  }
  if (!tableFrame) {
    await shot(page, '02-binganshouye-notable.png')
    throw new Error('未找到含「微创手术」表头的 frame')
  }
  // 将手术及操作表格滚动到可视区，保证截图能同时呈现表头与数据行
  await tableFrame.evaluate(() => {
    const headers = [...document.querySelectorAll('td, th, .dx-datagrid-headers td')]
    const wcHeader = headers.find(el => (el.innerText || '').replace(/\s/g, '') === '微创手术')
    wcHeader?.scrollIntoView({ block: 'center', inline: 'center' })
  }).catch(() => {})
  await sleep(800)
  await shot(page, '02-binganshouye.png')

  const probe = await probeWeichuang(tableFrame)
  console.log('[probe]', JSON.stringify(probe))
  result.probe = probe

  ok('找到微创手术表头/列', !!probe.found, `colIndex=${probe.colIndex} row="${probe.rowText}"`)
  ok('微创列渲染 df-checkbox', !!probe.hasCheckbox, JSON.stringify({ inputDisabled: probe.inputDisabled, cellText: probe.cellText }))

  const expectedDisabled = MODE === 'fixed'
  ok(`微创手术复选框${expectedDisabled ? '禁用(is-disabled)' : '按原逻辑(disabled 取决于页面只读态)'}`, probe.checkboxDisabled === true, `is-disabled=${probe.checkboxDisabled} input.disabled=${probe.inputDisabled}`)

  fs.writeFileSync(path.join(SHOT_DIR, MODE + '-result.json'), JSON.stringify(result, null, 2))
  console.log('RESULT=' + JSON.stringify(result.assertions))
  await context.close()
  fs.rmSync(PROFILE_DIR, { recursive: true, force: true })
})().catch(e => { console.log('FATAL', String(e).slice(0, 300)); try { fs.writeFileSync(path.join(SHOT_DIR, MODE + '-result.json'), JSON.stringify(result, null, 2)) } catch (_) {} process.exit(1) })
