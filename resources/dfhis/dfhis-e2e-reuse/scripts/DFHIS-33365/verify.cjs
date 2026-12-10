'use strict'
// DFHIS-33365 规则配置管理 -> 手术类 -> 新增/编辑 -> 批量导入（导入手术项目）-> 按编码/名称查询
// 在线 151 门户真实登录；DIST_DIR 存在时把本地构建包经门户同源前缀挂进在线壳。全程不保存规则（只读）。
// 用法：
//   RUN=base-deployed EXPECT=base node verify.cjs                      # 修复前复现（线上部署包）
//   DIST_DIR=<dist> RUN=fixed EXPECT=fixed node verify.cjs              # 修复后验收（本地构建包）
const fs = require('fs')
const { PORTAL, path, sleep, waitFor, launch } = require('./lib.cjs')

const BUNDLE_PREFIX = '/__dfhis33365_bundle/'
const APP_NAME = 'df-web-guizeyq'
const DIST_DIR = process.env.DIST_DIR ? path.resolve(process.env.DIST_DIR) : ''
const RUN = process.env.RUN || 'run'
const EXPECT = process.env.EXPECT || 'fixed' // fixed | base
const OUT_DIR = path.join(__dirname, 'out', RUN)
const SURGERY_PATH = '/api/gy-jichufw/shouShuGl/pageList'
// 手术分页接口（ShouShuGlController.pageList）不接受 queryString，关键字入参是 shouShuMc，
// 后端 buildFilter 对 shouShuMc / shuRuMa1 / icd9 / shouShuJbMc 四个字段做 like
const SURGERY_NAME_KEY = 'shouShuMc'
const MATCH_FIELDS = ['shouShuMc', 'shuRuMa1', 'icd9', 'shouShuJbMc']
const SIBLINGS = [
  { tree: '诊断类', path: '/api/gy-jichufw/jiBing/pageList' },
  { tree: '检查类', path: '/api/gy-jichufw/jianChaXm/getPageXxXx' },
  { tree: '检验类', path: '/api/gy-jichufw/jianYanXm/getPage' },
  { tree: '诊疗类', path: '/api/gy-jichufw/yiZhuXm/pageList' },
  { tree: '收费类', path: '/api/gy-jichufw/shouFeiXm/getPage' }
]

const rowMatches = (row, kw) => {
  const k = String(kw).toLowerCase()
  return MATCH_FIELDS.some(f => row[f] !== undefined && row[f] !== null && String(row[f]).toLowerCase().includes(k))
}
const rowsSummary = rows => rows.map(r => ({ icd9: r.icd9, shouShuMc: r.shouShuMc })).slice(0, 5)
const paramOf = (query, key) => {
  const hit = String(query || '').split('&').find(p => p.startsWith(key + '='))
  return hit ? hit.slice(key.length + 1) : undefined
}

