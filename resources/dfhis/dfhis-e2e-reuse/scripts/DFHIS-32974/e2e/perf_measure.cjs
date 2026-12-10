/* DFHIS-32974 已发药点击性能测量（基线/改后同口径复用）
 * 用法: LABEL=baseline node perf_measure.cjs
 * 栈: df-web-main :9000 + df-web-bui :8034 + df-web-yaofang(worktree) :8021, 网关 152
 * 桩: 左表 getListFaYaoXhByConditions=3行汇总; 右表 getListYiZhuLyCkdByCondition=1000行草药明细
 * 指标: t_render = 点击左侧行 -> 右表 DOM 稳定(总计1000条出现 + 800ms 无结构变化), 3次取中位
 */
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32918/e2e/node_modules/playwright-core')

const LABEL = process.env.LABEL || 'run'
const BASE = process.env.BASE_URL || 'http://localhost:9000'
const EVIDENCE = __dirname
const USER = process.env.DFHIS_USERNAME || 'DBA'
const PASS = process.env.DFHIS_PASSWORD || ''
const ROWS = Number(process.env.ROWS || 1000)

const MODE = process.env.MODE || 'mock'
const LEFT_ROWS = MODE === 'real'
  ? [{ faYaoXh: 191840, keShiBqMc: '中医科病区', huiZongPh: '', daYinBz: '1', daYinRen: '', faYaoXhSj: '2026-07-28 15:45:14', bingRenXm: '真实504行汇总', shenQingBq: 'BQ1', shenQingKs: 'KS1', peiYaoBz: 0, yuanWaiCfDaiJianBz: 0 }]
  : [84114, 84115, 84116].map((xh, i) => ({
  faYaoXh: xh, keShiBqMc: '中医科病区' + i, huiZongPh: '', daYinBz: '1',
  daYinRen: '', faYaoXhSj: '2026-10-30 17:31:3' + i, bingRenXm: '汇总' + i,
  shenQingBq: 'BQ1', shenQingKs: 'KS1', peiYaoBz: 0, yuanWaiCfDaiJianBz: 0
}))

function buildRightRows () {
  const rows = []
  for (let i = 0; i < ROWS; i++) {
    const patient = i % 30
    const group = (i % 10 === 0 && i + 1 < ROWS) ? 'G' + i : 'G' + (i - (i % 10))
    rows.push({
      lingYaoCkdId: 'ckd-' + i, faYaoXh: 84114 + (i % 3), yiZhuId: 'yz-' + (i % 120),
      bingRenZyId: 'zy-' + patient, bingRenXm: '患者' + patient, dangQianCwBm: String(patient + 1),
      zhuYuanHao: '2610' + (10000 + patient), shenFenZhengHao: '6542011990010' + (1000 + patient),
      zhenDuan: '腰椎间盘突出', feiYongXzMc: '城乡居民医保',
      yaoPinMc: '草药测试饮片' + (i % 200) + '号', yaoPinGg: '10g', chanDi: '新疆',
      yaoPinLx: '3', lingYaoDFl: '3', zuHao: group, shouRiZx: '1',
      gongHuoDwStr: 'DW1,DW2', shenQingKs: 'KS1', shenQingBq: 'BQ1',
      chuKuSl: 3, shenQingSl: 3, lingShouJe: 2.35, piCiKcXx: '',
      quXiaoFyBz: '0', jiaoYiLx: '1', faYaoBz: '1', kouJianKcBz: '1',
      chuangWeiShunXuHao: patient + 1, shunXuHao: i + 1, baoZhuangDw: 'g'
    })
  }
  return rows
}

function log (m) { console.log(`[32974:${LABEL}] ${new Date().toISOString()} ${m}`) }
async function shot (page, name) {
  const p = path.join(EVIDENCE, `${name}.png`); await page.screenshot({ path: p }); log('截图 ' + p); return p
}

