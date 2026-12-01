// DFHIS-32814 R2 加强版验证：参数分档 a/b/c/d + 身份可区分 + 保存闭环
// 用法: MODE=a|b|c|d node r2-verify.js
// 数据: 患者 测试咋(卡号200018148) 就诊158559(耳鼻喉科门诊/CS系统管理员=DBA)
//       医嘱「鼻部平扫」开单人=陶静静(113216) 开单科室=176 执行科室=26326(骨科门诊, zhixingbz=0)
//       身份: 医嘱开单人=陶静静 ≠ 就诊医生=登录人=CS系统管理员(DBA)；开单科室=就诊科室=176(记录为已知限制)
//       主管科室选 26326 骨科门诊(≠176 满足任务要求)
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')
const MODE = process.env.MODE || 'a'
const baseUrl = process.env.UI_BASE_URL || 'http://localhost:9000'
const evidenceDir = path.resolve(__dirname, 'evidence/screenshots')
fs.mkdirSync(evidenceDir, { recursive: true })
const cred = fs.readFileSync(path.resolve(__dirname, '.cred.env'), 'utf8')
  .trim().split('\n').reduce((acc, line) => {
    const idx = line.indexOf('=')
    acc[line.slice(0, idx)] = line.slice(idx + 1)
    return acc
  }, {})
const shot = (page, name) => page.screenshot({ path: path.join(evidenceDir, `DFHIS-32814-r2-${name}.png`) })
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

const PATIENT_NAME = '测试咋'
const ORDER_KDR = '陶静静' // 医嘱开单人
const ORDER_KDKS = '耳鼻喉科门诊' // 医嘱开单科室(=就诊科室 176)
const ORDER_NAME = '鼻部平扫'
const DEPT_ID = '26326' // 骨科门诊（主管科室）
const DEPT_MC = '骨科门诊'
const LOGIN_XM = 'CS系统管理员'

function findVmSource (name) {
  return `(() => {
    const seen = new Set();
    function walk(vm) {
      if (!vm || seen.has(vm)) return null;
      seen.add(vm);
      if (vm.$options && vm.$options.name === ${JSON.stringify(name)}) return vm;
      for (const child of (vm.$children || [])) { const hit = walk(child); if (hit) return hit; }
      return null;
    }
    for (const element of document.querySelectorAll('*')) {
      if (element.__vue__) { const hit = walk(element.__vue__); if (hit) return hit; }
    }
    return null;
  })()`
}
const findSelectKeshiVmSource = `(() => {
  const seen = new Set();
  function walk(vm) {
    if (!vm || seen.has(vm)) return null;
    seen.add(vm);
    if (vm.zhuGuanKsBzChange && vm.keShiSelectOptions !== undefined && vm.tableData !== undefined) return vm;
    for (const child of (vm.$children || [])) { const hit = walk(child); if (hit) return hit; }
    return null;
  }
  for (const element of document.querySelectorAll('*')) {
    if (element.__vue__) { const hit = walk(element.__vue__); if (hit) return hit; }
  }
  return null;
})()`

async function login (page) {
  await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 120000 })
  await page.fill('input[placeholder="请输入账户/账号"]', cred.LOGIN_USER)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(2500)
  await page.click('input[placeholder="请选择系统"]')
  await page.waitForSelector('.applicationPop', { timeout: 15000 })
  await page.evaluate(() => {
    const t = [...document.querySelectorAll('.applicationPop li.app-item')].find(el => (el.innerText || '').includes('医技管理'))
    if (t) t.click()
  })
  await page.fill('input[type="password"]', cred.UNIVERSAL_PWD)
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(el => (el.innerText || '').replace(/\s/g, '') === '登录')
    if (b) b.click()
  })
  log('login submitted')
}

