/* DFHIS-32936 出院检测问题内联操作 UI 验证（本地三服务栈）
 * 栈：df-web-main :9000 / df-web-bui :8034（需求 worktree）/ df-web-zhuyuanhsz :8016（需求 worktree），网关 152 dev
 * PERM=0 负例：真实权限（新权限码未授权）→ 断言勾选列与三按钮不渲染
 * PERM=1 正例：桩 panDuanSanJiQx='1' + 桩 quXiaoQl/cheXiaoYiZhu/'zhuYuanJc' → 断言渲染/分类互斥/操作链/刷新
 * 零真实数据变更：所有写操作均网络桩返回
 */
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('/Users/jianzhu/.nvm/versions/node/v22.23.3/lib/node_modules/zcode-app-cli/node_modules/playwright-core')

const EVIDENCE = path.join(__dirname, 'evidence')
const PERM = process.env.PERM === '1' ? '1' : '0'
const USER = process.env.DFHIS_USERNAME || 'DBA'
const PASS = process.env.DFHIS_PASSWORD || ''
const APP_URL = process.env.DFHIS_APP_URL || '/apps/12/bingRenLieBiao'

const YZ_ROW_BASE = { yiZhuId: 'yz-18-1', zuHao: '88', yiZhuMc: '维生素C注射液', kaiZhuSj: '2026-10-28 12:07:00', pinCi: 'TID', geiYaoFsMc: '鼻腔喷入', jiLiang: '0.5', kaiZhuYsXm: '系统管理员', cheXiaoRenXm: '王惠', cheXiaoSj: '2026-10-28 12:30:00', yiZhuZt: 2, yiZhuTjBz: 1, changQiLsBz: 0, jieShuSj: null }
const JY_ROW = { yiZhuId: 'yz-1-1', zuHao: '89', yiZhuMc: '常规心电图检查（十二通道）', kaiZhuSj: '2026-10-27 16:38:00', pinCi: 'ONCE', geiYaoFsMc: '', jiLiang: '', kaiZhuYsXm: '系统管理员', yiZhuZt: 1, yiZhuTjBz: 1, changQiLsBz: 0, jieShuSj: null }
const QL_ROW = { yiZhuZxId: 'zx-5-1', yiZhuMc: '阿托伐他汀钙片', yaoPinGg: '20mg*28片', kaiShiSj: '2026-10-28 18:38:00', yuZhiXingSj: '2026-10-30 08:00:00', yaoFangYyId: '住院药房', daYinJl: 40, yiCiJlDw: 'mg', yiCiYl: 1, yiCiYlDw: '盒', zuHao: '12', pinCi: 'QD' }
const TING_ROW = { yiZhuId: 'yz-2-1', zuHao: '90', yiZhuMc: '长期医嘱测试项目', kaiZhuSj: '2026-10-26 09:00:00', pinCi: 'QD', geiYaoFsMc: '口服', jiLiang: '1', kaiZhuYsXm: '系统管理员', yiZhuZt: 2 }

const JY_XM_LIST = [
  { jiaoYanXmId: '1', jiaoYanXmMc: '未复核医嘱', tiShiLx: 1, jianCheJg: JSON.stringify([JY_ROW]), jianCheJgrXx: '' },
  { jiaoYanXmId: '2', jiaoYanXmMc: '未停止医嘱', tiShiLx: 1, jianCheJg: JSON.stringify([TING_ROW]), jianCheJgrXx: '' },
  { jiaoYanXmId: '5', jiaoYanXmMc: '未请领药品', tiShiLx: 1, jianCheJg: JSON.stringify([QL_ROW]), jianCheJgrXx: '' },
  { jiaoYanXmId: '18', jiaoYanXmMc: '待撤销医嘱', tiShiLx: 1, jianCheJg: JSON.stringify([YZ_ROW_BASE]), jianCheJgrXx: '' }
]

