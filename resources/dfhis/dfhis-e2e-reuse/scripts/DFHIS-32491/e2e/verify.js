// DFHIS-32491 运行时 UI 验证：四模块费用绑定「停用收费项目标红」。
// 本地三件套 main:9000（代理 152 网关）+ zhushujugl:8033（feature worktree）+ bui:8034。
// 运行：E2E_PASSWORD=$(cat ../.e2e_pwd) NODE_PATH=../../DFHIS-32047/e2e/node_modules node verify.js
const { chromium } = require('playwright-core')
const path = require('path')
const fs = require('fs')

const SHOTS = path.resolve(__dirname, '../evidence/screenshots')
fs.mkdirSync(SHOTS, { recursive: true })
const results = []

function record (name, pass, detail) {
  results.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} | ${name} | ${detail}`)
}

async function login (page) {
  await page.goto('http://localhost:9000/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 60000 })
  const li = page.locator('input')
  await li.nth(0).fill('DBA')
  await li.nth(1).fill(process.env.E2E_PASSWORD)
  await li.nth(2).click()
  await page.waitForTimeout(2000)
  const sys = page.getByText('基础配置管理系统', { exact: false }).first()
  await sys.waitFor({ timeout: 30000 })
  await sys.click()
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /登\s*录/ }).first().click()
  await page.waitForTimeout(9000)
  const ok = page.getByRole('button', { name: '确 定' }).or(page.getByRole('button', { name: '确定' })).first()
  if (await ok.isVisible().catch(() => false)) await ok.click().catch(() => {})
  await page.waitForTimeout(6000)
}

async function scrollRedRowIntoView (page) {
  await page.evaluate(`(() => {
    const rows = [...document.querySelectorAll('tr.row-zuoFeiBz-1')]
    const row = rows[rows.length - 1]
    if (row && row.scrollIntoView) row.scrollIntoView({ block: 'center' })
  })()`).catch(() => {})
  await page.waitForTimeout(800)
}

async function dismissOverlays (page) {
  await page.evaluate(`(() => { document.querySelectorAll('.df-utils-message-wrapper,.el-message').forEach(e => e.remove()) })()`).catch(() => {})
}

const FIND_VM_FN = `(methodName) => {
  for (const el of document.querySelectorAll('*')) {
    const vm = el.__vue__
    if (vm && typeof vm[methodName] === 'function') return vm
  }
  return null
}`

async function callVm (page, methodName, fnBody) {
  return page.evaluate(`(async () => {
    const findVm = ${FIND_VM_FN}
    const vm = findVm(${JSON.stringify(methodName)})
    if (!vm) throw new Error('vm not found: ' + ${JSON.stringify(methodName)})
    const fn = new Function('vm', ${JSON.stringify('return (async () => {' + fnBody + '})()')})
    return await fn(vm)
  })()`)
}

async function inspectRedRows (page, scopeSelector) {
  return page.evaluate(`(() => {
    const scope = ${JSON.stringify(scopeSelector)} ? document.querySelector(${JSON.stringify(scopeSelector)}) : document
    const rows = [...(scope || document).querySelectorAll('tr.row-zuoFeiBz-1')]
    return rows.map(r => {
      const cells = [...r.querySelectorAll('td')].map(td => (td.innerText || '').trim()).filter(Boolean)
      const firstCell = r.querySelector('td')
      return {
        text: cells.join(' / ').slice(0, 120),
        color: firstCell ? getComputedStyle(firstCell).color : '',
        rowColor: getComputedStyle(r).color
      }
    })
  })()`)
}

async function run () {
  if (!process.env.E2E_PASSWORD) throw new Error('缺少 E2E_PASSWORD')
  const only = process.env.ONLY || ''
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1680, height: 1000 } })
  const page = await context.newPage()
  page.on('pageerror', () => {})
  await login(page)

  // ================= 1. 检查项目（真实数据：4768537 床旁透视下定位 绑定 停用 4764537 床旁透视） =================
  ;(only && only !== 'jiancha') ? null : await (async () => { try {
    await page.goto('http://localhost:9000/apps/19/yiZhuZiDian/jianChaXm', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(18000)
    await callVm(page, 'jianChaAddEidt', `
      vm.jianChaXm.query.queryString = '床旁透视'
      vm.getJianChaXmTable()
      return { ok: true }
    `)
    await page.waitForTimeout(6000)
    const sel = await callVm(page, 'jianChaAddEidt', `
      const row = vm.jianChaXm.tableData.find(r => String(r.jianChaXmId) === '4768537')
      if (!row) return { error: 'row not found', total: vm.jianChaXm.tableData.length, names: vm.jianChaXm.tableData.map(r => r.jianChaXmMc).slice(0, 8) }
      vm.tableRowClick(row)
      return { ok: true, name: row.jianChaXmMc }
    `)
    await page.waitForTimeout(8000)
    await dismissOverlays(page)
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32491-01-jianCha-main.png') })
    let reds = await inspectRedRows(page)
    record('检查项目主界面停用收费行标红', reds.some(r => r.color === 'rgb(255, 0, 0)' && /床旁透视|电针/.test(r.text)),
      `select=${JSON.stringify(sel)} redRows=${JSON.stringify(reds)}`)

    // 编辑弹窗
    await callVm(page, 'jianChaAddEidt', `
      const row = vm.jianChaXm.tableData.find(r => String(r.jianChaXmId) === '4768537')
      vm.jianChaAddEidt(row)
      return { opened: vm.jianChaDialogShow }
    `)
    await page.waitForTimeout(7000)
    await dismissOverlays(page)
    await scrollRedRowIntoView(page)
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32491-02-jianCha-dialog.png') })
    reds = await inspectRedRows(page)
    record('检查项目编辑弹窗停用收费行标红', reds.some(r => r.color === 'rgb(255, 0, 0)'),
      `redRows=${JSON.stringify(reds)}`)
    await callVm(page, 'jianChaAddEidt', `vm.jianChaDialogShow = false; return {}`)
    await page.waitForTimeout(1500)
  } catch (e) {
    record('检查项目停用收费行标红', false, 'error: ' + e.message)
  } })()

  // ================= 2. 医嘱项目（真实数据：3797419 血培养及鉴定 绑定 停用 4762095） =================
  ;(only && only !== 'yizhu') ? null : await (async () => { try {
    await page.goto('http://localhost:9000/apps/19/yiZhuZiDian/yiZhuXm', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(18000)
    const sel = await callVm(page, 'yiZhuXmEdit', `
      vm.yiZhuXm.queryParam.queryString = '血培养及鉴定'
      await vm.yiZhuXmDataLoad()
      const row = vm.yiZhuXmData.find(r => String(r.yiZhuXmId) === '3797419')
      if (!row) return { error: 'row not found', total: vm.yiZhuXmData.length, names: vm.yiZhuXmData.map(r => r.yiZhuXmMc).slice(0, 8) }
      vm.yiZhuXmRowClick(row)
      return { ok: true, name: row.yiZhuXmMc }
    `)
    await page.waitForTimeout(9000)
    await dismissOverlays(page)
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32491-03-yizhu-main.png') })
    let reds = await inspectRedRows(page)
    record('医嘱项目主界面停用收费行标红', reds.some(r => r.color === 'rgb(255, 0, 0)' && /血培养/.test(r.text)),
      `select=${JSON.stringify(sel)} redRows=${JSON.stringify(reds)}`)

    // 编辑弹窗
    await callVm(page, 'yiZhuXmEdit', `
      const row = vm.yiZhuXmData.find(r => String(r.yiZhuXmId) === '3797419')
      await vm.yiZhuXmEdit(row)
      return { opened: vm.dialogShow }
    `)
    await page.waitForTimeout(9000)
    await dismissOverlays(page)
    await scrollRedRowIntoView(page)
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32491-04-yizhu-dialog.png') })
    reds = await inspectRedRows(page)
    record('医嘱项目编辑弹窗停用收费行标红', reds.some(r => r.color === 'rgb(255, 0, 0)'),
      `redRows=${JSON.stringify(reds)}`)
    await callVm(page, 'yiZhuXmEdit', `vm.dialogShow = false; return {}`)
    await page.waitForTimeout(1500)
  } catch (e) {
    record('医嘱项目停用收费行标红', false, 'error: ' + e.message)
  } })()

  // ================= 3. 检验项目（真实数据：4740 血气分析 绑定 停用 4761625） =================
  ;(only && only !== 'jianyan') ? null : await (async () => { try {
    await page.goto('http://localhost:9000/apps/19/yiZhuZiDian/jianYanXm', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(18000)
    const sel = await callVm(page, 'jianYanAddEidt', `
      vm.jianYanXm.query.queryString = '血气分析'
      await vm.getJianYanXmTable()
      const row = vm.jianYanXm.tableData.find(r => String(r.jianYanXmId) === '4740')
      if (!row) return { error: 'row not found', total: vm.jianYanXm.tableData.length, names: vm.jianYanXm.tableData.map(r => r.jianYanMd).slice(0, 8) }
      vm.handleJianYanRowClick(row)
      return { ok: true, name: row.jianYanMd }
    `)
    await page.waitForTimeout(9000)
    await dismissOverlays(page)
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32491-05-jianYan-main.png') })
    let reds = await inspectRedRows(page)
    record('检验项目主界面停用收费行标红', reds.some(r => r.color === 'rgb(255, 0, 0)' && /血气/.test(r.text)),
      `select=${JSON.stringify(sel)} redRows=${JSON.stringify(reds)}`)

    // 编辑弹窗
    await callVm(page, 'jianYanAddEidt', `
      const row = vm.jianYanXm.tableData.find(r => String(r.jianYanXmId) === '4740')
      vm.jianYanAddEidt(row)
      return { opened: vm.jianYanDialogShow }
    `)
    await page.waitForTimeout(8000)
    await dismissOverlays(page)
    await scrollRedRowIntoView(page)
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32491-06-jianYan-dialog.png') })
    reds = await inspectRedRows(page)
    record('检验项目编辑弹窗停用收费行标红', reds.some(r => r.color === 'rgb(255, 0, 0)'),
      `redRows=${JSON.stringify(reds)}`)
    await callVm(page, 'jianYanAddEidt', `vm.jianYanDialogShow = false; return {}`)
    await page.waitForTimeout(1500)
  } catch (e) {
    record('检验项目停用收费行标红', false, 'error: ' + e.message)
  } })()

  // ================= 4. 给药方式（152 无停用绑定；验证标志合并链路 + 渲染模拟） =================
  ;(only && only !== 'geiyaofs') ? null : await (async () => { try {
    await page.goto('http://localhost:9000/apps/19/jiChuShuJu/geiYaoFs', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(18000)
    await dismissOverlays(page)
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32491-07-geiYaoFs-list.png') })
    // 先搜索（geiYaoFsQuery 不返回 promise，拆两步规避竞态）
    await callVm(page, 'geiYaoFsEdit', `
      vm.geiYaoFs.queryParam.geiYaoFsMc = '静点'
      vm.geiYaoFsQuery()
      return { ok: true }
    `)
    await page.waitForTimeout(9000)
    const data = await callVm(page, 'geiYaoFsEdit', `
      const row = (vm.geiYaoFs.data || []).find(r => String(r.geiYaoFsId) === '6888')
      if (!row) return { error: 'row not found', total: (vm.geiYaoFs.data || []).length, names: (vm.geiYaoFs.data || []).map(r => r.geiYaoFsMc).slice(0, 8) }
      vm.geiYaoFsRowClick(row)
      await vm.$nextTick()
      vm.geiYaoFsEdit(row)
      return { ok: true, name: row.geiYaoFsMc, show: vm.$refs.gyfsDialog && vm.$refs.gyfsDialog.geiYaoFsShow }
    `)
    await page.waitForTimeout(9000)
    const state = await callVm(page, 'geiYaoFsEdit', `
      return {
        show: vm.$refs.gyfsDialog && vm.$refs.gyfsDialog.geiYaoFsShow,
        list: (vm.sfxmList || []).map(r => ({ sfxm: r.shouFeiXm, mc: r.shouFeiXmMc, flag: r.zuoFeiBz, lx: r.xiangMuLx }))
      }
    `)
    data.sfxm = state.list
    console.log('DIAG-DATA:', JSON.stringify(data), 'STATE-SHOW:', state.show)
    await dismissOverlays(page)
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32491-08-geiYaoFs-dialog.png') })
    const rows = (data.sfxm || []).filter(r => String(r.lx) !== '4')
    const withFlag = rows.filter(r => r.flag !== undefined && r.flag !== null)
    record('给药方式停用标志合并链路（152 全为正常=0）', rows.length > 0 && withFlag.length === rows.length,
      `rows=${JSON.stringify(rows.slice(0, 6))} withFlag=${withFlag.length}/${rows.length}`)

    // 渲染模拟：仅内存把一行标志置 1，验证同一 rowClassName/CSS 链路的红色渲染（不落库）
    const sim = await callVm(page, 'geiYaoFsEdit', `
      if (!vm.$refs.gyfsDialog.geiYaoFsShow) {
        const reopenRow = (vm.geiYaoFs.data || []).find(r => String(r.geiYaoFsId) === '6888') || (vm.geiYaoFs.data || [])[0]
        vm.geiYaoFsEdit(reopenRow)
        await new Promise(resolve => setTimeout(resolve, 2500))
      }
      const target = (vm.sfxmList || []).find(r => String(r.xiangMuLx) !== '4')
      if (!target) return { error: 'no row' }
      vm.$set(target, 'zuoFeiBz', 1)
      vm.sfxmList = vm.sfxmList.slice()
      vm.$forceUpdate && vm.$forceUpdate()
      await vm.$nextTick()
      const dialog = vm.$refs && vm.$refs.gyfsDialog
      const table = dialog && dialog.$refs && dialog.$refs.sfxmTable
      return {
        ok: true,
        mc: target.shouFeiXmMc,
        flag: target.zuoFeiBz,
        dialogShow: dialog && dialog.geiYaoFsShow,
        sameRow: table && (table.data || [])[0] === target,
        tableDataFlag: table && (table.data || [])[0] && (table.data || [])[0].zuoFeiBz
      }
    `)
    await page.waitForTimeout(3000)
    await scrollRedRowIntoView(page)
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32491-09-geiYaoFs-simulated-red.png') })
    const simReds = await inspectRedRows(page)
    record('给药方式红色渲染链路（内存模拟，1 行置停用标志）',
      simReds.some(r => r.color === 'rgb(255, 0, 0)'),
      `sim=${JSON.stringify(sim)} redRows=${JSON.stringify(simReds)}`)
    await callVm(page, 'geiYaoFsEdit', `vm.$refs.gyfsDialog.geiYaoFsShow = false; return {}`)
    await page.waitForTimeout(1500)
  } catch (e) {
    record('给药方式标红链路', false, 'error: ' + e.message)
  } })()

  await browser.close()
  const failed = results.filter(r => !r.pass)
  console.log(`\n===== SUMMARY: ${results.length - failed.length}/${results.length} passed =====`)
  fs.writeFileSync(path.resolve(__dirname, '../evidence/ui-verify-results.json'), JSON.stringify(results, null, 2))
  process.exit(failed.length ? 1 : 0)
}

run().catch(e => { console.error('VERIFY ERROR:', e.stack || e.message); process.exit(1) })
