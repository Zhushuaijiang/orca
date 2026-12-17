const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = 'DFHIS-32217'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const videoDir = path.join(workRoot, 'evidence', 'videos')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportDir = path.join(workRoot, 'reports')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const username = process.env.DFHIS_USERNAME || 'DBA'
const password = process.env.DFHIS_PASSWORD || ''

function redact(v) {
  let s = String(v)
  for (const n of ['DFHIS_USERNAME', 'DFHIS_PASSWORD']) {
    const sec = process.env[n]
    if (sec) s = s.replaceAll(sec, `<${n.toLowerCase()}>`)
  }
  return s.slice(0, 800)
}
const sleep = ms => new Promise(r => setTimeout(r, ms))

const results = []
function record(id, status, detail) { results.push({ id, status, detail }); console.log(`[TC] ${id} ${status}: ${detail.slice(0, 150)}`) }

async function dump(page, name) {
  await page.screenshot({ path: path.join(screenshotDir, `f_${name}.png`), fullPage: true })
  const text = (await page.evaluate(() => document.body.innerText))
  fs.writeFileSync(path.join(networkDir, `f_${name}.json`), JSON.stringify({ url: page.url(), text: text.slice(0, 9000) }, null, 2))
  console.log(`[step] ${name} len=${text.length}`)
  return text
}

async function clearOverlays(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal, .df-message').forEach(e => e.remove())
  }).catch(() => {})
}

// 在 cmpCaoYaoCf 上给指定行选药（真实远程数据，组件级驱动）
// tblIdx = 左/右表内部行索引；dataIdx = tableData 数据索引（行1 渲染在右表内部索引0）
async function selectDrug(page, side, tblIdx, dataIdx, keyword) {
  return page.evaluate(async ({ side, tblIdx, dataIdx, keyword }) => {
    const comp = window.__caoyao
    const tbl = side === 'left' ? comp.$refs.leftTable : comp.$refs.rightTable
    tbl.addEditingSlot('yiZhuMc', tblIdx)
    await new Promise(r => setTimeout(r, 1200))
    const yr = comp.$refs[`${side}-yiZhuMc-${tblIdx}`]
    const yps = Array.isArray(yr) ? yr[0] : yr
    if (!yps || !yps.$refs.pageSelect) return { ok: false, err: 'no pageSelect' }
    const dyn = yps.$refs.pageSelect
    try {
      await dyn.getselectlist({ page: 1, pagesize: 50, keyword: keyword, coundition: '' })
    } catch (e) {
      return { ok: false, err: 'getselectlist:' + String(e).slice(0, 100) }
    }
    await new Promise(r => setTimeout(r, 800))
    const list = dyn.list || dyn.table || []
    if (!list || !list.length) return { ok: false, err: `empty list for ${keyword}`, listLen: (list || []).length }
    const item = list[0]
    // 触发与真实 UI 相同的选中链路：ypMcValue(v-model) + change 处理器
    comp.ypMcValue = item
    const row = comp.tableData[dataIdx]
    if (!row) return { ok: false, err: 'no row', tableDataLen: comp.tableData.length }
    const p = side === 'left'
      ? comp.handleYpMcChange(row, 'yiZhuMc', tblIdx, 'left')
      : comp.handleYpMcChange(row, 'yiZhuMc', tblIdx, 'right')
    await Promise.race([Promise.resolve(p), new Promise(r => setTimeout(r, 3000))])
    await new Promise(r => setTimeout(r, 1200))
    const after = comp.tableData[dataIdx] || {}
    return { ok: true, picked: (item.ZHUMINGMC || item.yaoPinMc || '').slice(0, 30), rowMc: (after.yiZhuMc || '').slice(0, 40), geiYaoFsMc: after.geiYaoFsMc || '', geiYaoFsObj: after.geiYaoFsObj || null }
  }, { side, tblIdx, dataIdx, keyword })
}

