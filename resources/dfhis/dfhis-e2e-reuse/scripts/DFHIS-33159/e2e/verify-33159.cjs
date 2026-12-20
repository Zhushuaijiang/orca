// DFHIS-33159 运行时验证：病区医生站检查分类弹窗多申请单分组依次打开
// 机制：同一轮套用对多个检查申请单分组连续触发弹窗打开。旧实现并发打开互相覆盖，
// 每次只显示其中一个分组；修复后首个分组先显示，关闭后再显示下一个分组。
// 本脚本经 152 门户 devDebug 挂载本地 dev server 子应用，用真实页面组件方法触发两次打开，
// 读取真实弹窗组件状态判定先后顺序；不保存、不提交任何医嘱。
//
// 用法：
//   PLAYWRIGHT_MODULE=/path/playwright-core DFHIS_BASE_URL=http://192.168.1.152:8015 \
//   E2E_ENTRY=//127.0.0.1:8031 E2E_EXPECT=fix E2E_PATIENT='721测试' E2E_OUT=/path/out \
//   node verify-33159.cjs
//   E2E_EXPECT=bug 用于改前基线（期望只出现最后一个分组且关闭后不再弹窗）。
const fs = require('fs')
const path = require('path')
const {chromium} = (process.env.PLAYWRIGHT_MODULE ? require(process.env.PLAYWRIGHT_MODULE) : require('../../_portable_e2e_env.cjs').loadPlaywright())

