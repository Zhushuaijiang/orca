// DFHIS-32814 医技划价_补录费用默认开单人/开单科室 参数缺省(=1)主路径不回归验证
// 只读验证：登录 -> 医技管理 -> 医技划价 -> 门诊划价 -> 选病人 -> 新增行 x2（不保存，不落库）
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const baseUrl = process.env.UI_BASE_URL || 'http://localhost:9000'
const evidenceDir = path.resolve(__dirname, 'evidence/screenshots')
fs.mkdirSync(evidenceDir, { recursive: true })

const cred = fs.readFileSync(path.resolve(__dirname, '.cred.env'), 'utf8')
  .trim().split('\n').reduce((acc, line) => {
    const idx = line.indexOf('=')
    acc[line.slice(0, idx)] = line.slice(idx + 1)
    return acc
  }, {})

const consoleErrors = []
const pageErrors = []
const shot = (page, name) => page.screenshot({ path: path.join(evidenceDir, `DFHIS-32814-${name}.png`) })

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

async function removeOverlays (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())
  }).catch(() => {})
}

async function clickText (page, text, scope = '') {
  return page.evaluate(({ text, scope }) => {
    const root = scope ? document.querySelector(scope) : document
    if (!root) return false
    const candidates = [...root.querySelectorAll('*')]
      .filter(el => el.offsetParent !== null && (el.innerText || '').trim() === text)
    const target = candidates.find(el => el.children.length === 0) || candidates[candidates.length - 1]
    if (target) { target.click(); return true }
    return false
  }, { text, scope })
}

async function login (page) {
  await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 120000 })
  await page.fill('input[placeholder="请输入账户/账号"]', cred.LOGIN_USER)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(2500)
  await page.click('input[placeholder="请选择系统"]')
  await page.waitForSelector('.applicationPop', { timeout: 15000 })
  const selected = await page.evaluate(() => {
    const target = [...document.querySelectorAll('.applicationPop li.app-item')]
      .find(el => (el.innerText || '').includes('医技管理'))
    if (target) { target.click(); return true }
    return false
  })
  if (!selected) throw new Error('登录应用列表中未找到医技管理')
  await page.fill('input[type="password"]', cred.UNIVERSAL_PWD)
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('button')]
      .find(el => (el.innerText || '').replace(/\s/g, '') === '登录')
    if (button) button.click()
  })
  await page.waitForTimeout(12000)
  // 选择科室弹窗
  if ((await page.locator('body').innerText()).includes('选择科室')) {
    await page.evaluate(() => {
      const card = [...document.querySelectorAll('.df-dialog__wrapper .df-card')]
        .find(el => el.offsetParent !== null)
      if (card) card.click()
    })
    await page.waitForTimeout(800)
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('.df-dialog__wrapper button')]
        .find(el => el.offsetParent !== null && (el.innerText || '').trim() === '确定')
      if (button) button.click()
    })
    await page.waitForTimeout(8000)
  }
  await shot(page, '01-after-login')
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

