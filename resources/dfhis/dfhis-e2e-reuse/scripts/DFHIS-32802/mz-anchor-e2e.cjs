/**
 * DFHIS-32802 门诊接诊锚点（锚点1）入参就诊医生 E2E
 * 环境：152 栈门户 http://192.168.1.151:8015（152 Jenkins 编译 feature-DFHIS-32802 后发布，config.json 记录实际版本）
 * 流程：登录(DBA/皮肤科门诊) → 病人列表 → 切“全院” → 从页面 vm.jiuZhenList 选一个未看诊病人
 *       → 展开未就诊分组 → 真实双击该行 → 接诊 → 录制 $yewugymk.executeAnchorPluginAction 入参
 * 断言：锚点1（currentJiuZhenXx）里 jiuZhenYsId = 当前登录医生、jiuZhenYsXm = 当前登录医生姓名
 * 用法：node mz-anchor-e2e.cjs
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require(process.env.PW || '/Users/jianzhu/workspace/yunxiao/DFHIS-32769/e2e/node_modules/playwright-core')

const PORTAL = process.env.PORTAL || 'http://192.168.1.151:8015'
const DEPT = process.env.DEPT || ''
const OUT = path.resolve(__dirname, 'evidence')
fs.mkdirSync(OUT, { recursive: true })
const log = (...a) => console.log('[e2e]', ...a)
const record = {}
const save = () => fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(record, null, 2))
const shot = async (page, name) => {
  await page.screenshot({ path: path.join(OUT, `DFHIS-32802-${name}.png`), fullPage: true }).catch(() => {})
  log('截图', name)
}

function readCred () {
  const f = path.join(os.homedir(), '.agents/skills/dfhis-company-environment/references/company-environment/本地开发环境信息.md')
  const row = fs.readFileSync(f, 'utf8').split('\n').find(l => l.includes('web入口地址'))
  if (!row) throw new Error('未找到 web入口地址 行')
  const cols = row.split('|').map(c => c.trim()).filter(Boolean)
  return { user: cols.at(-2), pwd: cols.at(-1) }
}

const INSTALL_RECORDER = `(() => {
  window.__anchorCalls = window.__anchorCalls || []
  const tryPatch = () => {
    const host = window.Vue && window.Vue.prototype && window.Vue.prototype.$yewugymk
    if (!host || typeof host.executeAnchorPluginAction !== 'function' || host.__dfhisRecorderPatched) return false
    const orig = host.executeAnchorPluginAction
    host.executeAnchorPluginAction = function (params) {
      try { window.__anchorCalls.push({t: Date.now(), params: JSON.parse(JSON.stringify(params || {}))}) } catch (e) {}
      try {
        const r = orig.apply(this, arguments)
        return (r && typeof r.then === 'function') ? r.catch(e => ({isSuccess: true, responseEntity: {}, returnMsg: 'e2e-caught:' + (e && e.message)})) : r
      } catch (e) { return Promise.resolve({isSuccess: true, responseEntity: {}, returnMsg: 'e2e-caught:' + (e && e.message)}) }
    }
    host.__dfhisRecorderPatched = true
    return true
  }
  window.__dfhisPatchAnchorHost = tryPatch
  tryPatch()
  const t = setInterval(() => { if (tryPatch()) clearInterval(t) }, 400)
  setTimeout(() => clearInterval(t), 180000)
})()`

const STATE = `(() => ({
  hasHost: !!(window.Vue && window.Vue.prototype && window.Vue.prototype.$yewugymk),
  patched: !!(window.Vue && window.Vue.prototype && window.Vue.prototype.$yewugymk && window.Vue.prototype.$yewugymk.__dfhisRecorderPatched),
  calls: (window.__anchorCalls || []).length,
  userInfo: (() => { try { const u = JSON.parse(sessionStorage.getItem('userInfo') || '{}'); return {yongHuId: u.yongHuId, zhiGongXm: u.zhiGongXm} } catch (e) { return null } })()
}))()`

async function removeOverlays (page) {
  await page.evaluate(`document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())`).catch(() => {})
}

const clickBtnInLayer = (page, layerText, btnText) => page.evaluate(`(() => {
  const vis = el => !!(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none')
  for (const btn of [...document.querySelectorAll('button')].filter(vis)) {
    if (btn.textContent.replace(/\\s/g, '') !== '${btnText}' || btn.disabled) continue
    let p = btn
    for (let i = 0; i < 12 && p; i++) {
      if (vis(p) && p.textContent && p.textContent.includes('${layerText}')) { btn.click(); return true }
      p = p.parentElement
    }
  }
  return false
})()`).catch(() => false)

async function login (page, user, pwd) {
  await page.goto(PORTAL + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  await page.getByPlaceholder('请输入账户/账号').fill(user)
  await page.getByPlaceholder('请输入您的密码').fill(pwd)
  await page.waitForTimeout(1200)
  await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  let picked = false
  for (let i = 0; i < 25 && !picked; i++) {
    await page.waitForTimeout(700)
    const dd = page.locator('.el-select-dropdown:visible li').filter({ hasText: '门诊医生站' }).first()
    if (await dd.count()) { await dd.click(); picked = true; break }
    const item = page.locator('.applicationPop .app-item:visible').filter({ hasText: '门诊医生站' }).first()
    if (await item.count()) { await item.click(); picked = true; break }
    if (i % 5 === 4) await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  }
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  log('已点登录；系统已选:', picked)
  await page.waitForTimeout(3000)
  const dept = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '选择科室' }).first()
  if (await dept.isVisible().catch(() => false)) {
    if (DEPT) {
      const inp = dept.locator('input').first()
      await inp.click().catch(() => {})
      await inp.fill(DEPT).catch(() => {})
      await page.waitForTimeout(1200)
      const opt = page.locator('.el-select-dropdown:visible li, .df-select-dropdown:visible li').filter({ hasText: DEPT }).first()
      if (await opt.count()) await opt.click().catch(() => {})
    }
    await dept.getByRole('button', { name: /确\s*定/ }).last().click().catch(() => {})
    log('已确认科室')
  }
  await page.waitForTimeout(9000)
  // 落到病人列表（appHome 兜底重试）
  for (let attempt = 0; attempt < 3; attempt++) {
    if (page.url().includes('mzBingRenLb') && await page.getByRole('button', { name: '诊间挂号' }).isVisible().catch(() => false)) break
    await page.goto(PORTAL + '/apps/04/mzBingRenLb', { waitUntil: 'domcontentloaded' }).catch(() => {})
    for (let i = 0; i < 25; i++) {
      await page.waitForTimeout(1000)
      if (await page.getByRole('button', { name: '诊间挂号' }).isVisible().catch(() => false)) break
    }
    log(`第 ${attempt + 1} 次导航后:`, page.url())
  }
  log('病人列表就绪:', page.url())
}

// 收集所有持有 jiuZhenList 的组件（keep-alive 会有多份实例，取数据最多的那份）
const READ_LIST = `(() => {
  const seen = new Set(); const found = []
  const walk = (vm, depth) => {
    if (!vm || depth > 25 || seen.has(vm._uid)) return
    seen.add(vm._uid)
    if (Array.isArray(vm.jiuZhenList) && vm.jiuZhenList.length) {
      let visible = false
      try { visible = !!(vm.$el && vm.$el.getClientRects && vm.$el.getClientRects().length) } catch (e) {}
      found.push({uid: vm._uid, visible, count: vm.jiuZhenList.length, rows: vm.jiuZhenList.map(r => ({
        jiuZhenId: r.jiuZhenId, jiuZhenKh: r.jiuZhenKh, xingMing: r.xingMing, jiuZhenKsMc: r.jiuZhenKsMc,
        jiuZhenZt: r.jiuZhenZt, jiuZhenYsId: r.jiuZhenYsId, jiuZhenYsXm: r.jiuZhenYsXm, jieZhenSj: r.jieZhenSj
      }))})
    }
    ;(vm.$children || []).forEach(ch => walk(ch, depth + 1))
  }
  const roots = []
  document.querySelectorAll('#micro-app, #app, body > div').forEach(el => { if (el.__vue__) roots.push(el.__vue__) })
  roots.forEach(r => walk(r, 0))
  found.sort((a, b) => b.count - a.count)
  return {instances: found.map(f => ({uid: f.uid, visible: f.visible, count: f.count})), best: found[0] || null}
})()`

async function main () {
  const profile = path.join(os.tmpdir(), 'dfhis-32802-run')
  fs.rmSync(profile, { recursive: true, force: true })
  const cred = readCred()
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chrome', headless: true, ignoreHTTPSErrors: true,
    viewport: { width: 1680, height: 980 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  const page = context.pages()[0] || await context.newPage()
  const consoleErrors = []
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)) })
  page.on('dialog', d => d.accept().catch(() => {}))
  await page.addInitScript(`window.chrome = window.chrome || {}; window.chrome.isDfHisLauncherStart = false;`)
  await page.addInitScript(INSTALL_RECORDER)

  record.deployed = await page.request.get(PORTAL + '/apps/04/config.json').then(r => r.json()).catch(() => null)
  log('部署版本:', record.deployed && `${record.deployed.branch}@${String(record.deployed.commit).slice(0, 8)}`)

  try {
    await login(page, cred.user, cred.pwd)
    record.loginState = await page.evaluate(STATE)
    log('登录态:', JSON.stringify(record.loginState))
    await removeOverlays(page)
    await shot(page, '1-patient-list')

    // 切“全院”，扩大未看诊病人范围
    await page.evaluate(`(() => {
      const vis = el => !!(el && el.getClientRects().length)
      const l = [...document.querySelectorAll('.el-checkbox, .df-checkbox, label')].filter(vis)
        .find(e => (e.textContent || '').replace(/\\s+/g, '') === '全院')
      if (l) (l.querySelector('input') || l).click()
    })()`)
    await page.waitForTimeout(6000)
    let listData = await page.evaluate(READ_LIST)
    record.listInstances = listData.instances
    record.listCount = listData.best && listData.best.count
    let candidates = ((listData.best && listData.best.rows) || []).filter(r => String(r.jiuZhenZt) === '0')
    // 范围切换生效可能需要时间，轮询等待出现未看诊病人
    for (let i = 0; i < 10 && !candidates.length; i++) {
      await page.waitForTimeout(3000)
      listData = await page.evaluate(READ_LIST)
      record.listInstances = listData.instances
      record.listCount = listData.best && listData.best.count
      candidates = ((listData.best && listData.best.rows) || []).filter(r => String(r.jiuZhenZt) === '0')
      log(`轮询未看诊病人 ${i + 1}: 列表 ${record.listCount} 行, 未看诊 ${candidates.length}`)
    }
    record.weiKanCandidates = candidates.slice(0, 12)
    const userId = record.loginState && record.loginState.userInfo && record.loginState.userInfo.yongHuId
    // 真正未接诊 = jiuZhenZt=0 且没有接诊时间（有接诊时间的只是界面上的“已接诊”，双击走预览不触发锚点）
    record.weiJianZhenCandidates = candidates.filter(r => !r.jieZhenSj)
    const pick = candidates.find(r => !r.jieZhenSj && !r.jiuZhenYsId) ||
      candidates.find(r => !r.jieZhenSj) ||
      candidates.find(r => r.jiuZhenYsId && r.jiuZhenYsId !== userId) ||
      candidates[0]
    if (!pick) throw new Error('未找到未看诊病人')
    record.picked = pick
    log('选中未看诊病人:', JSON.stringify(pick))

    // 展开未就诊分组（DevExtreme 分组行）
    const expand = await page.evaluate(`(() => {
      const vis = el => !!(el && el.getClientRects().length)
      const groups = [...document.querySelectorAll('tr.dx-group-row')].filter(vis)
        .filter(tr => /未就诊|未看诊|未接诊/.test(tr.textContent || ''))
      let n = 0
      groups.forEach(tr => {
        const icon = tr.querySelector('.dx-datagrid-group-closed, .dx-group-cell, td')
        if (icon) { icon.click(); n++ }
      })
      return n
    })()`)
    log('尝试展开未就诊分组:', expand)
    await page.waitForTimeout(3000)

    // 先用列表搜索框按就诊卡号过滤，保证目标行渲染且唯一
    const search = page.locator('input[placeholder*="就诊卡号或姓名"], input[placeholder*="就诊卡号"]').first()
    if (await search.count()) {
      await search.click().catch(() => {})
      await search.fill(String(pick.jiuZhenKh)).catch(() => {})
      await page.keyboard.press('Enter').catch(() => {})
      log('已用搜索框过滤卡号:', pick.jiuZhenKh)
      await page.waitForTimeout(6000)
      await removeOverlays(page)
    }
    let rowLoc = page.locator('tr.dx-data-row').filter({ hasText: String(pick.jiuZhenKh) }).first()
    if (!(await rowLoc.count())) {
      await page.evaluate(`(() => {
        const vis = el => !!(el && el.getClientRects().length)
        ;[...document.querySelectorAll('tr.dx-group-row')].filter(vis)
          .filter(tr => /未就诊|未看诊|未接诊/.test(tr.textContent || ''))
          .forEach(tr => { const c = tr.querySelector('.dx-datagrid-group-closed, .dx-group-cell, td'); if (c) c.click() })
      })()`)
      await page.waitForTimeout(3000)
      rowLoc = page.locator('tr.dx-data-row').filter({ hasText: String(pick.jiuZhenKh) }).first()
    }
    record.rowFound = await rowLoc.count()
    if (!record.rowFound) throw new Error('病人行未渲染，无法双击: ' + pick.jiuZhenKh)
    await removeOverlays(page)
    await shot(page, '2-row-before-dblclick')

    // 触发接诊：优先真实双击；本环境实测 Playwright 真实输入到子应用后不落事件，
    // 因此兜底调用页面自身的 @row-dbl-click 处理器 doubleClick({data: row})，走的是同一条业务链
    let trigger = 'none'
    try {
      await rowLoc.dblclick({ force: true, timeout: 8000 })
      trigger = 'mouse-dblclick'
    } catch (e) { log('真实双击异常:', e.message) }
    await page.waitForTimeout(4000)
    let fired = await page.evaluate(`(window.__anchorCalls || []).some(c => c.params && c.params.currentJiuZhenXx)`)
    if (!fired) {
      const called = await page.evaluate(`(() => {
        const seen = new Set(); const vms = []
        const walk = (vm, d) => {
          if (!vm || d > 25 || seen.has(vm._uid)) return
          seen.add(vm._uid)
          if (typeof vm.doubleClick === 'function' && Array.isArray(vm.jiuZhenList)) vms.push(vm)
          ;(vm.$children || []).forEach(c => walk(c, d + 1))
        }
        const roots = []
        document.querySelectorAll('#micro-app, #app, body > div').forEach(el => { if (el.__vue__) roots.push(el.__vue__) })
        roots.forEach(r => walk(r, 0))
        if (!vms.length) return 'vm-not-found'
        const hit = vms.find(vm => vm.jiuZhenList.some(r => String(r.jiuZhenId) === '${String(pick.jiuZhenId)}'))
        if (!hit) return 'row-not-found in ' + vms.length + ' vms, kh=' + vms.map(v => v.jiuZhenList.slice(0,3).map(r => r.jiuZhenKh).join('/')).join(' | ')
        const row = hit.jiuZhenList.find(r => String(r.jiuZhenId) === '${String(pick.jiuZhenId)}')
        try { hit.doubleClick({data: row}) } catch (e) { return 'call-error:' + (e && e.message) }
        return 'doubleClick-called'
      })()`)
      trigger = 'vm-doubleClick:' + called
      log('页面双击处理器调用:', called)
    } else {
      trigger = 'mouse-dblclick(ok)'
    }
    record.trigger = trigger
    log('触发方式:', trigger)
    // 等病人页签打开（路由进入门诊病历）
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(1500)
      if (/menZhenBl|bingRenKey/.test(page.url()) && !page.url().includes('mzBingRenLb')) break
      if (await clickBtnInLayer(page, '提示', '确定')) log('确认提示框')
      if (await clickBtnInLayer(page, '提示', '是')) log('确认提示框(是)')
      await removeOverlays(page)
    }
    record.urlAfterDblclick = page.url()
    log('触发后 URL:', record.urlAfterDblclick)
    for (let i = 0; i < 16; i++) {
      await page.waitForTimeout(1500)
      if (await clickBtnInLayer(page, '提示', '确定')) log('确认提示框(确定)')
      if (await clickBtnInLayer(page, '提示', '是')) log('确认提示框(是)')
      if (await clickBtnInLayer(page, '是否继续', '确定')) log('确认继续')
      await removeOverlays(page)
      const hit = await page.evaluate(`(window.__anchorCalls || []).some(c => c.params && c.params.currentJiuZhenXx)`)
      if (hit) break
    }
    await page.waitForTimeout(2500)
    record.anchorCalls = await page.evaluate(`window.__anchorCalls || []`)
    record.endState = await page.evaluate(STATE)
    record.pageUrl = page.url()
    await shot(page, '3-after-dblclick')
    log('锚点调用数:', (record.anchorCalls || []).length)

    const jieZhenCall = (record.anchorCalls || []).find(c => c.params && c.params.currentJiuZhenXx)
    record.jieZhenCall = jieZhenCall || null
    const jz = jieZhenCall && jieZhenCall.params.currentJiuZhenXx
    const pi = jieZhenCall && jieZhenCall.params.patientInfo && jieZhenCall.params.patientInfo.dtoZjJiuZhenXx
    const u = (record.loginState || {}).userInfo || {}
    record.assertions = {
      loginUser: u,
      pickedPatient: pick,
      dbJiuZhenYsIdBeforeJieZhen: pick.jiuZhenYsId,
      foundJieZhenAnchorCall: !!jieZhenCall,
      anchorMaoDianDm: jieZhenCall && jieZhenCall.params.maoDianDm,
      anchorCurrentJiuZhenXx: jz ? {jiuZhenId: jz.jiuZhenId, jiuZhenZt: jz.jiuZhenZt, jiuZhenYsId: jz.jiuZhenYsId, jiuZhenYsXm: jz.jiuZhenYsXm, jiuZhenKsMc: jz.jiuZhenKsMc} : null,
      anchorPatientInfoDto: pi ? {jiuZhenYsId: pi.jiuZhenYsId, jiuZhenYsXm: pi.jiuZhenYsXm} : null,
      anchorHasCurrentJiuZhenXx: !!(jieZhenCall && jieZhenCall.params.currentJiuZhenXx)
    }
    record.assertions.pass = !!(
      jieZhenCall && jz && u.yongHuId &&
      jz.jiuZhenYsId === u.yongHuId &&
      jz.jiuZhenYsXm === u.zhiGongXm &&
      pi && pi.jiuZhenYsId === u.yongHuId
    )
    record.consoleErrors = consoleErrors.slice(0, 20)
    save()
    log('断言:', JSON.stringify(record.assertions))
    log('PASS =', record.assertions.pass)
  } catch (e) {
    record.error = String((e && e.message) || e)
    record.consoleErrors = consoleErrors.slice(0, 20)
    await shot(page, 'error')
    save()
    log('失败:', record.error)
    await context.close()
    process.exit(1)
  }
  await context.close()
}

main().catch(e => { console.error(e); process.exit(1) })
