// DFHIS-32814 R2 入口回归（MODE=d）：参数=2 状态下
//  d1 检查划价门诊（JianChaHuaJiaMz）新增行仍=就诊医生/就诊科室（不响应参数）
//  d2 门诊费用补录（MenZhenFeiYongBl, diaoYongCs=13）新增行仍=就诊医生/就诊科室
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
const shot = (page, name) => page.screenshot({ path: path.join(evidenceDir, `DFHIS-32814-r2-${name}.png`) })
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)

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
  // 152 网关偶发"网络错误"：检测并报出（调用方可重跑），成功则以 URL 离开 /login 为准
  const ok = await page.waitForFunction(() => {
    const t = document.body.innerText || ''
    return !location.pathname.includes('/login') || t.includes('网络错误') || t.includes('密码错误')
  }, undefined, { timeout: 90000 }).then(() => true).catch(() => false)
  const state = await page.evaluate(() => ({ url: location.href, err: (document.body.innerText || '').match(/网络错误|密码错误/)?.[0] || null }))
  if (!ok || state.err) throw new Error(`登录失败: ${state.err || '90s 未离开登录页'}`)
  log('login ok:', state.url)
}

async function openMenu (page, menuName, waitVmName) {
  // 子应用已挂载则直接返回（门户自动重开）
  const already = await page.evaluate(src => Boolean(eval(src)), findVmSource(waitVmName)).catch(() => false)
  if (already) { log(`page already open (${waitVmName})`); return }
  // 真实鼠标事件点门户主框架的菜单入口
  const deadline = Date.now() + 150000
  let clickedItem = false
  while (Date.now() < deadline) {
    const state = await page.evaluate(src => Boolean(eval(src)), findVmSource(waitVmName)).catch(() => false)
    if (state) { log(`page ready (${waitVmName})`); return }
    try {
      if (!clickedItem) {
        await page.click('text=菜单', { timeout: 5000 })
        await page.waitForTimeout(2500)
        await page.click(`text=${menuName}`, { timeout: 8000 })
        clickedItem = true
      }
    } catch (_) { /* 抽屉未就绪，下轮重试 */ }
    await page.waitForTimeout(3000)
  }
  throw new Error(`页面未打开: ${menuName} (${waitVmName})`)
}

async function chooseDeptIfPresent (page, preferId) {
  const vmReady = await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && vm.keShiSelectOptions && vm.keShiSelectOptions.length > 0 && vm.tableData.length > 0
  }, findSelectKeshiVmSource, { timeout: 15000 }).then(() => true).catch(() => false)
  if (!vmReady) { log('no dept dialog'); return null }
  const chosen = await page.evaluate(({ source, preferId }) => {
    const vm = eval(source)
    const ks = vm.keShiSelectOptions.find(k => String(k.keShiId) === String(preferId)) || vm.keShiSelectOptions[0]
    const row = vm.tableData[0]
    row.keShiId = ks.keShiId; row.keShiMc = ks.keShiMc
    row.keShiObj = { keShiId: ks.keShiId, keShiMc: ks.keShiMc }
    row.isZhuGuanKs = 1
    return { keShiId: ks.keShiId, keShiMc: ks.keShiMc }
  }, { source: findSelectKeshiVmSource, preferId })
  await page.waitForTimeout(800)
  await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('button')]
      .filter(el => el.offsetParent !== null && (el.innerText || '').trim() === '确定')
    const target = buttons[buttons.length - 1]
    if (target) target.click()
  })
  await page.waitForTimeout(5000)
  log('dept chosen:', JSON.stringify(chosen))
  return chosen
}

async function feiRows (page) {
  return page.evaluate(source => {
    const vm = eval(source)
    return (vm.tableData || []).map(r => ({ kaiDanYs: r.kaiDanYs, kaiDanYsXm: r.kaiDanYsXm, kaiDanKs: r.kaiDanKs, kaiDanKsMc: r.kaiDanKsMc, xiangMuMc: r.xiangMuMc }))
  }, findVmSource('FeiYongLr'))
}