async function handleDeptDialog (page) {
  // 医技划价打开后弹“选择科室”（门户壳弹窗，模板是子应用 SelectKeshi 组件）：
  // 等权限科室下拉数据加载后，用组件自身数据选第一个科室为主管科室，再点弹窗“确定”按钮
  const vmReady = await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && vm.keShiSelectOptions && vm.keShiSelectOptions.length > 0 && vm.tableData.length > 0
  }, findSelectKeshiVmSource, { timeout: 20000 }).then(() => true).catch(() => false)
  if (!vmReady) return false
  const chosen = await page.evaluate(source => {
    const vm = eval(source)
    // 优先选当日有门诊医技业务的执行科室（DB 核对：皮肤科门诊/检验科 近 7 天有未作废医嘱），再按关键字，最后第一个
    const ks = vm.keShiSelectOptions.find(k => (k.keShiMc || '').trim() === '皮肤科门诊') ||
      vm.keShiSelectOptions.find(k => (k.keShiMc || '').trim() === '检验科') ||
      vm.keShiSelectOptions.find(k => /检验|放射|超声|影像|心电|病理|CT|核磁|皮肤科/i.test(k.keShiMc || '')) || vm.keShiSelectOptions[0]
    const row = vm.tableData[0]
    row.keShiId = ks.keShiId
    row.keShiMc = ks.keShiMc
    row.keShiObj = { keShiId: ks.keShiId, keShiMc: ks.keShiMc }
    row.isZhuGuanKs = 1
    return { keShiId: ks.keShiId, keShiMc: ks.keShiMc, options: vm.keShiSelectOptions.length }
  }, findSelectKeshiVmSource)
  console.log('DEPT CHOSEN:', JSON.stringify(chosen))
  await page.waitForTimeout(800)
  // 点弹窗“确定”（门户壳按钮，会调用组件 btnOkClick 并关闭弹窗）
  const okClicked = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('button')]
      .filter(el => el.offsetParent !== null && (el.innerText || '').trim() === '确定')
    // 优先点在包含“选择科室”标题的弹窗内的按钮
    const inDialog = buttons.find(b => {
      let p = b.parentElement
      while (p) { if ((p.innerText || '').includes('选择科室') && (p.className || '').toString().match(/dialog|modal|position/i)) return true; p = p.parentElement }
      return false
    })
    const target = inDialog || buttons[buttons.length - 1]
    if (target) { target.click(); return true }
    return false
  })
  if (!okClicked) {
    await page.evaluate(source => { const vm = eval(source); if (vm) vm.btnOkClick() }, findSelectKeshiVmSource)
  }
  await page.waitForTimeout(6000)
  return true
}

async function openMenuPage (page, menuName) {
  const menuOpened = await clickText(page, '菜单')
  if (!menuOpened) throw new Error('未找到门户“菜单”入口')
  await page.waitForTimeout(2500)
  await shot(page, '02-menu-drawer')
  const clicked = await clickText(page, menuName)
  if (!clicked) throw new Error(`菜单中未找到“${menuName}”`)
  await page.waitForSelector('#apps-37', { timeout: 60000 })
  await page.waitForFunction(source => Boolean(eval(source)), findVmSource('FeiYongLr'), { timeout: 60000 })
  await page.waitForTimeout(3000)
  await handleDeptDialog(page)
  await shot(page, '03-yiji-huajia-page')
}

