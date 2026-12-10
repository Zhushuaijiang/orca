/**
 * 历史病历套用药房差分配方。
 * 病历页「历史病历」-> 选择历史就诊 -> 仅勾处方 -> 套用。
 * 原需求脚本在 152 门户 devDebug 已执行；此脱敏参数化副本仅做语法校验。
 * 复用条件、参数、模拟边界及运行产物保护见同目录 README.md。
 */
const path = require('path')
const os = require('os')
const fs = require('fs')

function requiredEnv (name) {
  const value = process.env[name]
  if (!value || !value.trim()) throw new Error('缺少环境变量: ' + name)
  return value
}

const PW_DIR = process.env.PW_DIR
const { chromium } = require(PW_DIR ? path.join(PW_DIR, 'playwright-core') : 'playwright-core')
const CASE = process.env.CASE || 'pref'
if (!['pref', 'fix'].includes(CASE)) throw new Error('CASE 必须是 pref 或 fix')
const EXPECT = process.env.EXPECT || (CASE === 'pref' ? 'carryover' : 'fallback')
if (!['carryover', 'fallback'].includes(EXPECT)) throw new Error('EXPECT 必须是 carryover 或 fallback')
const INJECT_ZXKS = process.env.INJECT_ZXKS === '1'
const ALLOW_CONTEXT_SHIM = process.env.ALLOW_CONTEXT_SHIM === '1'
const PORTAL = process.env.PORTAL || 'http://192.168.1.151:8015/'
const DEPT = requiredEnv('E2E_DEPT')
const SUBAPP_KEYS = ['df-web-menzhenysz', 'menzhenysz']
const SUBAPP_ENTRY = process.env.SUBAPP_ENTRY || '//127.0.0.1:8022'
const CARD = requiredEnv('E2E_CARD')
const SOURCE_YIZHU_ID = requiredEnv('SOURCE_YIZHU_ID')
const SOURCE_DATE = requiredEnv('SOURCE_DATE')
const SOURCE_DRUG_TEXT = requiredEnv('SOURCE_DRUG_TEXT')
const SOURCE_KS_ID = requiredEnv('SOURCE_KS_ID')
const SOURCE_KS_MC = requiredEnv('SOURCE_KS_MC')
const SOURCE_YF = requiredEnv('SOURCE_YF')
const JZ_METHOD = requiredEnv('JZ_METHOD')
const USERNAME = requiredEnv('DFHIS_USERNAME')
const PASSWORD = process.env.E2E_PASSWORD || requiredEnv('DFHIS_PASSWORD')
const FORBID_YF = [SOURCE_YF]
const FORBID_KS = [SOURCE_KS_ID]
const FORBID_KSMC = [SOURCE_KS_MC]
const EV = path.resolve(requiredEnv('E2E_EVIDENCE_DIR'))
if (EV === __dirname || EV.startsWith(__dirname + path.sep)) throw new Error('证据目录须放在技能包之外')
fs.mkdirSync(path.join(EV, 'screenshots'), { recursive: true })
const OUT = `${EV}/result-bingli-${CASE}.json`
const sleep = ms => new Promise(r => setTimeout(r, ms))

const result = {
  case: CASE, expect: EXPECT, injectZxks: INJECT_ZXKS, startedAt: new Date().toISOString(),
  injectNeeded: null, injectHits: 0, fieldAlreadyPresent: 0, contextShimHits: 0, instr: [], heads: [], orders: [], assertions: {}
}

const vis = el => !!(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0 && el.getClientRects().length)

