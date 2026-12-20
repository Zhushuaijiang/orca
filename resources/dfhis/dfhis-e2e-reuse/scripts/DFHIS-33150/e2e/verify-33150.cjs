// DFHIS-33150 运行时验证：住院医生站 复制/未落库医嘱 编辑勾选自费 → 列表标识刷新
// 场景 A（真实链路）：新增未落库药品医嘱 → 右键编辑（费用行按 New 重建）→ 勾自费 → 真实费用控制 → 列表行出现"自费"徽标
// 场景 B（受控拦截）：勾选态编辑 + 加急 → 费用控制接口拦截返回空数组（岳西疑似静默中断路径）
//   → 修复后必须显式提示"费用控制返回结果为空"（修复前为无提示静默中断, 列表不动）
// 场景 C/D：恢复真实响应后重试同一复制行，再取消自费与加急，核对正反向列表标识。
// 子应用经 devDebug 挂载本地 8028 修复版；壳、后端和登录默认使用 152 测试环境。
// 仅执行未提交复制行的面板确认，不执行页面整体保存或提交医嘱。
const fs = require('fs')
const path = require('path')
const { chromium } = (process.env.PLAYWRIGHT_MODULE ? require(process.env.PLAYWRIGHT_MODULE) : require('../../_portable_e2e_env.cjs').loadPlaywright())

const PORTAL = process.env.DFHIS_BASE_URL || 'http://192.168.1.152:8015' // 151 lc-bingliku 停服, 验证走 152 同构环境
const WARDS = (process.env.E2E_WARDS || '呼吸与危重症医学科一病区,呼吸与危重症医学科二病区,测试住院科室').split(',')
const OUT = path.resolve(process.env.E2E_OUT || path.join(__dirname, 'shots-final'))
fs.mkdirSync(OUT, { recursive: true })
const cred = {}
fs.readFileSync(process.env.HOME + '/.dfhis-e2e-env', 'utf8').split('\n').forEach(l => { const m = l.match(/^([A-Z_]+)=(.*)$/); if (m) cred[m[1]] = m[2] })
const h = ms => new Promise(r => setTimeout(r, ms))
const shot = async (p, n) => { await p.screenshot({ path: path.join(OUT, n + '.png') }); console.log('[shot]', n) }
const cleanMask = `document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())`

// 在 frame 内向上找 vm
const FIND_LIST_VM = `(() => {
  for (const el of document.querySelectorAll('*')) { let v = el.__vue__, d = 0
    while (v && d < 15) { if (Array.isArray(v.yiZhuList) && Array.isArray(v.filteredTableData)) return 'ok'
      v = v.$parent; d++ }
  }
  return 'no'
})()`
const walkListVm = `(() => {
  for (const el of document.querySelectorAll('*')) { let v = el.__vue__, d = 0
    while (v && d < 15) { if (Array.isArray(v.yiZhuList) && Array.isArray(v.filteredTableData)) { window.__LV = v; return 'ok' }
      v = v.$parent; d++ }
  }
  return 'no'
})()`
const walkKaiZhuVm = `(() => {
  for (const el of document.querySelectorAll('*')) { let v = el.__vue__, d = 0
    while (v && d < 15) { if (v.formData && Array.isArray(v.formData.checkList) && typeof v.submit_yaoPin === 'function') { window.__KV = v; return 'ok' }
      v = v.$parent; d++ }
  }
  return 'no'
})()`