async function pickPatient (page) {
  // 门诊划价病人列表自动查询；用病人列表组件自身的 vm 驱动（DevExtreme 表头也在 tbody，DOM 行选择不可靠）
  await page.waitForFunction(() => {
    const text = document.querySelector('#apps-37')?.innerText || ''
    return text.includes('门诊划价')
  }, { timeout: 30000 })
  await page.waitForFunction(source => Boolean(eval(source)), findVmSource('MzHuaJiaBinRenLb'), { timeout: 30000 })
  // 等首次查询结束（loading 收敛），没数据则把日期范围拉大到 90 天再查一次
  await page.waitForTimeout(8000)
  let listLen = await page.evaluate(source => {
    const vm = eval(source)
    return Array.isArray(vm.mzBrTableData) ? vm.mzBrTableData.length : (Array.isArray(vm.bingRenList) ? vm.bingRenList.length : 0)
  }, findVmSource('MzHuaJiaBinRenLb'))
  if (listLen === 0) {
    console.log('PATIENT LIST EMPTY, widen date range to 90 days and re-query')
    await page.evaluate(source => {
      const vm = eval(source)
      const end = new Date(); end.setHours(23, 59, 59, 999)
      const start = new Date(Date.now() - 89 * 86400000); start.setHours(0, 0, 0, 0)
      vm.queryDatePickerValue = [start, end]
      if (typeof vm.handleQueryDateChange === 'function') vm.handleQueryDateChange()
      else if (typeof vm.handlChaXunClick === 'function') vm.handlChaXunClick()
    }, findVmSource('MzHuaJiaBinRenLb'))
    await page.waitForFunction(source => {
      const vm = eval(source)
      return vm && Array.isArray(vm.mzBrTableData) && vm.mzBrTableData.length > 0
    }, findVmSource('MzHuaJiaBinRenLb'), { timeout: 30000 })
    listLen = await page.evaluate(source => eval(source).mzBrTableData.length, findVmSource('MzHuaJiaBinRenLb'))
  }
  if (!listLen) throw new Error('病人列表为空（已尝试 90 天范围）')
  // 逐个尝试列表前 3 个病人（有的病人在当前过滤条件下没有执行项目，费用录入组件拿不到就诊信息）
  let rowInfo = null
  for (let idx = 0; idx < 3; idx++) {
    rowInfo = await page.evaluate(({ source, idx }) => {
      const vm = eval(source)
      if (!vm || !Array.isArray(vm.mzBrTableData) || vm.mzBrTableData.length <= idx) return { ok: false, reason: 'no more rows', idx }
      const row = vm.mzBrTableData[idx]
      const text = [row.bingRenXm, row.xingBieMc || row.xingBie, row.nianLing, row.jiuZhenKh].filter(Boolean).join(' ')
      if (typeof vm.handleBingRenLbRowClick === 'function') vm.handleBingRenLbRowClick(row)
      else if (typeof vm.cellClickEvent === 'function') vm.cellClickEvent({ data: row })
      else return { ok: false, reason: 'no row click handler' }
      return { ok: true, text, idx }
    }, { source: findVmSource('MzHuaJiaBinRenLb'), idx })
    if (!rowInfo.ok) break
    const helperReady = await page.waitForFunction(source => {
      const vm = eval(source)
      return vm && vm.bingRenXxHelper && vm.bingRenXxHelper.dtoZjJiuZhenXx && vm.bingRenXxHelper.dtoZjJiuZhenXx.jiuZhenId
    }, findVmSource('FeiYongLr'), { timeout: 12000 }).then(() => true).catch(() => false)
    if (helperReady) break
    console.log(`PATIENT ROW ${idx} (${rowInfo.text}) 无执行项目，尝试下一个`)
  }
  if (!rowInfo || !rowInfo.ok) throw new Error(`病人列表行点击失败: ${JSON.stringify(rowInfo)}`)
  // 最终确认费用录入组件拿到就诊信息
  await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && vm.bingRenXxHelper && vm.bingRenXxHelper.dtoZjJiuZhenXx && vm.bingRenXxHelper.dtoZjJiuZhenXx.jiuZhenId
  }, findVmSource('FeiYongLr'), { timeout: 15000 })
  await page.waitForTimeout(3000)
  const visit = await page.evaluate(source => {
    const vm = eval(source)
    const z = vm.bingRenXxHelper.dtoZjJiuZhenXx
    return {
      bingRenXm: vm.bingRenXxHelper.bingRenXx?.xingMing,
      jiuZhenYsXm: z.jiuZhenYsXm, jiuZhenKsMc: z.jiuZhenKsMc,
      existingRows: (vm.tableData || []).length,
      canShuRen: vm.canShuList?.['医技划价_补录费用默认开单人'],
      canShuKs: vm.canShuList?.['医技划价_补录费用默认开单科室']
    }
  }, findVmSource('FeiYongLr'))
  await shot(page, '04-patient-selected')
  return { rowInfo, visit }
}

async function readRows (page) {
  return page.evaluate(source => {
    const vm = eval(source)
    return (vm.tableData || []).map(r => ({ kaiDanYsXm: r.kaiDanYsXm, kaiDanKsMc: r.kaiDanKsMc, xiangMuMc: r.xiangMuMc, dtoState: r.dtoState }))
  }, findVmSource('FeiYongLr'))
}

