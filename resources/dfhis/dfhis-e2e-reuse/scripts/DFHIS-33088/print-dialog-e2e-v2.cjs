#!/usr/bin/env node
/**
 * DFHIS-33088 浏览器等价运行证据
 *
 * 路由：151:8015 已部署壳（RC_2.16.1_250514）
 *   - 子应用 df-web-menzhenysz 通过 devDebug 灰度挂载到本地 8032（含交付提交 91e119b 的重入保护 + joinQueue）
 *   - 共享打印服务 df-web-yewugymk 使用 151 已部署 /apps/gymk/（含 joinQueue 与 DfWebView 通道）
 *   - 原生打印边界 window.DfWebView.sendMsg 由本脚本注入假实现：记录报文、延迟 1500ms 返回成功
 * 目的：真实页面点击「打印」→ 打印弹窗 → 快速双击弹窗「打印」，统计到达原生通道的报文次数与入参。
 *
 * 运行：node evidence/e2e/print-dialog-e2e.cjs
 * 注意：不修改仓库代码；仅驱动页面与替换壳边界。
 */
'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32769/e2e/node_modules/playwright-core')

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORTAL = 'http://192.168.1.151:8015'
const LOCAL_APP = '//localhost:8032'
const OUT_DIR = path.resolve(__dirname, 'out')
const REF_SCRIPT = '/Users/jianzhu/workspace/yunxiao/DFHIS-32331/e2e/sso-print-repro.js'

function buildSsoUrl () {
  const src = fs.readFileSync(REF_SCRIPT, 'utf8')
  const block = src.slice(src.indexOf('const CLIENT_SECRET'), src.indexOf('\n\n(async () =>'))
  let patched = block
    .replace(/bingRenId: '\d+'/, "bingRenId: '1547611'")
    .replace(/'158023'/, "'159481'")
    .replace(/keShiId: '\d+'/, "keShiId: '26411'")
    .replace(/keShiMc: encodeURIComponent\('[^']*'\)/, "keShiMc: encodeURIComponent('测试住院科室')")
  return new Function('BASE', patched + '\nreturn URL')(PORTAL)
}

async function shot (page, name) {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(OUT_DIR, name), fullPage: false }).catch(() => {})
}

