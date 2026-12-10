// DFHIS-32969 检验检查结果浏览 键盘上下键右侧联动 —— 151 壳 + 本地 8030 灰度挂载验证
// 复用 dfhis-e2e-reuse 登录链（harness 同款），frame 级断言不经 openUrl。
// 断言：t1(首行) -> ArrowDown -> t2 -> ArrowDown -> t3 -> ArrowUp -> t4 -> 鼠标点首行 -> t5
const { chromium } = require('playwright-core')

const OUT = __dirname + '/shots'
const log = (...a) => process.stderr.write(new Date().toISOString().slice(11, 19) + ' ' + a.join(' ') + '\n')
const readTitle = `(() => { const el = document.querySelector('.jian-yan-detail-wrapper .left-line__group'); const rows = document.querySelectorAll('.dx-data-row'); return { title: el ? el.innerText.replace(/\\s+/g,' ').trim() : null, rows: rows.length } })()`

async function dispatchClickByText (context, text) {
  const pages = context.pages()
  for (const p of pages) {
    const ok = await p.evaluate(t => {
      const all = Array.from(document.querySelectorAll('td, div, span, tr, li'))
      const els = all.filter(e => e.offsetParent !== null && (e.innerText || '').includes(t))
      const el = els.find(e => !Array.from(e.children).some(c => (c.innerText || '').includes(t)))
      if (!el) return false
      el.scrollIntoView({ block: 'center' })
      for (const type of ['mousedown', 'mouseup', 'click']) {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true }))
      }
      return true
    }, text).catch(() => false)
    if (ok) return true
  }
  return false
}