async function addFirstRow (page) {
  const before = (await readRows(page)).length
  if (before === 0) {
    await removeOverlays(page)
    const clicked = await page.evaluate(() => {
      const container = document.querySelector('#apps-37')
      const btn = [...container.querySelectorAll('button')]
        .find(el => el.offsetParent !== null && (el.innerText || '').trim() === '新增项目')
      if (btn) { btn.click(); return true }
      return false
    })
    if (!clicked) throw new Error('未找到“新增项目”按钮')
  } else {
    // 已有费用行：点末行操作列“新增”（等价于 btnAddClick(最后一行)）
    await removeOverlays(page)
    const clicked = await page.evaluate(() => {
      const container = document.querySelector('#apps-37')
      const btns = [...container.querySelectorAll('button')]
        .filter(el => el.offsetParent !== null && (el.innerText || '').trim() === '新增')
      const btn = btns[btns.length - 1]
      if (btn) { btn.click(); return true }
      return false
    })
    if (!clicked) throw new Error('未找到末行“新增”按钮')
  }
  await page.waitForFunction(({ source, before }) => {
    const vm = eval(source)
    return vm && (vm.tableData || []).length > before
  }, { source: findVmSource('FeiYongLr'), before }, { timeout: 20000 })
  await page.waitForTimeout(2000)
}

async function addNullBranchRow (page) {
  // 直接调用组件 addRow(null) —— 与空列表时“新增项目”按钮同一路径，验证首行默认值分支（参数=1 时=就诊医生/就诊科室）
  await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && vm.addEnd === true
  }, findVmSource('FeiYongLr'), { timeout: 20000 })
  const before = (await readRows(page)).length
  await page.evaluate(source => { eval(source).addRow(null) }, findVmSource('FeiYongLr'))
  await page.waitForFunction(({ source, before }) => {
    const vm = eval(source)
    return vm && (vm.tableData || []).length > before
  }, { source: findVmSource('FeiYongLr'), before }, { timeout: 20000 })
  await page.waitForTimeout(2000)
}

