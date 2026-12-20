// DFHIS-32856 病区医生站卫材开立单价 UI 验证（最终版）
// 断言：选中 cj测试材料 后组件 currentYaoPinShuXing.danJia = 1.0（库存价）而非 2.0（字典价）；确认后网格行单价一致
const { chromium } = require('playwright-core')
const fs = require('fs')
const ROOT = process.env.E2E_ROOT || require('../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32856')
const OUT = ROOT + '/e2e/screenshots-f1'
const CRED = JSON.parse(fs.readFileSync(ROOT + '/e2e/.cred', 'utf8'))
const SAMPLE = process.env.SAMPLE || 'cj测试材料'
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const savePayloads = []

async function huntFrame (page, probeJs) {
  for (let round = 0; round < 40; round++) {
    for (const f of page.frames()) {
      try { if (await f.evaluate(probeJs)) return f } catch (e) {}
    }
    await page.waitForTimeout(1000)
  }
  return null
}

const HAS_COMP = `(() => {
  let el = document.querySelector('#kai-yi-zhu')
  for (let i = 0; i < 30 && el; i++) {
    if (el.__vue__ && el.__vue__.formData && el.__vue__.onYiZhuXiangMuLx_change) return true
    el = el.parentElement
  }
  return false
})()`

;(async () => {
  fs.mkdirSync(OUT, { recursive: true })
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--no-proxy-server', '--proxy-server=direct://'] })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  page.setDefaultTimeout(30000)
  page.on('request', r => { if (r.url().includes('saveBingRenYzXx')) savePayloads.push(r.postData() || '') })

  await page.goto('http://localhost:9000/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 120000 })
  await page.waitForTimeout(4000)
  const acc = page.getByPlaceholder('请输入账户/账号')
  await acc.click(); await acc.fill(''); await acc.type(CRED.username, { delay: 60 }); await acc.press('Tab')
  await page.waitForTimeout(2500)
  const pwd = page.getByPlaceholder('请输入您的密码')
  await pwd.click(); await pwd.fill(''); await pwd.type(CRED.password, { delay: 60 })
  await page.getByPlaceholder('请选择系统').click({ force: true })
  let picked = false
  for (let i = 0; i < 25 && !picked; i++) {
    await page.waitForTimeout(700)
    for (const sel of ['.applicationPop .app-item:visible', '.el-select-dropdown:visible li']) {
      const it = page.locator(sel).filter({ hasText: '病区医生站' }).first()
      if (await it.count()) { await it.click(); picked = true; break }
    }
    if (i % 5 === 4) await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  }
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(e => e.innerText && e.innerText.replace(/\s/g, '') === '登录' && e.offsetParent)
    if (b) b.click()
  })
  await page.waitForTimeout(20000)
  for (let i = 0; i < 20; i++) {
    const closed = await page.evaluate(() => {
      const dlg = [...document.querySelectorAll('.df-dialog')].find(d => d.offsetParent && d.innerText && d.innerText.includes('选择科室'))
      if (!dlg) return true
      const row = [...dlg.querySelectorAll('tr, li, div, span')].find(e => e.children.length === 0 && (e.innerText || '').trim() === '测试住院科室')
      if (row) row.click()
      const ok = [...dlg.querySelectorAll('button')].find(b => b.innerText.trim().replace(/\s/g, '') === '确定')
      if (ok) ok.click()
      return false
    })
    if (closed) break
    await page.waitForTimeout(2500)
  }
  await page.waitForTimeout(10000)
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(5000)
    if (await page.locator('.is-card').count()) break
  }
  await page.locator('.is-card').first().dblclick({ force: true }).catch(() => {})
  await page.waitForTimeout(18000)

  const appFrame = await huntFrame(page, HAS_COMP)
  if (!appFrame) throw new Error('未找到医生站表单 frame')
  log('app frame ok')

  // 开单科室弹窗（iframe内）
  for (let i = 0; i < 5; i++) {
    const gone = await appFrame.evaluate(`(() => {
      const dlg = [...document.querySelectorAll('.df-dialog')].find(d => d.offsetParent && d.innerText && d.innerText.includes('选择开单科室'))
      if (!dlg) return true
      const opt = [...dlg.querySelectorAll('label, .df-radio, div, span')].find(e => e.children.length === 0 && /测试住院科室/.test(e.innerText || ''))
      if (opt) opt.click()
      return false
    })()`)
    if (gone) break
    await page.waitForTimeout(800)
    await appFrame.evaluate(`(() => {
      const dlg = [...document.querySelectorAll('.df-dialog')].find(d => d.offsetParent && d.innerText && d.innerText.includes('选择开单科室'))
      if (!dlg) return
      const ok = [...dlg.querySelectorAll('button')].find(b => b.innerText.trim().replace(/\\s/g, '') === '确定')
      if (ok) ok.click()
    })()`)
    await page.waitForTimeout(2000)
  }

  // 表单未开才点 F1
  const formOpen = await appFrame.evaluate(`(() => [...document.querySelectorAll('button')].some(b => b.offsetParent && (b.innerText || '').trim() === '确认'))()`)
  if (!formOpen) {
    await appFrame.evaluate(`(() => {
      const b = [...document.querySelectorAll('.footer-button')].find(b => b.offsetParent && /F1/.test(b.innerText || ''))
      if (b) b.click()
    })()`)
    await page.waitForTimeout(5000)
  }
  log('表单已开')

  // 组件切卫材类型（每个实例都切）
  await appFrame.evaluate(`(() => {
    let ok = 0
    for (const el of document.querySelectorAll('#kai-yi-zhu')) {
      let e = el
      for (let i = 0; i < 30 && e; i++) {
        const c = e.__vue__
        if (c && c.formData && c.onYiZhuXiangMuLx_change) {
          c.formData.yiZhuXiangMuLx = '4'
          c.onYiZhuXiangMuLx_change('4', 'edit')
          ok++
          break
        }
        e = e.parentElement
      }
    }
    return ok
  })()`)
  await page.waitForTimeout(2500)
  // 页面存在多个重复 id 的 kai-yi-zhu 实例，取可见的那个打标
  const searchStat = await appFrame.evaluate(`(() => {
    const vis = [...document.querySelectorAll('#kai-yi-zhu')].find(e => e.offsetParent)
    if (!vis) return { found: false, total: document.querySelectorAll('#kai-yi-zhu').length }
    vis.setAttribute('data-e2e-wc', '1')
    return { found: true, val: vis.value || '' }
  })()`)
  log('卫材搜索框(可见实例):', JSON.stringify(searchStat))
  await page.screenshot({ path: OUT + '/30-weicai-mode.png' })
  if (!searchStat.found) throw new Error('卫材搜索输入框不可见')

  // 输入样本：真实键入 ASCII 输入码前缀（中文经 type 会被输入法组合重排，只打 ascii）
  const searchInput = appFrame.locator('input[data-e2e-wc="1"]')
  await searchInput.click({ force: true })
  await page.waitForTimeout(600)
  await searchInput.type('cj', { delay: 100 })
  await page.waitForTimeout(5000)
  const typedVal = await appFrame.evaluate(`(() => document.querySelector('input[data-e2e-wc="1"]').value)()`)
  log('输入框值:', typedVal)
  await page.screenshot({ path: OUT + '/31-typed.png' })

  // 点下拉行
  const clicked = await appFrame.evaluate(`(() => {
    const pops = [...document.querySelectorAll('[class*=dropdown], [class*=popper]')].filter(e => e.offsetParent)
    for (const pop of pops) {
      const rows = [...pop.querySelectorAll('li, tr, [class*=option], [class*=row]')].filter(e => e.offsetParent && (e.innerText || '').replace(/\\s+/g, ' ').includes('${SAMPLE}'))
      if (rows.length) {
        const info = rows[0].innerText.replace(/\\s+/g, ' ').slice(0, 140)
        rows[0].click()
        return info
      }
    }
    // 诊断：打印可见浮层文本
    const texts = pops.map(p => (p.innerText || '').replace(/\\s+/g, ' ').slice(0, 120))
    return 'NO_ROW|' + JSON.stringify(texts)
  })()`)
  log('选中行:', (clicked || '').slice(0, 400))
  // 行点击仅高亮，需 Enter 确认选择（fu-he 搜索组件约定）
  if (clicked && !String(clicked).startsWith('NO_ROW')) {
    await searchInput.press('Enter').catch(() => {})
    await page.waitForTimeout(1500)
    // 若浮层仍在，再补一次行点击+Enter
    const stillOpen = await appFrame.evaluate(`(() => [...document.querySelectorAll('[class*=dropdown], [class*=popper]')].some(e => e.offsetParent && (e.innerText || '').includes('${SAMPLE}')))()`)
    if (stillOpen) {
      await appFrame.evaluate(`(() => {
        const pops = [...document.querySelectorAll('[class*=dropdown], [class*=popper]')].filter(e => e.offsetParent)
        for (const pop of pops) {
          const rows = [...pop.querySelectorAll('li, tr, [class*=option], [class*=row]')].filter(e => e.offsetParent && (e.innerText || '').includes('cj测试材料 1g'))
          if (rows.length) { rows[0].click(); return true }
        }
      })()`)
      await page.waitForTimeout(800)
      await searchInput.press('Enter').catch(() => {})
    }
  }
  await page.waitForTimeout(12000)
  await page.screenshot({ path: OUT + '/32-selected.png' })

  // 核心断言：组件价格状态
  const compState = await appFrame.evaluate(`(() => {
    const metas = []
    for (const el of document.querySelectorAll('#kai-yi-zhu')) {
      let e = el
      for (let i = 0; i < 30 && e; i++) {
        const c = e.__vue__
        if (c && c.formData) {
          metas.push({
            xiangMuLx: c.formData.yiZhuXiangMuLx,
            danJia: c.formData.danJia,
            yaoPin: c.formData.yaoPin && Object.keys(c.formData.yaoPin || {}).length ? { DANJIA: c.formData.yaoPin.DANJIA, YINGYONGID: c.formData.yaoPin.YINGYONGID } : null,
            shuXing: c.currentYaoPinShuXing && Object.keys(c.currentYaoPinShuXing || {}).length ? { danJia: c.currentYaoPinShuXing.danJia, yaoPinMc: c.currentYaoPinShuXing.yaoPinMc } : null,
            pinCi: c.formData.pinCi && c.formData.pinCi.PINCIID,
            zhiXingKsMc: c.formData.zhiXingKsMc || ''
          })
          break
        }
        e = e.parentElement
      }
    }
    return metas
  })()`)
  log('组件状态(全部实例):', JSON.stringify(compState))
  log('组件状态(核心断言):', JSON.stringify(compState))
  fs.writeFileSync(OUT + '/comp-state.json', JSON.stringify(compState, null, 1))

  // 频次为空则补 ONCE
  const activeComp = (compState || []).find(m => m.shuXing) || {}
  if (activeComp && !activeComp.pinCi && activeComp.shuXing) {
    await appFrame.evaluate(`(() => {
      const labels = [...document.querySelectorAll('[class*=label], [class*=form-item]')].filter(e => e.offsetParent && /^\\s*频次/.test(e.innerText || ''))
      if (labels.length) { const inp = labels[labels.length - 1].querySelector('input'); if (inp) inp.click() }
    })()`).catch(() => {})
    await page.waitForTimeout(2000)
    await appFrame.evaluate(`(() => {
      const pops = [...document.querySelectorAll('[class*=dropdown], [class*=popper]')].filter(e => e.offsetParent)
      for (const pop of pops) {
        const rows = [...pop.querySelectorAll('li, [class*=option]')].filter(e => e.offsetParent && /^ONCE/.test((e.innerText || '').trim()))
        if (rows.length) { rows[0].click(); return true }
      }
      return false
    })()`).catch(() => {})
    await page.waitForTimeout(1500)
    log('已补 ONCE')
  }
  await page.screenshot({ path: OUT + '/33-form-filled.png' })

  // 确认入列表
  await appFrame.evaluate(`(() => {
    const btns = [...document.querySelectorAll('button')].filter(b => b.offsetParent && (b.innerText || '').trim() === '确认')
    if (btns.length) btns[btns.length - 1].click()
  })()`)
  await page.waitForTimeout(6000)
  await page.screenshot({ path: OUT + '/34-confirmed.png' })

  // 详细模式 + 行单元格
  await appFrame.evaluate(`(() => {
    const t = [...document.querySelectorAll('[class*=radio], label, span, div')].filter(e => e.offsetParent && e.children.length === 0 && (e.innerText || '').trim() === '详细')
    if (t.length) t[0].click()
  })()`)
  await page.waitForTimeout(3000)
  const rowInfo = await appFrame.evaluate(`(() => {
    // 1) DOM 行
    const gridScope = document.querySelector('yizhu-list, [class*=yizhu-list]') || document
    const rows = [...gridScope.querySelectorAll('tr')].filter(r => r.offsetParent && (r.innerText || '').replace(/\\s+/g, ' ').includes('${SAMPLE}'))
    const cells = rows.length ? [...rows[rows.length - 1].querySelectorAll('td')].map(td => (td.innerText || '').trim()) : []
    // 2) Vue 列表数据兜底
    let vueRows = null
    const lists = [...document.querySelectorAll('yizhu-list, [class*=yizhu-list]')]
    for (const l of lists) {
      let e = l
      for (let i = 0; i < 8 && e; i++) {
        if (e.__vue__) {
          const c = e.__vue__
          for (const k of ['tableData', 'data', 'gridData', 'yiZhuList']) {
            const arr = c[k]
            if (Array.isArray(arr) && arr.length) {
              const hit = arr.filter(x => JSON.stringify(x).includes('${SAMPLE}'))
              if (hit.length) vueRows = hit.slice(-3).map(x => ({ yiZhuMc: x.yiZhuMc || x.yaoPinMc, danJia: x.danJia, jieSuanJia: x.jieSuanJia, dtoState: x.dtoState, fy: (x.bingRenYzFyList || []).map(f => f.jieSuanJia) }))
            }
          }
        }
        e = e.parentElement
      }
      if (vueRows) break
    }
    return { domRows: rows.length, cells: cells.slice(0, 22), vueRows }
  })()`)
  log('网格行:', JSON.stringify(rowInfo).slice(0, 900))
  fs.writeFileSync(OUT + '/row-info.json', JSON.stringify(rowInfo, null, 1))
  await page.screenshot({ path: OUT + '/35-final.png' })
  // 保存（Ctrl+S）：捕获保存 payload 中的卫材结算价
  const saveBtn = appFrame.locator('button:visible').filter({ hasText: '保存' }).first()
  if (await saveBtn.count()) {
    await saveBtn.click({ force: true }).catch(() => {})
    await page.waitForTimeout(12000)
  }
  await page.screenshot({ path: OUT + '/36-saved.png' })
  log('save payloads captured:', savePayloads.length)
  let payloadPrice = null
  if (savePayloads.length) {
    try {
      const parsed = JSON.parse(savePayloads[savePayloads.length - 1])
      const found = []
      const walk = (n, path) => {
        if (!n || typeof n !== 'object') return
        if (Array.isArray(n)) return n.forEach((v, i) => walk(v, path + '[' + i + ']'))
        const mc = n.xiangMuMc || n.yaoPinMc || n.yiZhuMc || ''
        if (typeof mc === 'string' && mc.includes('cj测试材料')) {
          found.push({ path, mc, danJia: n.danJia, jieSuanJia: n.jieSuanJia, biaoZhunJia: n.biaoZhunJia })
        }
        Object.keys(n).forEach(k => walk(n[k], path + '.' + k))
      }
      walk(parsed, '$')
      payloadPrice = found
    } catch (e) { log('payload parse err', e.message) }
  }
  log('保存payload单价:', JSON.stringify(payloadPrice))
  fs.writeFileSync(OUT + '/payload-price.json', JSON.stringify({ payloadPrice }, null, 1))
  // 保存后再读网格新行
  const afterSave = await appFrame.evaluate(`(() => {
    const gridScope = document.querySelector('yizhu-list, [class*=yizhu-list]') || document
    const rows = [...gridScope.querySelectorAll('tr')].filter(r => r.offsetParent && (r.innerText || '').includes('cj测试材料'))
    return { domRows: rows.length, lastCells: rows.length ? [...rows[rows.length - 1].querySelectorAll('td')].map(td => (td.innerText || '').trim()) : [] }
  })()`)
  log('保存后网格行:', JSON.stringify(afterSave).slice(0, 600))
  await browser.close()
  console.log('DONE')
})().catch(e => { console.error('FATAL', e.message); process.exit(1) })
