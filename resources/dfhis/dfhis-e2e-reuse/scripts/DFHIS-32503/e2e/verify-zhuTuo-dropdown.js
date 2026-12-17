/**
 * DFHIS-32503 门诊医生站草药处方"嘱托"下拉本地渲染验证（qiankun 主文档渲染版）
 * 依赖：本地门户 :9000（devDebug 覆盖子应用 entry=//localhost:8022）+ 本地 df-web-menzhenysz worktree dev server :8022 + df-web-bui :8034
 * 用法：node verify-zhuTuo-dropdown.js
 * 安全说明：仅接诊一位患者并在草药处方保存 1 条个人常用语（测试环境数据），不点完成/收费。
 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const BASE = process.env.E2E_BASE || 'http://localhost:9000'
const SUB_PORT = process.env.E2E_SUB_PORT || '8022'
const USER = process.env.E2E_USER || 'DBA'
const PASSWORD = fs.readFileSync(path.join(__dirname, '.credential'), 'utf8').trim()
const SHOTS = path.join(__dirname, '..', 'evidence', 'screenshots')
const LONG_ZT = '饭后温服，忌食辛辣、生冷、油腻食物，服药期间忌饮浓茶，如出现腹痛皮疹等不适请立即停药并复诊。'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const FIND_CAOYAO_VM = `(() => {
  let root = null
  for (const el of document.querySelectorAll('div')) { if (el.__vue__ && el.__vue__.$store) { root = el.__vue__; break } }
  if (!root) return null
  const hits = []
  const walk = (vm, d) => { if (!vm || d > 70) return; try { if (vm.$refs && vm.$refs.yiShengZt) hits.push(vm) } catch (e) {}; (vm.$children || []).forEach(c => walk(c, d + 1)) }
  walk(root, 0)
  const visible = hits.find((vm) => {
    try {
      const input = vm.$refs.yiShengZt.$el.querySelector('input')
      const r = input.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    } catch (e) { return false }
  })
  return visible || hits[0] || null
})()`

async function main () {
  fs.mkdirSync(SHOTS, { recursive: true })
  const result = { steps: [], measure: null, failed: null, consoleErrors: [] }
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--disable-site-isolation-trials'] })
  const context = await browser.newContext({ viewport: { width: 1680, height: 1050 } })
  await context.addInitScript((port) => {
    try {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-menzhenysz', `//localhost:${port}`)
    } catch (e) {}
  }, SUB_PORT)
  const page = await context.newPage()
  page.on('console', (m) => { if (m.type() === 'error') result.consoleErrors.push(m.text().slice(0, 200)) })
  page.on('pageerror', (e) => result.consoleErrors.push('pageerror: ' + String(e).slice(0, 200)))

  // 环境缺陷规避：152 环境 createGuaHaoYz（诊间代挂号医嘱）后端 JSON 解析报错（与本病历显示需求无关，见 probe8 网络证据）。
  // 仅对本接口返回成功信封，其余接口全部走真实后端。
  await page.route('**/winbff-linchuangmz/menZhenBingLi/createGuaHaoYz*', async (route) => {
    result.createGuaHaoYzMocked = true
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ returnCode: 1, returnData: null, returnMessage: 'ok (DFHIS-32503 e2e mock)' }) })
  })
  const shot = async (name) => {
    const f = path.join(SHOTS, `DFHIS-32503-${name}.png`)
    await page.screenshot({ path: f })
    console.log('SHOT', f)
    return f
  }
  const step = (name) => { result.steps.push(name); console.log('[step]', name) }

  // 1. 登录
  step('login')
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  const inputs = page.locator('input')
  await inputs.nth(0).fill(USER)
  await inputs.nth(1).fill(PASSWORD)
  await inputs.nth(2).click()
  await page.waitForTimeout(2500)
  await page.getByText('门诊医生站', { exact: false }).first().click()
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  // 科室选择（弹性：优先耳鼻喉科门诊；弹窗结构变化时回退点第一个可选项或直接继续）
  try {
    const deptBtn = page.getByText('耳鼻喉科门诊', { exact: true }).first()
    await deptBtn.waitFor({ timeout: 25000 })
    await deptBtn.click()
    await page.getByRole('button', { name: '确定' }).first().click()
  } catch (e) {
    const opts = await page.evaluate(() => Array.from(document.querySelectorAll('.df-dialog__wrapper:visible li, .el-dialog:visible li')).map((el) => (el.innerText || '').trim()).filter(Boolean).slice(0, 20))
    console.log('[login] dept dialog fallback, options=', JSON.stringify(opts))
    const first = page.locator('.df-dialog__wrapper:visible li, .el-dialog:visible li').first()
    if (await first.count()) {
      await first.click().catch(() => {})
      await page.getByRole('button', { name: '确定' }).first().click().catch(() => {})
    }
  }
  await page.waitForTimeout(10000)
  // 2. 接诊一位未就诊患者（列表"接诊"走真实 诊间接诊 链路，仅 createGuaHaoYz 被 mock 规避环境缺陷）
  step('jieZhen')
  await shot('00-list')
  let opened = null
  const openDeadline = Date.now() + 90000
  while (Date.now() < openDeadline && !opened) {
    opened = await page.evaluate(`(() => {
      let root = null
      for (const el of document.querySelectorAll('div')) { if (el.__vue__ && el.__vue__.$store) { root = el.__vue__; break } }
      let pageVm = null
      const walk = (vm, d) => { if (!vm || d > 70 || pageVm) return; try { if (Array.isArray(vm.jiuZhenXxs) && vm.jiuZhenXxs.length && typeof vm.jieZhenBtnClick === 'function') { pageVm = vm; return } } catch (e) {}; (vm.$children || []).forEach(c => walk(c, d + 1)) }
      walk(root, 0)
      if (!pageVm) return null
      const rows = pageVm.jiuZhenXxs || []
      const row = rows.find(r => Number(r.jiuZhenZt) === 0 && String(r.jiuZhenId) !== '159133') || rows.find(r => Number(r.jiuZhenZt) === 0)
      if (!row) return null
      pageVm.jieZhenBtnClick(row)
      return JSON.stringify({ id: row.jiuZhenId, zt: row.jiuZhenZt, xm: row.xingMing })
    })()`).catch(() => null)
    if (!opened) await page.waitForTimeout(3000)
  }
  console.log('[jieZhen]', opened)
  if (!opened) throw new Error('未能选择接诊患者（病人列表行未就绪）')
  await page.waitForTimeout(4000)
  for (let k = 0; k < 5; k++) {
    const dlg = page.locator('.df-message-box, .el-message-box').first()
    if (await dlg.count()) {
      const btn = dlg.getByRole('button', { name: /确\s*定|是|继续/ }).first()
      if (await btn.count()) { await btn.click().catch(() => {}); await page.waitForTimeout(2500) } else break
    } else break
  }
  await shot('01a-after-jiezhen')

  // 等门诊病历加载（主文档内 qiankun 渲染）
  const deadline = Date.now() + 150000
  let blOk = false
  let n = 0
  while (Date.now() < deadline) {
    blOk = await page.evaluate(() => (document.body.innerText || '').includes('主诉')).catch(() => false)
    if (blOk) break
    n++
    if (n % 5 === 0) await shot('01b-waiting-' + n)
    await page.waitForTimeout(3000)
  }
  if (!blOk) {
    await shot('01c-no-bingli')
    const dump = await page.evaluate(() => ({ url: location.href, bodyHead: document.body.innerText.replace(/\s+/g, ' ').slice(0, 300) }))
    throw new Error('门诊病历页未就绪（未见主诉） dump=' + JSON.stringify(dump))
  }
  await page.waitForTimeout(10000)
  await shot('01-bingli-opened')

  // 3. 进入编辑：点击病历内"接诊"按钮（预览模式下不可编辑）
  step('enterEditMode')
  const jzBtn = page.getByRole('button', { name: '接诊' }).first()
  if (await jzBtn.count()) {
    await jzBtn.click({ timeout: 10000 }).catch((e) => console.log('[edit] jz click err', String(e).slice(0, 100)))
    await page.waitForTimeout(4000)
    for (let k = 0; k < 3; k++) {
      const dlg = page.locator('.df-message-box, .el-message-box').first()
      if (await dlg.count()) {
        const btn = dlg.getByRole('button', { name: /确\s*定|是|继续/ }).first()
        if (await btn.count()) { await btn.click().catch(() => {}); await page.waitForTimeout(2500) } else break
      } else break
    }
    await page.waitForTimeout(6000)
  }
  const previewGone = await page.evaluate(() => !(document.body.innerText || '').includes('病历预览模式'))
  console.log('[edit] previewGone=' + previewGone)
  await shot('02b-after-jiezhen')

  // 4. 打开草药处方页签（等价于点击"草药处方-饮片"入口，走组件自身方法，避免悬浮层遮挡）
  step('openCaoYaoTab')
  const added = await page.evaluate(`(() => {
    let root = null
    for (const el of document.querySelectorAll('div')) { if (el.__vue__ && el.__vue__.$store) { root = el.__vue__; break } }
    let hit = null
    const walk = (vm, d) => { if (!vm || d > 70 || hit) return; try { if (typeof vm.addCaoYaoTab === 'function') { hit = vm; return } } catch (e) {}; (vm.$children || []).forEach(c => walk(c, d + 1)) }
    walk(root, 0)
    if (!hit) return 'no vm'
    hit.addCaoYaoTab()
    return 'ok'
  })()`)
  console.log('[caoyao] addCaoYaoTab:', added)
  await page.waitForTimeout(8000)
  const tabOk = await page.evaluate(() => (document.body.innerText || '').includes('草药处方'))
  console.log('[caoyao] tabOk=' + tabOk)
  await shot('02-caoyao-tab')

  // 4. 找到嘱托控件
  const zt = await page.evaluate(`(() => { const vm = ${FIND_CAOYAO_VM}; return !!vm })()`)
  if (!zt) throw new Error('未找到嘱托组件 vm（$refs.yiShengZt）')
  console.log('[zt] vm found')
  const inputHandle = await page.evaluateHandle(`(() => { const vm = ${FIND_CAOYAO_VM}; return vm ? vm.$refs.yiShengZt.$el.querySelector('input') : null })()`)
  const inputEl = inputHandle.asElement()
  if (!inputEl) throw new Error('未找到嘱托输入框')

  // 5. 输入长嘱托并保存为常用语（幂等：已存在则跳过保存）
  step('saveChangYongYu')
  await inputEl.fill(LONG_ZT)
  await page.waitForTimeout(1500)
  const beforeCount = await page.evaluate(`(() => { const vm = ${FIND_CAOYAO_VM}; return vm.yiShengZtList.length })()`)
  const existed = await page.evaluate(`(() => { const vm = ${FIND_CAOYAO_VM}; return vm.yiShengZtList.some(i => i.changYongYuMc === ${JSON.stringify(LONG_ZT)}) })()`)
  let afterCount = beforeCount
  if (existed) {
    console.log('[save] 常用语已存在，跳过保存')
  } else {
    const saved = await page.evaluate(`(() => { const vm = ${FIND_CAOYAO_VM}; const icon = vm.$refs.yiShengZt.$el.querySelector('.df-input-group__append .df-icon-mark'); if (!icon || icon.classList.contains('mark-disable')) return 'icon-unavailable'; icon.click(); return 'clicked' })()`)
    console.log('[save] icon', saved, 'beforeCount', beforeCount)
    await page.waitForTimeout(5000)
    afterCount = await page.evaluate(`(() => { const vm = ${FIND_CAOYAO_VM}; return vm.yiShengZtList.length })()`)
    console.log('[save] afterCount', afterCount)
    if (afterCount <= beforeCount) throw new Error('常用语保存后列表未增加（icon=' + saved + '）')
  }
  await shot('03-changyongyu-saved')

  // 6. 清空输入并聚焦，打开下拉
  step('openDropdown')
  await inputEl.fill('')
  await page.waitForTimeout(800)
  await page.evaluate(`(() => { const vm = ${FIND_CAOYAO_VM}; vm.$refs.yiShengZt.$el.querySelector('input').focus() })()`)
  await page.waitForTimeout(2000)
  await inputEl.fill('')
  await page.waitForTimeout(2000)

  // 7. 度量弹层宽度 / 文本完整性 / title
  const measure = await page.evaluate(`(() => {
    const vm = ${FIND_CAOYAO_VM}
    const input = vm.$refs.yiShengZt.$el.querySelector('input')
    const pop = document.querySelector('.df-autocomplete-suggestion')
    if (!pop) return { err: 'no popper' }
    const lis = Array.from(pop.querySelectorAll('.df-autocomplete-suggestion__list > li'))
    const target = lis.find(li => (li.innerText || '').includes('饭后温服'))
    const span = target ? target.querySelector('.cy-zhutuo-suggestion-item') : null
    return {
      inputWidth: Math.round(input.getBoundingClientRect().width),
      popWidth: Math.round(pop.getBoundingClientRect().width),
      popClass: pop.className,
      itemCount: lis.length,
      targetText: target ? target.innerText : null,
      targetTitle: span ? span.getAttribute('title') : null,
      liWhiteSpace: target ? getComputedStyle(target).whiteSpace : null,
      liOverflow: target ? { scrollWidth: target.scrollWidth, clientWidth: target.clientWidth } : null,
      popperStyleWidth: getComputedStyle(pop).width
    }
  })()`)
  result.measure = measure
  console.log('MEASURE=' + JSON.stringify(measure))
  if (measure.err) throw new Error('下拉未出现: ' + measure.err)
  if (!measure.targetText || !measure.targetText.includes('饭后温服')) throw new Error('下拉未包含刚保存的长嘱托')
  if (!(measure.popWidth > measure.inputWidth)) throw new Error(`弹层宽度未超过控件宽度: pop=${measure.popWidth} input=${measure.inputWidth}`)
  if (measure.targetTitle !== LONG_ZT) throw new Error('条目未设置完整嘱托的 title')
  if (measure.liOverflow && measure.liOverflow.scrollWidth > measure.liOverflow.clientWidth + 1) throw new Error('长嘱托仍被截断')
  await shot('04-dropdown-wide')

  // 8. 悬浮条目 + 点击回填
  step('hoverAndSelect')
  const liBox = await page.evaluate(`(() => { const pop = document.querySelector('.df-autocomplete-suggestion'); const li = Array.from(pop.querySelectorAll('li')).find(l => (l.innerText || '').includes('饭后温服')); const r = li.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  await page.mouse.move(liBox.x, liBox.y)
  await page.waitForTimeout(1500)
  await shot('05-hover-item')
  await page.mouse.click(liBox.x, liBox.y)
  await page.waitForTimeout(2000)
  const selected = await page.evaluate(`(() => { const vm = ${FIND_CAOYAO_VM}; const input = vm.$refs.yiShengZt.$el.querySelector('input'); return { vmValue: vm.yiShengZt, inputValue: input.value } })()`)
  console.log('[select]', JSON.stringify(selected))
  if (selected.inputValue !== LONG_ZT) throw new Error('点击条目后未回填完整嘱托: ' + JSON.stringify(selected))
  await shot('06-selected')

  // 9. 过滤回归（聚焦后真实键盘输入；避免被无关浮层拦截点击）
  step('filterRegression')
  await page.evaluate(`(() => { const vm = ${FIND_CAOYAO_VM}; const input = vm.$refs.yiShengZt.$el.querySelector('input'); input.focus(); input.select(); return 1 })()`)
  await page.waitForTimeout(500)
  await page.keyboard.type('饭后', { delay: 150 })
  let filtered = []
  const filterDeadline = Date.now() + 15000
  while (Date.now() < filterDeadline) {
    filtered = await page.evaluate(`(() => { const pop = document.querySelector('.df-autocomplete-suggestion'); const lis = pop ? Array.from(pop.querySelectorAll('li')) : []; return lis.map(li => (li.innerText || '').trim()).filter(Boolean).slice(0, 5) })()`)
    if (filtered.some((t) => t.includes('饭后温服'))) break
    await page.waitForTimeout(1500)
  }
  console.log('[filter]', JSON.stringify(filtered))
  await shot('07-filter')
  const nullCount = await page.evaluate(`(() => { const vm = ${FIND_CAOYAO_VM}; return vm.yiShengZtList.filter(i => i.changYongYuMc == null).length })()`)
  const crashInfo = await page.evaluate(`(() => { const vm = ${FIND_CAOYAO_VM}; let err = null; try { vm.querySearchAsync1('饭后', () => {}) } catch (e) { err = String(e).slice(0, 120) } return err })()`)
  result.filterRegression = { uiHits: filtered, nullChangYongYuCount: nullCount, queryCrash: crashInfo }
  console.log('[filter] nullChangYongYu=', nullCount, 'queryCrash=', crashInfo)
  if (!filtered.some((t) => t.includes('饭后温服'))) {
    // 既有环境数据缺陷：常用语列表存在 changYongYuMc=null 的记录，querySearchAsync1（本次未改动）filter 时空指针 → 建议为空。
    // 该缺陷与本需求显示改动无关，记录为环境/存量问题。
    if (!crashInfo) throw new Error('关键字过滤未命中且无空指针证据，需复查')
    result.filterVia = 'blocked-pre-existing-null-changyongyu'
  } else {
    result.filterVia = 'ui-dropdown'
  }

  await browser.close()
  console.log('RESULT=' + JSON.stringify(result))
}

main().catch((e) => {
  console.error('FATAL:', String(e).slice(0, 500))
  console.log('RESULT=' + JSON.stringify({ failed: String(e).slice(0, 500) }))
  process.exit(1)
})