async function main () {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const rec = { run: RUN, expect: EXPECT, portal: PORTAL, dist: DIST_DIR || null, startedAt: new Date().toISOString(), served: [], missing: [], requests: [], checks: [], notes: [], pageErrors: [] }
  // D 开头的检查项是缺陷判据：EXPECT=base 时必须全部 FAIL（复现），EXPECT=fixed 时必须全部 PASS
  const check = (id, desc, pass, detail) => {
    rec.checks.push({ id, desc, pass: !!pass, detail, defect: /^D\d/.test(id) })
    console.log(`${pass ? 'PASS' : 'FAIL'} [${id}] ${desc}` + (detail === undefined ? '' : ' :: ' + JSON.stringify(detail).slice(0, 420)))
  }
  const note = (step, data) => { rec.notes.push({ step, data }); return data }
  const shot = async (page, name) => { try { await page.screenshot({ path: path.join(OUT_DIR, name + '.png') }) } catch (e) { note('shot-failed', { name, error: String(e).slice(0, 120) }) } }
  const finalize = (status, fatal) => {
    const required = rec.checks.filter(c => !c.optional)
    const defect = rec.checks.filter(c => c.defect)
    rec.summary = {
      total: rec.checks.length, passed: rec.checks.filter(c => c.pass).length, failed: rec.checks.filter(c => !c.pass).length,
      defectChecks: defect.length, defectChecksFailed: defect.filter(c => !c.pass).length,
      status, fatal: fatal ? String(fatal).slice(0, 600) : null, finishedAt: new Date().toISOString()
    }
    fs.writeFileSync(path.join(OUT_DIR, 'result.json'), JSON.stringify(rec, null, 2))
    console.log('SUMMARY ' + JSON.stringify(rec.summary))
    return status === 'PASS' ? 0 : 1
  }

  let browser
  try {
    if (DIST_DIR && !fs.existsSync(path.join(DIST_DIR, 'index.html'))) throw new Error('DIST_DIR 下没有 index.html: ' + DIST_DIR)
    const launched = await launch(rec, { appName: APP_NAME, entry: DIST_DIR ? `${PORTAL}${BUNDLE_PREFIX}` : '', distDir: DIST_DIR, bundlePrefix: BUNDLE_PREFIX })
    browser = launched.browser
    const page = launched.page

    const dlg = () => page.locator('.df-dialog__wrapper.dialog-guize:visible')
    const outer = () => page.locator('.df-dialog__wrapper:visible').filter({ has: page.locator('.df-dialog__title', { hasText: /规则维护/ }) }).last()
    const lastReq = (pathName, from = 0) => {
      for (let i = rec.requests.length - 1; i >= from; i--) if (rec.requests[i].path === pathName) return rec.requests[i]
      return null
    }
    const waitReq = (pathName, from, timeout = 25000) => waitFor(() => lastReq(pathName, from), timeout, 300)
    const vmState = () => page.evaluate(() => {
      const el = document.querySelector('.df-dialog__wrapper.dialog-guize')
      let vm = el && el.__vue__
      for (let i = 0; vm && i < 12 && !(vm.$data && 'jiaoYanXmList' in vm.$data); i++) vm = vm.$parent
      if (!vm) return null
      const idKey = vm.propskey && vm.propskey.xiangMuId
      const nameKey = vm.propskey && vm.propskey.xiangMuMc
      return {
        title: typeof vm.getDialogTitle === 'function' ? vm.getDialogTitle() : null,
        queryString: vm.queryString,
        total: vm.pagination && vm.pagination.total,
        pageIndex: vm.pagination && vm.pagination.pageIndex,
        pageSize: vm.pagination && vm.pagination.pageSize,
        listLength: vm.jiaoYanXmList.length,
        rows: vm.jiaoYanXmList.slice(0, 100).map(r => ({ id: r[idKey], name: r[nameKey] })),
        propskey: Object.assign({}, vm.propskey),
        selectedCount: vm.selectTableAll.length
      }
    })
    const uiState = () => page.evaluate(() => {
      const el = document.querySelector('.df-dialog__wrapper.dialog-guize')
      if (!el) return null
      const tables = Array.from(el.querySelectorAll('.df-table'))
      const text = el.innerText || ''
      const m = text.match(/共\s*(\d+)\s*条/)
      return { pagerTotal: m ? Number(m[1]) : null, leftTableText: tables[0] ? tables[0].innerText.slice(0, 1500) : null, tableCount: tables.length }
    })

    const openRuleConfig = async () => {
      await page.getByText('菜单', { exact: true }).first().click()
      await sleep(2000)
      await page.getByText('规则管理', { exact: true }).first().click()
      await sleep(2000)
      await page.getByText('规则配置管理', { exact: true }).first().click()
      await sleep(6000)
    }
    const closeImport = async () => {
      const cancel = dlg().getByText('取 消', { exact: true }).first()
      if (await cancel.count()) await cancel.click({ timeout: 5000 })
      await sleep(1200)
    }
    const closeOuter = async () => {
      const cancel = outer().getByText('取 消', { exact: true }).first()
      if (await cancel.count()) await cancel.click({ timeout: 5000 })
      await sleep(1200)
    }
    const selectCategory = async (name) => {
      await page.getByText(name, { exact: true }).first().click()
      await sleep(2500)
    }
    // 新增/编辑 -> 批量导入 -> 导入弹窗；返回弹窗打开前 request 游标
    const openImport = async (entry) => {
      if (entry === 'edit') {
        const edit = page.getByText('编辑', { exact: true }).filter({ visible: true }).first()
        await edit.click({ timeout: 15000 })
      } else {
        await page.getByText('新增', { exact: true }).first().click()
      }
      await waitFor(async () => (await outer().count()) > 0, 20000, 500)
      await sleep(1500)
      const from = rec.requests.length
      await outer().getByText('批量导入', { exact: true }).first().click()
      const opened = await waitFor(async () => (await dlg().count()) > 0, 20000, 400)
      if (!opened) throw new Error('导入弹窗未打开')
      return from
    }
    const search = async (keyword, useEnter, pathName = SURGERY_PATH) => {
      const from = rec.requests.length
      const input = dlg().locator('input[placeholder="请输入关键字"]')
      await input.fill(keyword)
      if (useEnter) await input.press('Enter')
      else await dlg().getByText('查询', { exact: true }).first().click()
      const hit = await waitReq(pathName, from)
      await sleep(1500)
      return hit
    }
    // 分页条在只有一页时隐藏（hide-on-single-page），此时读不到「共 N 条」
    const pagerMatches = (ui, st) => !!(ui && st && (ui.pagerTotal === st.total || (ui.pagerTotal === null && st.total <= st.pageSize)))
    // 关键字是否以该接口认识的入参到达后端
    const keywordDelivered = (hit) => paramOf(hit.query, SURGERY_NAME_KEY) !== undefined || paramOf(hit.query, 'queryString') !== undefined

    // ---------------- 登录后导航 ----------------
    await openRuleConfig()
    if (DIST_DIR) {
      const servedCount = rec.served.length
      const localJs = rec.served.filter(f => /^js\/.*\.js$/.test(f)).length
      check('L01', '本地构建包已挂进在线壳（门户同源前缀应答 js 资源）', servedCount > 0 && localJs > 0, { served: rec.served.slice(0, 12), missing: rec.missing.slice(0, 5) })
      const cfg = await page.evaluate(async (u) => { try { const r = await fetch(u, { cache: 'no-store' }); return await r.text() } catch (e) { return 'ERR ' + e } }, `${PORTAL}${BUNDLE_PREFIX}config.json`)
      note('local-config', cfg.slice(0, 300))
      await shot(page, '00-rule-config')
    }

    // ---------------- 手术类：新增 -> 批量导入 ----------------
    await selectCategory('手术类')
    await shot(page, '01-shoushu-list')
    let from = await openImport('add')
    const initial = await waitReq(SURGERY_PATH, from)
    await sleep(1200)
    const st0 = await vmState()
    await shot(page, '02-import-initial')
    check('K01', '导入弹窗标题为「导入手术项目」', st0 && st0.title === '导入手术项目', { title: st0 && st0.title })
    const T_ALL = initial && initial.totalRows
    check('K02', '打开弹窗先加载未过滤的全量列表', initial && initial.code === 1 && T_ALL > 100 && paramOf(initial.query, 'pageIndex') === '1', { query: initial && initial.query, totalRows: T_ALL, listLength: initial && initial.listLength })
    note('surgery-initial', { query: initial && initial.query, totalRows: T_ALL, rowKeys: initial && initial.rowKeys })
    const CODE = process.env.CODE || '78.4802'
    // R1（接口回放，只读）：同一接口分别用 queryString 与 shouShuMc 携带编码，核对后端实际入参契约
    try {
      const headers = {}
      Object.entries(rec._nativeHeaders || {}).forEach(([k, v]) => { if (!/^(content-length|host|connection|content-type)$/i.test(k)) headers[k] = v })
      const replay = async (query) => {
        const resp = await page.request.post(`${PORTAL}${SURGERY_PATH}?${query}`, { headers, failOnStatusCode: false })
        const text = await resp.text()
        let json = null
        try { json = JSON.parse(text) } catch (e) {}
        const d = json && json.returnData
        return { http: resp.status(), code: json && json.returnCode, totalRows: d && d.totalRows, listLength: d && Array.isArray(d.list) ? d.list.length : undefined, firstIds: d && Array.isArray(d.list) ? d.list.slice(0, 3).map(r => r.icd9) : undefined }
      }
      const rQuery = await replay(`pageIndex=1&pageSize=100&queryString=${encodeURIComponent(CODE)}&iFouXsZf=0`)
      const rName = await replay(`pageIndex=1&pageSize=100&shouShuMc=${encodeURIComponent(CODE)}&iFouXsZf=0`)
      const rBoth = await replay(`pageIndex=1&pageSize=100&shouShuMc=${encodeURIComponent('跖骨')}&iFouXsZf=0`)
      rec.replay = { queryString: rQuery, shouShuMcCode: rName, shouShuMcName: rBoth }
      check('R1', `接口回放：${SURGERY_PATH} 不识别 queryString（总数仍为全量）`, rQuery.code === 1 && rQuery.totalRows === T_ALL, rQuery)
      check('R2', `接口回放：${SURGERY_PATH} 用 shouShuMc 携带编码「${CODE}」可过滤（0 < 总数 < ${T_ALL}）`, rName.code === 1 && rName.totalRows > 0 && rName.totalRows < T_ALL, rName)
      check('R3', '接口回放：shouShuMc 携带名称「跖骨」可过滤', rBoth.code === 1 && rBoth.totalRows > 0 && rBoth.totalRows < T_ALL, rBoth)
    } catch (e) {
      check('R1', '接口回放执行成功', false, { error: String(e && e.message || e).slice(0, 240) })
    }
        {
      const list = (rec.gz009 && Array.isArray(rec.gz009.returnData)) ? rec.gz009.returnData : []
      const items = list.map(x => { let src = ''; try { src = JSON.parse(x.daiMaId || '{}').source || '' } catch (e) {} return { mc: x.daiMaMc, source: src } })
      note('gz009', { count: items.length, items, surgeryPageListConfigs: items.filter(i => /shouShuGl\/pageList/.test(i.source)) })
    }

    // D1 按编码查询
    const codeHit = await search(CODE, false)
    const codeRows = (codeHit && codeHit.rows) || []
    const codeAllMatch = codeRows.length > 0 && codeRows.every(r => String(r.icd9 || '').includes(CODE))
    const codeFiltered = !!(codeHit && codeHit.totalRows > 0 && codeHit.totalRows < T_ALL)
    const stC = await vmState()
    const uiC = await uiState()
    await shot(page, '03-search-code')
    check('D1', `按编码「${CODE}」点查询：后端返回被过滤（0 < 总数 < ${T_ALL}）`, codeFiltered, { requestQuery: codeHit && codeHit.query, totalRows: codeHit && codeHit.totalRows, rows: rowsSummary(codeRows) })
    check('D2', `按编码「${CODE}」查询：返回行 ICD9 全部包含关键字`, codeAllMatch, { rows: rowsSummary(codeRows) })
    check('K03', '按编码查询：弹窗列表与分页总数等于后端过滤结果', !!(stC && uiC && stC.total === (codeHit && codeHit.totalRows) && pagerMatches(uiC, stC) && stC.rows.length === codeRows.length && stC.rows.every(r => String(r.id || '').includes(CODE))), { vmTotal: stC && stC.total, pagerTotal: uiC && uiC.pagerTotal, vmRows: stC && stC.rows.slice(0, 5) })
    check('K04', '按编码查询：关键字以手术分页接口认识的入参（shouShuMc）到达后端', !!(codeHit && paramOf(codeHit.query, SURGERY_NAME_KEY) === CODE), { requestQuery: codeHit && codeHit.query })

    // D3 按名称查询：关键字取编码命中行的名称前两个字符
    const nameRow = codeRows[0] || {}
    const NAME = process.env.NAME || String(nameRow.shouShuMc || '').slice(0, 2)
    const nameHit = await search(NAME, true)
    const nameRows = (nameHit && nameHit.rows) || []
    const nameFiltered = !!(nameHit && nameHit.totalRows > 0 && nameHit.totalRows < T_ALL)
    const nameAllMatch = nameRows.length > 0 && nameRows.every(r => rowMatches(r, NAME))
    const stN = await vmState()
    const uiN = await uiState()
    await shot(page, '04-search-name')
    check('D3', `按名称「${NAME}」回车查询：后端返回被过滤（0 < 总数 < ${T_ALL}）`, NAME.length >= 1 && nameFiltered, { requestQuery: nameHit && nameHit.query, totalRows: nameHit && nameHit.totalRows, rows: rowsSummary(nameRows) })
    check('K05', `按名称「${NAME}」查询：返回行全部命中（名称/输入码/ICD9/手术级别名称模糊匹配）`, nameAllMatch, { rows: rowsSummary(nameRows) })
    check('K06', '按名称查询：回车触发查询且弹窗分页总数等于后端结果', !!(stN && uiN && stN.total === (nameHit && nameHit.totalRows) && pagerMatches(uiN, stN) && stN.queryString === NAME), { vmQueryString: stN && stN.queryString, vmTotal: stN && stN.total, pagerTotal: uiN && uiN.pagerTotal })

    // K07 清空关键字恢复全量
    const clearHit = await search('', false)
    const stClear = await vmState()
    check('K07', '清空关键字后查询恢复全量列表', !!(clearHit && clearHit.totalRows === T_ALL && stClear && stClear.total === T_ALL), { requestQuery: clearHit && clearHit.query, totalRows: clearHit && clearHit.totalRows })

    // K08 关键字 + 分页
    const PAGE_KW = process.env.PAGE_KW || '切除术'
    const page1 = await search(PAGE_KW, false)
    let page2 = null
    if (page1 && page1.totalRows > (page1.pageSize || 100)) {
      const fromP = rec.requests.length
      await dlg().locator('.df-pager .number, .df-pagination .number:visible').filter({ hasText: /^2$/ }).first().click({ timeout: 8000 })
      page2 = await waitReq(SURGERY_PATH, fromP, 20000)
    }
    const stP = await vmState()
    await shot(page, '05-search-page2')
    check('K08', `关键字「${PAGE_KW}」翻到第 2 页：请求携带第 2 页与关键字，列表仍只含命中行`, !!(page1 && page1.totalRows > (page1.pageSize || 100) && page2 && paramOf(page2.query, 'pageIndex') === '2' && keywordDelivered(page2) && stP && stP.pageIndex === 2 && stP.rows.length === Math.min(page2.listLength || 0, 100) && (page2.rows || []).every(r => rowMatches(r, PAGE_KW))), { page1Query: page1 && page1.query, page2Query: page2 && page2.query, vmPageIndex: stP && stP.pageIndex, vmRows: stP && stP.rows.slice(0, 3) })

    // K13 停在第 2 页时输入新编码查询：必须回到第 1 页并展示命中行
    const stBefore13 = await vmState()
    const carryHit = await search(CODE, false)
    const carryReqs = rec.requests.filter(r => r.path === SURGERY_PATH && r.at >= carryHit.at - 1).slice(-4).map(r => ({ pageIndex: paramOf(r.query, 'pageIndex'), query: r.query, totalRows: r.totalRows }))
    await sleep(2500)
    const st13 = await vmState()
    const ui13 = await uiState()
    await shot(page, '06b-search-from-page2')
    check('K13', `停在第 ${stBefore13 && stBefore13.pageIndex} 页时按编码「${CODE}」查询：请求从第 1 页发出，弹窗回到第 1 页并展示命中行`, !!(stBefore13 && stBefore13.pageIndex > 1 && carryHit && paramOf(carryHit.query, 'pageIndex') === '1' && carryHit.totalRows > 0 && carryHit.totalRows < T_ALL && st13 && st13.pageIndex === 1 && st13.rows.length === carryHit.listLength && st13.rows.length > 0 && st13.rows.every(r => String(r.id || '').includes(CODE)) && pagerMatches(ui13, st13)), { requests: carryReqs, vmPageIndex: st13 && st13.pageIndex, vmRows: st13 && st13.rows.slice(0, 3), pagerTotal: ui13 && ui13.pagerTotal })

    // K09 不存在的编码返回空列表且不报错
    const noneHit = await search('ZZ_NOT_EXIST_33365', false)
    const stNone = await vmState()
    await shot(page, '06-search-none')
    check('K09', '查询不存在的关键字返回空列表（总数 0、列表 0 行）且接口正常', !!(noneHit && noneHit.code === 1 && noneHit.totalRows === 0 && stNone && stNone.total === 0 && stNone.listLength === 0), { requestQuery: noneHit && noneHit.query, totalRows: noneHit && noneHit.totalRows, message: noneHit && noneHit.message, vmTotal: stNone && stNone.total, vmRows: stNone && stNone.listLength })

    // K10 勾选 -> 保存 回填到规则弹窗（不保存规则）
    const pickHit = await search(CODE, false)
    const beforeSel = await vmState()
    if (beforeSel && beforeSel.rows.length) {
      await dlg().locator('.df-table').first().locator('tbody .df-checkbox__inner:visible').first().click({ timeout: 8000 })
      await sleep(1000)
      const afterSel = await vmState()
      await shot(page, '07-row-selected')
      await dlg().getByText('保 存', { exact: true }).first().click()
      await sleep(2000)
      const outerText = await outer().innerText()
      const firstName = String(beforeSel.rows[0].name || '')
      const importClosed = (await dlg().count()) === 0
      check('K10', '勾选编码命中行 -> 保存：导入弹窗关闭，规则弹窗项目列表出现该行', !!(afterSel && afterSel.selectedCount === 1 && importClosed && outerText.includes(CODE) && firstName && outerText.includes(firstName)), { selectedCount: afterSel && afterSel.selectedCount, importClosed, hasCode: outerText.includes(CODE), hasName: !!firstName && outerText.includes(firstName) })
      await shot(page, '08-outer-after-import')
    } else {
      check('K10', '勾选编码命中行 -> 保存：规则弹窗项目列表出现该行', false, { reason: '编码查询无结果，无法勾选' })
    }
    await closeImport()
    await closeOuter()

    // ---------------- 手术类：编辑入口（工单标题路径） ----------------
    try {
      const fromE = await openImport('edit')
      const initE = await waitReq(SURGERY_PATH, fromE)
      await sleep(1200)
      const outerTitle = await outer().locator('.df-dialog__title').first().innerText()
      const stE = await vmState()
      const editHit = await search(CODE, false)
      const editRows = (editHit && editHit.rows) || []
      const stE2 = await vmState()
      await shot(page, '09-edit-search-code')
      check('D4', `编辑 -> 批量导入 -> 按编码「${CODE}」查询：后端返回被过滤`, !!(initE && editHit && editHit.totalRows > 0 && editHit.totalRows < initE.totalRows && editRows.every(r => String(r.icd9 || '').includes(CODE))), { outerTitle, importTitle: stE && stE.title, requestQuery: editHit && editHit.query, totalRows: editHit && editHit.totalRows, initTotal: initE && initE.totalRows })
      check('K11', '编辑入口：弹窗列表只含编码命中行且关键字经 shouShuMc 送达', !!(stE2 && stE2.total === (editHit && editHit.totalRows) && editHit && paramOf(editHit.query, SURGERY_NAME_KEY) === CODE), { vmTotal: stE2 && stE2.total, requestQuery: editHit && editHit.query })
      await closeImport()
      await closeOuter()
    } catch (e) {
      check('D4', '编辑 -> 批量导入 -> 按编码查询：后端返回被过滤', false, { error: String(e && e.message || e).slice(0, 240) })
      check('K11', '编辑入口：弹窗列表只含编码命中行且关键字经 shouShuMc 送达', false, { error: String(e && e.message || e).slice(0, 240) })
      try { await closeImport(); await closeOuter() } catch (e2) {}
    }

    // ---------------- 兄弟分类回归：queryString 入参分类不受影响 ----------------
    for (const s of SIBLINGS) {
      try {
        await selectCategory(s.tree)
        const fromS = await openImport('add')
        const initS = await waitReq(s.path, fromS)
        await sleep(1200)
        const stS = await vmState()
        const kw = String((stS && stS.rows[0] && stS.rows[0].name) || '').replace(/\s+/g, '').slice(0, 2) || '1'
        const hitS = await search(kw, false, s.path)
        const stS2 = await vmState()
        // 收费类把入参放在请求体，其余分类放在查询串
        let sentS = {}
        try {
          const body = hitS && hitS.body ? JSON.parse(hitS.body) : {}
          // 收费类入参在请求体，其余分类在查询串；POST 空体 {} 时以查询串为准
          sentS = Object.assign({}, body, Object.fromEntries(new URLSearchParams(String((hitS && hitS.query) || ''))))
        } catch (e) {}
        check(`S-${s.tree}`, `${s.tree} 批量导入按编码「${kw}」查询仍走 queryString 且被过滤`, !!(initS && hitS && sentS.queryString === kw && sentS.shouShuMc === undefined && hitS.totalRows > 0 && hitS.totalRows < initS.totalRows && stS2 && stS2.total === hitS.totalRows && stS2.rows.length === Math.min(hitS.listLength || 0, 100)), { importTitle: stS && stS.title, requestQuery: hitS && hitS.query, body: hitS && hitS.body, initTotal: initS && initS.totalRows, totalRows: hitS && hitS.totalRows, vmRows: stS2 && stS2.rows.slice(0, 3) })
        await closeImport()
        await closeOuter()
      } catch (e) {
        check(`S-${s.tree}`, `${s.tree} 批量导入查询仍走 queryString 且被过滤`, false, { error: String(e && e.message || e).slice(0, 240) })
        try { await closeImport(); await closeOuter() } catch (e2) {}
      }
    }
    // P1（探查，不计入判定）：分类停在第 2 页时输入新关键字查询，观察页码是否回到第 1 页
    try {
      await selectCategory('检查类')
      const fromP = await openImport('add')
      await waitReq(SIBLINGS[1].path, fromP)
      await sleep(1000)
      const fromP2 = rec.requests.length
      await dlg().locator('.df-pager .number, .df-pagination .number:visible').filter({ hasText: /^2$/ }).first().click({ timeout: 8000 })
      await waitReq(SIBLINGS[1].path, fromP2)
      await sleep(1200)
      const stP0 = await vmState()
      const kw = String((stP0 && stP0.rows[0] && stP0.rows[0].name) || '').slice(0, 2) || '1'
      const fromP3 = rec.requests.length
      await search(kw, false, SIBLINGS[1].path)
      await sleep(3500)
      const seq = rec.requests.slice(fromP3).filter(r => r.path === SIBLINGS[1].path).map(r => ({ pageIndex: paramOf(r.query, 'pageIndex'), queryString: paramOf(r.query, 'queryString'), totalRows: r.totalRows, listLength: r.listLength }))
      const stP1 = await vmState()
      note('P1-page-carry', { keyword: kw, pageIndexBefore: stP0 && stP0.pageIndex, requests: seq, pageIndexAfter: stP1 && stP1.pageIndex, rowsAfter: stP1 && stP1.listLength })
      await closeImport()
      await closeOuter()
    } catch (e) {
      note('P1-page-carry-error', String(e && e.message || e).slice(0, 200))
      try { await closeImport(); await closeOuter() } catch (e2) {}
    }
    let baseErrors = []
    try { baseErrors = JSON.parse(fs.readFileSync(path.join(__dirname, 'out', 'base-deployed', 'result.json'), 'utf8')).pageErrors || [] } catch (e) {}
    const newErrors = rec.pageErrors.filter(e => !baseErrors.includes(e))
    check('K12', '全程无新增页面脚本错误（与线上部署包基线比对）', newErrors.length === 0, { newErrors: newErrors.slice(0, 5), baseErrorCount: baseErrors.length, runErrorCount: rec.pageErrors.length })
  } catch (e) {
    rec.fatal = String(e && e.stack || e).slice(0, 900)
    console.log('FATAL ' + rec.fatal)
  } finally {
    if (browser) await browser.close().catch(() => {})
  }
  const required = rec.checks.filter(c => !c.optional)
  const defect = rec.checks.filter(c => c.defect)
  if (rec.fatal) return finalize('ERROR', rec.fatal)
  if (EXPECT === 'base') {
    const reproduced = defect.length > 0 && defect.every(c => !c.pass)
    return finalize(reproduced ? 'PASS' : 'FAIL', reproduced ? null : { reason: '基线包未全部复现缺陷', defect: defect.map(c => ({ id: c.id, pass: c.pass })) })
  }
  return finalize(required.every(c => c.pass) ? 'PASS' : 'FAIL', null)
}
main().then(code => process.exit(code)).catch(e => { console.error('FATAL', e); process.exit(1) })