async function tickCheckbox (wf, name, checked = true) {
  // 真实点击开嘱面板内的 df-checkbox(排除列表行里的同名徽标), 然后用 KaiZhu vm 校验勾选态
  const current = await wf.evaluate(label => window.__KV.formData.checkList.includes(label), name)
  if (current === checked) return true
  for (let i = 0; i < 5; i++) {
    const marked = await wf.evaluate(name2 => {
      const leaves = [...document.querySelectorAll('*')].filter(e => e.offsetParent && e.children.length === 0 && (e.textContent || '').trim() === name2 && !e.closest('.dx-data-row'))
      const inBox = leaves.filter(e => e.closest('.df-checkbox,label,[class*="checkbox"]'))
      const cand = inBox[0] || leaves[0]
      if (!cand) return false
      document.querySelectorAll('[data-e2e-tick]').forEach(e => e.removeAttribute('data-e2e-tick'))
      cand.setAttribute('data-e2e-tick', '1')
      return true
    }, name)
    if (marked) {
      const loc = wf.locator('[data-e2e-tick="1"]').first()
      try { await loc.click({ timeout: 4000 }) } catch (e) { try { await loc.click({ timeout: 4000, force: true }) } catch (e2) {} }
      await h(900)
      const ok = await wf.evaluate(name2 => {
        const kv = window.__KV
        return !!(kv && kv.formData && kv.formData.checkList.includes(name2))
      }, name)
      if (ok === checked) { await wf.evaluate(() => document.querySelectorAll('[data-e2e-tick]').forEach(e => e.removeAttribute('data-e2e-tick'))); return true }
      // 兜底: 直接点 df-checkbox 内的 input
      await wf.evaluate(name2 => {
        const boxes = [...document.querySelectorAll('.df-checkbox,label')].filter(b => (b.innerText || '').trim() === name2 && !b.closest('.dx-data-row'))
        const box = boxes[0]
        if (!box) return
        const input = box.querySelector('input[type=checkbox]')
        if (input) input.click(); else box.click()
      }, name)
      await h(900)
      const ok2 = await wf.evaluate(name2 => {
        const kv = window.__KV
        return !!(kv && kv.formData && kv.formData.checkList.includes(name2))
      }, name)
      if (ok2 === checked) return true
      await wf.evaluate(() => document.querySelectorAll('[data-e2e-tick]').forEach(e => e.removeAttribute('data-e2e-tick')))
    }
  }
  return false
}

async function confirmPanel (wf, p, tag) {
  const btn = await wf.evaluate(() => {
    const inp = document.querySelector('input#kai-yi-zhu')
    let root = inp
    for (let i = 0; i < 12 && root && root.parentElement; i++) { root = root.parentElement; if (/dialog|kai-zhu|kaiZhu/i.test(root.className || '')) break }
    let b = root ? [...root.querySelectorAll('button')].find(x => x.offsetParent && /确\s*认/.test((x.textContent || '').trim()) && !x.closest('.df-message-box')) : null
    if (!b) b = [...document.querySelectorAll('button')].find(x => x.offsetParent && /确\s*认|确\s*定/.test((x.textContent || '').trim()) && !x.closest('.df-message-box') && !x.disabled)
    if (!b) return 'no-btn'
    b.click()
    return 'clicked:' + (b.textContent || '').trim()
  })
  console.log(`[${tag}] 确认按钮:`, btn)
  return String(btn).startsWith('clicked')
}

// 开病人/开嘱链路上的拦截弹窗: 是否入径临床路径(取消) / 抗菌药物(非手术+继续) / 选择开单科室(选行+确定)
async function dismissInterceptors (wf, tag) {
  const acts = []
  for (let i = 0; i < 10; i++) {
    const acted = await wf.evaluate(() => {
      const mb = [...document.querySelectorAll('.df-message-box')].find(d => d.offsetParent && (d.innerText || '').includes('是否入径'))
      if (mb) {
        const btn = [...mb.querySelectorAll('button')].find(b => (b.innerText || '').trim() === '取消')
        if (btn) { btn.click(); return 'pathway-cancel' }
      }
      const anti = [...document.querySelectorAll('[class*="dialog"],.df-dialog')].find(x => x.offsetParent && (x.innerText || '').includes('抗菌药物') && x.getBoundingClientRect().width > 300)
      if (anti) {
        const leaf = [...anti.querySelectorAll('*')].find(e => e.offsetParent && e.children.length === 0 && (e.textContent || '').trim() === '非手术')
        if (leaf) leaf.click()
        const go = [...anti.querySelectorAll('button')].find(b => b.offsetParent && (b.innerText || '').trim() === '继续')
        if (go) { go.click(); return 'anti-continue' }
        return 'anti-type'
      }
      const kz = [...document.querySelectorAll('[class*="dialog"],.df-dialog')].find(x => x.offsetParent && (x.innerText || '').includes('费用控制') && x.getBoundingClientRect().width > 300)
      if (kz) {
        const ok = [...kz.querySelectorAll('button')].find(b => b.offsetParent && /确\s*定|确\s*认/.test((b.innerText || '').trim()))
        if (ok) { ok.click(); return 'kz-confirm' }
      }
      const dd = [...document.querySelectorAll('[class*="dialog"]')].find(d => d.offsetParent && (d.innerText || '').includes('选择开单科室'))
      if (dd) {
        const row = dd.querySelector('.dx-data-row')
        if (row) { row.click(); return 'dept-row' }
        const ok = [...dd.querySelectorAll('button')].find(b => b.offsetParent && (b.innerText || '').trim() === '确定')
        if (ok) { ok.click(); return 'dept-confirm' }
      }
      return null
    }).catch(() => null)
    if (!acted) break
    acts.push(acted)
    await h(2500)
  }
  if (acts.length) console.log(`[${tag}] 拦截弹窗处理:`, acts.join(','))
  return acts
}

