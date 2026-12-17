// DFHIS-32860 干净复现：界面先处于"未提交"(tjBz=0) 真实渲染态，
// 再调用真实刷新 getListByBingRenZyId() 拉回服务端 tjBz=1，观察界面是否跟随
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

const domWei = f => f.evaluate(`(() => {
  const rows = [...document.querySelectorAll('.dx-data-row')]
  let w = 0
  rows.forEach(r => { if ((r.innerText || '').includes('未提交')) w++ })
  return w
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
  p.on('response', async res => {
    if (res.url().includes('getListAndFyByBingRenZyId')) {
      try {
        const j = await res.json(); const rows = j && j.returnData; const m = {}
        if (Array.isArray(rows)) rows.forEach(r => { m[r.yiZhuTjBz] = (m[r.yiZhuTjBz] || 0) + 1 })
        console.log('[net] LIST yiZhuTjBz=' + JSON.stringify(m))
      } catch (e) {}
    }
  })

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

  const f = p.frames()[2]
  await h(5000)

  // 注入修复补丁（等价于 formatTableData 内 $nextTick -> repaint）
  const PATCH = process.env.PATCH || 'none'
  if (PATCH !== 'none') {
    const r = await f.evaluate(`(() => {
      const PATCH = ${JSON.stringify(PATCH)}
      let vm = null
      for (const el of document.querySelectorAll('*')) { let v = el.__vue__; let d = 0; while (v && d < 15) { if (Array.isArray(v.yiZhuList) && Array.isArray(v.filteredTableData) && v.yiZhuList.length) { vm = v; break } v = v.$parent; d++ } if (vm) break }
      if (!vm) return 'no vm'
      const orig = vm.formatTableData
      vm.formatTableData = function (...args) {
        const res = orig.apply(this, args)
        const doRepaint = () => { if (this.gridComponent && this.gridComponent.repaint) this.gridComponent.repaint() }
        if (PATCH === 'nextTick') this.$nextTick(doRepaint)
        else if (PATCH === 'timeout50') setTimeout(doRepaint, 50)
        else if (PATCH === 'nextTickTimeout0') this.$nextTick(() => setTimeout(doRepaint, 0))
        else if (PATCH === 'nextTickTimeout50') this.$nextTick(() => setTimeout(doRepaint, 50))
        else if (PATCH === 'optionDs') this.$nextTick(() => { if (this.gridComponent && this.gridComponent.option) this.gridComponent.option('dataSource', this.filteredTableData) })
        else if (PATCH === 'optionDsRepaint') this.$nextTick(() => { const g = this.gridComponent; if (g && g.option) { g.option('dataSource', this.filteredTableData); if (g.repaint) g.repaint() } })
        else if (PATCH === 'raf3') { let n = 0; const t = () => { doRepaint(); if (++n < 3) requestAnimationFrame(t) }; requestAnimationFrame(t) }
        else if (PATCH === 'pollUntil') {
          let tries = 0
          const ids = new Set(this.filteredTableData.map(r => r.yiZhuId + ':' + r.yiZhuTjBz))
          const check = () => {
            tries++
            doRepaint()
            let matched = false
            try {
              const ctrl = this.gridComponent && this.gridComponent.getController && this.gridComponent.getController('data')
              const rows = (ctrl && ctrl.getVisibleRows && ctrl.getVisibleRows()) || []
              const visIds = rows.map(r => (r.data && (r.data.yiZhuId + ':' + r.data.yiZhuTjBz)) || '').filter(Boolean)
              matched = visIds.length > 0 && visIds.every(k => ids.has(k))
            } catch (e) {}
            if (!matched && tries < 30) setTimeout(check, 16)
          }
          setTimeout(check, 0)
        }
        return res
      }
      return 'patched:' + PATCH
    })()`)
    console.log('[patch]', r)
  }

  // 1) 建立"未提交"前态：把 3 行置 0 并重建，再等 50ms repaint 确保真正渲染出来
  const setup = await f.evaluate(`(() => {
    let vm = null
    for (const el of document.querySelectorAll('*')) { let v = el.__vue__; let d = 0; while (v && d < 15) { if (Array.isArray(v.yiZhuList) && Array.isArray(v.filteredTableData) && v.yiZhuList.length) { vm = v; break } v = v.$parent; d++ } if (vm) break }
    if (!vm) return 'no vm'
    window.__YLV = vm
    const visIds = vm.filteredTableData.slice(0, 3).map(r => r.yiZhuId)
    window.__PROBE_IDS = visIds
    vm.yiZhuList.forEach(r => { if (visIds.includes(r.yiZhuId)) r.yiZhuTjBz = 0 })
    vm.formatTableData(null, null, true)
    return { marked: visIds.length }
  })()`)
  console.log('[setup]', JSON.stringify(setup))
  await h(1200)
  // 50ms 后重绘，确保"未提交"真的渲染出来
  await f.evaluate(`(() => { const vm = window.__YLV; setTimeout(() => { if (vm.gridComponent && vm.gridComponent.repaint) vm.gridComponent.repaint() }, 50) })()`)
  await h(2500)
  const before = await domWei(f)
  console.log('[ui] 前态 未提交行数 =', before, before > 0 ? '(OK 已进入未提交态)' : '(未能建立前态)')
  await shot(p, '98-before-refresh')

  if (before === 0) { console.log('[abort] 未能建立前态'); await b.close(); return }

  // 2) 真实刷新：服务端返回 tjBz=1
  await f.evaluate(`(() => { window.__YLV.getListByBingRenZyId() })()`)
  await h(6000)
  const after = await domWei(f)
  const mem = await f.evaluate(`(() => {
    const vm = window.__YLV
    const ids = window.__PROBE_IDS || []
    const rows = vm.filteredTableData.filter(r => ids.includes(r.yiZhuId))
    return { probed: rows.map(r => ({ id: r.yiZhuId, tjBz: r.yiZhuTjBz })) }
  })()`)
  console.log('[mem] 刷新后探针行数据:', JSON.stringify(mem))
  console.log('[ui] 刷新后 未提交行数 =', after)
  console.log(after === 0 ? '[RESULT] PASS 界面跟随数据' : '[RESULT] FAIL 界面滞后（复现客户问题）')
  await shot(p, '99-after-refresh')

  await b.close()
})().catch(e => { console.error('FATAL', e.message || e); process.exit(1) })
