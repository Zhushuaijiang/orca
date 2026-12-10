// DFHIS-32860 修复效果验证：在已部署页面注入等价补丁（全量重建后 repaint），
// 复用制造错位的手法，确认补丁后界面不再滞后
const fs = require('fs')
const path = require('path')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32769/e2e/node_modules/playwright-core')

const PORTAL = 'http://192.168.1.151:8015'
const SHOT_DIR = path.resolve(__dirname, 'shots')
const cred = {}
fs.readFileSync(process.env.HOME + '/.dfhis-e2e-env', 'utf8').split('\n').forEach(l => { const m = l.match(/^([A-Z_]+)=(.*)$/); if (m) cred[m[1]] = m[2] })
const cleanMask = `document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())`
const h = ms => new Promise(r => setTimeout(r, ms))
const shot = async (p, n) => { await p.screenshot({ path: path.join(SHOT_DIR, n + '.png') }); console.log('[shot]', n) }

async function bizFrame (page, timeout = 25000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    for (const f of page.frames()) {
      try {
        const n = await f.evaluate(`[...document.querySelectorAll('button,.df-button,[class*="button"]')].filter(e=>e.offsetParent && (e.innerText||'').replace(/\\s+/g,'').includes('提交医嘱')).length`)
        if (!n) continue
        const el = await f.frameElement().catch(() => null)
        if (el) {
          const box = await el.boundingBox().catch(() => null)
          const cs = await el.evaluate(e => { const c = getComputedStyle(e); return { d: c.display, v: c.visibility } }).catch(() => null)
          if (!box || box.width < 100 || box.height < 100 || !cs || cs.d === 'none' || cs.v === 'hidden') continue
        }
        return f
      } catch (e) {}
    }
    await h(800)
  }
  return null
}

const domWei = f => f.evaluate(`(() => {
  const rows = [...document.querySelectorAll('.dx-data-row')]
  let w = 0
  rows.forEach(r => { if ((r.innerText || '').includes('未提交')) w++ })
  return { rows: rows.length, weiTiJiao: w }
})()`)

;(async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true })
  const c = await b.newContext({ viewport: { width: 1680, height: 950 } })
  const p = await c.newPage()
  await p.addInitScript(() => {
    if (!window.chrome) window.chrome = {}
    if (window.chrome.isDfHisLauncherStart === undefined) window.chrome.isDfHisLauncherStart = false
    if (!window.chrome.webview) window.chrome.webview = { hostObjects: {} }
  })
  await c.route(/sockjs|dingtalk|report-sdk/, r => r.abort())

  await p.goto(PORTAL + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 }); await h(3500)
  await p.fill('input[placeholder="请输入账户/账号"]', cred.DFHIS_USERNAME)
  await p.press('input[placeholder="请输入账户/账号"]', 'Tab'); await h(2600)
  await p.click('input[type="password"]'); await h(1200)
  await p.click('input[placeholder="请选择系统"]'); await h(2200)
  await p.evaluate(`(()=>{const li=[...document.querySelectorAll('.applicationPop ul li.app-item')].find(li=>li.innerText.includes('病区医生站')); if(li) li.click()})()`)
  await h(1500); await p.fill('input[type="password"]', cred.DFHIS_PASSWORD); await h(400)
  await p.evaluate(cleanMask); await p.click('button:has-text("登")'); await h(10000)
  for (let i = 0; i < 6; i++) {
    await p.evaluate(`(()=>{ const d=[...document.querySelectorAll('.el-dialog,.df-dialog,[class*="dialog"]')].find(d=>d.offsetParent&&d.innerText&&d.innerText.includes('选择科室')); if(!d) return; const row=[...d.querySelectorAll('*')].find(e=>e.offsetParent&&e.children.length===0&&e.innerText&&e.innerText.trim()==='测试住院科室'); if(row) row.click() })()`)
    await h(700)
    await p.evaluate(`(()=>{ const d=[...document.querySelectorAll('.el-dialog,.df-dialog,[class*="dialog"]')].find(d=>d.offsetParent&&d.innerText&&d.innerText.includes('选择科室')); if(!d) return; const btn=[...d.querySelectorAll('button')].find(b=>b.offsetParent&&b.innerText.trim()==='确定'); if(btn) btn.click() })()`)
    await h(4000); await p.evaluate(cleanMask)
    if (await p.evaluate(`document.querySelectorAll('.is-card').length`)) break
  }
  const bb = await p.locator('.is-card').filter({ hasText: '周泽鸽' }).first().boundingBox()
  await p.mouse.dblclick(bb.x + 40, bb.y + 45)
  await h(12000); await p.evaluate(cleanMask)

  const f = await bizFrame(p)
  if (!f) throw new Error('no biz frame')
  await h(6000)
  console.log('[dom] baseline:', JSON.stringify(await domWei(f)))

  // 注入等价补丁：全量重建后 $nextTick -> gridComponent.repaint()
  const patch = await f.evaluate(`(() => {
    let vm = null
    for (const el of document.querySelectorAll('*')) { let v = el.__vue__; let d = 0; while (v && d < 15) { if (Array.isArray(v.yiZhuList) && Array.isArray(v.filteredTableData) && v.yiZhuList.length) { vm = v; break } v = v.$parent; d++ } if (vm) break }
    if (!vm) return 'no vm'
    window.__YLV = vm
    const orig = vm.formatTableData
    vm.formatTableData = function (...args) {
      const r = orig.apply(this, args)
      this.$nextTick(() => { if (this.gridComponent && typeof this.gridComponent.repaint === 'function') this.gridComponent.repaint() })
      return r
    }
    return 'patched'
  })()`)
  console.log('[patch]', patch)

  // 同样的错位制造手法：0 -> 重建 -> 1 -> 重建
  await f.evaluate(`(() => {
    const vm = window.__YLV
    const visIds = vm.filteredTableData.slice(0, 3).map(r => r.yiZhuId)
    const src = vm.yiZhuList.find(r => visIds.includes(r.yiZhuId))
    window.__PROBE_YZ = src.yiZhuId
    src.yiZhuTjBz = 0
    vm.formatTableData(null, null, true)
  })()`)
  await h(2000)
  console.log('[dom] after set0 (期望 tjbz=0 应显示未提交):', JSON.stringify(await domWei(f)))

  await f.evaluate(`(() => { const vm = window.__YLV; const src = vm.yiZhuList.find(r => r.yiZhuId === window.__PROBE_YZ); src.yiZhuTjBz = 1; vm.formatTableData(null, null, true) })()`)
  await h(2000)
  const after = await domWei(f)
  console.log('[dom] after set1 (期望恢复 0 行未提交):', JSON.stringify(after))
  console.log(after.weiTiJiao === 0 ? '[RESULT] PASS 修复后不再滞后' : '[RESULT] FAIL 仍滞后')
  await shot(p, '95-patched-verify')

  await b.close()
})().catch(e => { console.error('FATAL', e.message || e); process.exit(1) })