async function addFollowRow (page) {
  const before = (await readRows(page)).length
  // 组件守卫：btnAddClick 校验上一条新增行（数量必填、开单日期必填、项目名称必填），不满足只警告不新增。
  // 不保存、不落库，仅为触发下一条新增，给最后一条空项目行补全校验字段。
  await page.evaluate(source => {
    const vm = eval(source)
    const last = vm.tableData[vm.tableData.length - 1]
    if (last) {
      if (!last.xiangMuMc) { last.xiangMuMc = '补录测试项目'; last.yiZhuXmMc = '补录测试项目' }
      if (!last.shuLiang) last.shuLiang = 1
      if (!last.kaiDanRq) last.kaiDanRq = new Date()
    }
  }, findVmSource('FeiYongLr'))
  await removeOverlays(page)
  const clicked = await page.evaluate(() => {
    const container = document.querySelector('#apps-37')
    const btns = [...container.querySelectorAll('button')]
      .filter(el => el.offsetParent !== null && (el.innerText || '').trim() === '新增')
    const btn = btns[btns.length - 1]
    if (btn) { btn.click(); return true }
    return false
  })
  if (!clicked) throw new Error('未找到末行“新增”按钮（第二行）')
  await page.waitForFunction(({ source, before }) => {
    const vm = eval(source)
    return vm && (vm.tableData || []).length > before
  }, { source: findVmSource('FeiYongLr'), before }, { timeout: 20000 })
  await page.waitForTimeout(2000)
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1720, height: 960 } })
  page.on('dialog', dialog => dialog.dismiss().catch(() => {}))
  page.on('pageerror', err => { pageErrors.push(err.message); consoleErrors.push('pageerror: ' + err.message) })
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })

  const result = { steps: [] }
  try {
    await login(page)
    await openMenuPage(page, '医技划价')
    const { rowInfo, visit } = await pickPatient(page)
    result.patient = { row: rowInfo.text, ...visit }
    console.log('PATIENT:', JSON.stringify(result.patient))

    await addFirstRow(page)
    const afterFirst = await readRows(page)
    result.afterFirst = afterFirst
    console.log('AFTER_FIRST:', JSON.stringify(afterFirst))
    await shot(page, '05-first-row-added')

    await addFollowRow(page)
    const afterSecond = await readRows(page)
    result.afterSecond = afterSecond
    console.log('AFTER_SECOND:', JSON.stringify(afterSecond))
    await shot(page, '06-second-row-added')

    // addRow(null) 分支（空列表“新增项目”同路径）：首行默认值=就诊医生/就诊科室
    await addNullBranchRow(page)
    const afterNullBranch = await readRows(page)
    result.afterNullBranch = afterNullBranch
    console.log('AFTER_NULL_BRANCH:', JSON.stringify(afterNullBranch))
    await shot(page, '07-null-branch-row-added')

    // 判定
    const first = afterFirst[afterFirst.length - 1]
    const second = afterSecond[afterSecond.length - 1]
    const prevOfSecond = afterSecond[afterSecond.length - 2]
    const nullBranch = afterNullBranch[afterNullBranch.length - 1]
    const checks = []
    if (visit.existingRows === 0) {
      checks.push({ name: '首行开单医生=就诊医生', pass: first.kaiDanYsXm === visit.jiuZhenYsXm, actual: first.kaiDanYsXm, expected: visit.jiuZhenYsXm })
      checks.push({ name: '首行开单科室=就诊科室', pass: first.kaiDanKsMc === visit.jiuZhenKsMc, actual: first.kaiDanKsMc, expected: visit.jiuZhenKsMc })
    } else {
      checks.push({ name: '新增行开单医生=上一行', pass: first.kaiDanYsXm === afterFirst[afterFirst.length - 2]?.kaiDanYsXm, actual: first.kaiDanYsXm, expected: afterFirst[afterFirst.length - 2]?.kaiDanYsXm })
      checks.push({ name: '新增行开单科室=上一行', pass: first.kaiDanKsMc === afterFirst[afterFirst.length - 2]?.kaiDanKsMc, actual: first.kaiDanKsMc, expected: afterFirst[afterFirst.length - 2]?.kaiDanKsMc })
    }
    checks.push({ name: '第二行开单医生=上一条', pass: second.kaiDanYsXm === prevOfSecond.kaiDanYsXm, actual: second.kaiDanYsXm, expected: prevOfSecond.kaiDanYsXm })
    checks.push({ name: '第二行开单科室=上一条', pass: second.kaiDanKsMc === prevOfSecond.kaiDanKsMc, actual: second.kaiDanKsMc, expected: prevOfSecond.kaiDanKsMc })
    checks.push({ name: 'addRow(null)分支开单医生=就诊医生', pass: nullBranch.kaiDanYsXm === visit.jiuZhenYsXm, actual: nullBranch.kaiDanYsXm, expected: visit.jiuZhenYsXm })
    checks.push({ name: 'addRow(null)分支开单科室=就诊科室', pass: nullBranch.kaiDanKsMc === visit.jiuZhenKsMc, actual: nullBranch.kaiDanKsMc, expected: visit.jiuZhenKsMc })
    result.checks = checks
    result.verdict = checks.every(c => c.pass) ? 'PASS' : 'FAIL'
  } catch (e) {
    result.verdict = 'ERROR'
    result.error = e.message
    await shot(page, '99-error').catch(() => {})
    console.error('E2E ERROR:', e.message)
  } finally {
    const yijiglErrors = consoleErrors.filter(t => /8020|yijigl|FeiYongLr|luRuMethod|kaiDan/i.test(t))
    result.consoleErrorCount = consoleErrors.length
    result.yijiglConsoleErrors = yijiglErrors
    fs.writeFileSync(path.join(evidenceDir, 'DFHIS-32814-console-errors.txt'), consoleErrors.join('\n') || '(none)')
    fs.writeFileSync(path.join(evidenceDir, 'DFHIS-32814-result.json'), JSON.stringify(result, null, 2))
    console.log('VERDICT:', result.verdict)
    console.log('CHECKS:', JSON.stringify(result.checks || []))
    console.log('CONSOLE_ERRORS total:', consoleErrors.length, 'yijigl-related:', yijiglErrors.length)
    await browser.close()
  }
  process.exit(result.verdict === 'PASS' ? 0 : 1)
})()