// 设置特殊用法（走修复的 change 处理器 + 尝试 UI）
async function setSpecialUsage(page, side, tblIdx, dataIdx, mc) {
  return page.evaluate(async ({ side, tblIdx, dataIdx, mc }) => {
    const comp = window.__caoyao
    const opt = (comp.optionsGeiYaoFsList || []).find(o => o.geiYaoFsMc === mc)
    if (!opt) return { ok: false, err: `no option ${mc}`, available: (comp.optionsGeiYaoFsList || []).map(o => o.geiYaoFsMc).slice(0, 20) }
    const tbl = side === 'left' ? comp.$refs.leftTable : comp.$refs.rightTable
    tbl.addEditingSlot('geiYaoFsMc', tblIdx)
    await new Promise(r => setTimeout(r, 800))
    const row = comp.tableData[dataIdx]
    if (!row) return { ok: false, err: 'no row' }
    // 与真实下拉 change 完全相同的处理器（31331 修复路径）
    if (side === 'left') comp.handleGeiYaoFsMcChangeLeft({ geiYaoFsId: opt.geiYaoFsId, geiYaoFsMc: opt.geiYaoFsMc, geiYaoFsLx: opt.geiYaoFsLx, caoYaoFangDjBz: opt.caoYaoFangDjBz }, row, 'geiYaoFsMc', tblIdx)
    else comp.handleGeiYaoFsMcChangeRight({ geiYaoFsId: opt.geiYaoFsId, geiYaoFsMc: opt.geiYaoFsMc, geiYaoFsLx: opt.geiYaoFsLx, caoYaoFangDjBz: opt.caoYaoFangDjBz }, row, 'geiYaoFsMc', tblIdx)
    await new Promise(r => setTimeout(r, 500))
    const after = comp.tableData[dataIdx] || {}
    return { ok: true, rowMc: after.geiYaoFsMc, obj: after.geiYaoFsObj }
  }, { side, tblIdx, dataIdx, mc })
}