async function openMenuOrAuto (page, menuName, waitVmName) {
  const deadline = Date.now() + 150000
  let menuStage = 0 // 0 未点菜单 1 已点菜单 2 已点菜单项
  while (Date.now() < deadline) {
    const state = await page.evaluate(({ src }) => {
      const ok = Boolean(eval(src))
      const menuBtn = [...document.querySelectorAll('*')]
        .some(el => el.offsetParent !== null && (el.innerText || '').trim() === '菜单')
      return { ok, hasMenuBtn: menuBtn }
    }, { src: findVmSource(waitVmName) }).catch(() => ({ ok: false }))
    if (state.ok) { log(`page ready (${waitVmName})`); return }
    if (menuStage === 0 && state.hasMenuBtn) {
      await page.evaluate(() => {
        const candidates = [...document.querySelectorAll('*')]
          .filter(el => el.offsetParent !== null && (el.innerText || '').trim() === '菜单')
        const target = candidates.find(el => el.children.length === 0) || candidates[0]
        if (target) target.click()
      })
      menuStage = 1
    } else if (menuStage === 1) {
      const ok = await page.evaluate(name => {
        const candidates = [...document.querySelectorAll('*')]
          .filter(el => el.offsetParent !== null && (el.innerText || '').trim() === name)
        const target = candidates.find(el => el.children.length === 0) || candidates[candidates.length - 1]
        if (target) { target.click(); return true }
        return false
      }, menuName)
      if (ok) menuStage = 2
    } else if (menuStage === 2) {
      // 等子应用挂载
    }
    await page.waitForTimeout(3000)
  }
  throw new Error(`页面未打开: ${menuName} (${waitVmName})`)
}

async function chooseDept (page, preferId) {
  const vmReady = await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && vm.keShiSelectOptions && vm.keShiSelectOptions.length > 0 && vm.tableData.length > 0
  }, findSelectKeshiVmSource, { timeout: 60000 }).then(() => true).catch(() => false)
  if (!vmReady) {
    // 门户 load-apps 事件被吞时手动补发
    await page.evaluate(() => {
      const seen = new Set()
      function walk (vm) {
        if (!vm || seen.has(vm)) return null
        seen.add(vm)
        if (vm.$busMain && typeof vm.$busMain.$emit === 'function') return vm
        for (const child of (vm.$children || [])) { const hit = walk(child); if (hit) return hit }
        return null
      }
      for (const element of document.querySelectorAll('*')) {
        if (element.__vue__) {
          const vm = walk(element.__vue__)
          if (vm) { vm.$busMain.$emit('load-apps', { eventName: 'yi-ji-ks-select' }); return }
        }
      }
    })
    await page.waitForFunction(source => {
      const vm = eval(source)
      return vm && vm.keShiSelectOptions && vm.keShiSelectOptions.length > 0 && vm.tableData.length > 0
    }, findSelectKeshiVmSource, { timeout: 30000 })
  }
  const chosen = await page.evaluate(({ source, preferId }) => {
    const vm = eval(source)
    const ks = vm.keShiSelectOptions.find(k => String(k.keShiId) === String(preferId)) || vm.keShiSelectOptions[0]
    const row = vm.tableData[0]
    row.keShiId = ks.keShiId; row.keShiMc = ks.keShiMc
    row.keShiObj = { keShiId: ks.keShiId, keShiMc: ks.keShiMc }
    row.isZhuGuanKs = 1
    return { keShiId: ks.keShiId, keShiMc: ks.keShiMc, matched: String(ks.keShiId) === String(preferId) }
  }, { source: findSelectKeshiVmSource, preferId })
  await page.waitForTimeout(800)
  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('button')]
      .filter(el => el.offsetParent !== null && (el.innerText || '').trim() === '确定')
    const target = buttons[buttons.length - 1]
    if (target) target.click()
  })
  await page.waitForTimeout(6000)
  log('dept chosen:', JSON.stringify(chosen))
  return chosen
}

async function removeOverlays (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())
  }).catch(() => {})
}

async function readFeiRows (page) {
  return page.evaluate(source => {
    const vm = eval(source)
    return (vm.tableData || []).map(r => ({
      yiZhuId: r.yiZhuId, kaiDanYs: r.kaiDanYs, kaiDanYsXm: r.kaiDanYsXm,
      kaiDanKs: r.kaiDanKs, kaiDanKsMc: r.kaiDanKsMc,
      xiangMuId: r.xiangMuId, yiZhuXmId: r.yiZhuXmId, xiangMuMcObj: r.xiangMuMcObj,
      xiangMuMc: r.xiangMuMc, shuLiang: r.shuLiang, jiaGeId: r.jiaGeId, dtoState: r.dtoState
    }))
  }, findVmSource('FeiYongLr'))
}

