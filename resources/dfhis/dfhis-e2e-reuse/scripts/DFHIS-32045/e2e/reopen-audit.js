/**
 * DFHIS-32045 重打开审计脚本：参数=1 且病历校验不通过时，实测测试反馈的四个未受控入口
 *  T1 生命体征-血压输入框（df-blood-pressure-input 不支持 disabled 假设验证）
 *  T2 诊断【新增】按钮（既有门控回归）
 *  T3 诊断行内空行选择诊断名称（中西医两个实例）
 *  T4 诊断列头【常用】弹窗（入口 + 上次诊断/常用诊断标签双击）
 *  T5 处方区【历史用药】按钮与历史处方【导入】
 * 用法: E2E_PASSWORD=$(cat .credential) node reopen-audit.js [label]
 */
const pw = require('playwright-core')
const chromium = pw.chromium
const fs = require('fs')
const path = require('path')

const LABEL = process.argv[2] || 'audit-v1'
const BASE = 'http://192.168.1.151:8015'
const SUBAPP_PORT = 8022
const PARAM_ID = '门诊病历_病历校验不通过禁止其他操作'
const SHOTS = path.join(__dirname, '..', 'evidence', 'screenshots')
fs.mkdirSync(SHOTS, { recursive: true })

const R = { label: LABEL, steps: {}, screenshots: [], consoleErrors: [], failed: null }
const log = (...a) => console.log(...a)