const PORTAL = process.env.DFHIS_BASE_URL || 'http://192.168.1.152:8015'
const ENTRY = process.env.E2E_ENTRY || '//127.0.0.1:8031'
const ENTRY_KEY = ENTRY.replace(/^\/\//, '').replace(/\/$/, '')
const EXPECT = process.env.E2E_EXPECT || 'fix'
const WARDS = (process.env.E2E_WARDS || '呼吸与危重症医学科一病区,呼吸与危重症医学科二病区,测试住院科室').split(',')
const PATIENT = process.env.E2E_PATIENT || '721测试'
const OUT = path.resolve(process.env.E2E_OUT || path.join(__dirname, 'shots-' + EXPECT))
fs.mkdirSync(OUT, {recursive: true})

// 从弹窗组件源码(非压缩)反查医嘱状态字段与检查申请单字段名; 不在脚本内写死
const REPO = process.env.E2E_REPO || require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-33159/code/df-web-zhuyuanysz')
function discoverFieldNames () {
  const pagesDir = path.join(REPO, 'src/pages')
  let hit = null
  for (const d of fs.readdirSync(pagesDir)) {
    const f = path.join(pagesDir, d, 'index.vue')
    try { if (fs.readFileSync(f, 'utf8').includes("name: 'JianYanJianCha'")) { hit = f; break } } catch (e) {}
  }
  if (!hit) return null
  const src = fs.readFileSync(hit, 'utf8')
  const sm = src.match(/\[\s*'New'\s*,\s*dtoStateEnum\.New\s*\]\.includes\(\s*\w+\.([A-Za-z_$][\w$]*)\s*\)/)
  const dm = src.match(/\.([A-Za-z_$][\w$]*)\?\.jianChaJjXmId/)
  return (sm && dm) ? {stateKey: sm[1], dtoProp: dm[1]} : null
}
const FIELDS = discoverFieldNames()

// 凭据文件按内容定位：HOME 下含 DFHIS_USERNAME 与 DFHIS_PASSWORD 行的点文件
function parseCred (f) {
  const cred = {}
  fs.readFileSync(f, 'utf8').split('\n').forEach(l => { const m = l.match(/^([A-Z_]+)=(.*)$/); if (m) cred[m[1]] = m[2] })
  return cred
}
function loadCred () {
  if (process.env.E2E_CRED_FILE) return parseCred(process.env.E2E_CRED_FILE)
  const names = fs.readdirSync(process.env.HOME).filter(n => n.startsWith('.') && n.length < 64)
  for (const n of names) {
    const f = path.join(process.env.HOME, n)
    try { if (!fs.statSync(f).isFile()) continue } catch (e) { continue }
    let s = ''
    try { s = fs.readFileSync(f, 'utf8') } catch (e) { continue }
    if (s.includes('DFHIS_USERNAME=') && s.includes('DFHIS_PASSWORD=')) return parseCred(f)
  }
  throw new Error('未找到凭据文件')
}
const cred = loadCred()

const h = ms => new Promise(r => setTimeout(r, ms))
const result = {expect: EXPECT, portal: PORTAL, entry: ENTRY, patient: PATIENT, startedAt: new Date().toISOString(), checks: []}
const check = (name, ok, detail) => { result.checks.push({name, ok, detail}); console.log(`[check] ${ok ? 'PASS' : 'FAIL'} ${name}`, detail === undefined ? '' : JSON.stringify(detail)) }
const shot = async (p, n) => { const f = path.join(OUT, n + '.png'); await p.screenshot({path: f}); console.log('[shot]', f) }
const cleanMask = `document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())`

const FIND_PAGE_VM = `(() => {
  for (const el of document.querySelectorAll('*')) {
    let v = el.__vue__; let d = 0
    while (v && d < 25) {
      if (typeof v.handleEditJianCha === 'function' && v.$refs) { window.__PV = v; return 'ok' }
      v = v.$parent; d++
    }
  }
  return 'no'
})()`

const READ_STATE = `(() => {
  const pv = window.__PV
  const dlg = pv && pv.$refs && pv.$refs.jianYanJcRef
  if (!dlg) return {hasDialog: false}
  const yz = dlg.$refs && dlg.$refs.jianYanJcYzRef
  const sqd = yz && Array.isArray(yz.jianChaSqdArr) ? yz.jianChaSqdArr : []
  const table = yz && Array.isArray(yz.yiZhuTableData) ? yz.yiZhuTableData : []
  return {
    hasDialog: true,
    visible: !!dlg.dialogVisible,
    currentYiZhuId: dlg.currentEditJianChaYz && dlg.currentEditJianChaYz.yiZhuId,
    currentMc: dlg.currentEditJianChaYz && dlg.currentEditJianChaYz.yiZhuMc,
    tableYiZhuIds: table.map(r => r && r.yiZhuId),
    sqdCount: sqd.length,
    cancelBtns: [...document.querySelectorAll('button')].filter(b => b.offsetParent && (b.innerText || '').trim() === '取消').length
  }
})()`

// 在页面内构造两个检查申请单分组行; 字段名由 Node 侧从源码反查后传入
function buildCheckGroupRows ({stateKey, dtoProp}) {
  const makeRow = (tag) => {
    const row = {
      yiZhuId: 'E2E33159-' + tag,
      yiZhuBh: 'E2E33159-' + tag,
      zuHao: 'E2E33159-' + tag,
      yiZhuMc: 'E2E检查组' + tag,
      yiZhuFl: 23,
      yiZhuZt: 1,
      bingRenYzFyList: []
    }
    row[stateKey] = 'New'
    const dto = {shenQingDanXmZdList: []}
    row[dtoProp] = dto
    // 组套套用时 chengZuYzList 为该申请单分组的医嘱行(与行本身同组号, 非自引用)
    const groupRow = Object.assign({}, row)
    groupRow.bingRenYzFyList = []
    groupRow[stateKey] = 'New'
    groupRow[dtoProp] = {shenQingDanXmZdList: []}
    groupRow.chengZuYzList = []
    row.chengZuYzList = [groupRow]
    return row
  }
  window.__ROWS = {a: makeRow('A'), b: makeRow('B')}
  return {ok: true, stateKey, dtoProp, synthetic: true}
}

;(async () => {
  const b = await chromium.launch({channel: 'chrome', headless: true, args: ['--disable-web-security', '--disable-site-isolation-trials']})
  const c = await b.newContext({viewport: {width: 1680, height: 950}})
  await c.addInitScript((entry) => {
    if (!window.chrome) window.chrome = {}
    if (window.chrome.isDfHisLauncherStart === undefined) window.chrome.isDfHisLauncherStart = false
    if (!window.chrome.webview) window.chrome.webview = {hostObjects: {}}
    try {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-zhuyuanysz', entry)
    } catch (e) {}
  }, ENTRY)
  await c.route(/sockjs|dingtalk|report-sdk/, r => r.abort())
  const p = await c.newPage()
  p.on('pageerror', err => console.log('[pageerror]', String(err && err.message || err).slice(0, 200)))

  // ---- 登录 152 门户 → 病区医生站 ----
  await p.goto(PORTAL + '/login', {waitUntil: 'domcontentloaded', timeout: 60000}); await h(3500)
  await p.fill('input[placeholder="请输入账户/账号"]', cred.DFHIS_USERNAME)
  await p.press('input[placeholder="请输入账户/账号"]', 'Tab'); await h(2600)
  await p.click('input[type="password"]'); await h(1200)
  await p.click('input[placeholder="请选择系统"]'); await h(2200)
  await p.evaluate(`(()=>{const li=[...document.querySelectorAll('.applicationPop ul li.app-item')].find(li=>li.innerText.includes('病区医生站')); if(li) li.click()})()`)
  await h(1500); await p.fill('input[type="password"]', cred.DFHIS_PASSWORD); await h(400)
  await p.evaluate(cleanMask); await p.click('button:has-text("登")'); await h(10000)
  let wardUsed = null
  outer: for (const ward of WARDS) {
    for (let i = 0; i < 6; i++) {
      const picked = await p.evaluate(w => {
        const d = [...document.querySelectorAll('.df-dialog')].find(d => d.offsetParent && (d.innerText || '').includes('选择科室'))
        if (!d) return 'no-dialog'
        const row = [...d.querySelectorAll('.df-table__row')].find(r => (r.innerText || '').includes(w))
        if (!row) return 'no-row'
        const cell = [...row.querySelectorAll('.cell')].find(e => (e.innerText || '').trim() === w)
        ;(cell || row).click()
        return 'ok'
      }, ward)
      await h(700)
      await p.evaluate(() => {
        const d = [...document.querySelectorAll('.df-dialog')].find(d => d.offsetParent && (d.innerText || '').includes('选择科室'))
        const btn = d && [...d.querySelectorAll('button')].find(b => b.offsetParent && (b.innerText || '').trim() === '确定')
        if (btn) btn.click()
      })
      await h(4500); await p.evaluate(cleanMask)
      // 病区医生站病人列表为卡片列表
      if (await p.evaluate(`[...document.querySelectorAll('.card-item')].filter(e=>e.getBoundingClientRect().height>0).length`)) { wardUsed = ward; break outer }
      if (picked === 'no-dialog') break
    }
  }
  check('ward-selected', !!wardUsed, wardUsed)
  if (!wardUsed) throw new Error('所有候选病区均无病人: ' + WARDS.join(','))
  const cardRect = await p.evaluate(name => {
    const card = [...document.querySelectorAll('.card-item')].find(c => c.getBoundingClientRect().height > 0 && (c.innerText || '').includes(name))
    if (!card) return null
    const r = card.getBoundingClientRect()
    return {x: r.x, y: r.y, width: r.width, height: r.height}
  }, PATIENT)
  check('patient-found', !!cardRect, cardRect)
  if (!cardRect) throw new Error('未找到指定测试病人: ' + PATIENT)
  await p.mouse.dblclick(cardRect.x + cardRect.width / 2, cardRect.y + cardRect.height / 2)
  await h(15000); await p.evaluate(cleanMask)

  // ---- 定位 devDebug 挂载的业务 frame ----
  let wf = null
  for (let i = 0; i < 20; i++) {
    wf = p.frames().find(fr => fr.url().includes(ENTRY_KEY) && !fr.url().includes('appHome')) || null
    if (wf && !(await wf.evaluate(() => document.readyState === 'loading').catch(() => true))) break
    await h(1500)
  }
  check('business-frame-mounted', !!wf, wf && wf.url())
  if (!wf) { console.log('[frames]', p.frames().map(f => f.url()).join(' | ')); throw new Error('未发现挂载本地子应用的业务 frame') }
  await h(5000)

  // 开病人/开嘱链路的拦截弹窗
  for (let i = 0; i < 10; i++) {
    const acted = await wf.evaluate(() => {
      const tip = [...document.querySelectorAll('.df-message-box, .df-dialog')].find(d => d.offsetParent && (d.innerText || '').includes('不存在病区'))
      if (tip) { const btn = [...tip.querySelectorAll('button')].find(b => b.offsetParent && (b.innerText || '').trim() === '确定'); if (btn) { btn.click(); return 'ward-tip' } }
      const mb = [...document.querySelectorAll('.df-message-box')].find(d => d.offsetParent && (d.innerText || '').includes('是否入径'))
      if (mb) { const btn = [...mb.querySelectorAll('button')].find(b => (b.innerText || '').trim() === '取消'); if (btn) { btn.click(); return 'pathway' } }
      const anti = [...document.querySelectorAll('[class*="dialog"],.df-dialog')].find(x => x.offsetParent && (x.innerText || '').includes('抗菌药物') && x.getBoundingClientRect().width > 300)
      if (anti) { const leaf = [...anti.querySelectorAll('*')].find(e => e.offsetParent && e.children.length === 0 && (e.textContent || '').trim() === '非手术'); if (leaf) leaf.click(); const go = [...anti.querySelectorAll('button')].find(b => b.offsetParent && (b.innerText || '').trim() === '继续'); if (go) { go.click(); return 'anti' } }
      const dd = [...document.querySelectorAll('[class*="dialog"]')].find(d => d.offsetParent && (d.innerText || '').includes('选择开单科室'))
      if (dd) { const row = dd.querySelector('.dx-data-row'); if (row) { row.click(); return 'dept-row' } const ok = [...dd.querySelectorAll('button')].find(b => b.offsetParent && (b.innerText || '').trim() === '确定'); if (ok) { ok.click(); return 'dept-ok' } }
      return null
    }).catch(() => null)
    if (!acted) break
    console.log('[interceptor]', acted)
    await h(2500)
  }

  // ---- 找页面组件并加载弹窗组件 ----
  let pageOk = 'no'
  for (let i = 0; i < 20; i++) { pageOk = await wf.evaluate(FIND_PAGE_VM); if (pageOk === 'ok') break; await h(1500) }
  check('page-vm-found', pageOk === 'ok')
  if (pageOk !== 'ok') throw new Error('未找到医嘱开立页面组件')
  await wf.evaluate(`(() => {
    const fn = window.__PV.getJianYanJianChaInstanceAsync
    if (fn) fn.call(window.__PV)
    return 'started'
  })()`)
  let dlgReady = null
  for (let i = 0; i < 30; i++) {
    dlgReady = await wf.evaluate(`(() => {
      const d = window.__PV && window.__PV.$refs && window.__PV.$refs.jianYanJcRef
      return d ? {mounted: true, isBusOn: !!d.isBusOn} : {mounted: false, isBusOn: false}
    })()`)
    if (dlgReady.mounted && dlgReady.isBusOn) break
    await h(500)
  }
  check('dialog-ready', !!(dlgReady && dlgReady.mounted && dlgReady.isBusOn), dlgReady)
  check('fields-discovered', !!FIELDS, FIELDS)
  if (!FIELDS) throw new Error('未从弹窗源码反查到医嘱状态/检查申请单字段名')
  const rowsInfo = await wf.evaluate(buildCheckGroupRows, FIELDS)
  check('rows-built', !!rowsInfo.ok, rowsInfo)
  if (!rowsInfo.ok) throw new Error('构造检查组失败: ' + rowsInfo.reason)

  // ---- 连续触发两个分组打开（等价套用循环中的两次 handleEditJianCha）----
  await wf.evaluate(`(() => { if ('onlyShowYz' in window.__PV) window.__PV.onlyShowYz = true })()`)
  const triggerAt = Date.now()
  await wf.evaluate(`(() => {
    const pv = window.__PV
    pv.handleEditJianCha(window.__ROWS.a)
    pv.handleEditJianCha(window.__ROWS.b)
  })()`)
  await h(6000)
  const state1 = await wf.evaluate(READ_STATE)
  result.stateAfterDoubleTrigger = state1
  console.log('[state1]', JSON.stringify(state1))
  await shot(p, '01-first-dialog')

  if (EXPECT === 'fix') {
    check('first-open-shows-groupA', state1.visible === true && state1.currentYiZhuId === 'E2E33159-A', state1)
    check('first-open-table-is-groupA', Array.isArray(state1.tableYiZhuIds) && state1.tableYiZhuIds.length === 1 && state1.tableYiZhuIds[0] === 'E2E33159-A', state1.tableYiZhuIds)
    check('first-open-one-sqd', state1.sqdCount === 1, state1.sqdCount)
  } else {
    // 基线: 两个分组并发打开只有一份弹窗, 最终只显示其中一个分组且关闭后不再弹出
    check('baseline-single-group-only', state1.visible === true && Array.isArray(state1.tableYiZhuIds) && state1.tableYiZhuIds.length === 1 && ['E2E33159-A', 'E2E33159-B'].includes(state1.currentYiZhuId), state1)
  }

  // ---- 关闭当前弹窗（新增检查医嘱时取消按钮按业务规则隐藏, 调用弹窗自身取消处理, 与点击取消同一路径）----
  const closed = await wf.evaluate(() => {
    const dlg = window.__PV && window.__PV.$refs && window.__PV.$refs.jianYanJcRef
    if (!dlg || typeof dlg.handleClose !== 'function') return 'no-dialog'
    dlg.handleClose()
    return 'closed'
  })
  check('cancel-clicked', closed === 'closed', closed)
  await h(5000)
  const state2 = await wf.evaluate(READ_STATE)
  result.stateAfterClose = state2
  console.log('[state2]', JSON.stringify(state2))
  await shot(p, '02-second-dialog')

  if (EXPECT === 'fix') {
    check('second-open-shows-groupB', state2.visible === true && state2.currentYiZhuId === 'E2E33159-B', state2)
    check('second-open-table-is-groupB', Array.isArray(state2.tableYiZhuIds) && state2.tableYiZhuIds.length === 1 && state2.tableYiZhuIds[0] === 'E2E33159-B', state2.tableYiZhuIds)
    // 关闭第二个弹窗后队列应耗尽
    const closed2 = await wf.evaluate(() => {
      const dlg = window.__PV && window.__PV.$refs && window.__PV.$refs.jianYanJcRef
      if (!dlg || typeof dlg.handleClose !== 'function') return false
      dlg.handleClose()
      return true
    })
    await h(3500)
    const state3 = await wf.evaluate(READ_STATE)
    result.stateAfterSecondClose = state3
    console.log('[state3]', JSON.stringify(state3))
    check('queue-drained', closed2 === true && state3.visible === false, state3)
    await shot(p, '03-drained')
  } else {
    check('baseline-no-second-dialog', state2.visible === false, state2)
  }

  result.finishedAt = new Date().toISOString()
  result.elapsedMs = Date.now() - triggerAt
  result.pass = result.checks.every(x => x.ok)
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2))
  console.log('[result]', result.pass ? 'ALL PASS' : 'HAS FAILURES', path.join(OUT, 'result.json'))
  await b.close()
  process.exit(result.pass ? 0 : 2)
})().catch(async e => {
  console.error('[fatal]', e && e.stack || e)
  result.fatal = String(e && e.message || e)
  try { fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2)) } catch (e2) {}
  process.exit(3)
})