async function feiContext (page) {
  return page.evaluate(source => {
    const vm = eval(source)
    const z = vm.bingRenXxHelper?.dtoZjJiuZhenXx || {}
    return {
      yingYongId: vm.appInfo?.yingYongId,
      buLuKaiDanCsQiYong: vm.buLuKaiDanCsQiYong,
      moRenKaiDanXx: vm.moRenKaiDanXx,
      canShuRen: vm.canShuList?.['医技划价_补录费用默认开单人'],
      canShuKs: vm.canShuList?.['医技划价_补录费用默认开单科室'],
      jiuZhenYsId: z.jiuZhenYsId, jiuZhenYsXm: z.jiuZhenYsXm,
      jiuZhenKsId: z.jiuZhenKsId, jiuZhenKsMc: z.jiuZhenKsMc,
      jiuZhenId: z.jiuZhenId,
      currentKeShi: vm.currentKeShi,
      userInfo: { yongHuId: vm.userInfo?.yongHuId, zhiGongXm: vm.userInfo?.zhiGongXm }
    }
  }, findVmSource('FeiYongLr'))
}

// 收费项目列表新增：空列表点“新增项目”，非空点末行“新增”；返回新增后行数
async function addFeiRow (page) {
  const before = (await readFeiRows(page)).length
  await removeOverlays(page)
  const clicked = await page.evaluate(before => {
    const container = document.querySelector('#apps-37')
    if (before === 0) {
      const btn = [...container.querySelectorAll('button')]
        .find(el => el.offsetParent !== null && (el.innerText || '').trim() === '新增项目')
      if (btn) { btn.click(); return 'first' }
      return null
    }
    const btns = [...container.querySelectorAll('button')]
      .filter(el => el.offsetParent !== null && (el.innerText || '').trim() === '新增')
    const btn = btns[btns.length - 1]
    if (btn) { btn.click(); return 'follow' }
    return null
  }, before)
  if (!clicked) throw new Error('未找到新增入口')
  await page.waitForFunction(({ source, before }) => {
    const vm = eval(source)
    return vm && (vm.tableData || []).length > before
  }, { source: findVmSource('FeiYongLr'), before }, { timeout: 20000 })
  await page.waitForTimeout(1500)
  return clicked
}

// 补全末行 btnAddClick 校验字段（不保存不落库）
async function fillGuardFields (page) {
  await page.evaluate(source => {
    const vm = eval(source)
    const last = vm.tableData[vm.tableData.length - 1]
    if (last) {
      if (!last.xiangMuMc) { last.xiangMuMc = '补录测试项目'; last.yiZhuXmMc = '补录测试项目' }
      if (!last.shuLiang) last.shuLiang = 1
      if (!last.kaiDanRq) last.kaiDanRq = new Date()
    }
  }, findVmSource('FeiYongLr'))
}

async function setRowKaiDanYs (page, rowIndex, ysId, ysXm) {
  await page.evaluate(({ source, rowIndex, ysId, ysXm }) => {
    const vm = eval(source)
    const row = vm.tableData[rowIndex]
    row.kaiDanYs = ysId
    row.kaiDanYsXm = ysXm
    row.kaiDanYsObj = { ZHIGONGID: ysId, ZHIGONGXM: ysXm }
  }, { source: findVmSource('FeiYongLr'), rowIndex, ysId, ysXm })
}

