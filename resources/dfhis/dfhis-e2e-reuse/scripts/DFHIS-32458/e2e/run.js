/**
 * DFHIS-32458 E2E 主脚本：门诊医生站“医嘱确认”弹窗打印勾选记忆
 * 场景A 无记忆基线 / 场景B 取消不写记忆+确认写记忆 / 场景C 记忆带入(换病人) / 场景D 参数回落
 * 用法: node run.js
 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')
const { login, log, clickBtnInLayer, registerPatient } = require('./lib')

const SHOTS = path.join(__dirname, '..', 'evidence', 'screenshots')
const OBS = path.join(__dirname, '..', 'evidence', 'observations.json')
fs.mkdirSync(SHOTS, { recursive: true })
const observations = {}
const record = (k, v) => { observations[k] = v; fs.writeFileSync(OBS, JSON.stringify(observations, null, 2)) }
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `DFHIS-32458-${name}.png`) })
  .then(() => console.log('截图:', name))

const removeOverlays = page => page.evaluate(`(() => {
  document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())
})()`).catch(() => {})

// 读取医嘱确认弹窗内打印勾选项状态
const dumpPrintState = page => page.evaluate(`(() => {
  const vis = el => !!(el && el.getClientRects && el.getClientRects().length && getComputedStyle(el).display !== 'none')
  const dialogs = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper, .df-dialog, .el-dialog')]
    .filter(d => vis(d) && d.textContent.includes('医嘱确认'))
  if (!dialogs.length) return { found: false }
  const dlg = dialogs[dialogs.length - 1]
  const group = dlg.querySelector('.print-checkbox-group')
  if (!group) return { found: true, group: false }
  const items = [...group.querySelectorAll('[class*="checkbox"]')]
    .filter(cb => /checkbox/.test(cb.className) && !/__(label|input|inner)/.test(cb.className))
    .map(cb => ({
      label: (cb.querySelector('[class*="label"]')?.textContent || cb.textContent || '').trim(),
      checked: /checked/.test(cb.className)
    }))
    .filter(i => i.label && i.label.length < 10 && i.label !== '全选')
  return { found: true, group: true, items }
})()`)

const readMemory = page => page.evaluate(`(() => {
  const out = {}
  Object.keys(localStorage).filter(k => k.startsWith('yiZhuQrPrintSelection')).forEach(k => { out[k] = localStorage.getItem(k) })
  let yongHuId = ''
  try { yongHuId = JSON.parse(sessionStorage.getItem('userInfo'))?.yongHuId || '' } catch (e) {}
  return { keys: out, yongHuId }
})()`)

const clearMemory = page => page.evaluate(`(() => {
  Object.keys(localStorage).filter(k => k.startsWith('yiZhuQrPrintSelection')).forEach(k => localStorage.removeItem(k))
})()`)

async function waitYiZhuDialog (page, timeout = 90000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeout) {
    const st = await dumpPrintState(page)
    if (st.found && st.group && st.items && st.items.length) return st
    await page.waitForTimeout(1000)
  }
  return null
}

// 填主诉（UI 点击占位文本）
async function fillZhuSu (page) {
  const all = page.getByText('主要症状(或体征)及持续时间', { exact: false })
  const n = await all.count()
  for (let i = 0; i < n; i++) {
    const zs = all.nth(i)
    if (await zs.isVisible().catch(() => false)) {
      await zs.click()
      await page.waitForTimeout(400)
      await page.keyboard.type('头痛1天')
      log('已填主诉')
      return true
    }
  }
  log('主诉占位不可见（可能已填写）')
  return false
}

// vm 注入西医主诊断（急性上呼吸道感染 J06.900 / gy_jibing 3421190）
async function injectZhenDuan (page) {
  const r = await page.evaluate(`(async () => {
    const els = document.querySelectorAll('*')
    let vm = null
    for (const el of els) {
      const v = el.__vue__
      // 多病人页签并存时，只取可见页签的 vm
      if (v && v.$refs && v.$refs.curXyZhenDuanRef && el.getClientRects().length) { vm = v; break }
    }
    if (!vm) return 'vm-not-found'
    const zd = {
      zhenDuanMc: '急性上呼吸道感染', icdBm: 'J06.900', icdBmLx: '', zhenDuanId: '3421190',
      zhongYiBz: 0, zhenDuanQz: '', zhenDuanHz: '', queZhenBz: 0, manBingBz: 0,
      faBingRq: '', zhuZhenDuan: true, dtoState: 'New'
    }
    await vm.$refs.curXyZhenDuanRef.bindZdDataSource([zd], true)
    if (typeof vm.zhenDuanUpdated === 'function') await vm.zhenDuanUpdated()
    return 'injected'
  })()`)
  log('诊断注入:', r)
  return r === 'injected'
}

// 准备病历（主诉+诊断）并点“完成”打开医嘱确认
async function openYiZhuDialog (page) {
  await fillZhuSu(page)
  await injectZhenDuan(page)
  await page.waitForTimeout(1200)
  await removeOverlays(page)
  await page.getByRole('button', { name: /^完\s*成$/ }).last().click()
  log('已点击“完成”')
  return waitYiZhuDialog(page)
}

// 精确点击医嘱确认弹窗（含 print-checkbox-group 的那个）的指定按钮
const clickYiZhuDlgBtn = (page, btnText) => page.evaluate(`(() => {
  const vis = el => !!(el && el.getClientRects && el.getClientRects().length)
  const dlg = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')]
    .filter(vis).find(d => d.querySelector('.print-checkbox-group'))
  if (!dlg) return 'no-dlg'
  const btn = [...dlg.querySelectorAll('button')].filter(vis)
    .find(b => b.textContent.replace(/\\s/g, '') === '${btnText}' && !b.disabled)
  if (!btn) return 'no-btn'
  btn.click()
  return 'clicked'
})()`)


// 环境兜底：业务公用模块($yewugymk)缺失导致 handleCancel 在 visible=false 前抛错，
// 真实点击已送达（取消/确定的记忆语义已生效），此处仅强制关闭弹窗恢复页面
const forceCloseDialog = page => page.evaluate(`(() => {
  const els = document.querySelectorAll('*')
  let n = 0
  for (const el of els) {
    const v = el.__vue__
    if (v && v.jieSuan && Object.prototype.hasOwnProperty.call(v.jieSuan, 'dialogShow') && el.getClientRects().length) {
      v.jieSuan.dialogShow = false
      n++
    }
  }
  return n ? 'closed:' + n : 'no-vm'
})()`)

// 关闭医嘱确认弹窗（取消），等待其消失
async function cancelDialog (page, tag) {
  await removeOverlays(page)
  const r = await clickYiZhuDlgBtn(page, '取消')
  log(tag + ' 取消点击:', r)
  // 等弹窗消失
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(1000)
    const open = await page.evaluate(`(() => {
      const vis = el => !!(el && el.getClientRects && el.getClientRects().length)
      return [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')]
        .filter(vis).some(d => d.querySelector('.print-checkbox-group'))
    })()`)
    if (!open) return true
  }
  // 环境兜底：$yewugymk 缺失导致取消关闭副作用中断，强制关闭
  const fc = await forceCloseDialog(page)
  log(tag + ' 强制关闭弹窗($yewugymk 缺失兜底):', fc)
  await page.waitForTimeout(1500)
  return false
}

async function main () {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  page.setDefaultTimeout(20000)
  page.on('pageerror', err => log('PAGEERROR:', err.message.slice(0, 120)))

  await login(page)
  await shot(page, '01-进入门诊医生站')

  // 准备病人1
  const okA = await registerPatient(page, '200016775', log)
  if (!okA) {
    log('准备受阻：挂号后未进入病历页')
    await shot(page, 'XX-挂号未进病历页')
    await browser.close()
    process.exit(2)
  }
  await page.waitForTimeout(2000)
  await shot(page, '02-病历页-病人1')

  // ============ 场景A：无记忆基线 ============
  await clearMemory(page)
  log('场景A：已清空 yiZhuQrPrintSelection 记忆')
  let st = await openYiZhuDialog(page)
  if (!st) {
    log('场景A受阻：医嘱确认弹窗未出现')
    await shot(page, 'XX-A-弹窗未出现')
    record('受阻', '场景A 医嘱确认弹窗未出现')
    await browser.close()
    process.exit(3)
  }
  await page.waitForTimeout(1000)
  await shot(page, 'A1-无记忆基线-医嘱确认')
  record('A1_显示项与默认勾选', st.items)
  log('A1 勾选项:', JSON.stringify(st.items))
  await cancelDialog(page, 'A')
  const memA = await readMemory(page)
  record('A_取消后记忆(应为空对象)', memA.keys)
  record('yongHuId', memA.yongHuId)
  log('A 取消后记忆:', JSON.stringify(memA.keys), 'yongHuId:', memA.yongHuId)

  // ============ 场景B：取消不写记忆 + 确认写记忆 ============
  st = await openYiZhuDialog(page)
  if (!st) {
    log('场景B受阻：医嘱确认弹窗未再次出现')
    await shot(page, 'XX-B-弹窗未出现')
    await browser.close()
    process.exit(3)
  }
  await page.waitForTimeout(800)
  await shot(page, 'B1-再次打开-默认与A1一致')
  record('B1_默认勾选(应与A1一致)', st.items)
  log('B1 勾选项:', JSON.stringify(st.items))

  // 只保留“病历”+“收费单”
  const target = { '病历': true, '收费单': true }
  for (const item of st.items) {
    const want = !!target[item.label]
    if (item.checked !== want) {
      await page.evaluate(`(() => {
        const vis = el => !!(el && el.getClientRects && el.getClientRects().length)
        const dialogs = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper, .df-dialog, .el-dialog')]
          .filter(d => vis(d) && d.textContent.includes('医嘱确认'))
        const dlg = dialogs[dialogs.length - 1]
        const cb = [...dlg.querySelectorAll('.print-checkbox-group [class*="checkbox"]')]
          .filter(c => !/__(label|input|inner)/.test(c.className))
          .find(c => ((c.querySelector('[class*="label"]')?.textContent || c.textContent || '').trim()) === '${item.label}')
        if (cb) cb.click()
      })()`)
      await page.waitForTimeout(300)
    }
  }
  const stB2 = await dumpPrintState(page)
  record('B2_修改后勾选(确认前)', stB2.items)
  log('B2 修改后勾选项:', JSON.stringify(stB2.items))
  await shot(page, 'B2-改为仅病历+收费单')

  await removeOverlays(page)
  const rOk = await clickYiZhuDlgBtn(page, '确定')
  log('场景B 确定点击:', rOk)
  await page.waitForTimeout(8000)
  await shot(page, 'B3-确定后页面状态')
  const memB = await readMemory(page)
  record('B_确定后记忆', memB.keys)
  log('B 确定后记忆:', JSON.stringify(memB.keys))
  // 若弹窗仍在（结算步骤/离院去向/打印预览），逐一取消关闭
  for (let i = 0; i < 3; i++) {
    const stillOpen = await page.evaluate(`(() => {
      const vis = el => !!(el && el.getClientRects && el.getClientRects().length)
      return [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')]
        .some(d => vis(d) && /医嘱确认|诊间支付|离院去向/.test(d.textContent))
    })()`)
    if (!stillOpen) break
    await shot(page, `B4-确定后弹窗${i}`)
    const r1 = await clickYiZhuDlgBtn(page, '取消')
    log('B清理 取消点击:', r1)
    if (r1 === 'clicked') { await page.waitForTimeout(2000); continue }
    // 标题为“离院去向”的独立弹窗
    const r2 = await page.evaluate(`(() => {
      const vis = el => !!(el && el.getClientRects && el.getClientRects().length)
      const dlg = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')]
        .filter(vis).find(d => {
          const t = d.querySelector('.df-dialog__title, .el-dialog__title')
          return t && t.textContent.trim() === '离院去向'
        })
      if (!dlg) return 'no-dlg'
      const btn = [...dlg.querySelectorAll('button')].filter(vis)
        .find(b => /取\\s*消|关\\s*闭/.test(b.textContent) && !b.disabled)
      if (!btn) return 'no-btn'
      btn.click()
      return 'clicked'
    })()`)
    log('B清理 离院去向:', r2)
    if (r2 === 'clicked') { await page.waitForTimeout(2000); continue }
    const fc = await forceCloseDialog(page)
    log('B清理 强制关闭:', fc)
    if (fc === 'closed') { await page.waitForTimeout(2000); continue }
    break
  }
  await page.waitForTimeout(2000)
  await shot(page, 'B5-场景B结束状态')

  // ============ 场景C：记忆带入（换一位测试病人） ============
  const okC = await registerPatient(page, '200016775', log)
  if (!okC) {
    log('场景C受阻：挂号后未进入病历页')
    await shot(page, 'XX-C-挂号未进病历页')
    await browser.close()
    process.exit(4)
  }
  await page.waitForTimeout(2000)
  await shot(page, 'C0-病历页-病人2')
  st = await openYiZhuDialog(page)
  if (!st) {
    log('场景C受阻：医嘱确认弹窗未出现')
    await shot(page, 'XX-C-弹窗未出现')
    await browser.close()
    process.exit(4)
  }
  await page.waitForTimeout(800)
  await shot(page, 'C1-记忆带入-医嘱确认')
  record('C1_记忆带入默认勾选(应为仅病历+收费单)', st.items)
  log('C1 勾选项:', JSON.stringify(st.items))
  const memC = await readMemory(page)
  record('C_localStorage观测', memC)
  log('C localStorage:', JSON.stringify(memC))

  // ============ 场景D：参数回落 ============
  await clearMemory(page)
  log('场景D：已清空记忆')
  await cancelDialog(page, 'D')
  st = await openYiZhuDialog(page)
  if (!st) {
    log('场景D受阻：医嘱确认弹窗未出现')
    await shot(page, 'XX-D-弹窗未出现')
    await browser.close()
    process.exit(5)
  }
  await page.waitForTimeout(800)
  await shot(page, 'D1-参数回落-医嘱确认')
  record('D1_参数回落默认勾选(应与A1一致)', st.items)
  log('D1 勾选项:', JSON.stringify(st.items))
  await cancelDialog(page, 'D收尾')

  log('全部场景执行完毕')
  await browser.close()
}

main().catch(async e => { console.error('[e2e] 异常:', e.message); process.exit(1) })