async function main () {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--disable-site-isolation-trials'] })
  const context = await browser.newContext({ viewport: { width: 1680, height: 1050 } })
  await context.addInitScript(port => {
    try {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-menzhenysz', `//localhost:${port}`)
    } catch (e) {}
  }, SUBAPP_PORT)
  await context.route('**/canShuXxWh/getList**', async route => {
    const body = route.request().postData() || ''
    if (!body.includes(PARAM_ID)) return route.continue()
    try {
      const resp = await route.fetch()
      const json = await resp.json()
      const arr = json.returnData || json.data || json.result || (Array.isArray(json) ? json : null)
      if (Array.isArray(arr)) {
        const hit = arr.find(i => i && i.canShuId === PARAM_ID)
        if (hit) hit.canShuZhi = '1'
        else arr.push({ canShuId: PARAM_ID, canShuZhi: '1', defaultValue: '0', dtoState: 'UnChange', openTrack: false, originalValues: {}, yingYongId: '040101' })
      }
      return route.fulfill({ response: resp, body: JSON.stringify(json) })
    } catch (e) { return route.continue() }
  })
  const page = await context.newPage()
  page.on('console', m => { if (m.type() === 'error') R.consoleErrors.push(m.text().slice(0, 200)) })
  const shot = async name => {
    const f = path.join(SHOTS, `DFHIS-32045-${LABEL}-${name}.png`)
    await page.screenshot({ path: f })
    R.screenshots.push(f)
    log('截图:', f)
  }
  const textSeen = async t => {
    for (const f of page.frames()) {
      const has = await f.evaluate(s => (document.body.innerText || '').includes(s), t).catch(() => false)
      if (has) return true
    }
    return false
  }
  const waitToast = async (texts, ms = 5000) => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      for (const t of texts) if (await textSeen(t)) return t
      await page.waitForTimeout(150)
    }
    return null
  }
  const directClick = (frame, text) => frame.evaluate(t => {
    const els = Array.from(document.querySelectorAll('button, span, a, div, li, i'))
    const cands = els.filter(e => (e.innerText || '').trim() === t && e.offsetParent)
    cands.sort((a, b) => (a.innerText.length - b.innerText.length) || (a.contains(b) ? 1 : -1))
    const el = cands[0]
    if (el) { el.click(); return el.tagName + '.' + (el.className || '').toString().slice(0, 50) }
    return null
  }, text)

  // ---- 登录（同 main.js）----
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  const inputs = page.locator('input')
  await inputs.nth(0).fill('DBA')
  await inputs.nth(1).fill(process.env.E2E_PASSWORD)
  await inputs.nth(2).click()
  await page.waitForTimeout(2500)
  await page.getByText('门诊医生站', { exact: false }).first().click()
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  await page.getByText('耳鼻喉科门诊', { exact: true }).first().waitFor({ timeout: 30000 })
  await page.getByText('耳鼻喉科门诊', { exact: true }).first().click()
  await page.getByRole('button', { name: '确定' }).first().click()
  await page.waitForTimeout(8000)
  const listFrame = page.frames().find(f => f.url().includes('mzBingRenLb'))
  if (!listFrame) throw new Error('未找到病人列表 frame')
  await listFrame.getByText('接诊', { exact: true }).first().click()
  await page.waitForTimeout(3000)
  for (let i = 0; i < 3; i++) {
    const dlg = page.locator('.df-message-box, .el-message-box, .df-dialog__wrapper:visible').first()
    if (await dlg.count()) {
      const btn = dlg.getByRole('button', { name: /确\s*定|是/ }).first()
      if (await btn.count()) { await btn.click().catch(() => {}); await page.waitForTimeout(2000) } else break
    } else break
  }
  let wf = null
  const deadline = Date.now() + 180000
  while (Date.now() < deadline) {
    wf = page.frames().find(f => f.url().includes('menZhenBl'))
    if (wf) {
      const ready = await wf.evaluate(() => (document.body.innerText || '').includes('主诉')).catch(() => false)
      if (ready) break
    }
    wf = null
    await page.waitForTimeout(3000)
  }
  if (!wf) { await shot('FAILED-no-menZhenBl'); throw new Error('门诊病历页未就绪') }
  log('工作 frame:', wf.url().slice(0, 100))
  await page.waitForTimeout(12000)

  // ---- 通用 vm 探针 ----
  const probe = () => wf.evaluate((PARAM) => {
    const out = {}
    const roots = []
    for (const el of document.querySelectorAll('div')) {
      if (el.__vue__ && el.__vue__.$store) roots.push(el.__vue__)
      if (roots.length >= 3) break
    }
    const found = {}
    const walk = (vm, d) => {
      if (!vm || d > 45) return
      const n = vm.$options && vm.$options.name
      if (n === 'CmpTiZhen') found.tiZhen = found.tiZhen || vm
      if (n === 'CmpXyZhenDuan') { found.zdList = found.zdList || []; found.zdList.push(vm) }
      if (n === 'CmpChufang') { found.cfList = found.cfList || []; found.cfList.push(vm) }
      if (n === 'BingLiCom') found.bl = found.bl || vm
      ;(vm.$children || []).forEach(c => walk(c, d + 1))
    }
    roots.forEach(r => walk(r, 0))
    const bl = found.bl
    try { out.canShuZhi = bl && bl.canShuList ? bl.canShuList[PARAM] : '(none)' } catch (e) { out.canShuZhi = 'ERR' }
    try { out.flag = bl ? bl.$store.state.config.bingLiValidatePassed : null } catch (e) {}
    try { out.blocked = bl ? bl.isBingLiValidateBlocked : null } catch (e) {}
    try { out.emptyFields = bl && bl.getEmptyFields ? bl.getEmptyFields() : null } catch (e) {}
    try { out.invalidFields = bl && bl.getInvalidFields ? bl.getInvalidFields() : null } catch (e) {}
    out.tiZhen = found.tiZhen ? {
      shouSuoYa: found.tiZhen.tiZhenValidateForm.shouSuoYa,
      shuZhangYa: found.tiZhen.tiZhenValidateForm.shuZhangYa
    } : null
    out.zd = (found.zdList || []).map(z => ({
      zhongYiBz: !!z.zhongYiBz,
      rows: (z.tableData || []).map(r => r.zhenDuanMc).filter(Boolean),
      totalRows: (z.tableData || []).length,
      blocked: z.isBingLiValidateBlocked
    }))
    out.cf = (found.cfList || []).map(c => ({ isOpenLiShiCf: !!c.isOpenLiShiCf, blocked: c.isBingLiValidateBlocked }))
    return out
  }, PARAM_ID)

  R.steps.baseline = await probe()
  log('BASELINE=' + JSON.stringify(R.steps.baseline))
  await shot('0-baseline')

  // ---- T1 血压输入 ----
  try {
    const bp = await wf.evaluate(async () => {
      const roots = []
      for (const el of document.querySelectorAll('div')) {
        if (el.__vue__ && el.__vue__.$store) roots.push(el.__vue__)
        if (roots.length >= 3) break
      }
      let vm = null
      const walk = (v, d) => {
        if (!v || d > 45 || vm) return
        if (v.$options && v.$options.name === 'CmpTiZhen') vm = v
        ;(v.$children || []).forEach(c => walk(c, d + 1))
      }
      roots.forEach(r => walk(r, 0))
      if (!vm) return { ok: false, reason: 'no CmpTiZhen vm' }
      const before = vm.tiZhenValidateForm.shouSuoYa
      const blocked = vm.isBingLiValidateBlocked
      vm.onXueYaChange('shouSuoYa', 120)
      await vm.$nextTick()
      await vm.$nextTick()
      const after = vm.tiZhenValidateForm.shouSuoYa
      const wrapper = vm.$el.querySelector('#xueYa-input .df-blood-pressure')
      return {
        ok: true,
        blocked,
        templateHasXueYa: !!wrapper,
        pointerEvents: wrapper ? getComputedStyle(wrapper).pointerEvents : null,
        before,
        attempted: 120,
        after,
        leak: after !== before
      }
    })
    R.steps.t1_xueYa = bp
    R.steps.t1_xueYa.toast = await waitToast(['病历校验未通过，请先完善病历'], 2500)
    await shot('1-xueya')
  } catch (e) { R.steps.t1_xueYa = { error: String(e).slice(0, 150) }; await shot('1-xueya-err') }

  // ---- T2 诊断【新增】按钮（回归）----
  try {
    await directClick(wf, '诊断')
    await page.waitForTimeout(1500)
    const clicked = await directClick(wf, '新增')
    const toast = await waitToast(['病历校验未通过，请先完善病历'])
    R.steps.t2_addBtn = { clicked, toast: toast || null }
    await shot('2-addbtn')
  } catch (e) { R.steps.t2_addBtn = { error: String(e).slice(0, 150) } }

  // ---- T3 诊断行内空行选择 ----
  try {
    const res = await wf.evaluate(async () => {
      const roots = []
      for (const el of document.querySelectorAll('div')) {
        if (el.__vue__ && el.__vue__.$store) roots.push(el.__vue__)
        if (roots.length >= 3) break
      }
      const vms = []
      const walk = (vm, d) => {
        if (!vm || d > 45) return
        if (vm.$options && vm.$options.name === 'CmpXyZhenDuan' && !vms.includes(vm)) vms.push(vm)
        ;(vm.$children || []).forEach(c => walk(c, d + 1))
      }
      roots.forEach(r => walk(r, 0))
      const results = []
      for (const vm of vms) {
        const emptyIdx = (vm.tableData || []).findIndex(r => !r.zhenDuanMc)
        if (emptyIdx < 0) {
          results.push({ zhongYiBz: !!vm.zhongYiBz, skipped: 'no empty row' })
          continue
        }
        const row = vm.tableData[emptyIdx]
        const before = (vm.tableData || []).map(r => r.zhenDuanMc).filter(Boolean)
        vm.zhenDuanNrValue = { JIBINGID: 'E2E-BLOCKED', JIBINGMC: '不应写入的诊断' }
        await vm.minxZhenDuanMcChange({ row, currentColumnProp: 'zhenDuanMc', curRowIndex: emptyIdx })
        await vm.$nextTick()
        const after = (vm.tableData || []).map(r => r.zhenDuanMc).filter(Boolean)
        vm.zhenDuanNrValue = {}
        results.push({ zhongYiBz: !!vm.zhongYiBz, blocked: vm.isBingLiValidateBlocked, before, after, leak: after.includes('不应写入的诊断') })
      }
      return { ok: vms.length > 0, instances: results }
    })
    R.steps.t3_inline = res
    R.steps.t3_inline.toast = await waitToast(['病历校验未通过，请先完善病历'], 2500)
    await shot('3-inline-select')
  } catch (e) { R.steps.t3_inline = { error: String(e).slice(0, 150) }; await shot('3-inline-err') }

  // ---- T4 常用弹窗 ----
  try {
    // 列头“西医诊断”i.df-icon-setting 即常用入口
    const entry = await wf.evaluate(() => {
      const els = Array.from(document.querySelectorAll('i.df-icon-setting'))
      const el = els.find(e => (e.innerText || '').includes('西医诊断') && e.offsetParent)
      if (el) { el.click(); return el.innerText.trim() }
      return null
    })
    await page.waitForTimeout(1000)
    const popoverVisible = await wf.evaluate(() => {
      const visiblePoppers = Array.from(document.querySelectorAll('.df-popper, .el-popper'))
        .filter(el => el.offsetParent)
        .map(el => el.innerText || '')
      return {
        hasShangCi: visiblePoppers.some(text => text.includes('上次诊断')),
        hasChangYong: visiblePoppers.some(text => text.includes('常用诊断'))
      }
    })
    R.steps.t4_changyong = { entry, popover: popoverVisible, entryBlocked: !(popoverVisible.hasShangCi || popoverVisible.hasChangYong) }
    const common = await wf.evaluate(async () => {
      const roots = []
      for (const el of document.querySelectorAll('div')) {
        if (el.__vue__ && el.__vue__.$store) roots.push(el.__vue__)
        if (roots.length >= 3) break
      }
      const diagnosisVms = []
      const walk = (vm, d) => {
        if (!vm || d > 45) return
        if (vm.$options && vm.$options.name === 'CmpXyZhenDuan' && !diagnosisVms.includes(vm)) diagnosisVms.push(vm)
        ;(vm.$children || []).forEach(c => walk(c, d + 1))
      }
      roots.forEach(r => walk(r, 0))
      const dialogs = diagnosisVms
        .map(vm => vm.$refs && vm.$refs.changYongZdDialog)
        .filter(vm => vm && typeof vm.btnDblClick === 'function')
      const results = []
      for (const vm of dialogs) {
        const writes = []
        let emitted = false
        const onAdd = () => { emitted = true }
        vm.$on('addChangYongZd', onAdd)
        vm.btnDblClick('changYongZd', { jiBingId: 'E2E-BLOCKED', jiBingMc: '不应导入的常用诊断', disable: false })
        await vm.$nextTick()
        writes.push({ type: 'changYongZd', emitted })
        emitted = false
        vm.btnDblClick('shangCiZd', { zhenDuanId: 'E2E-BLOCKED-LAST', zhenDuanMc: '不应导入的上次诊断', disable: false })
        await vm.$nextTick()
        writes.push({ type: 'shangCiZd', emitted })
        vm.$off('addChangYongZd', onAdd)
        results.push({ title: vm.cloumnTitle, blocked: vm.bingLiValidateBlocked, visible: vm.visible, writes })
      }
      return { ok: dialogs.length > 0, dialogs: results }
    })
    R.steps.t4_changyong.method = common
    R.steps.t4_changyong.toast = await waitToast(['病历校验未通过，请先完善病历'], 2500)
    await shot('4-changyong-dbl')
    await shot('4-changyong')
  } catch (e) { R.steps.t4_changyong = { error: String(e).slice(0, 150) }; await shot('4-changyong-err') }

  // ---- T5 历史用药 ----
  try {
    await directClick(wf, '处方')
    await page.waitForTimeout(1500)
    const st = await wf.evaluate(() => {
      const btns = Array.from(document.querySelectorAll('button'))
      const b = btns.find(x => (x.innerText || '').trim() === '历史用药')
      if (b) b.scrollIntoView({ block: 'center', inline: 'nearest' })
      const rect = b && b.getBoundingClientRect()
      const r = b ? {
        found: true,
        disabled: !!(b.disabled || (b.className || '').includes('is-disabled')),
        inViewport: !!(rect && rect.top >= 0 && rect.bottom <= window.innerHeight),
        rect: rect ? { top: Math.round(rect.top), bottom: Math.round(rect.bottom), width: Math.round(rect.width) } : null
      } : { found: false }
      if (b) b.click()
      return r
    })
    await page.waitForTimeout(1000)
    const p5 = await probe()
    R.steps.t5_lsyong = { button: st, cfStates: p5.cf, dialogOpened: (p5.cf || []).some(c => c.isOpenLiShiCf) }
    await shot('5-lsyong')
  } catch (e) { R.steps.t5_lsyong = { error: String(e).slice(0, 150) }; await shot('5-lsyong-err') }

  await browser.close()
  const report = path.join(__dirname, '..', 'evidence', `DFHIS-32045-${LABEL}-report.json`)
  fs.writeFileSync(report, JSON.stringify(R, null, 2))
  R.report = report
  console.log('RESULT=' + JSON.stringify(R))
}

main().catch(e => {
  R.failed = String(e).slice(0, 300)
  console.error('FATAL:', R.failed)
  console.log('RESULT=' + JSON.stringify(R))
  process.exit(1)
})