// 通过 DfPageDynamic 组件自身查询并选中真实收费项目（下拉面板类名不稳定，DOM 选择不可靠）
async function uiSelectProject (page, keyword) {
  const picked = await page.evaluate(async ({ feiSrc, keyword }) => {
    const fei = eval(feiSrc)
    if (!fei) return { ok: false, reason: 'no FeiYongLr' }
    // 编辑插槽懒挂载：先激活最后一行的 项目名称 编辑格
    const rowIndex = fei.tableData.length - 1
    try { fei.$refs.table?.nextEdit({ rowIndex, column: 'xiangMuMc' }) } catch (e) {}
    await new Promise(r => setTimeout(r, 1500))
    const seen = new Set()
    const dynamics = []
    function walk (vm) {
      if (!vm || seen.has(vm)) return
      seen.add(vm)
      if (vm.$options && vm.$options.name === 'DfPageDynamic') dynamics.push(vm)
      for (const child of (vm.$children || [])) walk(child)
    }
    walk(fei)
    if (!dynamics.length) return { ok: false, reason: 'no DfPageDynamic', refKeys: Object.keys(fei.$refs || {}) }
    const vm = dynamics[dynamics.length - 1]
    const res = await vm.getselectlist({ page: 1, pagesize: 20, keyword })
    const list = Array.isArray(res) ? res : (res.list || res.data || [])
    if (!list.length) return { ok: false, reason: 'empty result', count: dynamics.length }
    const item = list.find(x => String(x.SHOUFEIXMMC || '').trim() === keyword) || list[0]
    vm.selectValue = item
    vm.$emit('change', item)
    return { ok: true, mc: item.SHOUFEIXMMC, id: item.SHOUFEIXMID, count: list.length }
  }, { feiSrc: findVmSource('FeiYongLr'), keyword })
  await page.waitForTimeout(5000)
  // 规则引擎等弹窗兜底：截图后点一次确定类按钮
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')]
      .find(el => el.offsetParent !== null && ['确定', '是', '继续'].includes((el.innerText || '').trim()) && el.closest('.df-message-box, .el-message-box, .df-dialog__wrapper, .el-dialog__wrapper'))
    if (btn) btn.click()
  }).catch(() => {})
  await page.waitForTimeout(3000)
  return picked
}

