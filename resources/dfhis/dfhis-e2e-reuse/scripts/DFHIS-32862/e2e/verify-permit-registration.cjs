// DFHIS-32862 门诊医生医嘱批量自费 UI 主路径验证
// 壳: http://192.168.1.151:8015/  子应用: df-web-menzhenysz @ //localhost:8022 (devDebug 灰度, 本需求代码)
// 验证: 默认隐藏 -> 注入按钮权限后两处工具栏可见 -> 下拉仅启用状态 -> 勾选批量改自费状态(内存, 不保存)
// 用法: node e2e/verify-piliangzifei.cjs
const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require('playwright-core')

const out = process.env.TEST_ARTIFACT_ROOT + '/' + process.env.TEST_WORK_ITEM_ID + '/evidence'
fs.mkdirSync(out, { recursive: true })
const result = { steps: [], errors: [] }
const subappHost = (process.env.DFHIS_SUBAPP_ORIGIN || 'http://127.0.0.1:8122').replace(/^https?:\/\//, '')

const username = process.env.DFHIS_USERNAME
const password = process.env.DFHIS_PASSWORD

const sleep = ms => new Promise(r => setTimeout(r, ms))
const log = (step, data) => { result.steps.push({ step, ...(data || {}) }); console.log('[step]', step, data ? JSON.stringify(data).slice(0, 300) : '') }

;(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage', '--no-proxy-server'] })
  const page = await browser.newPage({ viewport: { width: 1720, height: 1000 } })
  page.setDefaultTimeout(30000)
  page.on('pageerror', e => result.errors.push('pageerror:' + (e.message || '').slice(0, 200)))
  page.on('console', m => { if (m.type() === 'error') result.errors.push((m.text() || '').slice(0, 200)) })

  // 本地子应用挂载证据
  page.on('request', req => {
    if (req.url().includes(subappHost)) {
      result.localAssets = result.localAssets || []
      if (result.localAssets.length < 12) result.localAssets.push(req.url().slice(0, 140))
    }
  })

  await page.addInitScript(subappHost => {
    sessionStorage.setItem('devDebug', 'test')
    sessionStorage.setItem('df-web-menzhenysz', '//' + subappHost)
  }, subappHost)
  await page.goto('http://192.168.1.151:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(3000)
  await page.locator('input[placeholder*="账号"], input[placeholder*="账户"], input[placeholder*="工号"]').first().fill(username)
  await page.locator('input[type="password"]').first().fill(password)
  await page.locator('input[placeholder*="请选择系统"], input[placeholder*="系统"]').first().click()
  await sleep(1500)
  await page.getByText('【040101】门诊医生站', { exact: true }).first().click()
  await page.locator('button:has-text("登 录"), button:has-text("登录")').first().click()
  await sleep(7000)
  // 选择科室
  await page.evaluate(() => {
    const dlg = [...document.querySelectorAll('.df-dialog,.el-dialog')].find(d => d.getBoundingClientRect().width > 0 && d.innerText.includes('选择科室'))
    if (!dlg) return
    const cell = [...dlg.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim() === '皮肤科门诊')
    cell && cell.click()
  })
  await sleep(1000)
  await page.evaluate(() => {
    const dlg = [...document.querySelectorAll('.df-dialog,.el-dialog')].find(d => d.getBoundingClientRect().width > 0 && d.innerText.includes('选择科室'))
    const btn = dlg && [...dlg.querySelectorAll('button')].find(b => b.innerText.replace(/\s/g, '') === '确定')
    btn && btn.click()
  })
  await sleep(8000)
  log('login-done')
  await page.evaluate(() => {
    window.__permissionEvents = []
    const bus = window.globalEvent || window.top?.globalEvent
    if (!bus || !bus.emit || bus.__permissionCapture) return
    const original = bus.emit.bind(bus)
    bus.emit = (name, payload) => {
      if (name === 'register-button') window.__permissionEvents.push(payload)
      return original(name, payload)
    }
    bus.__permissionCapture = true
  })

  // 打开一个病人（默认列表为空时切换既有就诊状态页签）
  for (const tab of [null, '未就诊', '保留中', '已接诊']) {
    if (tab) {
      await page.getByText(tab, { exact: true }).first().click().catch(() => {})
      await sleep(5000)
    }
    if (await page.locator('tr.dx-data-row').count()) break
  }
  if (!await page.locator('tr.dx-data-row').count()) throw new Error('各就诊状态页签均无可打开病人')
  await page.locator('tr.dx-data-row').first().dblclick({ timeout: 20000 })
  // 等检查治疗组件（本地代码渲染）
  await page.waitForFunction(() => [...document.querySelectorAll('*')].some(e => e.__vue__ && e.__vue__.getQiangZhiBz && Array.isArray(e.__vue__.tableData)), {}, { timeout: 90000 })
  await sleep(3000)
  log('patient-opened')

  // 预览模式则点接诊进入可编辑
  const previewBanner = await page.getByText('病历预览模式', { exact: false }).first().isVisible().catch(() => false)
  if (previewBanner) {
    await page.getByText('接诊', { exact: true }).first().click().catch(() => {})
    await sleep(8000)
    log('jie-zhen-clicked')
  }

  // 定位检查治疗组件实例
  const jccz = await page.evaluate(() => {
    const seen = new Set()
    const stack = [...document.querySelectorAll('*')].map(e => e.__vue__).filter(Boolean)
    while (stack.length) {
      const vm = stack.pop()
      if (seen.has(vm)) continue
      seen.add(vm)
      if (vm.getQiangZhiBz && Array.isArray(vm.tableData)) {
        window.__jccz = vm
        return {
          rows: vm.tableData.length,
          namedRows: vm.tableData.filter(r => r.yiZhuMc).length,
          dict: vm.qiangZhiBzList,
          isChaKan: !!vm.isChaKan,
          storeHasActiveCaiDan: !!vm.$store.state.config.activeCaiDan
        }
      }
      stack.push(...(vm.$children || []))
    }
    return null
  })
  log('jccz-component', jccz)
  if (!jccz) throw new Error('未定位到检查治疗组件')

  // A. 默认（未授权）：按钮已注册到权限数据，但页面上不显示
  result.permissionBeforeInject = await page.evaluate(() => {
    const events = window.__permissionEvents || []
    return events.flat().filter(b => b && b.permitKey === '批量自费').map(b => ({ permitKey: b.permitKey, permitName: b.permitName }))
  })
  log('A-permission-registered', result.permissionBeforeInject)
  if (!result.permissionBeforeInject.length) throw new Error('未授权时未发出批量自费注册事件')
  const hiddenCount = await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.innerText.trim() === '批量自费' && b.offsetParent !== null).length)
  result.beforeInjectButtonCount = hiddenCount
  log('A-default-hidden', { buttonCount: hiddenCount })
  if (hiddenCount !== 0) throw new Error('未授权时批量自费按钮仍显示')
  await page.screenshot({ path: path.join(out, '01-default-hidden.png'), fullPage: true })

  // B. 注入按钮权限（模拟医院在按钮权限配置中允许使用）
  const injectRes = await page.evaluate(() => {
    const vm = window.__jccz
    const store = vm.$store
    const cur = store.state.config.activeCaiDan
    const entry = { quanXianKjKey: '批量自费', quanXianKjMc: '批量自费', yunXuSy: '1', quanXianKj: '按钮' }
    const caiDan = { ...(cur || {}), anNiuList: [...(((cur && cur.anNiuList) || [])), entry] }
    store.commit && store.commit('config/SET_ACTIVE_CAI_DAN', caiDan)
    return { committed: true, anNiuCount: caiDan.anNiuList.length }
  })
  await sleep(1500)
  const visibleCount = await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.innerText.trim() === '批量自费' && b.offsetParent !== null).length)
  result.afterInjectVisibleButtons = visibleCount
  log('B-after-permit-visible', { visibleCount })
  await page.screenshot({ path: path.join(out, '02-permit-visible.png'), fullPage: true })
  if (visibleCount < 2) throw new Error('注入权限后批量自费按钮应至少出现 2 处（检查治疗+处方），实际 ' + visibleCount)

  // C. 下拉项与字典（10367 已启用）一致 —— hover 检查治疗区域内的批量自费按钮
  await page.evaluate(() => {
    const vm = window.__jccz
    const btn = [...vm.$el.querySelectorAll('button')].find(b => b.innerText.trim() === '批量自费')
    btn && btn.setAttribute('data-e2e', 'jccz-piliangzifei')
  })
  const jcczBtnLoc = page.locator('[data-e2e="jccz-piliangzifei"]')
  await jcczBtnLoc.hover()
  await sleep(1500)
  const popperDiag = await page.evaluate(() => {
    const diag = []
    for (const p of document.querySelectorAll('[class*="popover"], [class*="popper"]')) {
      if (p.className && String(p.className).includes('popover-list')) {
        const r = p.getBoundingClientRect()
        const cs = getComputedStyle(p.parentElement || p)
        diag.push({ cls: String(p.parentElement && p.parentElement.className).slice(0, 80), items: p.children.length, rect: { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top) }, parentDisplay: cs.display })
      }
    }
    return diag
  })
  log('C-popper-diag', popperDiag)
  const popoverItems = await page.evaluate(() => {
    return [...document.querySelectorAll('.popover-list-item')]
      .filter(p => p.offsetParent !== null && p.getBoundingClientRect().height > 0)
      .map(p => ({ text: p.textContent.trim(), left: Math.round(p.getBoundingClientRect().left) }))
  })
  log('C-dropdown-items', { items: popoverItems, dict: (jccz.dict || []).map(d => `${d.daiMaId}:${d.daiMaMc}`) })
  await page.screenshot({ path: path.join(out, '03-dropdown.png'), fullPage: true })

  // D. 勾选行 -> 选一个与当前值不同的状态 -> 校验行内值变化（内存, 不保存）
  const apply = await page.evaluate(() => {
    const vm = window.__jccz
    const named = vm.tableData.filter(r => r.yiZhuMc)
    if (!named.length) return { ok: false, reason: '无可勾选的已录医嘱行' }
    const target = named.slice(0, Math.min(2, named.length))
    const inst = vm.$refs.dxTable.getInstance()
    inst.selectRows(target.map(r => r.yiZhuId), true)
    return { ok: true, selected: target.map(r => ({ yiZhuId: r.yiZhuId, mc: r.yiZhuMc, before: r.qiangZhiBz })) }
  })
  log('D-select-rows', apply)
  await sleep(800)
  if (apply.ok) {
    const clicked = await page.evaluate(() => {
      const vm = window.__jccz
      const first = vm.multipleSelection[0]
      const dict = vm.qiangZhiBzList || []
      const target = dict.find(d => Number(d.daiMaId) !== Number(first.qiangZhiBz)) || dict[0]
      return { targetId: target && target.daiMaId, targetMc: target && target.daiMaMc, before: vm.multipleSelection.map(r => r.qiangZhiBz) }
    })
    // hover 检查治疗按钮 -> 点击可见下拉中的目标项（DOM click 触发 Vue @click）
    await jcczBtnLoc.hover()
    await sleep(1200)
    const itemClicked = await page.evaluate(targetMc => {
      const items = [...document.querySelectorAll('.piLiangZiFeiPopover .popover-list-item, .popover-list-item')]
        .filter(p => p.offsetParent !== null && p.getBoundingClientRect().height > 0 && p.textContent.trim() === targetMc)
      if (!items.length) {
        const anyVisible = [...document.querySelectorAll('.popover-list-item')].some(p => p.offsetParent !== null && p.getBoundingClientRect().height > 0)
        return { ok: false, anyVisible, targetMc }
      }
      items[0].click()
      return { ok: true }
    }, clicked.targetMc)
    await sleep(1500)
    const after = await page.evaluate(() => {
      const vm = window.__jccz
      return {
        after: vm.multipleSelection.map(r => ({ mc: r.yiZhuMc, qiangZhiBz: r.qiangZhiBz, ziFeiBz: r.ziFeiBz })),
        toast: [...document.querySelectorAll('.df-utils-message, .el-message')].map(m => m.innerText.trim()).filter(Boolean)
      }
    })
    const appliedOk = itemClicked.ok && after.after.every(r => Number(r.qiangZhiBz) === Number(clicked.targetId))
    log('D-applied', { clicked, itemClicked, after: after.after, toast: after.toast, appliedOk })
    await page.screenshot({ path: path.join(out, '04-applied.png'), fullPage: true })
    result.appliedOk = appliedOk
    result.toast = after.toast
  }

  // E. 处方侧按钮可见且下拉可开（西成药页签有药品行则同样点一遍）
  const chufangSide = await page.evaluate(() => {
    const seen = new Set()
    const stack = [...document.querySelectorAll('*')].map(e => e.__vue__).filter(Boolean)
    while (stack.length) {
      const vm = stack.pop()
      if (seen.has(vm)) continue
      seen.add(vm)
      if (vm.handleZiFeiBzChange && Array.isArray(vm.tableData) && vm.batchZiFei) {
        window.__xcy = vm
        return { rows: vm.tableData.length, drugRows: vm.tableData.filter(r => r.yaoPinMc).length, hasBatchZiFei: typeof vm.batchZiFei === 'function' }
      }
      stack.push(...(vm.$children || []))
    }
    return null
  })
  log('E-xcy-component', chufangSide)
  const cfBtn = page.locator('.prescription-container button', { hasText: '批量自费' }).first()
  const cfVisible = await cfBtn.isVisible().catch(() => false)
  log('E-chufang-button', { visible: cfVisible })
  if (cfVisible) {
    await cfBtn.hover()
    await sleep(1000)
    const cfItems = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('.prescription-container button')].filter(b => b.innerText.trim() === '批量自费')
      const rect = btns[0].getBoundingClientRect()
      const pops = [...document.querySelectorAll('.popover-list-item')].filter(p => {
        const r = p.getBoundingClientRect()
        return r.height > 0 && Math.abs(r.left - rect.left) < 300 && r.top > rect.bottom - 10
      })
      return pops.map(p => p.textContent.trim())
    })
    log('E-chufang-dropdown', { items: cfItems })
    await page.screenshot({ path: path.join(out, '05-chufang-dropdown.png'), fullPage: true })
    result.chufangDropdownItems = cfItems
  }

  // 不点保存/收费——所有修改仅停留在前端内存
  result.consoleErrors = result.errors.slice(0, 20)
  fs.writeFileSync(path.join(out, 'result-piliangzifei.json'), JSON.stringify(result, null, 2))
  console.log('RESULT', JSON.stringify({ appliedOk: result.appliedOk, afterInjectVisibleButtons: result.afterInjectVisibleButtons, errors: result.errors.length }))
  await browser.close()
})().catch(e => {
  result.fatal = e.message
  fs.writeFileSync(path.join(out, 'result-piliangzifei.json'), JSON.stringify(result, null, 2))
  console.error('FATAL', e.message)
  process.exit(1)
})