function log (msg) { console.log(`[32936-P${PERM}] ${new Date().toISOString().slice(11, 19)} ${msg}`) }
async function shot (page, name) {
  const p = path.join(EVIDENCE, `P${PERM}-${name}.png`)
  await page.screenshot({ path: p, fullPage: false })
  log(`截图 ${p}`)
  return p
}
const okWrap = data => JSON.stringify({ returnCode: 1, returnData: data, returnMessage: 'success' })

;(async () => {
  fs.mkdirSync(EVIDENCE, { recursive: true })
  if (!PASS) { console.error('缺少 DFHIS_PASSWORD'); process.exit(2) }
  const results = []
  const assert = (cond, name) => { results.push({ name, pass: !!cond }); log(`${cond ? 'PASS' : 'FAIL'} ${name}`); return !!cond }

  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox', '--window-size=1680,950'] })
  const page = await browser.newPage({ viewport: { width: 1680, height: 950 } })
  page.on('console', m => { if (m.type() === 'error' && !m.text().includes('17790')) log(`console.error: ${m.text().slice(0, 180)}`) })
  page.on('pageerror', err => log(`pageerror: ${String(err.message).slice(0, 180)}`))

  let zhuYuanJcCalls = 0
  let quXiaoQlCalls = 0
  let cheXiaoCalls = 0
  await page.route('**/bingRenGl/zhuYuanJc*', route => { zhuYuanJcCalls++; return route.fulfill({ status: 200, contentType: 'application/json', body: okWrap(JY_XM_LIST) }) })
  await page.route('**/yiZhuZx/quXiaoQl*', route => { quXiaoQlCalls++; return route.fulfill({ status: 200, contentType: 'application/json', body: okWrap('1') }) })
  await page.route('**/bingRenYz/cheXiaoYiZhu*', route => { cheXiaoCalls++; return route.fulfill({ status: 200, contentType: 'application/json', body: okWrap('1') }) })
  if (PERM === '1') {
    await page.route('**/quanXianGl/panDuanSanJiQx*', route => route.fulfill({ status: 200, contentType: 'application/json', body: okWrap('1') }))
  }

  // 1. 登录
  await page.goto('http://localhost:9000/', { waitUntil: 'networkidle', timeout: 90000 }).catch(e => log(`goto: ${e.message}`))
  await page.waitForTimeout(3000)
  const userInput = page.locator('input[placeholder="请输入账户/账号"]').first()
  await userInput.click()
  await userInput.fill(USER)
  await page.locator('input[type="password"]').fill(PASS)
  const sysInput = page.locator('input[readonly][placeholder="请选择系统"]').first()
  if (await sysInput.count()) {
    await sysInput.click()
    await page.waitForTimeout(1500)
    const opt = page.getByText('病区护士站', { exact: false }).last()
    if (await opt.count()) { await opt.click(); log('选择系统: 病区护士站'); await page.waitForTimeout(800) }
  }
  await page.getByRole('button', { name: /登\s*录/ }).click()
  await page.waitForTimeout(8000)
  log(`登录后URL ${page.url()}`)

  // 2. 病人列表
  await page.goto(`http://localhost:9000${APP_URL}`, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(e => log(`goto app: ${e.message}`))
  await page.waitForTimeout(15000)
  const closeTipDialogs = async () => {
    for (let i = 0; i < 5; i++) {
      const tip = page.locator('.df-utils-message').filter({ hasText: '使用范围不能为空' }).first()
      if (!(await tip.count())) break
      const btn = tip.getByRole('button', { name: /确\s*定/ }).last()
      if (await btn.count()) { await btn.click().catch(() => {}) } else { await tip.click().catch(() => {}) }
      log('关闭[使用范围不能为空]提示')
      await page.waitForTimeout(1500)
    }
  }
  await closeTipDialogs()
  // 选择病区弹窗
  try {
    const dlg = page.locator('.df-dialog__wrapper').filter({ hasText: '选择病区' }).first()
    await dlg.waitFor({ state: 'visible', timeout: 8000 })
    await closeTipDialogs()
    const bqText = dlg.getByText('测试病区', { exact: true }).first()
    if (await bqText.count()) { await bqText.click(); log('点击测试病区文本') } else { await dlg.locator('.df-dialog__body > * > *').first().click() }
    await page.waitForTimeout(800)
    await closeTipDialogs()
    await dlg.getByRole('button', { name: /确\s*定/ }).last().click()
    await page.waitForTimeout(3000)
    const stillOpen = await dlg.isVisible().catch(() => false)
    log(stillOpen ? '选病区后弹窗仍开(可能未选中)' : '选病区成功弹窗关闭')
  } catch (e) { log(`选择病区: ${e.message.slice(0, 80)}`) }
  await closeTipDialogs()
  // 通用业务通知弹窗（如 200天内出院未结算）
  const closeNoticeDialogs = async () => {
    for (let i = 0; i < 4; i++) {
      const notice = page.locator('.df-dialog__wrapper:visible').filter({ hasText: '出院未结算' }).first()
      if (!(await notice.count())) break
      await notice.getByRole('button', { name: /确\s*定/ }).last().click().catch(() => {})
      log('关闭[出院未结算]通知')
      await page.waitForTimeout(1500)
    }
  }
  await closeNoticeDialogs()
  // 落在医嘱处理页时切回病人列表页签
  const brlbTab = page.getByText('病人列表', { exact: true }).first()
  if (await brlbTab.count()) {
    await brlbTab.click().catch(e => log(`切病人列表失败:${e.message.slice(0, 60)}`))
    log('切回病人列表页签')
    await page.waitForTimeout(8000)
  }
  await closeTipDialogs()
  await closeNoticeDialogs()
  // 若列表无病人：顶部病区过滤切换到心血管内科病区再查询
  const hasPatient = async () => {
    const rows = await page.locator('.dx-data-row, .df-table__row').filter({ hasText: /\d+床/ }).count()
    const cards = await page.locator('[class*="card"]').filter({ hasText: /\d+床/ }).count()
    return rows + cards
  }
  if ((await hasPatient()) === 0) {
    log('当前病区无病人，切换心血管内科病区')
    try {
      const bqFilter = page.locator('.df-select').filter({ hasText: '病区' }).first()
      await bqFilter.click()
      await page.waitForTimeout(1200)
      const opt = page.locator('.df-select-dropdown:visible, .df-scrollbar:visible').getByText('心血管内科病区', { exact: true }).first()
      if (await opt.count()) { await opt.click(); await page.waitForTimeout(1000) }
      await page.getByRole('button', { name: /查\s*询/ }).click()
      await page.waitForTimeout(8000)
    } catch (e) { log(`切病区失败: ${e.message.slice(0, 80)}`) }
  }
  await shot(page, '01-bingren-liebiao')

  // 3. 找病人并打开预出院：表格操作列 → 行选中+右侧工具条
  let menuOpened = false
  // 路径1：表格行操作列里的预出院按钮
  const opBtn = page.locator('.dx-data-row, .df-table__row').locator('button, a, span').filter({ hasText: /^预出院$/ }).first()
  if (await opBtn.count()) {
    await opBtn.click()
    menuOpened = true
    log('表格操作列点击预出院')
  } else {
    // 路径2：右键床位卡 → v-right-menu 上下文菜单 → 预出院
    const firstRow = page.locator('.dx-data-row, .df-table__row').filter({ hasText: /\d+床/ }).first()
    const firstCard = page.locator('.is-card, [class*="card-item"]').filter({ hasText: /\d+床/ }).filter({ hasNotText: '空' }).first()
    const target = (await firstCard.count()) ? firstCard : firstRow
    if (await target.count()) {
      await target.click()
      await page.waitForTimeout(2000)
      await target.click({ button: 'right' })
      await page.waitForTimeout(2000)
      await shot(page, '02-card-rightclick')
      const ycItem = page.getByText('预出院', { exact: true }).last()
      if (await ycItem.count()) {
        await ycItem.click()
        menuOpened = true
        log('右键菜单点击预出院')
      } else {
        log('右键菜单无预出院项，尝试工具条')
        const moreBtn = page.locator('.patient-action-toolbar').getByRole('button', { name: '更多' }).first()
        if (await moreBtn.count()) {
          await moreBtn.click()
          await page.waitForTimeout(1200)
          const item = page.locator('.patient-action-menu').getByRole('button', { name: '预出院' }).first()
          if (await item.count()) { await item.click(); menuOpened = true; log('更多菜单点击预出院') }
        }
      }
    } else { log('未找到病人行/床位卡') }
  }

  // 4. 出院弹窗 + 出院检测问题
  const ycyDialog = page.locator('.df-dialog__wrapper:visible').filter({ hasText: '出院检测问题' }).first()
  const dialogOk = await ycyDialog.waitFor({ state: 'visible', timeout: 20000 }).then(() => true).catch(() => false)
  assert(dialogOk, '预出院弹窗打开(含出院检测问题)')
  if (!dialogOk) { await shot(page, '99-no-dialog'); await browser.close(); fs.writeFileSync(path.join(EVIDENCE, `P${PERM}-result.json`), JSON.stringify(results, null, 1)); process.exit(3) }
  await page.waitForTimeout(4000)
  await shot(page, '03-dialog')

  const dialogBody = ycyDialog
  // 左侧问题分类：点击未请领药品行
  const qlRow = dialogBody.locator('.df-table__row, tr').filter({ hasText: '未请领药品' }).first()

  if (PERM === '0') {
    await qlRow.click().catch(e => log(`点分类失败:${e.message.slice(0, 60)}`))
    await page.waitForTimeout(1500)
    const qxBtn = await dialogBody.getByRole('button', { name: '一键取消请领' }).count()
    const cxBtn = await dialogBody.getByRole('button', { name: '确定撤销' }).count()
    const fhBtn = await dialogBody.getByRole('button', { name: '复核' }).count()
    assert(qxBtn === 0, '负例:未请领药品无[一键取消请领]按钮')
    assert(cxBtn === 0, '负例:待撤销医嘱无[确定撤销]按钮')
    assert(fhBtn === 0, '负例:未复核医嘱无[复核]按钮')
    const dlgText = await dialogBody.textContent()
    assert(dlgText.includes('未请领药品') && dlgText.includes('阿托伐他汀钙片'), '负例:检测明细正常渲染(仅无操作控件)')
    await shot(page, '04-negative')
  } else {
    // 正例：未请领药品
    await qlRow.click().catch(e => log(`点分类失败:${e.message.slice(0, 60)}`))
    await page.waitForTimeout(1500)
    const qxBtn = dialogBody.getByRole('button', { name: '一键取消请领' }).first()
    assert(await qxBtn.count() > 0, '正例:未请领药品出现[一键取消请领]')
    const firstRow = dialogBody.locator('.df-table__body .df-table__row, .df-table__body tr').filter({ hasText: '阿托伐他汀钙片' }).first()
    await firstRow.locator('input[type="checkbox"], .df-checkbox').first().click().catch(async e => { log(`勾选失败:${e.message.slice(0, 60)}`); await firstRow.click() })
    await page.waitForTimeout(800)
    await shot(page, '04-ql-selected')
    await qxBtn.click()
    await page.waitForTimeout(1000)
    const confirmBtn = page.locator('.df-message-box__wrapper:visible, .df-dialog__wrapper:visible').filter({ hasText: '确定要取消请领' }).getByRole('button', { name: /确\s*定/ }).first()
    await confirmBtn.click().catch(e => log(`确认框:${e.message.slice(0, 60)}`))
    await page.waitForTimeout(2000)
    const pageText = await page.textContent('body')
    assert(pageText.includes('取消请领成功'), '正例:取消请领成功提示')
    assert(quXiaoQlCalls >= 1, '正例:quXiaoQl 已调用')
    await page.waitForTimeout(2500)
    assert(zhuYuanJcCalls >= 2, '正例:操作后检测列表重查')

    // 待撤销医嘱
    const cxRow = dialogBody.locator('.df-table__row, tr').filter({ hasText: '待撤销医嘱' }).first()
    await cxRow.click().catch(e => log(`点分类失败:${e.message.slice(0, 60)}`))
    await page.waitForTimeout(1500)
    const cxb = dialogBody.getByRole('button', { name: '确定撤销' }).first()
    assert(await cxb.count() > 0, '正例:待撤销医嘱出现[确定撤销]')
    const yzRow = dialogBody.locator('.df-table__body .df-table__row, .df-table__body tr').filter({ hasText: '维生素C注射液' }).first()
    await yzRow.locator('input[type="checkbox"], .df-checkbox').first().click().catch(async e => { log(`勾选失败:${e.message.slice(0, 60)}`); await yzRow.click() })
    await page.waitForTimeout(800)
    await shot(page, '05-cx-selected')
    await cxb.click()
    await page.waitForTimeout(1000)
    const confirmBtn2 = page.locator('.df-message-box__wrapper:visible, .df-dialog__wrapper:visible').filter({ hasText: '确定要撤销' }).getByRole('button', { name: /确定撤销|确\s*定/ }).first()
    await confirmBtn2.click().catch(e => log(`确认框:${e.message.slice(0, 60)}`))
    await page.waitForTimeout(2000)
    const pageText2 = await page.textContent('body')
    assert(pageText2.includes('撤销成功'), '正例:撤销成功提示')
    assert(cheXiaoCalls >= 1, '正例:cheXiaoYiZhu 已调用')

    // 未复核医嘱 → 复核按钮 → FuHeDialog
    const jyRow = dialogBody.locator('.df-table__row, tr').filter({ hasText: '未复核医嘱' }).first()
    await jyRow.click().catch(e => log(`点分类失败:${e.message.slice(0, 60)}`))
    await page.waitForTimeout(1500)
    const fhb = dialogBody.getByRole('button', { name: '复核' }).first()
    assert(await fhb.count() > 0, '正例:未复核医嘱出现[复核]')
    await fhb.click()
    await page.waitForTimeout(3000)
    const fhDlg = page.locator('.df-dialog__wrapper:visible').filter({ hasText: '费用复核' }).first()
    assert(await fhDlg.count() > 0, '正例:弹出费用复核界面')
    await shot(page, '06-fuhe-dialog')
    const fhClose = fhDlg.getByRole('button', { name: /关\s*闭/ }).first()
    if (await fhClose.count()) { await fhClose.click(); await page.waitForTimeout(1500) }

    // 分类互斥：未停止医嘱无按钮
    const tzRow = dialogBody.locator('.df-table__row, tr').filter({ hasText: '未停止医嘱' }).first()
    await tzRow.click().catch(() => {})
    await page.waitForTimeout(1500)
    const tzBtns = await dialogBody.getByRole('button', { name: /确定撤销|复核|一键取消请领/ }).count()
    assert(tzBtns === 0, '正例:未停止医嘱无任何操作按钮(分类互斥)')
    await shot(page, '07-mutual-exclusive')
  }

  // 关闭弹窗（解锁）
  const closeBtn = ycyDialog.getByRole('button', { name: /取\s*消/ }).first()
  if (await closeBtn.count()) { await closeBtn.click(); await page.waitForTimeout(2000) }
  await browser.close()
  fs.writeFileSync(path.join(EVIDENCE, `P${PERM}-result.json`), JSON.stringify({ perm: PERM, zhuYuanJcCalls, quXiaoQlCalls, cheXiaoCalls, results }, null, 1))
  const failed = results.filter(r => !r.pass)
  log(`完成：${results.length - failed.length}/${results.length} 通过`)
  process.exit(failed.length ? 4 : 0)
})().catch(e => { console.error('[32936] fatal:', e.message); process.exit(1) })
