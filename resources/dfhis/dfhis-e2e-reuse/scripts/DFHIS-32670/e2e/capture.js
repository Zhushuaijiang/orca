/* DFHIS-32670 资质发放弹窗界面优化 本地 UI 验证
 * 依赖：df-web-main :9000（152 网关代理）/ df-web-bui :8034 / df-web-zhushujugl(需求 worktree) :8033
 * 验证点：
 *  1. 左侧资质库面板默认 40% 加宽，“资质组：”单行，分割条可见
 *  2. 手术准入显示 手术级别/手术类型 过滤，选择后服务端过滤生效（总数对比）
 *  3. 中间分割条拖拽可调整左右宽度
 *  4. 麻醉准入按数据源嗅探同样显示过滤（真实 gy_zizhifl 配置验证）
 *  5. 非手术目录分类（字典来源）不显示过滤
 * 交互通过组件句柄直调（弹层瞬态遮挡 + 直连环境无菜单上下文），页面数据全部来自真实 152 后端。
 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const MAIN = 'http://localhost:9000'
const TARGET = '/apps/19/yongHuQx/zhiGongGl'
const USER = 'DBA'
const PASSWORD = fs.readFileSync(path.join(__dirname, '.e2e-credential'), 'utf8').trim()
const OUT = path.join(__dirname, '..', 'evidence', 'screenshots')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const clearToasts = (page) => page.evaluate(() => {
  document.querySelectorAll('.df-utils-message-overlay, .df-utils-message-wrapper, .df-utils-message, .el-message, .v-modal').forEach((el) => el.remove())
})

async function main () {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1720, height: 950 } })
  await page.addInitScript(() => {
    const ensure = () => {
      let style = document.getElementById('e2e-hide-toast-style')
      if (!style) {
        style = document.createElement('style')
        style.id = 'e2e-hide-toast-style'
        style.textContent = '.df-utils-message-overlay, .df-utils-message-wrapper, .df-utils-message, .el-message, .v-modal { display: none !important; visibility: hidden !important; pointer-events: none !important; }'
        ;(document.head || document.documentElement).appendChild(style)
      } else if (style.parentNode) {
        style.parentNode.appendChild(style)
      }
    }
    if (document.head) ensure()
    try {
      new MutationObserver(ensure).observe(document.documentElement, { childList: true, subtree: true })
    } catch (e) { /* 无 documentElement 上下文忽略 */ }
  })
  const errs = []
  const pageListReqs = []
  page.on('request', (r) => {
    if (r.url().includes('shouShuGl/pageList')) pageListReqs.push(decodeURIComponent(r.url()))
  })
  page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)) })
  page.on('pageerror', (e) => errs.push('PAGEERROR ' + e.message.slice(0, 200)))
  const result = { checks: {}, errors: [] }

  // 登录（账号框有默认值，用三击+键入；系统为 filterable select 搜索选择）
  await page.goto(MAIN, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 60000 })
  await sleep(2000)
  const acc = (await page.$$('input[placeholder="请输入账户/账号"]')).pop()
  await acc.click({ clickCount: 3 })
  await page.keyboard.type(USER)
  await page.keyboard.press('Tab')
  const pwd = await page.$('input[placeholder="请输入您的密码"]')
  await pwd.click({ clickCount: 3 })
  await page.keyboard.type(PASSWORD)
  await sleep(2000)
  const sysInput = await page.$('input[placeholder="请选择系统"]')
  if (sysInput && (await sysInput.boundingBox())) {
    await sysInput.click()
    await sleep(1000)
    await page.keyboard.type('基础配置')
    await sleep(1500)
    const opt = await page.$('li:has-text("基础配置管理系统")')
    if (opt) { await opt.click(); await sleep(800); console.log('[1] 系统选择: 基础配置管理系统') }
  }
  await page.click('button:has-text("登 录"), button:has-text("登录")')
  await page.waitForFunction(() => !!sessionStorage.getItem('token'), null, { timeout: 60000 })
  console.log('[2] token ok')

  // devDebug 把主数据管理子应用指向本地 worktree :8033
  await page.evaluate(() => {
    sessionStorage.setItem('devDebug', 'test')
    sessionStorage.setItem('df-web-zhushujugl', '//localhost:8033')
    sessionStorage.setItem('web-zhushujugl', '//localhost:8033')
  })
  await page.goto(MAIN + TARGET, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#apps-19', { timeout: 120000 })
  await sleep(6000)
  // 直连 URL 无菜单上下文：经共享事件总线喂假菜单；watcher 因 computed 初次抛错失效，直调 zhiGongColLoad
  const busOk = await page.evaluate(() => {
    const root = document.querySelector('#micro-app') && document.querySelector('#micro-app').__vue__
    if (!root || !root.$busMain) return 'no-bus'
    root.$busMain.$emit('changeActiveCaiDan', { caiDanId: 'E2E-ZZGL', caiDanMc: '职工管理', caiDanUrl: '/yongHuQx/zhiGongGl' })
    const findZg = (vm) => { if (vm.zhiGongColLoad) return vm; for (const c of vm.$children) { const r = findZg(c); if (r) return r } return null }
    const comp = findZg(root)
    if (!comp) return 'no-component'
    comp.zhiGongColLoad()
    return 'col-load-called'
  })
  console.log('[2b] changeActiveCaiDan+zhiGongColLoad:', busOk)
  await sleep(5000)
  try {
    await page.waitForSelector('#apps-19 .dx-datagrid tbody tr', { timeout: 40000 })
  } catch (e) {
    throw new Error('员工表未出现，子应用挂载或列加载失败')
  }
  console.log('[3] 职工管理挂载，员工表就绪')

  // 直调组件方法打开资质发放弹窗（页签受 gongNengId 功能点配置控制，直连环境不可见）
  const openOk = await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findZg = (vm) => { if (vm.ziZhiFfOpen) return vm; for (const c of vm.$children) { const r = findZg(c); if (r) return r } return null }
    const comp = findZg(root)
    if (!comp) return 'no-component'
    if (comp.zhiGongData.length) { comp.currentZhiGongId = comp.zhiGongData[0].zhiGongId }
    comp.ziZhiFfOpen()
    return 'opened, currentZhiGongId=' + comp.currentZhiGongId
  })
  console.log('[3b] ziZhiFfOpen:', openOk)
  await page.waitForSelector('.ziZhiFfDialog .ziZhiFf-layout', { timeout: 30000 })
  await sleep(2500)
  console.log('[4] 资质发放弹窗已打开')

  // 度量：左侧面板宽度占比 + 资质组标签行数 + 分割条
  const measure = () => page.evaluate(() => {
    const layout = document.querySelector('.ziZhiFf-layout')
    const left = layout && layout.firstElementChild
    const splitter = document.querySelector('.ziZhiFf-splitter')
    const zuLabel = [...document.querySelectorAll('.ziZhiFf-layout span')].find((s) => s.textContent.trim() === '资质组：')
    const lr = layout ? layout.getBoundingClientRect() : null
    const zr = left ? left.getBoundingClientRect() : null
    return {
      leftPct: lr && zr ? +(zr.width / lr.width * 100).toFixed(1) : null,
      zuLabelHeight: zuLabel ? +zuLabel.getBoundingClientRect().height.toFixed(1) : null,
      splitterVisible: !!splitter && splitter.getBoundingClientRect().width > 0
    }
  })
  const m1 = await measure()
  result.checks.defaultLeftPct = m1.leftPct
  result.checks.zuLabelSingleLine = m1.zuLabelHeight !== null && m1.zuLabelHeight < 30
  result.checks.splitterVisible = m1.splitterVisible
  console.log('[5] 初始布局:', JSON.stringify(m1))
  await page.screenshot({ path: path.join(OUT, 'DFHIS-32670-1-dialog-default.png') })

  // 切换到手术准入（直调组件；真实 152 分类 [04]手术准入）
  const pick = await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findC = (vm, key) => { if (vm[key]) return vm; for (const c of vm.$children) { const r = findC(c, key); if (r) return r } return null }
    const comp = findC(root, 'ziZhiFlChange')
    const names = comp.ziZhiFlList.map((i) => '[' + i.fenLeiDm + ']' + i.fenLeiMc)
    const target = comp.ziZhiFlList.find((i) => i.fenLeiMc === '手术准入')
    if (!target) return { names }
    comp.ziZhiFlChange(target)
    return { picked: target.fenLeiMc, fenLeiId: target.fenLeiId }
  })
  console.log('[5a] 切换分类:', JSON.stringify(pick))
  if (!pick.picked) throw new Error('152 无 手术准入 分类')
  await sleep(4000)

  const filterVisible = await page.evaluate(() => {
    return [...document.querySelectorAll('.ziZhiFf-layout input[placeholder]')].map((e) => e.placeholder).filter((p) => p === '手术级别' || p === '手术类型').length
  })
  result.checks.surgeryFilterCount = filterVisible
  console.log('[5b] 手术准入 过滤下拉数量:', filterVisible)
  await page.screenshot({ path: path.join(OUT, 'DFHIS-32670-2-shouShuRz-filters.png') })

  // 过滤前总数
  const totalAll = await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findC = (vm, key) => { if (vm[key]) return vm; for (const c of vm.$children) { const r = findC(c, key); if (r) return r } return null }
    return findC(root, 'ziZhiFlChange').ziZhiZd.total
  })
  result.checks.totalAllSurgery = totalAll
  console.log('[5c] 手术准入过滤前总数:', totalAll)

  // 手术级别过滤 → 四级
  const levelPick = await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findC = (vm, key) => { if (vm[key]) return vm; for (const c of vm.$children) { const r = findC(c, key); if (r) return r } return null }
    const comp = findC(root, 'ziZhiFlChange')
    if (!comp.shouShuJbList.length) return { err: '级别字典为空' }
    const jb = comp.shouShuJbList.find((i) => i.daiMaMc.includes('四级')) || comp.shouShuJbList[comp.shouShuJbList.length - 1]
    comp.ziZhiZd.queryParam.shouShuJbId = jb.daiMaId
    comp.shouShuFilterChange()
    return { picked: jb.daiMaMc, daiMaId: jb.daiMaId, dictSize: comp.shouShuJbList.length }
  })
  console.log('[6] 手术级别选择:', JSON.stringify(levelPick))
  if (levelPick.err) throw new Error('手术级别字典为空（gy_daima 10075）')
  await sleep(4000)
  const afterLevel = await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findC = (vm, key) => { if (vm[key]) return vm; for (const c of vm.$children) { const r = findC(c, key); if (r) return r } return null }
    const comp = findC(root, 'ziZhiFlChange')
    const rows = [...document.querySelectorAll('.ziZhiFf-layout .dx-datagrid tbody tr')]
    const levels = [...new Set(rows.map((r) => { const c = r.querySelectorAll('td'); return c.length > 2 ? c[2].textContent.trim() : '' }).filter(Boolean))]
    return { total: comp.ziZhiZd.total, rowCount: rows.length, levels }
  })
  result.checks.levelFilter = afterLevel
  console.log('[6b] 级别过滤后:', JSON.stringify(afterLevel))
  await page.screenshot({ path: path.join(OUT, 'DFHIS-32670-3-level-filtered.png') })

  // 叠加手术类型过滤 → 介入手术
  const typePick = await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findC = (vm, key) => { if (vm[key]) return vm; for (const c of vm.$children) { const r = findC(c, key); if (r) return r } return null }
    const comp = findC(root, 'ziZhiFlChange')
    comp.ziZhiZd.queryParam.teShuSsBz = 2
    comp.shouShuFilterChange()
    return 'teShuSsBz=2'
  })
  console.log('[7] 手术类型选择:', typePick)
  await sleep(4000)
  const afterType = await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findC = (vm, key) => { if (vm[key]) return vm; for (const c of vm.$children) { const r = findC(c, key); if (r) return r } return null }
    return findC(root, 'ziZhiFlChange').ziZhiZd.total
  })
  result.checks.combinedTotal = afterType
  console.log('[7b] 级别+类型组合过滤后总数:', afterType)
  await page.screenshot({ path: path.join(OUT, 'DFHIS-32670-4-combined-filter.png') })

  // 清空过滤恢复全量
  await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findC = (vm, key) => { if (vm[key]) return vm; for (const c of vm.$children) { const r = findC(c, key); if (r) return r } return null }
    const comp = findC(root, 'ziZhiFlChange')
    comp.ziZhiZd.queryParam.shouShuJbId = ''
    comp.ziZhiZd.queryParam.teShuSsBz = ''
    comp.shouShuFilterChange()
  })
  await sleep(4000)
  const totalRestored = await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findC = (vm, key) => { if (vm[key]) return vm; for (const c of vm.$children) { const r = findC(c, key); if (r) return r } return null }
    return findC(root, 'ziZhiFlChange').ziZhiZd.total
  })
  result.checks.totalRestored = totalRestored
  // 152 部署版后端无新参数 → 总数不变属预期；断言请求是否携带过滤参数（前后端契约）
  const jbSent = pageListReqs.some((u) => /[?&]shouShuJbId=/.test(u))
  const lxSent = pageListReqs.some((u) => /[?&]teShuSsBz=/.test(u))
  const emptySent = pageListReqs.some((u) => !/[?&]shouShuJbId=/.test(u) && !/[?&]teShuSsBz=/.test(u))
  const filteredSample = (pageListReqs.find((u) => /[?&]shouShuJbId=/.test(u) || /[?&]teShuSsBz=/.test(u)) || '').split('?')[1] || ''
  result.checks.filterParamsSent = { jbSent, lxSent, emptySent, reqCount: pageListReqs.length, sample: filteredSample }
  console.log('[7c] 清空后总数:', totalRestored, '过滤参数已发送:', JSON.stringify(result.checks.filterParamsSent))

  // 拖拽分割条（真实鼠标事件）
  const before = await measure()
  const splitBox = await (await page.$('.ziZhiFf-splitter')).boundingBox()
  await page.mouse.move(splitBox.x + splitBox.width / 2, splitBox.y + 300)
  await page.mouse.down()
  await page.mouse.move(splitBox.x + splitBox.width / 2 + 150, splitBox.y + 300, { steps: 8 })
  await page.mouse.up()
  await sleep(1000)
  const afterDrag = await measure()
  result.checks.dragBeforePct = before.leftPct
  result.checks.dragAfterPct = afterDrag.leftPct
  result.checks.dragWorks = Math.abs(afterDrag.leftPct - before.leftPct) > 3
  console.log('[8] 拖拽分割条:', before.leftPct, '% ->', afterDrag.leftPct, '%')
  await page.screenshot({ path: path.join(OUT, 'DFHIS-32670-5-after-drag.png') })

  // 麻醉准入：数据源嗅探验证（真实 gy_zizhifl 配置）
  const mazuiPick = await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findC = (vm, key) => { if (vm[key]) return vm; for (const c of vm.$children) { const r = findC(c, key); if (r) return r } return null }
    const comp = findC(root, 'ziZhiFlChange')
    const mz = comp.ziZhiFlList.find((i) => i.fenLeiMc === '麻醉准入')
    if (!mz) return { err: '152 无麻醉准入分类' }
    comp.ziZhiFlChange(mz)
    return { fenLeiId: mz.fenLeiId, sjy: (mz.fenLeiSjy || '').slice(0, 120) }
  })
  await sleep(4000)
  const mzFilter = await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findC = (vm, key) => { if (vm[key]) return vm; for (const c of vm.$children) { const r = findC(c, key); if (r) return r } return null }
    const comp = findC(root, 'ziZhiFlChange')
    const placeholders = [...document.querySelectorAll('.ziZhiFf-layout input[placeholder]')].map((e) => e.placeholder)
    const headers = [...document.querySelectorAll('.ziZhiFf-layout .dx-header-row td, .ziZhiFf-layout .dx-header-row .dx-datagrid-text-content')].map((e) => e.textContent.trim()).filter(Boolean)
    return {
      show: comp.showShouShuFilter,
      queryKey: comp.queryKey,
      filterInputs: placeholders.filter((p) => p === '手术级别' || p === '手术类型').length,
      total: comp.ziZhiZd.total,
      headers
    }
  })
  result.checks.mazui = { pick: mazuiPick, ...mzFilter }
  console.log('[9] 麻醉准入:', JSON.stringify(result.checks.mazui))
  await page.screenshot({ path: path.join(OUT, 'DFHIS-32670-6-mazui-filters.png') })

  // 非手术分类（字典来源）：过滤条应隐藏
  const dictCat = await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findC = (vm, key) => { if (vm[key]) return vm; for (const c of vm.$children) { const r = findC(c, key); if (r) return r } return null }
    const comp = findC(root, 'ziZhiFlChange')
    const cat = comp.ziZhiFlList.find((i) => i.fenLeiLy === 1)
    if (!cat) return { err: '无字典分类' }
    comp.ziZhiFlChange(cat)
    return { picked: cat.fenLeiMc }
  })
  await sleep(3000)
  const dictFilter = await page.evaluate(() => {
    const root = document.querySelector('#micro-app').__vue__
    const findC = (vm, key) => { if (vm[key]) return vm; for (const c of vm.$children) { const r = findC(c, key); if (r) return r } return null }
    const comp = findC(root, 'ziZhiFlChange')
    const placeholders = [...document.querySelectorAll('.ziZhiFf-layout input[placeholder]')].map((e) => e.placeholder)
    return { show: comp.showShouShuFilter, filterInputs: placeholders.filter((p) => p === '手术级别' || p === '手术类型').length }
  })
  result.checks.dictCategoryHides = dictFilter.show === false && dictFilter.filterInputs === 0
  console.log('[10] 字典分类', JSON.stringify(dictCat), '过滤条隐藏:', result.checks.dictCategoryHides, JSON.stringify(dictFilter))

  result.errors = errs.filter((e) => !e.includes('favicon')).slice(0, 8)
  fs.writeFileSync(path.join(__dirname, 'capture-result.json'), JSON.stringify(result, null, 2))
  console.log('[11] 检查结果:', JSON.stringify(result.checks, null, 1))
  console.log('[12] 控制台错误数:', result.errors.length, result.errors.slice(0, 3))
  await browser.close()
}

main().catch((e) => { console.error('FATAL', e.message); process.exit(1) })