// 在可见容器内点中文本（叶子优先）
async function clickTextIn (page, containerText, text) {
  return page.evaluate(({ containerText, text }) => {
    const v = el => !!(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
    const roots = containerText
      ? [...document.querySelectorAll('.df-drawer, .el-drawer, .df-dialog, .el-dialog, body')]
        .filter(v).filter(d => (d.innerText || '').includes(containerText))
      : [document.body]
    for (const root of roots) {
      const cands = [...root.querySelectorAll('button, .df-button, span, div, a, td')]
        .filter(el => v(el) && (el.textContent || '').trim() === text)
        .filter(el => ![...el.children].some(c => (c.textContent || '').trim() === text))
      if (cands.length) { cands[cands.length - 1].click(); return true }
    }
    return false
  }, { containerText, text })
}

async function shot (page, name) {
  try { await page.screenshot({ path: `${EV}/screenshots/bingli-${CASE}-${name}.png` }) } catch (e) {}
}

// 点掉一切提示弹窗（保留科室/挂号弹窗）
async function resolveDialogs (page) {
  return page.evaluate(() => {
    const v = el => !!(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
    const dlgs = [...document.querySelectorAll('.df-message-box, .el-message-box, .df-dialog, .el-dialog')].filter(v)
    const acted = []
    for (const d of dlgs) {
      const t = d.innerText || ''
      if (t.includes('选择科室') || t.includes('门诊诊间挂号') || t.includes('套用内容')) continue
      const ok = [...d.querySelectorAll('button')].filter(v).find(b => ['确定', '确认', '继续'].includes((b.textContent || '').replace(/\s/g, '')))
      if (ok) { ok.click(); acted.push(t.replace(/\s+/g, ' ').slice(0, 60)) }
    }
    return acted
  })
}

;(async () => {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfhis-bingli-'))
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chrome', headless: true, ignoreHTTPSErrors: true,
    viewport: { width: 1680, height: 1050 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  const page = context.pages()[0] || await context.newPage()
  page.on('dialog', d => { const m = d.message() || ''; if (m.includes('专用浏览器')) { d.dismiss().catch(() => {}); return } d.accept().catch(() => {}) })
  page.on('console', m => {
    const t = m.text()
    if (t.startsWith('INSTR-')) result.instr.push(t)
  })
  await page.addInitScript(([keys, entry]) => {
    sessionStorage.setItem('devDebug', 'test')
    keys.forEach(k => sessionStorage.setItem(k, entry))
  }, [SUBAPP_KEYS, SUBAPP_ENTRY])

  // 152 lc-bingliku 故障垫片（透传优先）
  let synthRow = null
  await page.route('**/basic/getBasicsBingRenXx*', async route => {
    try {
      const resp = await route.fetch()
      const text = await resp.text()
      const healthy = /"returnCode":1[,}]/.test(text) && !text.includes('负载均衡')
      if (healthy || !ALLOW_CONTEXT_SHIM || !synthRow) { await route.fulfill({ response: resp, body: text }); return }
      result.contextShimHits++
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify({ returnCode: 1, returnMessage: 'success(mock)', returnData: {
          bingRenXx: { ...(synthRow || {}) }, dtoZjJiuZhenXx: { ...(synthRow || {}) },
          zyBingRenXx: null, zaiYuanXx: null, danBaoList: [], bingRenSfXx: [], bingRenGmsList: []
        } })
      })
    } catch (e) { await route.continue().catch(() => {}) }
  })

  // 来源字段回补仅在显式开启时使用，参数必须先由目标环境只读取证。
  // injectHits > 0 表示有模拟输入，不得当作未经干预的真实来源证据。
  await page.route('**/lc-menzhenjz/bingRenXx/getBingRenXxJzXx*', async route => {
    try {
      const resp = await route.fetch()
      const text = await resp.text()
      if (!INJECT_ZXKS) { await route.fulfill({ response: resp, body: text }); return }
      let body
      try { body = JSON.parse(text) } catch (e) { await route.fulfill({ response: resp, body: text }); return }
      let hits = 0
      const visit = (obj, depth, seen) => {
        if (!obj || typeof obj !== 'object' || depth > 8 || seen.has(obj)) return
        seen.add(obj)
        if (Array.isArray(obj.dtoMzXiChengCf)) {
          for (const cf of obj.dtoMzXiChengCf) {
            for (const yz of (cf && cf.dtoMzYiZhuKlList) || []) {
              if (yz && String(yz.yiZhuId) === SOURCE_YIZHU_ID) {
                if (!yz['zhiXingKs']) {
                  yz['zhiXingKs'] = SOURCE_KS_ID
                  yz['zhiXingKsMc'] = SOURCE_KS_MC
                  hits++
                } else { result.fieldAlreadyPresent++ }
              }
            }
          }
        }
        for (const k of Object.keys(obj)) {
          try { visit(obj[k], depth + 1, seen) } catch (e) {}
        }
      }
      visit(body, 0, new Set())
      if (hits || result.fieldAlreadyPresent) {
        result.injectHits += hits
        if (result.injectNeeded === null) result.injectNeeded = hits > 0
        console.log(`[inject-zxks] getBingRenXxJzXx 回补执行科室 hits=${hits} 已带字段=${result.fieldAlreadyPresent}`)
      }
      await route.fulfill({ response: resp, body: JSON.stringify(body) })
    } catch (e) { await route.continue().catch(() => {}) }
  })

  // 登录 → 选系统 → 选科室
  await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(3000)
  await page.locator('input[placeholder*="账号"], input[placeholder*="账户"], input[placeholder*="工号"]').first().fill(USERNAME)
  await page.locator('input[type="password"]').first().fill(PASSWORD)
  await page.locator('input[placeholder*="请选择系统"], input[placeholder*="系统"]').first().click()
  await sleep(1500)
  await page.locator('text=【040101】门诊医生站').first().click()
  await sleep(1200)
  await page.locator('button:has-text("登 录"), button:has-text("登录")').first().click()
  await sleep(9000)
  for (let i = 0; i < 6; i++) {
    const ok = await page.evaluate(dept => {
      const v = el => !!(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(d => v(d) && (d.innerText || '').includes('选择科室'))
      if (!dlg) return true
      const cards = [...dlg.querySelectorAll('*')].filter(el => v(el) && el.textContent.trim() === dept && ![...el.children].some(c => c.textContent.trim() === dept))
      if (cards.length) cards[cards.length - 1].click()
      return false
    }, DEPT)
    if (ok) break
    await sleep(1200)
    await page.evaluate(() => {
      const v = el => !!(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(d => v(d) && (d.innerText || '').includes('选择科室'))
      const b = dlg && [...dlg.querySelectorAll('button')].filter(v).find(x => (x.textContent || '').replace(/\s/g, '') === '确定')
      if (b) b.click()
    })
    await sleep(8000)
  }
  await sleep(5000)

  // 按当前版本核实的组件方法接诊；方法名由 JZ_METHOD 提供。
  const vmCall = await page.evaluate(({ card, mn }) => {
    function findVm (vm, depth) {
      if (!vm || depth > 25) return null
      if (typeof vm.checkQuanYuanJieZhen === 'function' && typeof vm.executeJieZhenAnchor === 'function') return vm
      for (const c of vm.$children || []) { const r = findVm(c, depth + 1); if (r) return r }
      return null
    }
    const root = document.querySelector('#app') && document.querySelector('#app').__vue__
    const vm = findVm(root, 0)
    if (!vm) return { ok: false, why: 'vm-not-found' }
    const seen = new Set()
    const hunt = (vm, depth) => {
      if (!vm || depth > 12) return null
      if (seen.has(vm._uid)) return null
      seen.add(vm._uid)
      const pools = []
      try {
        for (const k of Object.keys(vm.$data || {})) pools.push(vm.$data[k])
        if (Array.isArray(vm.tableData)) pools.push(vm.tableData)
        if (Array.isArray(vm.jiuZhenXxs)) pools.push(vm.jiuZhenXxs)
      } catch (e) {}
      for (const arr of pools) {
        if (!Array.isArray(arr) || !arr.length) continue
        const hit = arr.find(x => { if (!x || typeof x !== 'object') return false; try { return JSON.stringify(x).includes(card) } catch (e) { return false } })
        if (hit) { try { return JSON.parse(JSON.stringify(hit)) } catch (e) { return null } }
      }
      for (const c of vm.$children || []) { const r = hunt(c, depth + 1); if (r) return r }
      return null
    }
    const row = hunt(vm, 0)
    if (!row) return { ok: false, why: 'row-not-found' }
    try { vm[mn](row) } catch (e) { return { ok: false, why: 'handler-throw', msg: String(e && e.message).slice(0, 120) } }
    return { ok: true, jiuZhenId: String(row.jiuZhenId || row.jiuzhenid || '') }
  }, { card: CARD, mn: JZ_METHOD })
  if (vmCall && vmCall.ok) {
    synthRow = await page.evaluate(card => {
      const seen = new Set()
      const hunt = (vm, depth) => {
        if (!vm || depth > 12) return null
        if (seen.has(vm._uid)) return null
        seen.add(vm._uid)
        const pools = []
        try { for (const k of Object.keys(vm.$data || {})) pools.push(vm.$data[k]) } catch (e) {}
        for (const arr of pools) {
          if (!Array.isArray(arr) || !arr.length) continue
          const hit = arr.find(x => { if (!x || typeof x !== 'object') return false; try { return JSON.stringify(x).includes(card) } catch (e) { return false } })
          if (hit) { try { return JSON.parse(JSON.stringify(hit)) } catch (e) { return null } }
        }
        for (const c of vm.$children || []) { const r = hunt(c, depth + 1); if (r) return r }
        return null
      }
      const root = document.querySelector('#app') && document.querySelector('#app').__vue__
      return hunt(root, 0)
    }, CARD)
  }
  console.log('[jiezhen]', !!(vmCall && vmCall.ok))
  result.jiezhen = vmCall

  // 等病历页就绪
  let ready = false
  for (let i = 0; i < 60 && !ready; i++) {
    await sleep(3000)
    ready = await page.evaluate(() => {
      const v = el => !!(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const hasHistory = [...document.querySelectorAll('button, .df-button, span, div')].some(el => v(el) && el.textContent.trim() === '历史病历')
      return hasHistory && ((document.body.innerText || '').includes('主诉') || (document.body.innerText || '').includes('历史用药'))
    })
    if (!ready) await resolveDialogs(page)
  }
  console.log('[bingli-ready]', ready)
  if (!ready) throw new Error('病历页未就绪')
  await sleep(6000)

  // INSTR：包裹所有 generateXiChengCf 实例（期望命中 menZhenBl/index vm，paramXcy='1'）
  await page.evaluate(() => {
    const vms = []
    const visit = vm => { if (!vm) return; vms.push(vm); (vm.$children || []).forEach(visit) }
    document.querySelectorAll('*').forEach(el => visit(el.__vue__))
    for (const vm of vms) {
      if (!vm || typeof vm.generateXiChengCf !== 'function' || vm.__ksInstr) continue
      vm.__ksInstr = true
      const orig = vm.generateXiChengCf.bind(vm)
      vm.generateXiChengCf = (dtoChuFang, ...rest) => {
        try {
          const first = dtoChuFang && dtoChuFang.dtoMzYiZhuKlList && dtoChuFang.dtoMzYiZhuKlList[0]
          const find = first && vm.allYaoFangLists && vm.allYaoFangLists.find(item => item.keShiId === first['zhiXingKs'])
          console.log('INSTR-head-input ' + JSON.stringify({
            tag: vm.$options && vm.$options.name,
            cfType: dtoChuFang && dtoChuFang['chuFangLx'],
            yiZhuId: first && first.yiZhuId,
            zhiXingKs: first && first['zhiXingKs'],
            zhiXingKsMc: first && first['zhiXingKsMc'],
            shuJuLy: first && first.shuJuLy,
            paramXcy: String(vm.zhiXingKsCanShuMzBrXcy),
            listFindYingYongId: find && find.yingYongId
          }))
        } catch (e) { console.log('INSTR-err ' + (e && e.message)) }
        return orig(dtoChuFang, ...rest)
      }
    }
  })

  // 打开历史病历抽屉
  const opened = await clickTextIn(page, null, '历史病历')
  console.log('[drawer-open-click]', opened)
  await sleep(3000)

  // 抽屉内按测试夹具日期选择历史就诊行
  let rowClicked = false
  for (let i = 0; i < 10 && !rowClicked; i++) {
    rowClicked = await page.evaluate(date => {
      const v = el => !!(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const drawer = [...document.querySelectorAll('.df-drawer, .el-drawer')].find(v)
      if (!drawer) return false
      const cells = [...drawer.querySelectorAll('td, .df-dx-table td, div, span')]
        .filter(el => v(el) && (el.textContent || '').includes(date))
        .filter(el => ![...el.children].some(c => (c.textContent || '').includes(date)))
      if (cells.length) { cells[0].click(); return true }
      return false
    }, SOURCE_DATE)
    if (!rowClicked) { await sleep(2000); await resolveDialogs(page) }
  }
  console.log('[history-row-click]', rowClicked)
  if (!rowClicked) { await shot(page, 'drawer-no-row'); throw new Error('历史病历抽屉未找到 ' + SOURCE_DATE + ' 就诊行') }
  await shot(page, 'step1-row-clicked')

  // 等待测试夹具中的处方明细装载
  let drugVisible = false
  for (let i = 0; i < 20 && !drugVisible; i++) {
    await sleep(2000)
    drugVisible = await page.evaluate(drugText => {
      const v = el => !!(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const drawer = [...document.querySelectorAll('.df-drawer, .el-drawer')].find(v)
      return !!(drawer && [...drawer.querySelectorAll('*')].some(el => v(el) && (el.textContent || '').includes(drugText)))
    }, SOURCE_DRUG_TEXT)
  }
  console.log('[detail-loaded]', drugVisible)
  if (!drugVisible) { await shot(page, 'detail-not-loaded'); throw new Error('历史就诊处方明细未装载') }
  await sleep(2000)
  await shot(page, 'step2-detail-loaded')

  // 先清掉模板缺失等提示弹窗，再只保留「处方」勾选——
  // 默认全勾会走检查治疗分支弹出检验检查弹窗阻塞导入链
  await resolveDialogs(page)
  const unchecked = await page.evaluate(() => {
    const v = el => !!(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
    const drawer = [...document.querySelectorAll('.df-drawer, .el-drawer')].find(v)
    if (!drawer) return { unchecked: [], states: null }
    const out = []
    for (const name of ['病历', '生命体征', '诊断', '检查治疗']) {
      const lbl = [...drawer.querySelectorAll('.df-checkbox, .el-checkbox, label')]
        .find(el => v(el) && (el.textContent || '').replace(/\s/g, '') === name)
      if (lbl && lbl.classList.contains('is-checked')) { lbl.click(); out.push(name) }
    }
    const cf = [...drawer.querySelectorAll('.df-checkbox, .el-checkbox, label')]
      .find(el => v(el) && (el.textContent || '').replace(/\s/g, '') === '处方')
    if (cf && !cf.classList.contains('is-checked')) cf.click()
    const states = {}
    for (const name of ['病历', '生命体征', '诊断', '检查治疗', '处方']) {
      const lbl = [...drawer.querySelectorAll('.df-checkbox, .el-checkbox, label')]
        .find(el => v(el) && (el.textContent || '').replace(/\s/g, '') === name)
      states[name] = lbl ? lbl.classList.contains('is-checked') : null
    }
    return { unchecked: out, states }
  })
  console.log('[uncheck-others]', JSON.stringify(unchecked))
  if (!unchecked.states || unchecked.states['处方'] !== true) throw new Error('处方勾选未生效: ' + JSON.stringify(unchecked))
  await sleep(800)

  // 点套用（此时仅「处方」勾选）
  const tyClicked = await clickTextIn(page, '历史病历', '套用')
  console.log('[taoyong-click]', tyClicked)
  if (!tyClicked) throw new Error('未点到套用按钮')
  await shot(page, 'step3-taoyong-clicked')

  // 等套用落地：处方组件出现 shuJuLy=13 医嘱
  let merged = false
  for (let i = 0; i < 30 && !merged; i++) {
    await sleep(2000)
    await resolveDialogs(page)
    merged = await page.evaluate(() => {
      const vms = []
      const seen = new Set()
      const visit = vm => { if (!vm || seen.has(vm)) return; seen.add(vm); vms.push(vm); (vm.$children || []).forEach(visit) }
      document.querySelectorAll('*').forEach(el => visit(el.__vue__))
      const vm = vms.find(v => v && v.$options && String(v.$options.name).toLowerCase() === 'cmpchufang')
      if (!vm) return false
      return (vm.tableData || []).some(c => (c.dtoMzYiZhuKlList || []).some(o => o && o.shuJuLy === 13))
    })
  }
  console.log('[merged-prescription]', merged)
  if (!merged) { await shot(page, 'not-merged'); throw new Error('套用未落地（处方组件无 shuJuLy=13 医嘱）') }
  await sleep(4000)
  await resolveDialogs(page)
  await shot(page, 'step4-after-import')

  // 读套用结果
  const snapshot = await page.evaluate(() => {
    const vms = []
    const seen = new Set()
    const visit = vm => { if (!vm || seen.has(vm)) return; seen.add(vm); vms.push(vm); (vm.$children || []).forEach(visit) }
    document.querySelectorAll('*').forEach(el => visit(el.__vue__))
    const cfVms = vms.filter(v => v && v.$options && String(v.$options.name).toLowerCase() === 'cmpchufang')
    const out = { cfg: null, cfs: [] }
    for (const vm of cfVms) {
      if (!out.cfg && vm.dangQianYyDyYf) {
        out.cfg = {
          moRenXiYaoFangYyId: vm.dangQianYyDyYf.moRenXiYaoFangYyId,
          moRenXiYaoZxKsId: vm.dangQianYyDyYf.moRenXiYaoZxKsId,
          moRenXiYaoZxKsMc: vm.dangQianYyDyYf.moRenXiYaoZxKsMc,
          xiYaoFangYyIdList: vm.dangQianYyDyYf.xiYaoFangYyIdList
        }
      }
      for (const cf of vm.dtoMzChuFangList || []) {
        out.cfs.push({
          head: {
            chuFangId: cf.chuFangId,
            kufangYyId: cf.kufangYyId,
            shiWuFfYf: cf.shiWuFfYf,
            zhiXingKs: cf.zhiXingKs,
            zhiXingKsMc: cf.zhiXingKsMc,
            chuFangLx: cf.chuFangLx
          },
          orders: (cf.dtoMzYiZhuKlList || []).map(o => ({
            yiZhuId: o.yiZhuId, yiZhuMc: o.yiZhuMc, yiZhuLx: o.yiZhuLx, shuJuLy: o.shuJuLy,
            chuFangId: o.chuFangId,
            kufangYyId: o.kufangYyId,
            shiWuFfYf: o.shiWuFfYf,
            zhiXingKs: o.zhiXingKs,
            zhiXingKsMc: o.zhiXingKsMc
          }))
        })
      }
    }
    return out
  })
  const copiedOrders = snapshot.cfs.flatMap(c => c.orders).filter(o => o.shuJuLy === 13)
  const copiedOrderIds = new Set(copiedOrders.map(o => o.yiZhuId).filter(Boolean))
  const copiedHeads = snapshot.cfs
    .filter(c => c.orders.some(o => copiedOrderIds.has(o.yiZhuId)))
    .map(c => c.head)
  result.heads = copiedHeads
  result.orders = copiedOrders
  result.cfg = snapshot.cfg
  console.log('[copied-counts]', JSON.stringify({ heads: copiedHeads.length, orders: copiedOrders.length }))

  // 断言
  const cfg = snapshot.cfg || {}
  const allowedXi = Array.isArray(cfg.xiYaoFangYyIdList) ? cfg.xiYaoFangYyIdList : []
  const pharmacyValues = [...new Set([...copiedHeads, ...copiedOrders]
    .flatMap(o => [o['kufangYyId'], o['shiWuFfYf']]).filter(Boolean))]
  const deptValues = [...new Set([...copiedHeads, ...copiedOrders].map(o => o['zhiXingKs']).filter(Boolean))]
  const deptNameValues = [...new Set([...copiedHeads, ...copiedOrders].map(o => o['zhiXingKsMc']).filter(Boolean))]
  const forbiddenPharmacyPresent = FORBID_YF.some(v => pharmacyValues.includes(v))
  const forbiddenDeptPresent = FORBID_KS.some(v => deptValues.includes(v))
  const forbiddenDeptNamePresent = FORBID_KSMC.some(v => deptNameValues.includes(v))
  const assertions = {
    copiedCount: copiedOrders.length,
    copiedHeadCount: copiedHeads.length,
    pharmacyValues, deptValues, deptNameValues,
    allowedXiList: allowedXi,
    defaultXiPharmacy: cfg.moRenXiYaoFangYyId || null,
    forbiddenPharmacyPresent, forbiddenDeptPresent, forbiddenDeptNamePresent,
    allCopiedInAllowedList: allowedXi.length
      ? [...copiedHeads, ...copiedOrders].every(o => [o['kufangYyId'], o['shiWuFfYf']]
        .every(v => !v || allowedXi.includes(v)))
      : null
  }
  result.assertions = assertions
  console.log('[assertions]', JSON.stringify(assertions))

  const failures = []
  if (!copiedOrders.length) failures.push('套用后未在处方组件中找到新增医嘱(shuJuLy=13)')
  if (EXPECT === 'fallback') {
    if (forbiddenPharmacyPresent) failures.push('修复后仍带来源药房应用ID: ' + FORBID_YF.join(','))
    if (forbiddenDeptPresent) failures.push('修复后仍带来源执行科室ID: ' + FORBID_KS.join(','))
    if (forbiddenDeptNamePresent) failures.push('修复后仍带来源执行科室名称: ' + FORBID_KSMC.join(','))
    if (assertions.allCopiedInAllowedList === false) failures.push('修复后存在清单外药房应用ID')
  } else {
    if (!forbiddenPharmacyPresent) failures.push('修复前基线未复现：新增记录未保留来源药房应用ID')
    if (!forbiddenDeptPresent) failures.push('修复前基线未复现：执行科室ID未保留来源科室')
  }
  result.finishedAt = new Date().toISOString()
  fs.writeFileSync(OUT, JSON.stringify(result, null, 2))
  console.log('[result-written]', OUT)
  if (failures.length) { console.log('FATAL: ' + failures.join('; ')); await context.close(); process.exit(1) }
  console.log('PASS ' + CASE + ' expect=' + EXPECT)
  await context.close()
})().catch(async e => {
  console.error('FATAL', e && e.message)
  try { fs.writeFileSync(OUT, JSON.stringify(result, null, 2)) } catch (e2) {}
  process.exit(1)
})