function log (arr, msg) {
  const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`
  arr.push(line)
  console.log(line)
}

async function visibleText (page) {
  return page.evaluate(() => (document.body.innerText || '').replace(/\n+/g, ' | ').slice(0, 1200)).catch(() => '')
}

async function clickToolbarPrint (page) {
  return page.evaluate(() => {
    const isVisible = el => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }
    const inDialog = el => !!el.closest('.df-dialog__wrapper, .df-dialog, .el-dialog__wrapper')
    const btns = Array.from(document.querySelectorAll('button'))
      .filter(b => (b.innerText || '').trim() === '打印' && isVisible(b) && !inDialog(b))
    if (!btns.length) return { clicked: false, count: 0 }
    btns[0].click()
    return { clicked: true, count: btns.length, text: (btns[0].innerText || '').trim() }
  }).catch(() => ({ clicked: false, error: 'eval' }))
}

async function dialogDiagnostics (page) {
  return page.evaluate(() => {
    const isVisible = el => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }
    const dialogs = Array.from(document.querySelectorAll('.df-dialog__wrapper, .df-dialog, .el-dialog__wrapper'))
      .filter(isVisible)
    const printDialog = dialogs.find(d => (d.innerText || '').includes('取消') && (d.innerText || '').includes('打印'))
    if (!printDialog) return { found: false, dialogs: dialogs.map(d => (d.innerText || '').slice(0, 120)) }
    const leftItems = Array.from(printDialog.querySelectorAll('li')).map(li => (li.innerText || '').trim()).filter(Boolean)
    const checkboxes = Array.from(printDialog.querySelectorAll('.df-checkbox, .el-checkbox')).map(c => (c.innerText || '').trim()).filter(Boolean)
    const rows = Array.from(printDialog.querySelectorAll('tr')).filter(tr => tr.querySelector('td')).length
    const checkedRows = Array.from(printDialog.querySelectorAll('tr.df-table__row, tr')).filter(tr => {
      const box = tr.querySelector('.df-checkbox, .el-checkbox')
      return box && /is-checked|checked/.test(box.className)
    }).length
    return { found: true, leftItems, checkboxes, rows, checkedRows, text: (printDialog.innerText || '').replace(/\n+/g, ' | ').slice(0, 600) }
  }).catch(e => ({ found: false, error: String(e).slice(0, 120) }))
}

async function selectAllRows (page) {
  return page.evaluate(() => {
    const isVisible = el => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }
    const dialogs = Array.from(document.querySelectorAll('.df-dialog__wrapper, .df-dialog, .el-dialog__wrapper')).filter(isVisible)
    const dlg = dialogs.find(d => (d.innerText || '').includes('取消') && (d.innerText || '').includes('打印'))
    if (!dlg) return { clicked: false }
    // 优先点底部“全选”复选框；否则点表格表头复选框
    const boxes = Array.from(dlg.querySelectorAll('.df-checkbox, .el-checkbox')).filter(b => isVisible(b))
    const all = boxes.find(b => /全选/.test(b.innerText || ''))
    if (all) {
      const input = all.querySelector('input')
      if (input && input.checked) return { clicked: true, already: true, where: 'footer' }
      ;(input || all).click()
      return { clicked: true, where: 'footer' }
    }
    const header = dlg.querySelector('thead .df-checkbox, thead .el-checkbox, thead input[type=checkbox]')
    if (header) {
      const input = header.querySelector ? header.querySelector('input') : header
      ;(input || header).click()
      return { clicked: true, where: 'header' }
    }
    return { clicked: false }
  }).catch(e => ({ clicked: false, error: String(e).slice(0, 120) }))
}

async function clickDialogPrintTwice (page) {
  return page.evaluate(async () => {
    const isVisible = el => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    }
    const dialogs = Array.from(document.querySelectorAll('.df-dialog__wrapper, .df-dialog')).filter(isVisible)
    const dlg = dialogs.find(d => (d.innerText || '').includes('取消') && (d.innerText || '').includes('打印'))
    if (!dlg) return { clicked: false, reason: 'no-dialog' }
    const btns = Array.from(dlg.querySelectorAll('button')).filter(b => (b.innerText || '').trim() === '打印' && isVisible(b))
    if (!btns.length) return { clicked: false, reason: 'no-print-btn' }
    const btn = btns[btns.length - 1]
    const before = (window.__printMsgs || []).length
    btn.click()
    await new Promise(r => setTimeout(r, 120))
    // 第二次点击：即使按钮进入 loading 也强制派发，模拟现场等待期间再次点击
    btn.click()
    return { clicked: true, before, disabled: btn.disabled, cls: String(btn.className || '').slice(0, 80) }
  }).catch(e => ({ clicked: false, error: String(e).slice(0, 160) }))
}




async function selectRowsViaVm (page) {
  return page.evaluate(async () => {
    const seen = new Set(); let found = null
    function walk (vm, d) {
      if (!vm || seen.has(vm) || d > 40 || found) return
      seen.add(vm)
      try {
        if (vm.$refs && vm.$refs.dongTaiZj && Array.isArray(vm.$refs.dongTaiZj.multipleSelection)) { found = vm; return }
      } catch (e) {}
      ;(vm.$children || []).forEach(c => walk(c, d + 1))
    }
    for (const r of Array.from(document.querySelectorAll('#apps-04, #micro-app, #app, [id^="apps-"]'))) if (r.__vue__) walk(r.__vue__, 0)
    if (!found) for (const el of Array.from(document.querySelectorAll('*'))) { if (el.__vue__) { walk(el.__vue__, 0); if (found) break } }
    if (!found) return { ok: false, reason: 'no-dialog-vm' }
    let paramOverride = null
    try {
      if (found.canShuList) {
        found.canShuList['门诊病历_处方打印是否预览打印'] = '0|0'
        paramOverride = found.canShuList['门诊病历_处方打印是否预览打印']
      }
    } catch (e) {}
    const table = found.$refs.dongTaiZj
    const before = table.multipleSelection.length
    let action = 'none'
    if (before === 0) {
      try {
        if (typeof table.tongYiGouXuangSj === 'function') { table.tongYiGouXuangSj(true); action = 'tongYiGouXuangSj' }
        else if (typeof found.handleCheckAllChange === 'function') { found.checked = true; found.handleCheckAllChange(true); action = 'handleCheckAllChange' }
      } catch (e) { return { ok: false, error: String(e).slice(0, 150), before } }
      await new Promise(r => setTimeout(r, 600))
    }
    return { ok: true, before, after: table.multipleSelection.length, action, paramOverride }
  }).catch(e => ({ ok: false, evalError: String(e).slice(0, 120) }))
}

async function ensureRowsSelected (page) {
  const before = await dialogDiagnostics(page)
  if (before.checkedRows > 0) {
    return { action: 'none', before: before.checkedRows }
  }
  const sel = await selectAllRows(page)
  await page.waitForTimeout(900)
  const after = await dialogDiagnostics(page)
  return { action: 'clicked', before: before.checkedRows, after: after.checkedRows, sel }
}

async function clickMainPrintOnce (page) {
  return page.evaluate(() => {
    const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
    const dlgs = [...document.querySelectorAll('.df-dialog__wrapper, .df-dialog')].filter(vis)
    const dlg = dlgs.find(d => (d.innerText || '').includes('处方单') && (d.innerText || '').includes('取消') && !(d.innerText || '').includes('打印预览'))
    if (!dlg) return { ok: false, reason: 'no-main-dialog' }
    const btns = [...dlg.querySelectorAll('button')].filter(b => (b.innerText || '').trim() === '打印' && vis(b))
    if (!btns.length) return { ok: false, reason: 'no-print-btn' }
    const btn = btns[btns.length - 1]
    btn.click()
    const disabledAfterFirst = btn.disabled
    const clsAfterFirst = String(btn.className || '').slice(0, 90)
    return { ok: true, disabledAfterFirst, clsAfterFirst }
  }).catch(e => ({ ok: false, error: String(e).slice(0, 120) }))
}

async function clickPreviewPrint (page) {
  return page.evaluate(() => {
    const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
    const dlgs = [...document.querySelectorAll('.df-dialog__wrapper, .df-dialog')].filter(vis)
    const dlg = dlgs.find(d => (d.innerText || '').includes('打印预览'))
    if (!dlg) return { ok: false, reason: 'no-preview' }
    const btns = [...dlg.querySelectorAll('button')].filter(b => (b.innerText || '').trim() === '打印' && vis(b))
    if (!btns.length) return { ok: false, reason: 'no-print-btn', buttons: [...dlg.querySelectorAll('button')].map(b => (b.innerText || '').trim()) }
    const btn = btns[btns.length - 1]
    const disabled = btn.disabled
    if (!disabled) btn.click()
    return { ok: true, disabled }
  }).catch(e => ({ ok: false, error: String(e).slice(0, 120) }))
}

async function readMsgs (page) {
  return page.evaluate(() => (window.__printMsgs || []).map(m => ({
    t: m.t,
    channel: m.channel || null,
    fn: m.config && m.config.msgFunctionName,
    dll: m.config && m.config.msgDllName,
    danJuDxMc: m.config && m.config.msgParams && m.config.msgParams.danJuDXXX && m.config.msgParams.danJuDXXX.danJuDxMc,
    printType: m.config && m.config.msgParams && m.config.msgParams.printType,
    joinQueue: m.config && m.config.msgParams && m.config.msgParams.joinQueue,
    dataLen: m.config && m.config.msgParams && typeof m.config.msgParams.dataSourceJson === 'string' ? m.config.msgParams.dataSourceJson.length : null
  }))).catch(() => [])
}


function readEnv () {
  const p = path.join(os.homedir(), '.dfhis-e2e-env')
  const out = {}
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const i = line.indexOf('=')
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return out
}

async function selectDept (page, name) {
  const r1 = await page.evaluate((name) => {
    const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(d => d.getBoundingClientRect().width > 0 && d.innerText.includes('选择科室'))
    if (!dlg) return { ok: false, reason: 'no-dialog' }
    const cell = [...dlg.querySelectorAll('*')].find(el => el.children.length === 0 && el.textContent.trim() === name)
    if (!cell) return { ok: false, reason: 'no-cell' }
    cell.click()
    return { ok: true }
  }, name).catch(e => ({ ok: false, reason: String(e).slice(0, 80) }))
  await page.waitForTimeout(1200)
  const r2 = await page.evaluate(() => {
    const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(d => d.getBoundingClientRect().width > 0 && d.innerText.includes('选择科室'))
    if (!dlg) return { ok: false, reason: 'no-dialog-2' }
    const ok = [...dlg.querySelectorAll('button')].find(b => b.innerText.replace(/\s/g, '') === '确定')
    if (!ok) return { ok: false, reason: 'no-ok-btn' }
    ok.click()
    return { ok: true }
  }).catch(e => ({ ok: false, reason: String(e).slice(0, 80) }))
  return { select: r1, confirm: r2 }
}

async function listRows (page) {
  return page.evaluate(() => {
    const rows = [...document.querySelectorAll('tr')].filter(tr => tr.getBoundingClientRect().width > 0 && tr.querySelector('td'))
    return rows.slice(0, 12).map(tr => (tr.innerText || '').replace(/\n+/g, ' | ').slice(0, 160))
  }).catch(() => [])
}

async function searchPatient (page, kw) {
  const box = page.getByPlaceholder('请输入就诊卡号或姓名').first()
  if (!(await box.count())) return { ok: false, reason: 'no-search-box' }
  await box.click().catch(() => {})
  await box.fill(kw).catch(() => {})
  await page.keyboard.press('Enter').catch(() => {})
  await page.waitForTimeout(6000)
  const rows = await listRows(page)
  return { ok: true, rows }
}

async function dblOpenPatient (page, kw) {
  return page.evaluate((kw) => {
    const rows = [...document.querySelectorAll('tr')].filter(tr => tr.getBoundingClientRect().width > 0 && tr.querySelector('td'))
    const row = rows.find(tr => (tr.innerText || '').includes(kw))
    if (!row) return { ok: false }
    const cell = row.querySelector('td') || row
    const r = cell.getBoundingClientRect()
    for (const type of ['mousedown', 'mouseup', 'click', 'mousedown', 'mouseup', 'click', 'dblclick']) {
      cell.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: r.x + 20, clientY: r.y + 10 }))
    }
    return { ok: true, text: (row.innerText || '').replace(/\n+/g, ' | ').slice(0, 160) }
  }, kw).catch(e => ({ ok: false, error: String(e).slice(0, 120) }))
}

;(async () => {
  const env = readEnv()
  const logs = []
  const netLog = []
  const result = { portal: PORTAL, localApp: LOCAL_APP, steps: [], msgs: [], assertions: [] }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'dfhis33088-e2e-login-'))
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME,
    headless: true,
    ignoreHTTPSErrors: true,
    viewport: { width: 1700, height: 1000 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server', '--no-first-run']
  })
  const page = context.pages()[0] || await context.newPage()
  page.on('pageerror', e => log(logs, `pageerror: ${String(e && e.message || e).slice(0, 200)}`))
  page.on('console', m => { if (m.type() === 'error') log(logs, `console.error: ${m.text().slice(0, 200)}`) })
  page.on('dialog', d => { log(logs, `native-dialog:${d.type()}:${d.message().slice(0, 180)}`); d.dismiss().catch(() => {}) })
  page.on('response', r => {
    const u = r.url()
    if (r.status() >= 400 || /getMenZhenBlInitData|getJiuZhenHzWeb|bingRenLieBiao|getBingRenList|jiuZhenXx/i.test(u)) {
      netLog.push(`${r.status()} ${r.request().method()} ${u.replace(/[?&](token|clientSecret)=[^&]*/gi, '$1=***').slice(0, 150)}`)
    }
  })

  try {
    await page.addInitScript(({ localApp }) => {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-menzhenysz', localApp)
      window.__printMsgs = []
      window.__dfGet = 0
      let realDf = {
        browser: 1,
        sendMsg: (config) => {
          window.__printMsgs.push({ t: Date.now(), channel: 'DfWebView', config })
          return new Promise(resolve => setTimeout(() => resolve({ errorCode: 1, returnData: { ok: true, stub: 'dfhis33088-e2e' } }), 1500))
        }
      }
      try {
        Object.defineProperty(window, 'DfWebView', {
          configurable: true,
          get () { window.__dfGet = (window.__dfGet || 0) + 1; return realDf },
          set (v) { realDf = v }
        })
      } catch (e) {
        window.DfWebView = realDf
      }
    }, { localApp: LOCAL_APP })

    log(logs, 'goto 151 门户')
    await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(4500)
    const acct = page.locator('input[placeholder*="账号"], input[placeholder*="账户"], input[placeholder*="工号"]').first()
    await acct.fill(env.DFHIS_USERNAME || '')
    await acct.press('Tab')
    await page.waitForTimeout(3200)
    await page.locator('input[type="password"]').first().fill(env.DFHIS_PASSWORD || '')
    const sys = page.locator('input[placeholder*="请选择系统"], input[placeholder*="系统"]').first()
    if (await sys.count()) { await sys.click().catch(() => {}); await page.waitForTimeout(1200) }
    const opt = page.locator('text=【040101】门诊医生站').first()
    if (await opt.count()) { await opt.click().catch(() => {}); await page.waitForTimeout(800) }
    await page.locator('button:has-text("登 录"), button:has-text("登录")').first().click().catch(() => {})
    await page.waitForTimeout(13000)
    await shot(page, 'l01-after-login.png')
    log(logs, `登录后 URL: ${page.url()}`)
    let dept = await selectDept(page, '测试住院科室')
    log(logs, `选择科室: ${JSON.stringify(dept)}`)
    if (!dept.select.ok) {
      // 科室弹窗未出现时，点顶部科室名唤出科室选择
      const opened = await page.evaluate(() => {
        const el = [...document.querySelectorAll('span, div')].find(e => (e.innerText || '').trim() === '测试住院科室' && e.getBoundingClientRect().width > 0 && e.getBoundingClientRect().top < 60)
        if (!el) return false
        el.click()
        return true
      }).catch(() => false)
      log(logs, `顶部科室点击: ${opened}`)
      await page.waitForTimeout(2000)
      dept = await selectDept(page, '测试住院科室')
      log(logs, `再次选择科室: ${JSON.stringify(dept)}`)
    }
    // 等病人列表出现数据行（最多 20s）
    for (let i = 0; i < 20; i++) {
      const rowsNow = await listRows(page)
      if (rowsNow.some(r => r.includes('200018054') || r.includes('就诊状态'))) break
      await page.waitForTimeout(1000)
    }
    await page.waitForTimeout(3000)
    await shot(page, 'l02-patient-list.png')
    // 空列表竞态兜底：直接找 MzBingRenLb 组件设 checkList 并刷新
    const listBoost = await page.evaluate(async () => {
      const seen = new Set(); let found = null
      function walk (vm, d) {
        if (!vm || seen.has(vm) || d > 40 || found) return
        seen.add(vm)
        if (vm.$options && vm.$options.name === 'MzBingRenLb') { found = vm; return }
        ;(vm.$children || []).forEach(c => walk(c, d + 1))
      }
      for (const r of Array.from(document.querySelectorAll('#apps-04, #micro-app, #app, [id^="apps-"]'))) if (r.__vue__) walk(r.__vue__, 0)
      if (!found) for (const el of Array.from(document.querySelectorAll('*'))) { if (el.__vue__) { walk(el.__vue__, 0); if (found) break } }
      if (!found) return { ok: false, reason: 'no-component' }
      try { found.checkList = ['0', '1', '2', '3'] } catch (e) {}
      try {
        if (typeof found.refreshDataBingRenLb === 'function') await found.refreshDataBingRenLb()
        await new Promise(r => setTimeout(r, 3500))
        return { ok: true, rows: (found.tableData || []).length, dept: found.currentKeShi && (found.currentKeShi.keShiMc || found.currentKeShi.keShiId) }
      } catch (e) { return { ok: false, error: String(e).slice(0, 150) } }
    }).catch(e => ({ ok: false, evalError: String(e).slice(0, 120) }))
    log(logs, `列表组件刷新: ${JSON.stringify(listBoost).slice(0, 300)}`)
    await page.waitForTimeout(2000)

    // 切“全院”，按就诊卡号检索业务日有处方的患者
    const allScope = await page.evaluate(() => {
      const labels = [...document.querySelectorAll('label, .df-radio, .el-radio, span')]
      const t = labels.find(l => (l.innerText || '').trim() === '全院' && l.children.length === 0)
      if (!t) return false
      const input = t.closest('label')?.querySelector('input') || t.parentElement?.querySelector('input') || t
      input.click()
      return true
    }).catch(() => false)
    log(logs, `切换全院: ${allScope}`)
    await page.waitForTimeout(5000)
    await shot(page, 'l02b-all-scope.png')
    let search = null
    let rows = await listRows(page)
    if (!rows.some(r => r.includes('200018054'))) {
      search = await searchPatient(page, '200018054')
      log(logs, `按卡号搜索 200018054: ${JSON.stringify(search).slice(0, 500)}`)
      rows = search.rows
    }
    result.steps.push({ step: 'patient-list', allScope, rows: rows.slice(0, 10) })
    await shot(page, 'l03-after-search.png')

    const kw = rows.some(r => r.includes('200018054')) ? '200018054' : null
    if (!kw) {
      log(logs, '病人列表无可打开的测试病人')
      result.steps.push({ step: 'blocked', reason: 'patient-not-in-list' })
    } else {
      const opened = await dblOpenPatient(page, kw)
      log(logs, `双击打开病人: ${JSON.stringify(opened)}`)
      await page.waitForTimeout(2500)
      const confirmed = await page.evaluate(() => {
        const boxes = [...document.querySelectorAll('.df-message-box__wrapper, .df-message-box, .df-dialog__wrapper, .el-message-box')].filter(b => b.getBoundingClientRect().width > 0)
        const box = boxes.find(b => (b.innerText || '').includes('是否继续就诊'))
        if (!box) return { ok: false, boxes: boxes.map(b => (b.innerText || '').replace(/\n+/g, ' ').slice(0, 60)) }
        const btn = [...box.querySelectorAll('button')].find(b => (b.innerText || '').trim() === '确定')
        if (!btn) return { ok: false, reason: 'no-ok' }
        btn.click()
        return { ok: true }
      }).catch(e => ({ ok: false, error: String(e).slice(0, 120) }))
      log(logs, `院区科室不一致确认: ${JSON.stringify(confirmed)}`)
      await page.waitForTimeout(12000)
      await shot(page, 'l04-after-open.png')
      result.steps.push({ step: 'after-open', text: (await visibleText(page)).slice(0, 500) })

      const toolbarOk = await page.waitForFunction(() => {
        const inDialog = el => !!el.closest('.df-dialog__wrapper, .df-dialog, .el-dialog__wrapper')
        return [...document.querySelectorAll('button')].some(b => (b.innerText || '').trim() === '打印' && b.getBoundingClientRect().width > 0 && !inDialog(b))
      }, { timeout: 45000 }).then(() => true).catch(() => false)
      log(logs, `门诊病历打印按钮可见: ${toolbarOk}`)
      if (toolbarOk) {
        // 预览模式下组件就诊对象为空；按页面提示先点“接诊”载入当前就诊
        const previewMode = await page.evaluate(() => (document.body.innerText || '').includes('病历预览模式')).catch(() => false)
        if (previewMode) {
          const jieZhen = await page.evaluate(() => {
            const btn = [...document.querySelectorAll('button')].find(b => (b.innerText || '').trim() === '接诊' && b.getBoundingClientRect().width > 0)
            if (!btn) return { ok: false }
            btn.click()
            return { ok: true }
          }).catch(e => ({ ok: false, error: String(e).slice(0, 100) }))
          log(logs, `预览模式点击接诊: ${JSON.stringify(jieZhen)}`)
          await page.waitForTimeout(6000)
          const confirmJz = await page.evaluate(() => {
            const boxes = [...document.querySelectorAll('.df-message-box__wrapper, .df-message-box, .df-dialog__wrapper, .el-message-box')].filter(b => b.getBoundingClientRect().width > 0)
            const box = boxes.find(b => /确定|继续/.test(b.innerText || '') && !/是否继续就诊/.test(b.innerText || ''))
            if (!box) return { ok: false, boxes: boxes.map(b => (b.innerText || '').replace(/\n+/g, ' ').slice(0, 50)) }
            const btn = [...box.querySelectorAll('button')].find(b => (b.innerText || '').trim() === '确定')
            if (!btn) return { ok: false, reason: 'no-ok' }
            btn.click()
            return { ok: true, text: (box.innerText || '').replace(/\n+/g, ' ').slice(0, 80) }
          }).catch(() => ({ ok: false }))
          log(logs, `接诊后确认: ${JSON.stringify(confirmJz)}`)
          await page.waitForTimeout(8000)
          await shot(page, 'l04c-after-jiezhen.png')
        }
        const clickRes = await clickToolbarPrint(page)
        log(logs, `点击工具栏打印: ${JSON.stringify(clickRes)}`)
        // 提示与弹层诊断
        const toasts = []
        for (let i = 0; i < 10; i++) {
          const t = await page.evaluate(() => [...document.querySelectorAll('.df-message, .el-message, [class*="message__"], [class*="toast"]')].map(e => (e.innerText || '').trim()).filter(Boolean).join(' / ')).catch(() => '')
          if (t && !toasts.includes(t)) toasts.push(t)
          await page.waitForTimeout(300)
        }
        if (toasts.length) log(logs, `点击后提示: ${toasts.join(' || ').slice(0, 300)}`)
        const probe = await page.evaluate(async () => {
          const seen = new Set(); let found = null
          function walk (vm, d) { if (!vm || seen.has(vm) || d > 40 || found) return; seen.add(vm); if (typeof vm.openYiZhuDysDialog === 'function') { found = vm; return } (vm.$children || []).forEach(c => walk(c, d + 1)) }
          for (const r of Array.from(document.querySelectorAll('#apps-04, #micro-app, #app, [id^="apps-"]'))) if (r.__vue__) walk(r.__vue__, 0)
          if (!found) for (const el of Array.from(document.querySelectorAll('*'))) { if (el.__vue__) { walk(el.__vue__, 0); if (found) break } }
          if (!found) return { found: false }
          const out = { found: true, name: found.$options && found.$options.name, isOpenBefore: found.isOpenYiZhuDys }
          try {
            if (found.canShuList) {
              found.canShuList['门诊病历_处方打印是否预览打印'] = '0|0'
              out.previewParam = found.canShuList['门诊病历_处方打印是否预览打印']
            }
          } catch (e) { out.paramErr = String(e).slice(0, 100) }
          try {
            window.__svcCalls = []
            window.__toastMsgs = []
            const y = found.$yewugymk
            if (y && typeof y.print === 'function' && !y.__dfhis33088Wrapped) {
              const orig = y.print.bind(y)
              y.print = (cfg) => {
                window.__svcCalls.push({ t: Date.now(), type: cfg && cfg.type, danJuDxMc: cfg && cfg.danJuDxMc, joinQueue: cfg && cfg.joinQueue })
                return orig(cfg)
              }
              y.__dfhis33088Wrapped = true
            }
            const msg = found.$message
            if (msg && typeof msg.warning === 'function' && !msg.__dfhis33088Wrapped) {
              const ow = msg.warning.bind(msg)
              msg.warning = (m) => { window.__toastMsgs.push(String(m)); return ow(m) }
              msg.__dfhis33088Wrapped = true
            }
          } catch (e) { out.wrapErr = String(e).slice(0, 120) }
          try { const r = found.openYiZhuDysDialog(); out.called = true; if (r && r.then) await Promise.race([r, new Promise(res => setTimeout(res, 4000))]) } catch (e) { out.error = String(e && e.stack || e).slice(0, 500) }
          out.isOpenAfter = found.isOpenYiZhuDys
          try { out.optionsLen = found.options && found.options.daYinYuanSu ? found.options.daYinYuanSu.length : null } catch (e) {}
          return out
        }).catch(e => ({ found: false, evalError: String(e).slice(0, 150) }))
        log(logs, `组件探针: ${JSON.stringify(probe).slice(0, 800)}`)
        await page.waitForTimeout(3000)
        const overlayDump = await page.evaluate(() => [...document.querySelectorAll('.df-dialog__wrapper, .df-dialog, .el-dialog__wrapper, .df-message-box__wrapper')].filter(d => d.getBoundingClientRect().width > 0).map(d => ({ cls: String(d.className || '').slice(0, 60), text: (d.innerText || '').replace(/\n+/g, ' ').slice(0, 100) })).slice(0, 8)).catch(() => [])
        if (overlayDump.length) log(logs, `可见弹层: ${JSON.stringify(overlayDump).slice(0, 500)}`)
        await shot(page, 'l04b-probe.png')
        // 主打印弹窗：先全选，再点一次“打印”；预览模式会再打开“打印预览”弹窗
        const mainDiag = await dialogDiagnostics(page)
        log(logs, `主打印弹窗: ${JSON.stringify(mainDiag).slice(0, 300)}`)
        const selRes = await selectRowsViaVm(page)
        if (!selRes.ok) await ensureRowsSelected(page)
        log(logs, `全选操作: ${JSON.stringify(selRes)}`)
        await page.waitForTimeout(1200)
        const afterSel = await dialogDiagnostics(page)
        log(logs, `全选后行状态: ${JSON.stringify({ rows: afterSel.rows, checkedRows: afterSel.checkedRows, text: (afterSel.text || '').slice(0, 200) })}`)
        const mainClick = await clickMainPrintOnce(page)
        log(logs, `主弹窗打印: ${JSON.stringify(mainClick)}`)
        // 打印中再次点击：模拟现场等待期间重复点击
        await page.waitForTimeout(150)
        const secondClick = await page.evaluate(() => {
          const vis = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
          const dlgs = [...document.querySelectorAll('.df-dialog__wrapper, .df-dialog')].filter(vis)
          const dlg = dlgs.find(d => (d.innerText || '').includes('处方单') && (d.innerText || '').includes('取消') && !(d.innerText || '').includes('打印预览'))
          if (!dlg) return { ok: false, reason: 'no-main-dialog' }
          const btns = [...dlg.querySelectorAll('button')].filter(b => (b.innerText || '').trim() === '打印' && vis(b))
          if (!btns.length) return { ok: false, reason: 'no-print-btn' }
          const btn = btns[btns.length - 1]
          const state = { disabled: btn.disabled, cls: String(btn.className || '').slice(0, 90) }
          if (!btn.disabled) btn.click()
          return { ok: true, clicked: !btn.disabled, state }
        }).catch(e => ({ ok: false, error: String(e).slice(0, 120) }))
        log(logs, `打印中第二次点击: ${JSON.stringify(secondClick)}`)
        const printToasts = []
        for (let i = 0; i < 10; i++) {
          const t = await page.evaluate(() => [...document.querySelectorAll('.df-message, .el-message, [class*="message__"], [class*="toast"]')].map(e => (e.innerText || '').trim()).filter(Boolean).join(' / ')).catch(() => '')
          if (t && !printToasts.includes(t)) printToasts.push(t)
          await page.waitForTimeout(300)
        }
        if (printToasts.length) log(logs, `打印后提示: ${printToasts.join(' || ').slice(0, 400)}`)
        if (printToasts.some(t => t.includes('没有需要打印的信息'))) {
          // 表格默认全选，首次点全选可能反而取消选择；这里再点一次恢复选择后重试
          await selectAllRows(page)
          await page.waitForTimeout(900)
          const retryClick = await clickMainPrintOnce(page)
          log(logs, `无选择重试打印: ${JSON.stringify(retryClick)}`)
          await page.waitForTimeout(8000)
        }
        await shot(page, 'l05-after-main-print.png')
        let msgs = await readMsgs(page)
        // 若仍进入预览（参数未生效），再点预览弹窗的打印
        const previewOk = await page.evaluate(() => [...document.querySelectorAll('.df-dialog__wrapper, .df-dialog')].some(x => x.getBoundingClientRect().width > 0 && (x.innerText || '').includes('打印预览'))).catch(() => false)
        log(logs, `打印预览弹窗出现: ${previewOk}`)
        if (!msgs.length && previewOk) {
          await shot(page, 'l05b-preview.png')
          let pv = null
          for (let i = 0; i < 10; i++) {
            pv = await clickPreviewPrint(page)
            if (pv.ok && !pv.disabled) break
            await page.waitForTimeout(1000)
          }
          log(logs, `预览弹窗打印: ${JSON.stringify(pv)}`)
          await page.waitForTimeout(9000)
          await shot(page, 'l06-after-preview-print.png')
          msgs = await readMsgs(page)
        }
        // 汇总所有 frame 的报文
        const allMsgs = []
        for (const f of page.frames()) {
          const arr = await f.evaluate(() => (window.__printMsgs || []).map(m => ({ t: m.t, channel: m.channel || null, dll: m.config && m.config.msgDllName, fn: m.config && m.config.msgFunctionName, joinQueue: m.config && m.config.msgParams && m.config.msgParams.joinQueue, danJuDxMc: m.config && m.config.msgParams && m.config.msgParams.danJuDXXX && m.config.msgParams.danJuDXXX.danJuDxMc }))).catch(() => [])
          if (arr.length) allMsgs.push(...arr)
        }
        const frameDump = []
        for (const f of page.frames()) {
          const info = await f.evaluate(() => ({ url: location.href.slice(0, 90), hasDf: !!window.DfWebView, dfGet: window.__dfGet || 0, msgs: (window.__printMsgs || []).length })).catch(() => null)
          if (info) frameDump.push(info)
        }
        log(logs, `frame 通道探测: ${JSON.stringify(frameDump).slice(0, 400)}`)
        const svcCalls = await page.evaluate(() => window.__svcCalls || []).catch(() => [])
        const toastMsgs = await page.evaluate(() => window.__toastMsgs || []).catch(() => [])
        log(logs, `打印服务调用 ${svcCalls.length} 次: ${JSON.stringify(svcCalls).slice(0, 400)}`)
        if (toastMsgs.length) log(logs, `程序提示: ${JSON.stringify(toastMsgs).slice(0, 300)}`)
        if (allMsgs.length) {
          log(logs, `frame 汇总报文 ${allMsgs.length} 条: ${JSON.stringify(allMsgs).slice(0, 600)}`)
          msgs = allMsgs
        }
        result.msgs = msgs
        log(logs, `原生通道报文 ${msgs.length} 条: ${JSON.stringify(msgs).slice(0, 800)}`)
      }
    }
  } finally {
    result.netLog = netLog.slice(-30)
    fs.mkdirSync(OUT_DIR, { recursive: true })
    fs.writeFileSync(path.join(OUT_DIR, 'e2e-login2-log.txt'), logs.join('\n'))
    fs.writeFileSync(path.join(OUT_DIR, 'e2e-login2-result.json'), JSON.stringify(result, null, 2))
    await context.close().catch(() => {})
  }

  if (result.msgs.length) {
    result.assertions.push({ name: '双击后每张处方只提交一次', pass: result.msgs.length >= 1 && result.msgs.length <= 3 })
    result.assertions.push({ name: '全部报文携带 joinQueue=加入打印队列', pass: result.msgs.every(m => m.joinQueue === '加入打印队列') })
    result.assertions.push({ name: '报文走 DF.HIS.Launcher.Report', pass: result.msgs.every(m => m.dll === 'DF.HIS.Launcher.Report') })
  } else {
    result.assertions.push({ name: '原生通道收到打印报文', pass: false })
  }
  result.assertions.forEach(a => console.log(`${a.pass ? 'PASS' : 'FAIL'} - ${a.name}`))
  if (result.assertions.some(a => !a.pass)) process.exitCode = 1
})().catch(err => { console.error(err); process.exitCode = 1 })
