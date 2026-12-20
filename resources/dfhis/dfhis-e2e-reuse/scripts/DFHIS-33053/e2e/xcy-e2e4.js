/* DFHIS-33053 UI 验证 v4：西成药处方空行剂量单元 → 输入剂量 → Enter → 断言焦点落在目标单元真实 input */
const { chromium } = require('playwright-core')
const fs = require('fs')
const BASE = 'http://192.168.1.151:8015'
const ACCOUNT = process.env.DFHIS_USERNAME || 'DBA'
const PASSWORD = process.env.E2E_PASSWORD || process.env.DFHIS_PASSWORD
const PORT = process.env.APP_PORT || '8022'
const DOSE = process.env.DOSE_VALUE || '2'
const sleep = ms => new Promise(r => setTimeout(r, ms))
const shots = (require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-33053/e2e/shots') + require('path').sep)
const report = { steps: [], reads: {}, shots: [] }
async function frameWith (page, fn, timeoutMs = 60000, interval = 1200) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) { for (const f of page.frames()) { try { if (await fn(f)) return f } catch (e) {} } await sleep(interval) }
  return null
}
const FIND_XCY = () => {
  for (const g of Array.from(document.querySelectorAll('.dx-datagrid'))) {
    const heads = Array.from(g.querySelectorAll('.dx-header-row td')).map(td => (td.innerText || '').replace(/\s+/g, '').trim())
    if (heads.some(h => h.includes('剂量')) && heads.some(h => h.includes('给药方式'))) return g
  }
  return null
}
const VIS_VC = () => Array.from(document.querySelectorAll('.virtual-cell')).find(v => v.offsetParent !== null && v.getBoundingClientRect().width > 0) || null
const ACTIVE = `(() => {
  const ae = document.activeElement
  const vc = (${VIS_VC.toString()})()
  const td = ae && ae.closest ? ae.closest('td') : null
  return {
    tag: ae && ae.tagName, cls: ae ? String(ae.className || '').slice(0, 140) : '', value: ae ? ae.value : undefined,
    placeholder: ae ? ae.placeholder : undefined, cellIndex: td ? td.cellIndex : null,
    inGridCell: !!(ae && ae.closest && ae.closest('.dx-data-row')), inVirtualCell: !!(ae && ae.closest && ae.closest('.virtual-cell')),
    inDxEditor: !!(ae && ae.closest && ae.closest('.dx-texteditor')),
    virtualCell: vc ? { rect: (() => { const r = vc.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] })(), inputs: Array.from(vc.querySelectorAll('input')).map(i => ({ ph: i.placeholder, value: i.value })) } : null
  }
})()`
const VM = `(() => {
  const g = (${FIND_XCY.toString()})()
  if (!g) return { error: 'no grid' }
  let el = g, base = null
  while (el) { if (el.__vue__) { base = el.__vue__; break } el = el.parentElement }
  let vm = base
  while (vm && !(typeof vm.switchToEditingSlot === 'function' && Array.isArray(vm.tableData))) vm = vm.$parent
  if (!vm) return { error: 'no vm' }
  const inst = vm.dxTableRefInstance
  return {
    rows: (vm.tableData || []).map((r, i) => ({ i, yiZhuId: r.yiZhuId, yiZhuMc: r.yiZhuMc, daYinJl: r.daYinJl, pinCi: r.pinCi, dtoState: r.dtoState, shouFeiBz: r.shouFeiBz, shuLiang: r.shuLiang })),
    isChaKan: !!vm.isChaKan, editingCellKey: vm.editingCellKey, editingIndex: vm.editingIndex,
    virtualCellConfig: vm.virtualCellConfig && { column: vm.virtualCellConfig.column, rowIndex: vm.virtualCellConfig.rowIndex, rowKey: vm.virtualCellConfig.rowKey },
    visibleCols: (inst && inst.getVisibleColumns ? inst.getVisibleColumns() : []).map((c, i) => ({ i, field: c.dataField, caption: c.caption })),
    domRows: Array.from(g.querySelectorAll('.dx-data-row')).map((r, i) => ({ i, text: (r.innerText || '').replace(/\\s+/g, ' ').slice(0, 80) })),
    activeEl: ${ACTIVE}
  }
})()`