// 右键菜单点击: 排除表格单元格内的同名链接(如"编辑"列), 只点菜单项
async function contextMenuClick (wf, p, rowText, label) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = wf.locator('.dx-data-row', { hasText: rowText }).last()
    await row.scrollIntoViewIfNeeded().catch(() => {})
    await h(800)
    await row.click({ button: 'right' })
    await h(2000)
    const marked = await wf.evaluate(lbl => {
      const leaves = [...document.querySelectorAll('*')].filter(e => e.offsetParent && e.children.length === 0 && (e.textContent || '').trim() === lbl)
      const popAnc = e => { let n = e.parentElement; for (let i = 0; i < 8 && n; i++, n = n.parentElement) { const cs = getComputedStyle(n); if (cs.position === 'absolute' || cs.position === 'fixed') return true } return false }
      const info = leaves.map(e => ({ cls: (e.className || '').toString().slice(0, 30), menu: !!e.closest('[class*="menu"],[class*="dropdown"],[class*="popover"]'), row: !!e.closest('.dx-data-row'), pop: popAnc(e) }))
      const inMenu = leaves.filter(e => e.closest('[class*="menu"],[class*="dropdown"],[class*="popover"]') && !e.closest('.dx-data-row'))
      const inPop = leaves.filter(e => !e.closest('.dx-data-row') && popAnc(e))
      const cand = inMenu[0] || inPop[0]
      if (!cand) return { ok: false, info }
      document.querySelectorAll('[data-e2e-ctx]').forEach(e => e.removeAttribute('data-e2e-ctx'))
      cand.setAttribute('data-e2e-ctx', '1')
      return { ok: true, info }
    }, label)
    if (marked.ok) {
      const item = wf.locator('[data-e2e-ctx="1"]').first()
      let clicked = false
      try { await item.click({ timeout: 5000 }); clicked = true } catch (e) { clicked = false }
      if (!clicked) { try { await item.click({ timeout: 5000, force: true }); clicked = true } catch (e) { clicked = false } }
      await wf.evaluate(() => document.querySelectorAll('[data-e2e-ctx]').forEach(e => e.removeAttribute('data-e2e-ctx'))).catch(() => {})
      if (clicked) { await h(3500); return true }
      console.log('[ctx] 菜单项', label, '真实点击未生效, 重试', attempt + 1)
    } else {
      console.log('[ctx] 菜单项', label, '未定位, 候选=', JSON.stringify(marked.info))
    }
  }
  return false
}