;(async () => {
  if (!PASS) { console.error('缺少 DFHIS_PASSWORD'); process.exit(2) }
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox', '--window-size=1680,950'] })
  const page = await browser.newPage({ viewport: { width: 1680, height: 950 } })
  await page.addInitScript(() => {
    setInterval(() => {
      document.querySelectorAll('.df-utils-message-wrapper, .df-utils-message-overlay, .el-message, .v-modal').forEach(el => el.remove())
    }, 800)
  })
  const RIGHT = buildRightRows()
  await page.route('**/ykf-jichuyw/yiZhuFty/getListFaYaoXhByConditions*', async route => {
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ returnCode: 1, returnData: { list: LEFT_ROWS, totalRows: 3, pageIndex: 1, pageSize: 100 }, returnMessage: 'success' }) })
  })
  let detailHits = 0
  const realTimings = []
  if (MODE === 'real') {
    page.on('response', res => {
      if (res.url().includes('getListYiZhuLyCkdByCondition')) {
        realTimings.push({ at: Date.now(), status: res.status() })
        detailHits++
      }
    })
  } else {
    await page.route('**/winbff-yaokufang/YiZhuFty/getListYiZhuLyCkdByCondition*', async route => {
      detailHits++
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ returnCode: 1, returnData: RIGHT, returnMessage: 'success' }) })
    })
  }

  // 1. 登录（复用 32948/32679 配方）
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 90000 }).catch(e => log('goto: ' + e.message))
  await page.waitForTimeout(3000)
  const userInput = page.locator('input[placeholder="请输入账户/账号"]').first()
  await userInput.click(); await userInput.fill(USER)
  await page.locator('input[type="password"]').fill(PASS)
  await page.waitForTimeout(3500)
  const sysInput = page.locator('input[readonly][placeholder="请选择系统"]').first()
  await sysInput.click(); await page.waitForTimeout(2500)
  const sysOpt = page.locator('.df-select-dropdown__item, .el-select-dropdown__item, li, .df-option, [class*="option"]').filter({ hasText: '药房' }).first()
  if (await sysOpt.count()) { log('选择系统: ' + (await sysOpt.textContent()).trim()); await sysOpt.click() } else { await shot(page, 'sys-panel-missing'); await browser.close(); process.exit(3) }
  await page.waitForTimeout(1000)
  const loginBtn = page.getByRole('button', { name: /登\s*录/ }).first()
  for (let i = 0; i < 10 && !(await loginBtn.isEnabled()); i++) await page.waitForTimeout(1000)
  await loginBtn.click({ timeout: 10000 })
  await page.waitForTimeout(8000)
  log('登录后URL ' + page.url())
  await shot(page, `${LABEL}-01-after-login`)

  // 2. 打开 住院发药-已发药(faYaoBz=1 汇总模式)
  await page.goto(BASE + '/apps/05/ZhuYuanFaYao?faYaoBz=1', { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(e => log('goto app: ' + e.message))
  await page.waitForTimeout(15000)
  await shot(page, `${LABEL}-02-page`)

  // 2b. 药房窗口设置弹窗：选首行 -> 点"选定"（真实 API 走 152，正常登录链路）
  const winDlg = page.locator('.df-dialog__wrapper').filter({ hasText: '药房窗口设置' }).first()
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!(await winDlg.count()) || !(await winDlg.isVisible().catch(() => false))) break
    log(`药房窗口设置弹窗出现(第${attempt + 1}次)，尝试选定首行`)
    const firstRow = winDlg.locator('.df-table__body tr, .el-table__body tr, tbody tr').first()
    if (await firstRow.count()) await firstRow.click({ timeout: 5000 }).catch(e => log('选行失败: ' + e.message.slice(0, 60)))
    await page.waitForTimeout(600)
    const xuanDing = winDlg.getByRole('button', { name: /选\s*定/ }).first()
    if (await xuanDing.count()) {
      await xuanDing.click({ timeout: 5000 }).catch(e => log('选定点击失败: ' + e.message.slice(0, 60)))
      await page.waitForTimeout(4000)
    } else {
      log('未找到选定按钮，尝试关闭按钮')
      await winDlg.locator('.df-dialog__headerbtn, .el-dialog__headerbtn').first().click({ timeout: 3000 }).catch(() => {})
      await page.waitForTimeout(2000)
    }
  }
  // 2c. 经壳"菜单"面板打开 住院发药(直接 goto 会被壳重定向回工作台)
  const menuBtn = page.getByText('菜单', { exact: true }).first()
  if (await menuBtn.count()) {
    await menuBtn.click()
    await page.waitForTimeout(2500)
    const menuItems = page.locator('[class*="menu"] li, [class*="menu"] [class*="item"], [class*="menu"] [class*="node"], li')
    const n = Math.min(await menuItems.count(), 60)
    const texts = []
    for (let i = 0; i < n; i++) {
      const t = ((await menuItems.nth(i).textContent()) || '').trim()
      if (t && t.length < 30) texts.push(t)
    }
    log('菜单面板项: ' + texts.join(' | ').slice(0, 500))
    const pick = async kw => {
      const hit = texts.find(t => t.includes(kw))
      if (!hit) return null
      const el = menuItems.filter({ hasText: hit }).first()
      await el.click({ timeout: 5000 })
      log(`菜单点击: ${hit}`)
      return hit
    }
    const clicked = (await pick('住院发药')) || (await pick('医嘱发药')) || (await pick('发药'))
    if (!clicked) { await shot(page, `${LABEL}-95-menu-items`); await browser.close(); process.exit(3) }
    await page.waitForTimeout(8000)
    log('打开后URL ' + page.url())
  } else {
    log('未找到菜单按钮')
  }
  await shot(page, `${LABEL}-03-menu-opened`)

  // 2d-0. 发药审核人弹窗（打开医嘱发药必经）：按 placeholder 定位审核人下拉 -> 选首项 -> 确定
  const shrDlg = page.locator('.df-dialog__wrapper').filter({ hasText: '发药审核人' }).first()
  if (await shrDlg.count() && await shrDlg.isVisible().catch(() => false)) {
    log('发药审核人弹窗出现')
    const shrInput = shrDlg.locator('input[placeholder*="审核人"], input[placeholder*="调配人"]').first()
    await shrInput.click({ timeout: 5000 })
    await page.waitForTimeout(1800)
    const shrOpt = page.locator('.df-select-dropdown:visible .df-select-dropdown__item, .el-select-dropdown:visible .el-select-dropdown__item, .df-select-dropdown__item:visible').first()
    if (await shrOpt.count()) {
      const optText = ((await shrOpt.textContent()) || '').trim()
      await shrOpt.click({ timeout: 5000 })
      log('已选审核人: ' + optText)
    } else {
      log('审核人下拉项未出现'); await shot(page, `${LABEL}-98-shr-dropdown`)
    }
    await page.waitForTimeout(800)
    const okBtn = shrDlg.getByRole('button', { name: /确\s*定/ }).first()
    for (let i = 0; i < 10 && !(await okBtn.isEnabled().catch(() => false)); i++) await page.waitForTimeout(800)
    await okBtn.click({ timeout: 8000 }).catch(e => log('审核人确定失败: ' + e.message.slice(0, 80)))
    await page.waitForTimeout(4000)
    await shot(page, `${LABEL}-03a-shenheren`)
  }

  // 2d. 等 ZhuYuanFaYao 骨架(待发药页签文本) -> 切已发药 -> 等组件 -> 点查询
  await page.locator('.df-tabs__item, [role="tab"]').filter({ hasText: '待发药' }).first().waitFor({ state: 'visible', timeout: 45000 })
  log('页面骨架就绪(待发药可见)')
  const yiFaTab = page.locator('.df-tabs__item, [role="tab"]').filter({ hasText: '已发药' }).first()
  if (await yiFaTab.count()) { await yiFaTab.click({ timeout: 10000 }); log('已切已发药页签') } else { log('未找到已发药页签'); await shot(page, `${LABEL}-96-no-yifayao-tab`) }
  await page.waitForTimeout(6000)
  await shot(page, `${LABEL}-03-yifayao-tab`)
  // 就绪信号: 已发药 panel 的"打印标志"单选组（该页签独有）可见
  await page.locator('.df-radio:visible').filter({ hasText: '未打印' }).first().waitFor({ state: 'visible', timeout: 30000 })
  log('已发药筛选区就绪')

  // 3. 主动触发查询（created/initKeShiBq 均不触发 querySearch）
  const queryBtn = page.locator('button:visible').filter({ hasText: '查询' }).first()
  await queryBtn.waitFor({ state: 'visible', timeout: 20000 }).catch(() => {})
  if (await queryBtn.count()) { await queryBtn.click({ timeout: 10000 }); log('已点击查询') } else { log('未找到查询按钮'); await shot(page, `${LABEL}-97-no-query-btn`) }

  // 3c. 左表就绪
  const leftGrid = page.locator('.dx-datagrid:visible').filter({ hasText: '汇总状态' }).first()
  await leftGrid.locator('.dx-data-row').first().waitFor({ state: 'visible', timeout: 45000 })
  log('左表行就绪 (detailHits=' + detailHits + ', 首行自动加载已含一次明细请求)')

  const rightGrid = page.locator('.dx-datagrid:visible').filter({ hasText: '发药序号' }).first()
  async function rightStable (timeoutMs) {
    const t0 = Date.now()
    let lastSig = '', stableSince = 0
    while (Date.now() - t0 < timeoutMs) {
      const info = await page.evaluate(sel => {
        const g = document.querySelectorAll(sel)
        const rows = document.querySelectorAll(sel + ' .dx-data-row')
        const foot = document.querySelector(sel + ' .dx-datagrid-summary-item, ' + sel + ' .dx-footer')
        return { grids: g.length, rows: rows.length, foot: foot ? foot.textContent : '' }
      }, '.dx-datagrid').catch(() => ({ grids: 0, rows: 0, foot: '' }))
      const sig = JSON.stringify(await page.evaluate(() => {
        const g = [...document.querySelectorAll('.dx-datagrid')].filter(x => x.offsetParent !== null).find(x => x.textContent.includes('发药序号'))
        return g ? g.innerHTML.length : -1
      }).catch(() => -1))
      const totalShown = (await page.locator('.dx-datagrid:visible').filter({ hasText: '发药序号' }).first().textContent().catch(() => '') || '').includes('选中金额')
      if (totalShown && sig === lastSig) {
        if (!stableSince) stableSince = Date.now()
        if (Date.now() - stableSince >= 800) return true
      } else { stableSince = 0; lastSig = sig }
      await page.waitForTimeout(150)
    }
    return false
  }

  // 4. 测量: 依次点击左表 3 行(第2/3/1), 每次等右表稳定
  const times = []
  const rowIndexes = MODE === 'real' ? [0, 0, 0] : [1, 2, 0]
  for (const ri of rowIndexes) {
    await rightStable(60000) // 等上一轮安静
    realTimings.length = 0
    const t0ms = Date.now()
    const t0 = await page.evaluate(() => performance.now())
    await leftGrid.locator('.dx-data-row').nth(ri).click({ timeout: 10000 })
    const ok = await rightStable(90000)
    const t1 = await page.evaluate(() => performance.now())
    const tNet = realTimings.length ? (realTimings[realTimings.length - 1].at - t0ms) : -1
    times.push({ row: ri, t_total: Math.round(t1 - t0), t_net: tNet, hits: realTimings.length, stable: ok })
    log(`点击左表第${ri + 1}行 t_total=${Math.round(t1 - t0)}ms t_net=${tNet}ms hits=${realTimings.length} stable=${ok}`)
    await page.waitForTimeout(1500)
  }
  const sortedT = times.map(t => t.t_total).sort((a, b) => a - b)
  const median = sortedT[1]
  log(`结果 LABEL=${LABEL} MODE=${MODE} ROWS=${ROWS} t_total=${sortedT.join('/')}ms 中位=${median}ms detailHits=${detailHits}`)
  await shot(page, `${LABEL}-04-final`)
  fs.writeFileSync(path.join(EVIDENCE, `perf_${LABEL}.json`), JSON.stringify({ label: LABEL, mode: MODE, rows: ROWS, times, median, detailHits, at: new Date().toISOString() }, null, 2))
  await browser.close()
  process.exit(0)
})().catch(e => { console.error('FATAL', e); process.exit(1) })