async function main () {
  if (!PASSWORD) throw new Error('missing password')
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--disable-site-isolation-trials'] })
  const context = await browser.newContext({ viewport: { width: 1680, height: 1000 } })
  await context.addInitScript(port => { try { sessionStorage.setItem('devDebug', 'test'); sessionStorage.setItem('df-web-menzhenysz', '//localhost:' + port) } catch (e) {} }, PORT)
  const page = await context.newPage(); page.setDefaultTimeout(20000)
  const shot = async n => { const f = shots + n + '.png'; await page.screenshot({ path: f }).catch(() => {}); report.shots.push(n) }
  const step = async (name, fn) => {
    const t = Date.now()
    try { const v = await fn(); report.steps.push({ name, ok: true, ms: Date.now() - t }); console.log('OK', name, JSON.stringify(v === undefined ? '' : v).slice(0, 400)); return v }
    catch (e) { report.steps.push({ name, ok: false, ms: Date.now() - t, error: e.message }); console.log('FAIL', name, e.message.slice(0, 200)); await shot('f4-' + name); throw e }
  }
  const save = () => fs.writeFileSync(require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-33053/e2e/xcy-e2e4.result.json'), JSON.stringify(report, null, 2))
  try {
    await step('login', async () => {
      await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
      const i = page.locator('input'); await i.first().waitFor({ timeout: 120000 })
      await i.nth(0).fill(ACCOUNT); await i.nth(1).fill(PASSWORD); await i.nth(2).click(); await sleep(4000)
      await page.getByText('门诊医生站', { exact: false }).first().click(); await sleep(1000)
      await page.getByRole('button', { name: /登\s*录/ }).click(); await sleep(4000)
    })
    await step('dept', async () => {
      const pick = async () => { const d = page.getByText('皮肤科门诊', { exact: true }).first(); if (await d.isVisible().catch(() => false)) { await d.click(); await page.getByRole('button', { name: '确定' }).first().click().catch(() => {}); await sleep(6000); return true } return false }
      if (await pick()) return true
      const c = page.getByText('请选择', { exact: true }).first()
      if (await c.isVisible().catch(() => false)) { await c.click(); await sleep(2500); return pick() }
      return false
    })
    const pf = await step('patient-list', async () => frameWith(page, async f => (await f.locator('.dx-data-row').count()) > 0, 60000))
    const rows = await step('list-rows', async () => pf.evaluate(() => Array.from(document.querySelectorAll('.dx-data-row')).filter(r => r.offsetParent !== null && r.getBoundingClientRect().height > 0).map((r, i) => ({ i, text: (r.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 100) }))))
    const preferred = rows.find(r => /测试入院准/.test(r.text) && /保留中|检查中/.test(r.text))
      || rows.find(r => /保留中|检查中/.test(r.text))
      || rows[0]
    report.reads.chosenPatient = preferred
    await step('open-patient', async () => {
      const pt = await pf.evaluate(idx => {
        const rs = Array.from(document.querySelectorAll('.dx-data-row')).filter(r => r.offsetParent !== null && r.getBoundingClientRect().height > 0)
        const row = rs[idx]; row.scrollIntoView({ block: 'center' }); const r = row.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
      }, preferred.i)
      await page.mouse.dblclick(pt.x, pt.y); await sleep(13000); return preferred.text.slice(0, 40)
    })
    await step('preview-jiezhen', async () => {
      const preview = await pf.evaluate(() => (document.body.innerText || '').includes('预览模式')).catch(() => false)
      if (!preview) return 'no preview'
      await pf.getByText('接诊', { exact: true }).first().click({ timeout: 10000 }).catch(() => {}); await sleep(2500)
      const ok = pf.getByRole('button', { name: '确定' }).first()
      if (await ok.isVisible().catch(() => false)) await ok.click().catch(() => {})
      await sleep(6000); return 'jiezhen'
    })
    const wf = await step('xcy-grid', async () => frameWith(page, async fr => await fr.evaluate(`(${FIND_XCY.toString()})() !== null`), 60000))
    if (!wf) throw new Error('xcy grid not found')
    await step('scroll', async () => { await wf.evaluate(`(() => { (${FIND_XCY.toString()})().scrollIntoView({ block: 'center' }); return true })()`); await sleep(1200); await shot('v4-grid') })
    const vm0 = await step('vm-before', async () => { const v = await wf.evaluate(VM); report.reads.vmBefore = v; return { rows: v.rows, domRows: v.domRows } })
    // 确保存在可编辑空行：若所有行都已收费，点「新增」
    const needAdd = (vm0.rows || []).every(r => r.shouFeiBz === 1 || ['UnChange', 1, 3].includes(r.dtoState))
    if (needAdd) {
      await step('add-row', async () => {
        const r = await wf.evaluate(`(() => {
          const g = (${FIND_XCY.toString()})()
          const box = g.closest('.chu-fang-table') || g.closest('.prescription-container') || document.body
          const btn = Array.from(box.querySelectorAll('button, .df-button')).filter(b => b.offsetParent !== null).find(b => (b.innerText || '').trim() === '新增')
          if (!btn) return { clicked: false }
          btn.click(); return { clicked: true }
        })()`)
        await sleep(2500); const v = await wf.evaluate(VM); report.reads.afterAdd = v
        return { clicked: r.clicked, rows: v.rows, vc: v.virtualCellConfig }
      })
    }
    const vm1 = await wf.evaluate(VM); report.reads.vmReady = vm1
    // 目标行：最后一个非空数据行（新增行）
    const targetIdx = Math.max(0, (vm1.rows || []).length - 1)
    await step('click-dose-cell', async () => {
      const pt = await wf.evaluate(`(() => {
        const g = (${FIND_XCY.toString()})()
        const rs = Array.from(g.querySelectorAll('.dx-data-row')).filter(r => r.offsetParent !== null && r.getBoundingClientRect().height > 0)
        const row = rs[${targetIdx}]
        const td = row.querySelectorAll('td')[8]
        td.scrollIntoView({ block: 'center' })
        const r = td.getBoundingClientRect()
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, rowText: (row.innerText || '').replace(/\\s+/g, ' ').slice(0, 80), cellText: (td.innerText || '').slice(0, 20) }
      })()`)
      await page.mouse.click(pt.x, pt.y); await sleep(1500); return pt
    })
    const vc1 = await step('dose-editor', async () => { const v = await wf.evaluate(VM); report.reads.doseEditor = v; return { vcfg: v.virtualCellConfig, editingCellKey: v.editingCellKey, inVirtualCell: v.activeEl.inVirtualCell, ph: v.activeEl.placeholder } })
    await shot('v4-dose-editor')
    if (!vc1.inVirtualCell || !vc1.vcfg || vc1.vcfg.column !== 'daYinJl') throw new Error('dose virtual editor not open: ' + JSON.stringify(vc1.vcfg))
    await step('type-dose-enter', async () => {
      const el = (await wf.evaluateHandle(() => {
        const vc = Array.from(document.querySelectorAll('.virtual-cell')).find(v => v.offsetParent !== null && v.getBoundingClientRect().width > 0)
        return vc ? vc.querySelector('input, textarea') : null
      })).asElement()
      if (!el) throw new Error('no dose input')
      await el.click(); await sleep(300)
      await page.keyboard.press('Control+A'); await page.keyboard.type(String(DOSE), { delay: 60 }); await sleep(400)
      report.reads.beforeEnter = await wf.evaluate(VM)
      await page.keyboard.press('Enter'); await sleep(1500)
      return 'enter sent'
    })
    const after = await step('after-enter', async () => { const v = await wf.evaluate(VM); report.reads.afterEnter = v; return { vcfg: v.virtualCellConfig, editingCellKey: v.editingCellKey, active: v.activeEl } })
    await shot('v4-after-enter')
    // 目标列映射
    const ae = after.active || {}
    const cols = (report.reads.afterEnter && report.reads.afterEnter.visibleCols) || []
    const colOf = () => (ae.cellIndex !== null && ae.cellIndex !== undefined && cols[ae.cellIndex] ? cols[ae.cellIndex] : null)
    report.verdict = {
      enterTargetColumn: after.vcfg && after.vcfg.column,
      editingCellKey: after.editingCellKey,
      activeTag: ae.tag,
      activeInVirtualCell: ae.inVirtualCell,
      activeInGridCell: ae.inGridCell,
      activeCellIndex: ae.cellIndex,
      activeCellColumn: (() => { const c = colOf(); return c ? c.field : null })(),
      activePlaceholder: ae.placeholder,
      activeValue: ae.value,
      focusedRealInput: ae.tag === 'INPUT' && (ae.inVirtualCell || ae.inGridCell)
    }
    console.log('VERDICT:', JSON.stringify(report.verdict, null, 1))
    save()
  } catch (e) { console.error('E2E4 FAILED:', e.message); report.failed = e.message; await shot('v4-fail'); save(); process.exitCode = 1 } finally { await browser.close() }
}
main()