async function prepareTestPatient (page) {
  // 左侧病人列表：200 天窗口 + 姓名搜索
  await page.waitForFunction(source => Boolean(eval(source)), findVmSource('MzHuaJiaBinRenLb'), { timeout: 90000 })
  // 右侧执行项目面板窗口也拉宽（在选病人之前）
  await page.evaluate(source => {
    const vm = eval(source)
    if (!vm) return
    const end = new Date(); end.setHours(23, 59, 59, 999)
    const start = new Date(Date.now() - 199 * 86400000); start.setHours(0, 0, 0, 0)
    vm.kaiDanDatePickerValue = [start, end]
    if (typeof vm.handleKaiDanDateChange === 'function') vm.handleKaiDanDateChange()
  }, findVmSource('MzHuaJiaMingXi4ZhiXingXm'))
  await page.waitForTimeout(2000)
  await page.evaluate(({ source, name }) => {
    const vm = eval(source)
    const end = new Date(); end.setHours(23, 59, 59, 999)
    const start = new Date(Date.now() - 199 * 86400000); start.setHours(0, 0, 0, 0)
    vm.queryDatePickerValue = [start, end]
    vm.inputValue = name
    vm.shouFeiBzValue = '' // 收费状态=全部（目标医嘱未收费，默认"已收费"会过滤掉）
    if (typeof vm.handlChaXunClick === 'function') vm.handlChaXunClick()
  }, { source: findVmSource('MzHuaJiaBinRenLb'), name: PATIENT_NAME })
  const found = await page.waitForFunction(({ source, name }) => {
    const vm = eval(source)
    return vm && Array.isArray(vm.mzBrTableData) && vm.mzBrTableData.some(r => (r.bingRenXm || '').includes(name))
  }, { source: findVmSource('MzHuaJiaBinRenLb'), name: PATIENT_NAME }, { timeout: 30000 }).then(() => true).catch(() => false)
  if (!found) {
    const diag = await page.evaluate(async source => {
      const vm = eval(source)
      let qp = null
      try { qp = await vm.getQueryParams() } catch (e) { qp = 'err:' + e.message }
      return {
        len: vm.mzBrTableData?.length, inputValue: vm.inputValue,
        zhiXingBzValue: vm.zhiXingBzValue, shouFeiBzValue: vm.shouFeiBzValue,
        dateRange: (vm.queryDatePickerValue || []).map(d => String(d).slice(0, 24)),
        first: (vm.mzBrTableData || []).slice(0, 3).map(r => r.bingRenXm),
        queryParams: qp
      }
    }, findVmSource('MzHuaJiaBinRenLb'))
    log('PATIENT SEARCH DIAG:', JSON.stringify(diag))
    throw new Error(`${PATIENT_NAME} 未在病人列表`)
  }
  await page.evaluate(({ source, name }) => {
    const vm = eval(source)
    const row = vm.mzBrTableData.find(r => (r.bingRenXm || '').includes(name))
    vm.handleBingRenLbRowClick(row)
  }, { source: findVmSource('MzHuaJiaBinRenLb'), name: PATIENT_NAME })
  log('patient selected:', PATIENT_NAME)
  // 等执行项目并聚焦目标医嘱
  await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && Array.isArray(vm.yiZhuXmTableData) && vm.yiZhuXmTableData.length > 0
  }, findVmSource('MzHuaJiaMingXi4ZhiXingXm'), { timeout: 60000 })
  const focused = await page.evaluate(({ source, orderName, kdr }) => {
    const vm = eval(source)
    const row = vm.yiZhuXmTableData.find(r => (r.yiZhuMc || '').includes(orderName) && (r.kaiDanYsXm || '').includes(kdr)) ||
      vm.yiZhuXmTableData.find(r => (r.kaiDanYsXm || '').includes(kdr))
    if (!row) return { ok: false, rows: vm.yiZhuXmTableData.map(r => ({ mc: r.yiZhuMc, kdr: r.kaiDanYsXm })) }
    vm.handleYiZhuZxXmRowClick(row)
    return { ok: true, yiZhuMc: row.yiZhuMc, kaiDanYsXm: row.kaiDanYsXm, kaiDanKsMc: row.kaiDanKsMc, jiuZhenId: row.jiuZhenId }
  }, { source: findVmSource('MzHuaJiaMingXi4ZhiXingXm'), orderName: ORDER_NAME, kdr: ORDER_KDR })
  if (!focused.ok) throw new Error(`未找到目标医嘱行: ${JSON.stringify(focused)}`)
  log('order focused:', JSON.stringify(focused))
  // 等费用录入组件拿到就诊信息
  await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && vm.bingRenXxHelper && vm.bingRenXxHelper.dtoZjJiuZhenXx && vm.bingRenXxHelper.dtoZjJiuZhenXx.jiuZhenId
  }, findVmSource('FeiYongLr'), { timeout: 30000 })
  await page.waitForTimeout(3000)
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1720, height: 960 } })
  page.on('dialog', d => d.dismiss().catch(() => {}))
  const consoleErrors = []
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message))
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })
  const result = { mode: MODE, checks: [] }
  const check = (name, pass, actual, expected) => {
    result.checks.push({ name, pass: !!pass, actual, expected })
    log(`CHECK ${pass ? 'PASS' : 'FAIL'}: ${name} actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`)
  }
  try {
    await login(page)
    // 科室弹窗与子应用页面出现顺序不定（弹窗可能先于页面开在门户首页上）：先等任一出现
    await page.waitForFunction(({ skSrc, feiSrc }) => {
      return Boolean(eval(skSrc)) || Boolean(eval(feiSrc))
    }, { skSrc: findSelectKeshiVmSource, feiSrc: findVmSource('FeiYongLr') }, { timeout: 120000 })
    log('portal ready')
    await chooseDept(page, DEPT_ID)
    // 选完科室后门户自动打开/聚焦医技划价页；若未开则走菜单
    const appReady = await page.waitForFunction(source => Boolean(eval(source)), findVmSource('FeiYongLr'), { timeout: 30000 })
      .then(() => true).catch(() => false)
    if (!appReady) await openMenuOrAuto(page, '医技划价', 'FeiYongLr')
    await prepareTestPatient(page)
    result.context = await feiContext(page)
    log('CONTEXT:', JSON.stringify(result.context))
    await shot(page, `${MODE}-01-context`)

    if (MODE === 'a') {
      // 参数=2/2：首行=登录人/主管科室；改第一条开单人后再新增仍=登录人
      check('a-入口prop buLuKaiDanCsQiYong=true', result.context.buLuKaiDanCsQiYong === true, result.context.buLuKaiDanCsQiYong, true)
      check('a-参数开单人=2', result.context.canShuRen === '2', result.context.canShuRen, '2')
      check('a-参数开单科室=2', result.context.canShuKs === '2', result.context.canShuKs, '2')
      await addFeiRow(page)
      let rows = await readFeiRows(page)
      result.afterFirst = rows
      await shot(page, 'a-02-first-row')
      const r1 = rows[rows.length - 1]
      check('a-首行开单医生=登录人', r1.kaiDanYsXm === LOGIN_XM && r1.kaiDanYs === 'DBA', `${r1.kaiDanYs}/${r1.kaiDanYsXm}`, 'DBA/CS系统管理员')
      check('a-首行开单科室=主管科室', r1.kaiDanKsMc === DEPT_MC && String(r1.kaiDanKs) === DEPT_ID, `${r1.kaiDanKs}/${r1.kaiDanKsMc}`, `${DEPT_ID}/${DEPT_MC}`)
      // 手动把第一条开单医生改成陶静静（医嘱开单人），再新增 → 仍应为登录人
      await setRowKaiDanYs(page, rows.length - 1, '113216', ORDER_KDR)
      await fillGuardFields(page)
      await addFeiRow(page)
      rows = await readFeiRows(page)
      result.afterSecond = rows
      await shot(page, 'a-03-second-row')
      const r2 = rows[rows.length - 1]
      const r1After = rows[rows.length - 2]
      check('a-第一条已手动改为陶静静(前置确认)', r1After.kaiDanYsXm === ORDER_KDR, r1After.kaiDanYsXm, ORDER_KDR)
      check('a-第二行开单医生仍=登录人(不跟上一条)', r2.kaiDanYsXm === LOGIN_XM && r2.kaiDanYs === 'DBA', `${r2.kaiDanYs}/${r2.kaiDanYsXm}`, 'DBA/CS系统管理员')
      check('a-第二行开单科室仍=主管科室(不跟上一条)', String(r2.kaiDanKs) === DEPT_ID, `${r2.kaiDanKs}/${r2.kaiDanKsMc}`, `${DEPT_ID}/${DEPT_MC}`)
    } else if (MODE === 'b') {
      // 开单人=2、开单科室=1：首行 开单人=登录人、开单科室=医嘱开单科室
      check('b-参数开单人=2', result.context.canShuRen === '2', result.context.canShuRen, '2')
      check('b-参数开单科室=1', result.context.canShuKs === '1', result.context.canShuKs, '1')
      await addFeiRow(page)
      const rows = await readFeiRows(page)
      result.afterFirst = rows
      await shot(page, 'b-02-first-row')
      const r1 = rows[rows.length - 1]
      check('b-首行开单医生=登录人', r1.kaiDanYsXm === LOGIN_XM && r1.kaiDanYs === 'DBA', `${r1.kaiDanYs}/${r1.kaiDanYsXm}`, 'DBA/CS系统管理员')
      check('b-首行开单科室=医嘱开单科室', (r1.kaiDanKsMc || '').trim() === ORDER_KDKS, `${r1.kaiDanKs}/${r1.kaiDanKsMc}`, ORDER_KDKS)
    } else if (MODE === 'c') {
      // 参数=1/1：首行=聚焦医嘱开单医生/开单科室(非就诊)；第二行跟上一条；保存闭环
      check('c-参数开单人=1(缺省)', result.context.canShuRen === '1', result.context.canShuRen, '1')
      check('c-参数开单科室=1(缺省)', result.context.canShuKs === '1', result.context.canShuKs, '1')
      check('c-聚焦医嘱开单人=陶静静(moRenKaiDanXx)', result.context.moRenKaiDanXx?.kaiDanYsXm === ORDER_KDR, result.context.moRenKaiDanXx, ORDER_KDR)
      await addFeiRow(page)
      let rows = await readFeiRows(page)
      result.afterFirst = rows
      await shot(page, 'c-02-first-row')
      const r1 = rows[rows.length - 1]
      check('c-首行开单医生=医嘱开单医生(非就诊医生)', r1.kaiDanYsXm === ORDER_KDR && r1.kaiDanYs === '113216', `${r1.kaiDanYs}/${r1.kaiDanYsXm}`, '113216/陶静静')
      check('c-首行开单科室=医嘱开单科室', (r1.kaiDanKsMc || '').trim() === ORDER_KDKS, `${r1.kaiDanKs}/${r1.kaiDanKsMc}`, ORDER_KDKS)
      check('c-首行开单医生≠就诊医生(可区分)', r1.kaiDanYsXm !== result.context.jiuZhenYsXm, r1.kaiDanYsXm, `!=${result.context.jiuZhenYsXm}`)
      // addRow(null) 分支（空列表“新增项目”同路径）：resolveShouHangKaiDan 应取聚焦医嘱开单身份
      await page.waitForFunction(source => eval(source)?.addEnd === true, findVmSource('FeiYongLr'), { timeout: 20000 })
      const beforeNull = (await readFeiRows(page)).length
      await page.evaluate(source => { eval(source).addRow(null) }, findVmSource('FeiYongLr'))
      await page.waitForFunction(({ source, before }) => (eval(source)?.tableData || []).length > before, { source: findVmSource('FeiYongLr'), before: beforeNull }, { timeout: 20000 })
      await page.waitForTimeout(1500)
      let rowsNull = await readFeiRows(page)
      const rn = rowsNull[rowsNull.length - 1]
      check('c-addRow(null)开单医生=医嘱开单医生', rn.kaiDanYsXm === ORDER_KDR && rn.kaiDanYs === '113216', `${rn.kaiDanYs}/${rn.kaiDanYsXm}`, '113216/陶静静')
      check('c-addRow(null)开单科室=医嘱开单科室', (rn.kaiDanKsMc || '').trim() === ORDER_KDKS, `${rn.kaiDanKs}/${rn.kaiDanKsMc}`, ORDER_KDKS)
      await shot(page, 'c-02b-null-branch')
      // 删除该验证行（New 行直接 splice，无副作用），继续保存闭环流程
      await page.evaluate(source => {
        const vm = eval(source)
        const idx = vm.tableData.length - 1
        vm.btnDeleteClick(vm.tableData[idx], idx)
      }, findVmSource('FeiYongLr'))
      await page.waitForTimeout(1000)
      // 给第一行选真实收费项目（保存需要）
      const picked = await uiSelectProject(page, '备皮')
      log('project picked:', JSON.stringify(picked))
      if (!picked || !picked.ok) throw new Error(`项目名称选择失败: ${JSON.stringify(picked)}`)
      rows = await readFeiRows(page)
      result.row1Project = rows[rows.length - 1]
      await shot(page, 'c-02c-project-selected')
      const projOk = r => !!(r.xiangMuId || r.yiZhuXmId || (r.xiangMuMcObj && r.xiangMuMcObj.SHOUFEIXMID))
      check('c-第一行已选真实收费项目', projOk(rows[rows.length - 1]), { mc: rows[rows.length - 1].xiangMuMc, xmId: rows[rows.length - 1].xiangMuId, yzXmId: rows[rows.length - 1].yiZhuXmId }, '备皮(有ID)')
      if (!projOk(rows[rows.length - 1])) throw new Error('收费项目未落到行，终止避免产生无效保存')
      await page.keyboard.press('Escape')
      // 改第一行开单人为王洋洋(113239)，验证第二行跟上一条
      await setRowKaiDanYs(page, rows.length - 1, '113239', '王洋洋')
      await fillGuardFields(page)
      await addFeiRow(page)
      rows = await readFeiRows(page)
      result.afterSecond = rows
      await shot(page, 'c-03-second-row')
      const r2 = rows[rows.length - 1]
      check('c-第二行开单医生=上一条(王洋洋,非医嘱默认陶静静)', r2.kaiDanYsXm === '王洋洋' && r2.kaiDanYs === '113239', `${r2.kaiDanYs}/${r2.kaiDanYsXm}`, '113239/王洋洋')
      check('c-第二行开单科室=上一条', (r2.kaiDanKsMc || '').trim() === ORDER_KDKS, `${r2.kaiDanKs}/${r2.kaiDanKsMc}`, ORDER_KDKS)
      // 第二行补齐与第一行相同的真实项目（vm 拷贝，保存有效性与第一行一致）
      await page.evaluate(source => {
        const vm = eval(source)
        const prev = vm.tableData[vm.tableData.length - 2]
        const last = vm.tableData[vm.tableData.length - 1]
        for (const k of ['xiangMuId', 'xiangMuMc', 'yiZhuXmId', 'yiZhuXmMc', 'jiaGeId', 'jieSuanJia', 'shuLiang', 'shuLiangDw', 'zhiXingKs', 'zhiXingKsMc', 'xiangMuMcObj', 'yiZhuMcObj']) {
          if (prev[k] !== undefined && (last[k] === undefined || last[k] === null || last[k] === '' || k === 'shuLiang' && !last[k])) last[k] = prev[k]
        }
        if (!last.shuLiang) last.shuLiang = 1
        if (!last.kaiDanRq) last.kaiDanRq = new Date()
        // 同步费用明细行
        if (Array.isArray(last.dtoMzYiZhuFyList) && Array.isArray(prev.dtoMzYiZhuFyList) && last.dtoMzYiZhuFyList[0] && prev.dtoMzYiZhuFyList[0]) {
          for (const k of ['xiangMuId', 'xiangMuMc', 'jiaGeId', 'shuLiang', 'shuLiangDw', 'jieSuanJia', 'shouFeiXmId', 'shouFeiXmLxId']) {
            if (prev.dtoMzYiZhuFyList[0][k] !== undefined) last.dtoMzYiZhuFyList[0][k] = prev.dtoMzYiZhuFyList[0][k]
          }
        }
      }, findVmSource('FeiYongLr'))
      // 保存闭环
      await removeOverlays(page)
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('#apps-37 button')]
          .find(el => el.offsetParent !== null && (el.innerText || '').trim() === '保存' && !el.disabled)
        if (btn) btn.click()
      })
      await page.waitForTimeout(8000)
      // 可能的确认弹窗
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')]
          .find(el => el.offsetParent !== null && ['确定', '是'].includes((el.innerText || '').trim()) && el.closest('.df-message-box, .el-message-box, .df-dialog__wrapper'))
        if (btn) btn.click()
      }).catch(() => {})
      await page.waitForTimeout(5000)
      const saveState = await page.evaluate(() => (document.body.innerText || '').slice(0, 200))
      result.saveStateText = saveState
      await shot(page, 'c-04-after-save')
      rows = await readFeiRows(page)
      result.afterSave = rows
      result.savedYiZhuIds = rows.filter(r => r.kaiDanYs === '113239' || r.dtoState !== 3).map(r => r.yiZhuId)
      log('saved rows:', JSON.stringify(rows))
    } else if (MODE === 'd') {
      throw new Error('MODE=d 走 r2-verify-d.js')
    }
    result.verdict = result.checks.every(c => c.pass) ? 'PASS' : 'FAIL'
  } catch (e) {
    result.verdict = 'ERROR'
    result.error = e.message
    await shot(page, `${MODE}-99-error`).catch(() => {})
    console.error('E2E ERROR:', e.message)
  } finally {
    result.consoleErrors = consoleErrors
    fs.writeFileSync(path.join(evidenceDir, `DFHIS-32814-r2-${MODE}-console-errors.txt`), consoleErrors.join('\n') || '(none)')
    fs.writeFileSync(path.join(evidenceDir, `DFHIS-32814-r2-${MODE}-result.json`), JSON.stringify(result, null, 2))
    log('VERDICT:', result.verdict)
    await browser.close()
  }
  process.exit(result.verdict === 'PASS' ? 0 : 1)
})()