async function feiContext (page) {
  return page.evaluate(source => {
    const vm = eval(source)
    const z = vm.bingRenXxHelper?.dtoZjJiuZhenXx || {}
    return {
      buLuKaiDanCsQiYong: vm.buLuKaiDanCsQiYong,
      canShuRen: vm.canShuList?.['医技划价_补录费用默认开单人'],
      canShuKs: vm.canShuList?.['医技划价_补录费用默认开单科室'],
      jiuZhenYsXm: z.jiuZhenYsXm, jiuZhenKsMc: z.jiuZhenKsMc, jiuZhenId: z.jiuZhenId,
      currentKeShi: vm.currentKeShi
    }
  }, findVmSource('FeiYongLr'))
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1720, height: 960 } })
  page.on('dialog', d => d.dismiss().catch(() => {}))
  // 钉钉登录外链（login.dingtalk.com/g.alicdn.com）在外网慢时会拖死登录页，直接掐断
  await page.route(/login\.dingtalk\.com|g\.alicdn\.com|ddlogin/, route => route.abort().catch(() => {}))
  const consoleErrors = []
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message))
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })
  const result = { mode: 'd', checks: [] }
  const check = (name, pass, actual, expected) => {
    result.checks.push({ name, pass: !!pass, actual, expected })
    log(`CHECK ${pass ? 'PASS' : 'FAIL'}: ${name} actual=${JSON.stringify(actual)} expected=${JSON.stringify(expected)}`)
  }
  try {
    await login(page)

    // ---------- d1 检查划价门诊 ----------
    // 位置弹窗可能先开在门户首页上（会挡住菜单点击）：先处理科室弹窗，再确保子应用挂上，再路由跳转检查划价
    await page.waitForTimeout(10000)
    await chooseDeptIfPresent(page, '26326')
    await openMenu(page, '医技划价', 'FeiYongLr')
    await page.waitForTimeout(3000)
    await page.evaluate(() => {
      const seen = new Set()
      function walk (vm) {
        if (!vm || seen.has(vm)) return null
        seen.add(vm)
        if (vm.$router) return vm
        for (const child of (vm.$children || [])) { const hit = walk(child); if (hit) return hit }
        return null
      }
      for (const element of document.querySelectorAll('#apps-37 *, #apps-37')) {
        if (element.__vue__) { const app = walk(element.__vue__); if (app) { app.$router.push('/jianChaHuaJia').catch(() => {}); return } }
      }
    })
    await page.waitForFunction(source => Boolean(eval(source)), findVmSource('JianChaHuaJiaMz'), { timeout: 60000 })
    log('d1 page ready (router push)')
    await chooseDeptIfPresent(page, '58')
    // 等病人列表数据（申请单患者列表自动查询；没有就点查询）
    await page.waitForTimeout(8000)
    const jcState = await page.evaluate(() => {
      const seen = new Set()
      let mz = null
      function walk (vm) {
        if (!vm || seen.has(vm)) return
        seen.add(vm)
        if (vm.$options && vm.$options.name === 'JianChaHuaJiaMz') mz = vm
        for (const child of (vm.$children || [])) walk(child)
      }
      for (const element of document.querySelectorAll('*')) { if (element.__vue__) walk(element.__vue__) }
      if (!mz) return { ok: false }
      const keys = Object.keys(mz.$data).filter(k => /list|data|br|bing/i.test(k))
      const dump = {}
      for (const k of keys) dump[k] = Array.isArray(mz[k]) ? mz[k].length : typeof mz[k]
      return { ok: true, dump }
    })
    log('d1 jc state:', JSON.stringify(jcState))
    // 找病人列表行并点击第一行（DOM 行点击驱动申请单选择链）
    const clicked = await page.evaluate(() => {
      const container = document.querySelector('#apps-37')
      if (!container) return false
      const rows = [...container.querySelectorAll('tbody tr')]
        .filter(el => el.offsetParent !== null && !el.querySelector('th') && el.querySelectorAll('td').length >= 3 && (el.innerText || '').trim().length > 4 && !/无数据|暂无数据/.test(el.innerText))
      if (!rows.length) return false
      rows[0].click()
      return (rows[0].innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80)
    })
    log('d1 patient row clicked:', JSON.stringify(clicked))
    await page.waitForTimeout(6000)
    // 等费用录入组件拿到就诊信息
    const helperReady = await page.waitForFunction(source => {
      const vm = eval(source)
      return vm && vm.bingRenXxHelper && vm.bingRenXxHelper.dtoZjJiuZhenXx && vm.bingRenXxHelper.dtoZjJiuZhenXx.jiuZhenId
    }, findVmSource('FeiYongLr'), { timeout: 30000 }).then(() => true).catch(() => false)
    log('d1 helperReady:', helperReady)
    if (helperReady) {
      result.d1Context = await feiContext(page)
      log('d1 CONTEXT:', JSON.stringify(result.d1Context))
      // 无费用会自动 addNewRow；有费用则点新增
      let rows = await feiRows(page)
      if (!rows.length) {
        await page.evaluate(() => {
          const container = document.querySelector('#apps-37')
          const btn = [...container.querySelectorAll('button')].find(el => el.offsetParent !== null && (el.innerText || '').trim() === '新增项目')
          if (btn) btn.click()
        })
        await page.waitForTimeout(4000)
        rows = await feiRows(page)
      }
      result.d1Rows = rows
      await shot(page, 'd-01-jiancha-huajia')
      const last = rows[rows.length - 1]
      check('d1-入口prop buLuKaiDanCsQiYong=false', result.d1Context.buLuKaiDanCsQiYong === false, result.d1Context.buLuKaiDanCsQiYong, false)
      check('d1-参数已加载=2(但被入口忽略)', result.d1Context.canShuRen === '2', result.d1Context.canShuRen, '2')
      if (last) {
        check('d1-新增行开单医生=就诊医生(不响应参数=2)', last.kaiDanYsXm === result.d1Context.jiuZhenYsXm, last.kaiDanYsXm, result.d1Context.jiuZhenYsXm)
        check('d1-新增行开单科室=就诊科室(不响应参数=2)', (last.kaiDanKsMc || '').trim() === (result.d1Context.jiuZhenKsMc || '').trim(), last.kaiDanKsMc, result.d1Context.jiuZhenKsMc)
      } else {
        check('d1-收费项目列表有新增行', false, rows, 'non-empty')
      }
    } else {
      check('d1-检查划价费用组件拿到就诊信息', false, 'helper empty', 'jiuZhenId')
      await shot(page, 'd-01-fail')
    }

    // ---------- d2 门诊费用补录 ----------
    await page.evaluate(() => {
      const seen = new Set()
      function walk (vm) {
        if (!vm || seen.has(vm)) return null
        seen.add(vm)
        if (vm.$router) return vm
        for (const child of (vm.$children || [])) { const hit = walk(child); if (hit) return hit }
        return null
      }
      for (const element of document.querySelectorAll('#apps-37 *, #apps-37')) {
        if (element.__vue__) { const app = walk(element.__vue__); if (app) { app.$router.push({ path: '/menZhenFeiYongBl', query: { jiuZhenKh: '200018148', diaoYongCs: '13' } }).catch(() => {}); return } }
      }
    })
    await page.waitForFunction(source => Boolean(eval(source)), findVmSource('MenZhenFeiYongBl'), { timeout: 60000 })
    log('d2 page ready')
    const helper2 = await page.waitForFunction(source => {
      const vm = eval(source)
      return vm && vm.bingRenXxHelper && vm.bingRenXxHelper.dtoZjJiuZhenXx && vm.bingRenXxHelper.dtoZjJiuZhenXx.jiuZhenId
    }, findVmSource('FeiYongLr'), { timeout: 45000 }).then(() => true).catch(() => false)
    log('d2 helperReady:', helper2)
    if (helper2) {
      result.d2Context = await feiContext(page)
      log('d2 CONTEXT:', JSON.stringify(result.d2Context))
      let rows = await feiRows(page)
      if (!rows.length) {
        await page.evaluate(() => {
          const container = document.querySelector('#apps-37')
          const btn = [...container.querySelectorAll('button')].find(el => el.offsetParent !== null && (el.innerText || '').trim() === '新增项目')
          if (btn) btn.click()
        })
        await page.waitForTimeout(4000)
        rows = await feiRows(page)
      } else {
        // 已有费用行：点末行新增
        await page.evaluate(() => {
          const container = document.querySelector('#apps-37')
          const btns = [...container.querySelectorAll('button')].filter(el => el.offsetParent !== null && (el.innerText || '').trim() === '新增')
          const btn = btns[btns.length - 1]
          if (btn) btn.click()
        })
        await page.waitForTimeout(4000)
        rows = await feiRows(page)
      }
      result.d2Rows = rows
      await shot(page, 'd-02-menzhen-feiyongbl')
      const last = rows[rows.length - 1]
      check('d2-入口prop buLuKaiDanCsQiYong=false', result.d2Context.buLuKaiDanCsQiYong === false, result.d2Context.buLuKaiDanCsQiYong, false)
      if (last) {
        check('d2-新增行开单医生=就诊医生(不响应参数=2)', last.kaiDanYsXm === result.d2Context.jiuZhenYsXm, last.kaiDanYsXm, result.d2Context.jiuZhenYsXm)
        check('d2-新增行开单科室=就诊科室(不响应参数=2)', (last.kaiDanKsMc || '').trim() === (result.d2Context.jiuZhenKsMc || '').trim(), last.kaiDanKsMc, result.d2Context.jiuZhenKsMc)
      } else {
        check('d2-收费项目列表有新增行', false, rows, 'non-empty')
      }
    } else {
      check('d2-门诊费用补录拿到就诊信息', false, 'helper empty', 'jiuZhenId')
      await shot(page, 'd-02-fail')
    }
    result.verdict = result.checks.every(c => c.pass) ? 'PASS' : 'FAIL'
  } catch (e) {
    result.verdict = 'ERROR'
    result.error = e.message
    await shot(page, 'd-99-error').catch(() => {})
    console.error('E2E ERROR:', e.message)
  } finally {
    result.consoleErrors = consoleErrors
    fs.writeFileSync(path.join(evidenceDir, 'DFHIS-32814-r2-d-console-errors.txt'), consoleErrors.join('\n') || '(none)')
    fs.writeFileSync(path.join(evidenceDir, 'DFHIS-32814-r2-d-result.json'), JSON.stringify(result, null, 2))
    log('VERDICT:', result.verdict)
    await browser.close()
  }
  process.exit(result.verdict === 'PASS' ? 0 : 1)
})()