;(async () => {
  require('fs').mkdirSync(OUT, { recursive: true })
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  // grayDebug：壳按 sessionStorage 从本地加载 df-web-zhuyuanysz
  await context.addInitScript(() => {
    try {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-zhuyuanysz', '//127.0.0.1:8030')
    } catch (e) {}
  })
  // 子应用 /api 代理写死预发网关，改写回 151 同源
  await context.route('**/127.0.0.1:8030/api/**', route => {
    const url = route.request().url().replace('127.0.0.1:8030/api', '192.168.1.151:8015/api')
    route.continue({ url })
  })

  const page = await context.newPage()
  page.setDefaultTimeout(60000)
  const errors = []
  page.on('pageerror', err => errors.push(String(err).slice(0, 200)))

  // ---- 登录（harness 同款流程）----
  await page.goto('http://192.168.1.151:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  const loginInputs = page.locator('input')
  await loginInputs.nth(0).fill(process.env.E2E_ACCOUNT || 'DBA')
  await loginInputs.nth(1).fill(process.env.E2E_PASSWORD)
  await loginInputs.nth(2).click()
  await page.waitForTimeout(2000)
  await page.getByText('病区医生站', { exact: false }).first().click()
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  // 科室弹窗可能不出现（账号已记忆科室），可见才点
  const deptBtn = page.getByText('测试住院科室', { exact: true }).first()
  const deptVisible = await deptBtn.isVisible({ timeout: 30000 }).catch(() => false)
  if (deptVisible) {
    await deptBtn.click()
    await page.getByRole('button', { name: '确定' }).click().catch(() => {})
    log('科室弹窗已处理')
  } else {
    log('科室弹窗未出现（沿用已选科室）')
  }
  log('登录完成，等落地')
  await page.waitForTimeout(12000)

  // ---- 菜单打开目标页 ----
  if (!(await dispatchClickByText(context, '菜单'))) throw new Error('菜单按钮未命中')
  await page.waitForTimeout(2500)
  await page.screenshot({ path: OUT + '/probe-menu-open.png' })
  if (!(await dispatchClickByText(context, '检验检查结果浏览'))) throw new Error('菜单项未命中')
  await page.waitForTimeout(8000)
  await page.screenshot({ path: OUT + '/probe-after-item-click.png' })
  process.stderr.write('FRAMES: ' + page.frames().map(f => f.url().slice(0, 90)).join(' | ') + '\n')
  log('菜单项已点击，等工作 frame')
  // ---- 定位子应用 frame（qiankun 同源则主文档即可见）----
  let wf = null
  const deadline = Date.now() + 240000
  const withTimeout = (pr, ms) => Promise.race([pr, new Promise(r => setTimeout(() => r(false), ms))])
  while (Date.now() < deadline && !wf) {
    for (const f of page.frames()) {
      if ((f.url() || '').startsWith('chrome-error')) continue
      const hit = await withTimeout(f.evaluate(() => (document.body.innerText || '').includes('申请单状态')), 5000).catch(() => false)
      if (hit) { wf = f; break }
    }
    if (!wf) await page.waitForTimeout(2000)
  }
  if (!wf) throw new Error('工作 frame 未找到（申请单状态）')
  log('工作 frame:', wf.url().slice(0, 110))

  await wf.getByText('开单日期').first().waitFor({ timeout: 60000 })
  await page.waitForTimeout(3000)
  // 处理「选择科室」上下文弹窗（页面级，dispatch 点击行 + 确定）
  for (let i = 0; i < 6; i++) {
    const handled = await page.evaluate(() => {
      const dlg = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper, .df-dialog, .el-dialog')]
        .find(d => d.offsetParent !== null && (d.innerText || '').includes('选择科室'))
      if (!dlg) return false
      const row = [...dlg.querySelectorAll('tr, li, div, span')]
        .find(e => e.children.length === 0 && (e.innerText || '').trim() === '测试住院科室')
      if (row) row.click()
      const ok = [...dlg.querySelectorAll('button')].find(b => (b.innerText || '').trim() === '确定')
      if (ok) ok.click()
      return !!(row && ok)
    }).catch(() => false)
    if (handled) { log('科室上下文弹窗已处理'); break }
    await page.waitForTimeout(2000)
  }
  await page.waitForTimeout(5000)
  await page.screenshot({ path: OUT + '/00-page-opened.png' })

  // ---- 放宽日期范围到三个月（默认一周内 151 无数据）----
  const setDate = async (placeholder, value) => {
    const inp = wf.locator('input[placeholder="' + placeholder + '"]').first()
    await inp.click({ force: true, timeout: 10000 })
    await inp.fill('')
    await inp.type(value, { delay: 40 })
    await inp.press('Enter')
    await page.waitForTimeout(800)
  }
  await setDate('开始日期', '2026-01-01')
  await setDate('结束日期', '2026-11-01')
  log('日期范围已放宽')

  // ---- 筛选申请单状态=已审核（有报告的行，右侧才会渲染检验报告单标题）----
  const ztInput = wf.locator('input[placeholder="状态可以多选"]').first()
  await ztInput.click({ force: true, timeout: 10000 })
  await page.waitForTimeout(1200)
  const optClicked = await wf.evaluate(() => {
    const items = [...document.querySelectorAll('li, .df-select-dropdown__item, .el-select-dropdown__item')]
      .filter(e => e.offsetParent !== null && (e.innerText || '').trim() === '已审核')
    if (!items.length) return false
    items[0].click()
    return true
  }).catch(() => false)
  log('状态筛选已审核:', optClicked)
  await page.waitForTimeout(800)
  // 收起下拉再查询
  await page.mouse.click(1200, 300)
  await page.waitForTimeout(600)

  // ---- 查询 ----
  const apiCalls = []
  page.on('response', r => { if (r.url().includes('/api/') || r.url().includes('JianYan')) apiCalls.push(r.status() + ' ' + r.url().slice(-80)) })
  await wf.getByRole('button', { name: '查询' }).first().click({ timeout: 30000, force: true })
  await page.waitForTimeout(12000)
  await page.screenshot({ path: OUT + '/diag-after-query.png' })
  const pagerText = await wf.evaluate(() => { const el = document.querySelector('.df-pagination, .el-pagination'); const body = (document.body.innerText || ''); const m = body.match(/共\s*\d+\s*条/); return { pager: el ? el.innerText.replace(/\s+/g, ' ').slice(0, 80) : null, total: m ? m[0] : null } }).catch(e => String(e).slice(0, 100))
  process.stderr.write('PAGER: ' + JSON.stringify(pagerText) + '\nAPI: ' + apiCalls.slice(-8).join(' | ') + '\n')
  await wf.locator('.dx-data-row').first().waitFor({ timeout: 90000 })
  await page.waitForTimeout(4000)
  const reads = {}
  const grab = async key => { reads[key] = await wf.evaluate(readTitle); log(key, JSON.stringify(reads[key])) }
  await grab('t1')
  await page.screenshot({ path: OUT + '/01-initial-first-row.png' })

  // 键盘：先点表格内单元格聚焦（frame 内点击），再顶层键盘
  const cell = wf.locator('.dx-data-row td').first()
  await cell.click({ force: true, timeout: 15000 }).catch(e => log('cell click warn:', String(e).slice(0, 80)))
  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(1500)
  await grab('t2')
  await page.screenshot({ path: OUT + '/02-keyboard-arrowdown-1.png' })

  await page.keyboard.press('ArrowDown')
  await page.waitForTimeout(1500)
  await grab('t3')
  await page.screenshot({ path: OUT + '/03-keyboard-arrowdown-2.png' })

  await page.keyboard.press('ArrowUp')
  await page.waitForTimeout(1500)
  await grab('t4')
  await page.screenshot({ path: OUT + '/04-keyboard-arrowup.png' })

  // 鼠标回归：点首行
  await wf.locator('.dx-data-row').first().click({ force: true, timeout: 15000 })
  await page.waitForTimeout(1500)
  await grab('t5')
  await page.screenshot({ path: OUT + '/05-mouse-click-first-row.png' })

  console.log('RESULT=' + JSON.stringify({ reads, pageErrors: errors }))
  await browser.close()
})().catch(e => { console.error('FATAL:', String(e).slice(0, 300)); process.exit(1) })