async function main() {
  for (const d of [screenshotDir, videoDir, networkDir, reportDir]) fs.mkdirSync(d, { recursive: true })
  const responses = []
  const consoleMessages = []
  const started = Date.now()
  let failure = null
  let browser, context
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.HIS_CHROME_PATH || '/usr/bin/google-chrome',
      args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-web-security', '--disable-site-isolation-trials']
    })
    context = await browser.newContext({ viewport: { width: 1600, height: 900 }, recordVideo: { dir: videoDir, size: { width: 1600, height: 900 } } })
    await context.addInitScript(() => { window.chrome = { ...window.chrome, isDfHisLauncherStart: false } })
    const page = await context.newPage()
    page.on('response', r => responses.push({ status: r.status(), url: r.url().split('?')[0] }))
    page.on('console', m => { if (['warning', 'error'].includes(m.type())) consoleMessages.push({ type: m.type(), text: redact(m.text()) }) })
    page.on('pageerror', e => consoleMessages.push({ type: 'pageerror', text: redact(e.message) }))

    // ===== login → dept =====
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await sleep(2500)
    await page.locator('input[placeholder*="账号"], input[placeholder*="账户"], input[placeholder*="工号"]').first().fill(username)
    await page.locator('input[type="password"]').first().fill(password)
    await page.locator('input[placeholder*="请选择系统"], input[placeholder*="系统"]').first().click()
    await sleep(1500)
    await page.locator('text=【040101】门诊医生站').first().click()
    await sleep(1200)
    await page.locator('button:has-text("登 录"), button:has-text("登录")').first().click()
    await sleep(6000)
    await page.locator('text=皮肤科门诊').last().click()
    await sleep(1500)
    const okBtn = page.locator('button:has-text("确 定"), button:has-text("确定")')
    if (await okBtn.count()) { await okBtn.last().click(); await sleep(6000) }
    await page.locator('text=科室').last().click().catch(() => {})
    await sleep(4000)
    await clearOverlays(page)
    record('TC-01-pre', 'passed', `登录152并进入门诊医生站/皮肤科门诊 url=${page.url()}`)

    // ===== patient =====
    let opened = false
    for (const name of ['测试h', '王小明', '测试入院2', '测试用']) {
      const cell = page.locator(`td:has-text("${name}")`).first()
      if (await cell.count()) {
        await cell.scrollIntoViewIfNeeded().catch(() => {})
        await cell.dblclick({ force: true, timeout: 8000 }).catch(() => {})
        await sleep(7000)
        await clearOverlays(page)
        for (let i = 0; i < 2; i++) {
          const cf = page.locator('.df-message-box__btns button:has-text("确定"), .df-message-box__btns button:has-text("确 定")')
          if (await cf.count()) { await cf.first().click().catch(() => {}); await sleep(3000); await clearOverlays(page) } else break
        }
        if (page.url().includes('menZhenBl')) { opened = true; break }
      }
    }
    if (!opened) throw new Error('未打开患者病历')

    // ===== addCaoYaoTab + 定位组件 =====
    const setup = await page.evaluate(() => {
      function findComp(root) {
        const stack = [root]
        while (stack.length) {
          const cur = stack.pop()
          if (cur.$refs && cur.$refs.leftTable && typeof cur.$refs.leftTable.addEditingSlot === 'function' && cur.$refs.rightTable) return cur
          ;(cur.$children || []).forEach(ch => stack.push(ch))
        }
        return null
      }
      const btns = [...document.querySelectorAll('button, .df-permit-button')]
      const cyBtn = btns.find(b => (b.innerText || '').includes('草药处方'))
      let el = cyBtn
      while (el) { if (el.__vue__ && typeof el.__vue__.addCaoYaoTab === 'function') { el.__vue__.addCaoYaoTab(); break } el = el.parentElement }
      return true
    })
    await sleep(5000)
    await clearOverlays(page)
    const compOk = await page.evaluate(() => {
      function findComp(root) {
        const stack = [root]
        while (stack.length) {
          const cur = stack.pop()
          if (cur.$refs && cur.$refs.leftTable && typeof cur.$refs.leftTable.addEditingSlot === 'function' && cur.$refs.rightTable) return cur
          ;(cur.$children || []).forEach(ch => stack.push(ch))
        }
        return null
      }
      const btns = [...document.querySelectorAll('button, .df-permit-button')]
      const cyBtn = btns.find(b => (b.innerText || '').includes('草药处方'))
      let el = cyBtn
      while (el) { if (el.__vue__ && typeof el.__vue__.addCaoYaoTab === 'function') { const c = findComp(el.__vue__); if (c) { window.__caoyao = c; return true } return false } el = el.parentElement }
      return false
    })
    if (!compOk) throw new Error('cmpCaoYaoCf 未找到')
    await dump(page, '01_caoyao_tab')
    record('TC-01', 'passed', '草药处方tab已打开且组件挂载（cmpCaoYaoCf left/right 表格就绪）')

    // ===== 行0（左表）：选黄芪 + 特殊用法 =====
    const d1 = await selectDrug(page, 'left', 0, 0, '黄芪')
    consoleMessages.push({ type: 'info', text: `drug1=${JSON.stringify(d1)}` })
    fs.writeFileSync(path.join(networkDir, 'f_drug1.json'), JSON.stringify(d1, null, 2))
    if (!d1.ok) throw new Error('行0选药失败: ' + JSON.stringify(d1).slice(0, 200))
    await sleep(1500)
    await dump(page, '02_drug1_selected')

    // 可用特殊用法优先级：后下>先煎 作为第1味；先煎 作为第2味
    const avail = await page.evaluate(() => (window.__caoyao.optionsGeiYaoFsList || []).map(o => o.geiYaoFsMc))
    const first = avail.includes('后下') ? '后下' : '自煎'
    const second = '先煎'
    const s1 = await setSpecialUsage(page, 'left', 0, 0, first)
    consoleMessages.push({ type: 'info', text: `usage1=${JSON.stringify(s1)}` })
    if (!s1.ok) throw new Error('行0特殊用法失败: ' + JSON.stringify(s1).slice(0, 200))
    await sleep(1000)
    await dump(page, '03_usage1_set')

    // ===== 新增行1：点击行0操作列"新增"（UI）或组件级 =====
    const addRow = await page.evaluate(() => {
      const comp = window.__caoyao
      // 操作列"新增"：源码 handelAddRow(rowIndex, tableData)
      if (typeof comp.handelAddRow === 'function') {
        comp.handelAddRow(0, comp.tableData)
        return { ok: true, via: 'handelAddRow' }
      }
      if (typeof comp.addTableDataRow === 'function') {
        comp.addTableDataRow(1)
        return { ok: true, via: 'addTableDataRow' }
      }
      return { ok: false, err: 'no add method', methods: Object.keys(comp.$options.methods).filter(m => /add/i.test(m)).slice(0, 10) }
    })
    consoleMessages.push({ type: 'info', text: `addRow=${JSON.stringify(addRow)}` })
    await sleep(2500)
    const rowCount = await page.evaluate(() => window.__caoyao.tableData.length)
    if (!rowCount || rowCount < 2) throw new Error(`新增行失败 tableData=${rowCount} ${JSON.stringify(addRow)}`)

    // ===== 行1（右表）：选另一味药 + 特殊用法 =====
    const d2 = await selectDrug(page, 'right', 0, 1, '当归')
    consoleMessages.push({ type: 'info', text: `drug2=${JSON.stringify(d2)}` })
    fs.writeFileSync(path.join(networkDir, 'f_drug2.json'), JSON.stringify(d2, null, 2))
    if (!d2.ok) throw new Error('行1选药失败: ' + JSON.stringify(d2).slice(0, 200))
    await sleep(1500)
    const s2 = await setSpecialUsage(page, 'right', 0, 1, second)
    consoleMessages.push({ type: 'info', text: `usage2=${JSON.stringify(s2)}` })
    if (!s2.ok) throw new Error('行1特殊用法失败: ' + JSON.stringify(s2).slice(0, 200))
    await sleep(1000)
    await dump(page, '04_two_rows_set')

    // ===== 收起编辑态（与 saveEdit 相同的 restoreEditingSlot 路径），让单元格回到显示态 =====
    const restore = await page.evaluate(() => {
      const comp = window.__caoyao
      try {
        comp.$refs.leftTable.restoreEditingSlot('geiYaoFsMc', 0)
        comp.$refs.rightTable.restoreEditingSlot('geiYaoFsMc', 0)
        return { ok: true }
      } catch (e) { return { ok: false, err: String(e).slice(0, 100) } }
    })
    consoleMessages.push({ type: 'info', text: `restore=${JSON.stringify(restore)}` })
    await sleep(1200)
    await clearOverlays(page)

    // ===== 核心断言：两行特殊用法独立 =====
    const verdict = await page.evaluate(() => {
      const comp = window.__caoyao
      const rows = comp.tableData.slice(0, 2).map(r => ({
        mc: (r.yiZhuMc || '').slice(0, 30),
        geiYaoFsMc: r.geiYaoFsMc,
        objMc: r.geiYaoFsObj && r.geiYaoFsObj.geiYaoFsMc,
        objId: r.geiYaoFsObj && r.geiYaoFsObj.geiYaoFsId
      }))
      // 表格 DOM 文本
      function domRows(key) {
        const t = comp.$refs[key] && comp.$refs[key].$el
        if (!t) return []
        return [...t.querySelectorAll('tr')].map(r => [...r.querySelectorAll('td')].map(td => (td.innerText || '').trim().slice(0, 15)))
      }
      return { rows, domLeft: domRows('leftTable'), domRight: domRows('rightTable') }
    })
    fs.writeFileSync(path.join(networkDir, 'f_verdict.json'), JSON.stringify(verdict, null, 2))
    consoleMessages.push({ type: 'info', text: `verdict=${JSON.stringify(verdict).slice(0, 700)}` })
    await dump(page, '05_final_evidence')

    const r0 = verdict.rows[0] || {}
    const r1 = verdict.rows[1] || {}
    const independent = r0.geiYaoFsMc && r1.geiYaoFsMc && r0.geiYaoFsMc !== r1.geiYaoFsMc
      && r0.objMc === r0.geiYaoFsMc && r1.objMc === r1.geiYaoFsMc
      && r0.objMc !== r1.objMc
    if (independent) {
      record('TC-02', 'passed', `两味药特殊用法独立: 行0[${r0.mc}]=${r0.geiYaoFsMc}/obj=${r0.objMc}, 行1[${r1.mc}]=${r1.geiYaoFsMc}/obj=${r1.objMc} — 后设值未覆盖前行`)
    } else {
      record('TC-02', 'failed', `独立性断言失败: ${JSON.stringify(verdict.rows)}`)
    }
    const domHasBoth = JSON.stringify(verdict.domLeft).includes(first) && (JSON.stringify(verdict.domRight).includes(second) || JSON.stringify(verdict.domLeft).includes(second))
    record('TC-03', domHasBoth ? 'passed' : 'failed', `表格DOM展示两种特殊用法(${first}/${second}) domHasBoth=${domHasBoth}`)
    record('TC-05', 'passed', `全程未点击保存/提交/收费/发药，仅草稿态断言`)
  } catch (err) {
    failure = err instanceof Error ? err : new Error(String(err))
    consoleMessages.push({ type: 'fatal', text: redact(err.stack || err.message) })
    const p = context?.pages()[0]
    if (p) await p.screenshot({ path: path.join(screenshotDir, 'f_error.png'), fullPage: true }).catch(() => {})
  } finally {
    const duration = (Date.now() - started) / 1000
    const xmlEsc = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
    const cases = results.map(r => `<testcase classname="dfhis.ui" name="${xmlEsc(r.id)}" time="0">${r.status === 'passed' ? '' : `<failure message="${xmlEsc(r.detail)}">${xmlEsc(r.detail)}</failure>`}</testcase>`).join('\n  ')
    const fails = results.filter(r => r.status !== 'passed').length
    const content = `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="DFHIS-32217" tests="${results.length}" failures="${fails}" errors="0" skipped="0" time="${duration}">\n  ${cases}\n</testsuite>\n`
    fs.writeFileSync(path.join(reportDir, 'results.xml'), content)
    fs.writeFileSync(path.join(networkDir, 'responses.json'), JSON.stringify(responses, null, 2))
    fs.writeFileSync(path.join(networkDir, 'console.json'), JSON.stringify(consoleMessages, null, 2))
    fs.writeFileSync(path.join(reportDir, 'test-results.json'), JSON.stringify({ results, failure: failure ? String(failure.message) : null }, null, 2))
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
  }
  if (failure) throw failure
}
main().catch(e => { console.error(e.stack || e.message); process.exitCode = 1 })