;(async () => {
  const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--disable-site-isolation-trials'] })
  const c = await b.newContext({ viewport: { width: 1680, height: 950 } })
  await c.addInitScript(() => {
    if (!window.chrome) window.chrome = {}
    if (window.chrome.isDfHisLauncherStart === undefined) window.chrome.isDfHisLauncherStart = false
    if (!window.chrome.webview) window.chrome.webview = { hostObjects: {} }
    try {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-zhuyuanysz', '//localhost:8028')
    } catch (e) {}
  })
  await c.route(/sockjs|dingtalk|report-sdk/, r => r.abort())
  const p = await c.newPage()
  p.on('request', req => {
    if (/feiyongkz/i.test(req.url())) console.log('[net] 费用控制请求 =', req.method(), req.url().slice(req.url().indexOf('/api/') >= 0 ? req.url().indexOf('/api/') : 0))
  })
  p.on('console', msg => {
    const t = msg.text()
    if (/费用控制|已取消开立|feiYongKzJgList/.test(t)) console.log('[console]', t.replace(/\s+/g, ' ').slice(0, 400))
  })
  p.on('pageerror', err => console.log('[pageerror]', String(err && err.message || err).slice(0, 200)))
  p.on('response', async res => {
    if (res.url().includes('getListAndFyByBingRenZyId') || res.url().includes('getYizhuGridview')) {
      try { const j = await res.json(); const rows = j && (j.returnData || j.data); console.log('[net] 医嘱列表刷新 rows =', Array.isArray(rows) ? rows.length : typeof rows, (j && (j.returnMessage || j.errorMessage) || '').slice(0, 40)) } catch (e) {}
    }
  })

  // ---- 登录 → 病区医生站 → 选病区 → 选病人 ----
  await p.goto(PORTAL + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 }); await h(3500)
  await p.fill('input[placeholder="请输入账户/账号"]', cred.DFHIS_USERNAME)
  await p.press('input[placeholder="请输入账户/账号"]', 'Tab'); await h(2600)
  await p.click('input[type="password"]'); await h(1200)
  await p.click('input[placeholder="请选择系统"]'); await h(2200)
  await p.evaluate(`(()=>{const li=[...document.querySelectorAll('.applicationPop ul li.app-item')].find(li=>li.innerText.includes('病区医生站')); if(li) li.click()})()`)
  await h(1500); await p.fill('input[type="password"]', cred.DFHIS_PASSWORD); await h(400)
  await p.evaluate(cleanMask); await p.click('button:has-text("登")'); await h(10000)
  let wardUsed = null
  outer: for (const ward of WARDS) {
    for (let i = 0; i < 6; i++) {
      await p.evaluate(w => { const d=[...document.querySelectorAll('.el-dialog,.df-dialog,[class*="dialog"]')].find(d=>d.offsetParent&&d.innerText&&(d.innerText.includes('选择科室')||d.innerText.includes('选择病区'))); if(!d) return; const row=[...d.querySelectorAll('*')].find(e=>e.offsetParent&&e.children.length===0&&e.innerText&&e.innerText.trim()===w); if(row) row.click() }, ward)
      await h(700)
      await p.evaluate(`(()=>{ const d=[...document.querySelectorAll('.el-dialog,.df-dialog,[class*="dialog"]')].find(d=>d.offsetParent&&d.innerText&&(d.innerText.includes('选择科室')||d.innerText.includes('选择病区'))); if(!d) return; const btn=[...d.querySelectorAll('button')].find(b=>b.offsetParent&&b.innerText.trim()==='确定'); if(btn) btn.click() })()`)
      await h(4000); await p.evaluate(cleanMask)
      if (await p.evaluate(`[...document.querySelectorAll('.dx-data-row')].filter(e=>e.getBoundingClientRect().height>0).length || [...document.querySelectorAll('.is-card')].filter(e=>e.getBoundingClientRect().width>0).length`)) { wardUsed = ward; break outer }
    }
  }
  console.log('[ward]', wardUsed)
  if (!wardUsed) throw new Error('所有候选病区均无病人: ' + WARDS.join(','))
  // 卡片视图接口(getListChuangWeiPaiWeb)可能返回空 → 幽灵零尺寸卡片; 病人行以列表视图 .dx-data-row 为准
  const rowText = await p.evaluate(`(() => { const rows=[...document.querySelectorAll('.dx-data-row')].filter(e=>e.getBoundingClientRect().height>0); const t=rows.map(e=>(e.innerText||'').replace(/\\n/g,'|').slice(0,50)); return t })()`)
  console.log('[patients-rows]', JSON.stringify(rowText.slice(0, 6)))
  // 只使用本次明确选择的测试病人；缺失时终止，禁止回落到列表第一人。
  const rowLoc = p.locator('.dx-data-row', { hasText: process.env.E2E_PATIENT || '721测试' }).first()
  if (!await rowLoc.count()) throw new Error('未找到指定测试病人')
  const bb = await rowLoc.boundingBox()
  if (!bb) throw new Error('未找到可见病人行')
  await p.mouse.dblclick(bb.x + bb.width / 2, bb.y + bb.height / 2)
  await h(12000); await p.evaluate(cleanMask)

  // 业务 frame 按 URL 定位(devDebug 挂载的本地 8028 子应用), 不依赖固定帧序号(152 存在双帧)
  let wf = null
  for (let i = 0; i < 20; i++) {
    wf = p.frames().find(fr => fr.url().includes('localhost:8028')) || null
    if (wf && !(await wf.evaluate(() => document.readyState === 'loading').catch(() => true))) break
    await h(1500)
  }
  if (!wf) {
    console.log('[frames]', p.frames().map(f => f.url()).join(' | '))
    throw new Error('未发现挂载本地 8028 bundle 的业务 frame')
  }
  console.log('[frame] business frame url =', wf.url())
  await h(5000)
  await dismissInterceptors(wf, 'open-patient')
  console.log('[vm] list vm =', await wf.evaluate(walkListVm))

  // ---- 场景 A1: 复制医嘱(客户缺陷现场) → 生成未落库 New 行 ----
  const a1Row = await wf.evaluate(() => {
    const v = window.__LV
    const pick = v.yiZhuList.filter(q => q && (q.yiZhuMc || '').includes('维生素C')).pop() ||
      v.yiZhuList.filter(q => q && (q.yiZhuMc || '').includes('大块药')).pop()
    if (!pick) return null
    return {
      id: pick.yiZhuId,
      mc: pick.yiZhuMc,
      tjBz: pick.yiZhuTjBz,
      qz: pick.qiangZhiBz,
      ziFei: pick.ziFeiBz,
      fy: (pick.bingRenYzFyList || []).map(z => ({ ds: z.dtoState, qz: z.qiangZhiBz, zf: z.ziFeiBz }))
    }
  })
  console.log('[A1] 复制源行 =', JSON.stringify(a1Row))
  if (!a1Row) throw new Error('未找到可复制的医嘱行')
  const beforeIds = await wf.evaluate(() => window.__LV.yiZhuList.map(r => r.yiZhuId))
  const copied = await contextMenuClick(wf, p, (a1Row.mc || '维生素C片').slice(0, 6), '复制')
  if (!copied) throw new Error('右键菜单未找到"复制"')
  await h(5000)
  const copyDiag = await wf.evaluate(() => {
    const dl = [...document.querySelectorAll('[class*="dialog"],.df-message-box')].filter(d => d.offsetParent && d.getBoundingClientRect().width > 150).map(d => ({ cls: (d.className || '').toString().slice(0, 40), txt: (d.innerText || '').replace(/\n/g, '|').slice(0, 150) }))
    const toasts = [...document.querySelectorAll('.df-utils-message-wrapper,.el-message')].map(e => (e.innerText || '').slice(0, 80))
    return { dl: dl.slice(0, 5), toasts, n: window.__LV ? window.__LV.yiZhuList.length : -1 }
  })
  console.log('[A1] 复制后诊断 =', JSON.stringify(copyDiag))
  await shot(p, 'A1-copy-diag')
  await dismissInterceptors(wf, 'A1-after-copy')
  const newId = await wf.evaluate(before2 => {
    const v = window.__LV
    const added = v.yiZhuList.filter(r => !before2.includes(r.yiZhuId))
    return added.length ? added[added.length - 1].yiZhuId : null
  }, beforeIds)
  console.log('[A1] 复制生成行 yiZhuId =', newId)
  if (!newId) throw new Error('复制后未生成新行')
  const rowStateA1 = await wf.evaluate(id => {
    const v = window.__LV
    const r = v.yiZhuList.find(q => q.yiZhuId === id)
    if (!r) return null
    const domRow = [...document.querySelectorAll('.dx-data-row')].filter(e => (e.innerText || '').includes((r.yiZhuMc || '').slice(0, 6))).pop()
    return {
      mc: r.yiZhuMc,
      tjBz: r.yiZhuTjBz,
      qz: r.qiangZhiBz,
      ziFei: r.ziFeiBz,
      jj: r.jiZhenBz,
      domHasZiFei: !!(domRow && (domRow.innerText || '').includes('自费')),
      fy: (r.bingRenYzFyList || []).map(z => ({ ds: z.dtoState, qz: z.qiangZhiBz, zf: z.ziFeiBz })),
      fyLen: (r.bingRenYzFyList || []).length
    }
  }, newId)
  console.log('[A1] 复制行状态(缺陷现场: 费用行应为 New 且标志 0) =', JSON.stringify(rowStateA1))
  await shot(p, 'A1-copied-row-before-badge')

  // ---- 场景 A2: 右键编辑未落库行 → 勾自费 → 真实费用控制 → 徽标出现 ----
  const edited = await contextMenuClick(wf, p, (rowStateA1.mc || '维生素C片').slice(0, 6), '编辑')
  if (!edited) throw new Error('右键编辑失败')
  await h(3000)
  await dismissInterceptors(wf, 'A2-after-edit')
  const panelVal = await wf.evaluate(() => { const el = document.querySelector('input#kai-yi-zhu'); return el ? el.value : '' })
  console.log('[A2] 编辑面板药名 =', panelVal)
  console.log('[vm] kaiZhu vm =', await wf.evaluate(walkKaiZhuVm))
  // 勾选自费前, 确认重建费用行标志为 0(New 行不带勾选信息 — 缺陷现场)
  const rebuildProbe = await wf.evaluate(() => {
    const kv = window.__KV
    const yz = kv && kv.beforeBuildYiZhu
    if (!yz) return null
    return { checkList: [...kv.formData.checkList], fy: (yz.bingRenYzFyList || []).map(z => ({ ds: z.dtoState, qz: z.qiangZhiBz, zf: z.ziFeiBz })) }
  })
  console.log('[A2] 编辑打开时 checkList/费用行标志 =', JSON.stringify(rebuildProbe))
  await shot(p, 'A3-edit-panel-unticked')
  const tickOk = await tickCheckbox(wf, '自费')
  if (!tickOk) throw new Error('勾选自费失败')
  console.log('[A2] 自费已勾选')
  await shot(p, 'A4-edit-panel-ticked')
  const okConfirmA2 = await confirmPanel(wf, p, 'A2')
  if (!okConfirmA2) throw new Error('场景A2 确认按钮未找到/未点击')
  await h(9000); await p.evaluate(cleanMask)
  await dismissInterceptors(wf, 'A2-after-confirm')

  const rowStateA2 = await wf.evaluate(id => {
    const v = window.__LV
    const r = v.yiZhuList.find(q => q.yiZhuId === id)
    if (!r) return null
    const domRow = [...document.querySelectorAll('.dx-data-row')].filter(e => (e.innerText || '').includes((r.yiZhuMc || '').slice(0, 6))).pop()
    return { mc: r.yiZhuMc, tjBz: r.yiZhuTjBz, qz: r.qiangZhiBz, ziFei: r.ziFeiBz, jj: r.jiZhenBz, domHasZiFei: !!(domRow && (domRow.innerText || '').includes('自费')), fy: (r.bingRenYzFyList || []).map(z => ({ ds: z.dtoState, qz: z.qiangZhiBz, zf: z.ziFeiBz })) }
  }, newId)
  console.log('[A2] 提交后行状态 =', JSON.stringify(rowStateA2))
  await shot(p, 'A5-after-edit-badge')
  const passA = rowStateA2 && Number(rowStateA2.qz) === 2 && Number(rowStateA2.ziFei) === 1 && rowStateA2.domHasZiFei && rowStateA2.fy.every(z => Number(z.qz) === 2)
  console.log(passA ? '[RESULT-A] PASS 编辑勾自费后列表行徽标刷新(修复生效, 真实费用控制链路)' : '[RESULT-A] FAIL 徽标未刷新')

  // ---- 场景 B: 费用控制返回空数组(岳西疑似静默中断路径) → 必须显式提示 ----
  // B0: 再复制一条未落库行。是否调用费用控制取决于重建费用行是否已有 feiYongKz，
  //     不能只根据“已保存/未保存”推断；本例使用新的复制行，并记录实际请求命中。
  const beforeIdsB = await wf.evaluate(() => window.__LV.yiZhuList.map(r => r.yiZhuId))
  const copyB = await contextMenuClick(wf, p, (rowStateA1.mc || '维生素C片').slice(0, 6), '复制')
  if (!copyB) throw new Error('场景B 复制失败')
  await h(5000)
  await dismissInterceptors(wf, 'B-after-copy')
  const newIdB = await wf.evaluate(before2 => {
    const v = window.__LV
    const added = v.yiZhuList.filter(r => !before2.includes(r.yiZhuId))
    return added.length ? added[added.length - 1].yiZhuId : null
  }, beforeIdsB)
  console.log('[B] 新复制行 yiZhuId =', newIdB)
  if (!newIdB) throw new Error('场景B 复制未生成新行')

  // B1: 拦截费用控制接口: 取真实响应, 只把"费用控制结果数组"清空, 保留真实信封结构
  const kzHits = []
  await c.route(/getFeiYongKz/i, async route2 => {
    if (route2.request().method() !== 'POST') return route2.continue()
    const resp = await route2.fetch()
    let body = await resp.text()
    let emptied = false
    let emptiedPath = ''
    const shape = []
    try {
      const j = JSON.parse(body)
      // df-bui getFeiYongKz: HTTP 响应体的行数组(信封层级未定, 深搜) -> 前端逐行装配 feiYongKzJgList
      // 行数组为空时 df-bui 返回 {zhuangtai:true, feiYongKzJgList:[]} -> 命中"空结果"分支
      const walk = (node, path) => {
        if (emptied || !node || typeof node !== 'object') return
        if (Array.isArray(node)) {
          shape.push(path + ':array(' + node.length + ')')
          if (node.length && typeof node[0] === 'object') {
            const isKzRow = node.some(r => r && typeof r === 'object' && ('xuHao' in r || 'xiangMuLy' in r || 'shanChuBz' in r))
            if (isKzRow) { node.length = 0; emptied = true; emptiedPath = path; return }
            walk(node[0], path + '[0]')
          }
          return
        }
        for (const k of Object.keys(node)) {
          const p = path ? path + '.' + k : k
          const v = node[k]
          if (Array.isArray(v)) walk(v, p)
          else if (v && typeof v === 'object') walk(v, p)
          else shape.push(p + ':' + typeof v)
          if (emptied) return
        }
      }
      walk(j, '')
      if (emptied) body = JSON.stringify(j)
    } catch (e) {
      shape.push('PARSE_ERR:' + e.message)
    }
    kzHits.push({ url: route2.request().url(), emptied, emptiedPath, shape: shape.slice(0, 24) })
    await route2.fulfill({ status: 200, contentType: 'application/json', body })
  })
  console.log('[B] 已安装费用控制清空拦截(保留真实信封)')

  const editedB = await contextMenuClick(wf, p, (rowStateA1.mc || '维生素C片').slice(0, 6), '编辑')
  if (!editedB) throw new Error('场景B 右键编辑失败')
  await h(3000)
  await dismissInterceptors(wf, 'B-after-edit')
  console.log('[vm] kaiZhu vm =', await wf.evaluate(walkKaiZhuVm))
  const tickJj = await tickCheckbox(wf, '加急')
  if (!tickJj) throw new Error('场景B 勾选加急失败(需改变表单以越过未变更守卫)')
  console.log('[B] 加急已勾选')
  await shot(p, 'B1-edit-panel-jiJi-ticked')
  const okConfirmB = await confirmPanel(wf, p, 'B')
  if (!okConfirmB) throw new Error('场景B 确认按钮未找到/未点击')

  // 提示可能在业务 iframe, 也可能在门户壳 document; 同时抓取所有 message 类元素文本
  let msgSeen = false
  const msgHits = []
  for (let i = 0; i < 40; i++) {
    const probe = await wf.evaluate(() => {
      const texts = []
      document.querySelectorAll('[class*="message"],[class*="Message"],[class*="toast"],[class*="notice"]').forEach(e => {
        if (e.offsetParent && (e.innerText || '').trim()) texts.push((e.innerText || '').trim().slice(0, 80))
      })
      return { has: (document.body.innerText || '').includes('费用控制返回结果为空'), texts }
    }).catch(() => ({ has: false, texts: [] }))
    const shellHas = await p.evaluate(() => (document.body.innerText || '').includes('费用控制返回结果为空')).catch(() => false)
    if (probe.texts.length && !msgHits.length) msgHits.push(...probe.texts.slice(0, 6))
    if (probe.has || shellHas) { msgSeen = true; break }
    await h(250)
  }
  await shot(p, 'B2-empty-kz-warning')
  console.log('[B] 费用控制拦截命中 =', JSON.stringify(kzHits))
  console.log('[B] 期间出现的 message 元素文本 =', JSON.stringify(msgHits))
  console.log('[B] 提示可见 =', msgSeen)
  await dismissInterceptors(wf, 'B-after-confirm')
  const rowStateB = await wf.evaluate(id => {
    const v = window.__LV
    const r = v.yiZhuList.find(q => q.yiZhuId === id)
    if (!r) return null
    const domRow = [...document.querySelectorAll('.dx-data-row')].filter(e => (e.innerText || '').includes((r.yiZhuMc || '').slice(0, 6))).pop()
    return { qz: r.qiangZhiBz, jj: r.jiZhenBz, domHasJi: !!(domRow && (domRow.innerText || '').includes('急')), domHasZiFei: !!(domRow && (domRow.innerText || '').includes('自费')) }
  }, newIdB)
  console.log('[B] 提示可见 =', msgSeen, ' 行状态(应保持不变,无急徽标) =', JSON.stringify(rowStateB))
  const passB = msgSeen && rowStateB && Number(rowStateB.jj) !== 1 && !rowStateB.domHasJi
  console.log(passB ? '[RESULT-B] PASS 空费用控制返回显式提示且提交被取消(静默中断已显性化)' : '[RESULT-B] FAIL 未显式提示或行状态异常')


  // C: 移除故障注入后重试同一条未落库复制行，自费与加急均应立即显示。
  await c.unroute(/getFeiYongKz/i)
  if (!await contextMenuClick(wf, p, rowStateA1.mc.slice(0, 6), '编辑')) throw new Error('场景C 编辑失败')
  await wf.evaluate(walkKaiZhuVm)
  if (!await tickCheckbox(wf, '自费') || !await tickCheckbox(wf, '加急')) throw new Error('场景C 勾选失败')
  await shot(p, 'C1-retry-panel-checked')
  if (!await confirmPanel(wf, p, 'C')) throw new Error('场景C 确认失败')
  await h(9000)
  await dismissInterceptors(wf, 'C-after-confirm')
  const readFlags = id => {
    const row = window.__LV.yiZhuList.find(item => item.yiZhuId === id)
    if (!row) return null
    const nodes = [...document.querySelectorAll('.dx-data-row')].filter(el => el.getBoundingClientRect().height > 0 && (el.innerText || '').includes(row.yiZhuMc.slice(0, 6)))
    const text = nodes.length ? nodes[nodes.length - 1].innerText : ''
    return {
      force: row.qiangZhiBz, selfPay: row.ziFeiBz, urgent: row.jiZhenBz,
      hasCostBadge: text.includes('自费'), hasUrgentBadge: text.includes('急'),
      fees: (row.bingRenYzFyList || []).map(fee => ({ force: fee.qiangZhiBz, selfPay: fee.ziFeiBz, state: fee.dtoState }))
    }
  }
  const rowStateC = await wf.evaluate(readFlags, newIdB)
  const passC = !!(rowStateC && rowStateC.force === 2 && rowStateC.selfPay === 1 && rowStateC.urgent === 1 && rowStateC.hasCostBadge && rowStateC.hasUrgentBadge && rowStateC.fees.length && rowStateC.fees.every(fee => fee.force === 2 && fee.selfPay === 1))
  console.log('[C] 重试状态 =', JSON.stringify(rowStateC))
  await shot(p, 'C2-retry-selfpay-urgent-badges')
  console.log('[RESULT-C]', passC ? 'PASS 真实响应恢复后自费和加急均显示' : 'FAIL')

  // D: 通过面板取消两项标识，核对正反向都走真实提交链。
  if (!await contextMenuClick(wf, p, rowStateA1.mc.slice(0, 6), '编辑')) throw new Error('场景D 编辑失败')
  await wf.evaluate(walkKaiZhuVm)
  if (!await tickCheckbox(wf, '自费', false) || !await tickCheckbox(wf, '加急', false)) throw new Error('场景D 取消勾选失败')
  await shot(p, 'D1-edit-panel-unchecked')
  if (!await confirmPanel(wf, p, 'D')) throw new Error('场景D 确认失败')
  await h(9000)
  await dismissInterceptors(wf, 'D-after-confirm')
  const rowStateD = await wf.evaluate(readFlags, newIdB)
  const passD = !!(rowStateD && rowStateD.force === 0 && rowStateD.selfPay === 0 && rowStateD.urgent === 0 && !rowStateD.hasCostBadge && !rowStateD.hasUrgentBadge && rowStateD.fees.length && rowStateD.fees.every(fee => fee.force === 0 && fee.selfPay === 0))
  console.log('[D] 取消后状态 =', JSON.stringify(rowStateD))
  await shot(p, 'D2-badges-cleared')
  console.log('[RESULT-D]', passD ? 'PASS 自费加急均取消且费用行同步' : 'FAIL')

  const appUrls = await wf.evaluate(() => [...document.scripts].map(script => script.src).filter(url => /\/app\.[^/]+\.js(?:\?|$)/.test(url)))
  const runtime = []
  for (const url of appUrls) {
    const response = await c.request.get(url)
    const body = await response.body()
    runtime.push({ url, status: response.status(), bytes: body.length, sha256: require('crypto').createHash('sha256').update(body).digest('hex'), hasEmptyGuard: body.includes(Buffer.from('费用控制返回结果为空')), hasActiveFeeMirror: body.includes(Buffer.from('firstActiveYzFy')) })
  }
  const result = { passA, passB, passC, passD, rowStateA1, rowStateA2, rowStateB, rowStateC, rowStateD, msgSeen, kzHits, runtime, frameUrl: wf.url() }
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2))
  console.log('[runtime]', JSON.stringify(runtime))
  console.log('[SUMMARY]', JSON.stringify({ passA, passB, passC, passD }))
  await b.close()
  process.exit(passA && passB && passC && passD ? 0 : 2)
})().catch(e => { console.error('FATAL', e.message || e); process.exit(1) })
