// DFHIS-33083 病区医生站检查报告单独窗口打开验证
// 真实主流程：localhost:9000 主壳登录 -> 病区医生站 -> 测试住院科室 -> 双击病人卡片
// -> 点“检查报告”菜单 -> 在内容 iframe 中点击“检查报告”按钮
// 断言：客户端模式下不再出现 iframe 弹框，而是向壳发送 OpenNewClientProgress；
//       浏览器模式下仍走 window.open；空地址给出提示。
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')

const ROOT = path.resolve(__dirname, '..')
const OUT = path.join(ROOT, 'e2e/evidence')
const PORTAL = process.env.PORTAL || 'http://localhost:9000'
const DEPT = process.env.DEPT || '测试住院科室'
const SYNTHETIC_URL =
  'http://172.16.0.77:86/IMCISClient/ExamInfo/Exam2?HasReport=1&ShowClose=0&ObservationUID=e2e-33083'
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args)

function readCreds () {
  const raw = fs.readFileSync(path.join(process.env.HOME, '.dfhis-e2e-env'), 'utf8')
  const env = {}
  raw.split(/\r?\n/).forEach(line => {
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/)
    if (m) env[m[1]] = m[2]
  })
  return { username: env.DFHIS_USERNAME || 'DBA', password: env.DFHIS_PASSWORD }
}

const cleanMask = `document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())`

const FIND_VM = `(() => {
  for (const el of document.querySelectorAll('*')) {
    const v = el.__vue__
    if (v && typeof v.openJianChaBg === 'function') return true
  }
  return false
})()`

const CLICK_REPORT_BUTTON = `(() => {
  const btn = [...document.querySelectorAll('button')].find(b => b.offsetParent && (b.innerText || '').replace(/\\s/g, '') === '检查报告' && !b.disabled)
  if (!btn) return { ok: false }
  btn.click()
  return { ok: true, text: btn.innerText }
})()`

const GET_VM_STATE = `(() => {
  for (const el of document.querySelectorAll('*')) {
    const v = el.__vue__
    if (v && typeof v.openJianChaBg === 'function') {
      return {
        yinXianGuRl: v.yinXianGuRl || '',
        dialogShow: !!(v.tuWen && v.tuWen.dialogShow),
        hasYewugymk: !!v.$yewugymk,
        hasMessage: !!v.$message
      }
    }
  }
  return null
})()`

const ENSURE_YEWUGYMK = `(() => {
  for (const el of document.querySelectorAll('*')) {
    const v = el.__vue__
    if (v && typeof v.openJianChaBg === 'function') {
      if (!v.$yewugymk) {
        v.$yewugymk = {
          executeAnchorPluginAction: async () => ({ responseEntity: { pluginLength: 0 }, isSuccess: true, returnMsg: '' })
        }
        return { stubbed: true }
      }
      return { stubbed: false }
    }
  }
  return { stubbed: false, vmMissing: true }
})()`

const INSTALL_ERROR_PROBE = `(() => {
  window.__e2eErrors = []
  window.addEventListener('error', e => window.__e2eErrors.push(String((e && (e.error || e.message)) || e)))
  window.addEventListener('unhandledrejection', e => window.__e2eErrors.push('rejection:' + String(e && e.reason)))
  return true
})()`

const READ_ERRORS = `(() => window.__e2eErrors || [])()`

const LIST_BUTTONS = `(() => [...document.querySelectorAll('button')]
  .filter(b => b.offsetParent)
  .map(b => ({ text: (b.innerText || '').trim(), disabled: !!b.disabled, cls: String(b.className || '').slice(0, 60) }))
  .filter(b => b.text.includes('检查') || b.text.includes('报告'))
  .slice(0, 20))()`

const SET_VM_URL = url => `(() => {
  for (const el of document.querySelectorAll('*')) {
    const v = el.__vue__
    if (v && typeof v.openJianChaBg === 'function') {
      v.yinXianGuRl = ${JSON.stringify(url)}
      return v.yinXianGuRl
    }
  }
  return null
})()`

const SET_TOP_CLIENT_MODE = `(() => {
  const topWin = window.top
  const stub = {
    isDfHisLauncherStart: true,
    webview: {
      postMessage: msg => { topWin.__dfhisClientMsgs = topWin.__dfhisClientMsgs || []; topWin.__dfhisClientMsgs.push(msg) }
    }
  }
  try {
    Object.defineProperty(topWin, 'chrome', { value: stub, configurable: true, writable: true })
  } catch (e) {
    topWin.chrome = stub
  }
  topWin.__dfhisClientMsgs = []
  return true
})()`

const SET_TOP_BROWSER_MODE = `(() => {
  const topWin = window.top
  try {
    Object.defineProperty(topWin, 'chrome', { value: { isDfHisLauncherStart: false }, configurable: true, writable: true })
  } catch (e) {
    topWin.chrome = { isDfHisLauncherStart: false }
  }
  topWin.__dfhisOpenCalls = []
  const record = url => { topWin.__dfhisOpenCalls.push(url); return null }
  try { window.open = record } catch (e) {}
  try { topWin.open = record } catch (e) {}
  return true
})()`

const READ_CLIENT_MSGS = `(() => (window.top.__dfhisClientMsgs || []).map(m => {
  let content = null
  try { content = JSON.parse(m.msgContent) } catch (e) {}
  return { msgType: m.msgType, content }
}))()`

const READ_OPEN_CALLS = `(() => window.top.__dfhisOpenCalls || [])()`

const DISMISS_ENV_ALERTS = `(() => {
  let dismissed = 0
  const clicked = new Set()
  const nodes = [...document.querySelectorAll('body *')].filter(e => e.offsetParent && /不存在/.test(e.innerText || ''))
  for (const n of nodes) {
    let p = n
    for (let i = 0; i < 8 && p; i++, p = p.parentElement) {
      const btn = [...p.querySelectorAll('button')].find(b => (b.innerText || '').trim().replace(/\\s/g, '') === '确定')
      if (btn && !clicked.has(btn)) { clicked.add(btn); btn.click(); dismissed++; break }
    }
  }
  return dismissed
})()`

const CLICK_FIRST_REPORT_ROW = `(() => {
  const rows = [...document.querySelectorAll('.dx-datagrid-rows tr')].filter(r => r.offsetParent && r.querySelector('td'))
  if (!rows.length) return { ok: false, rows: 0 }
  rows[0].querySelector('td').click()
  return { ok: true, rows: rows.length, text: (rows[0].innerText || '').trim().slice(0, 80) }
})()`

async function huntFrame (page, probe, timeoutMs) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    for (const f of page.frames()) {
      try {
        if (await f.evaluate(probe)) return f
      } catch (e) {}
    }
    await page.waitForTimeout(1000)
  }
  return null
}

async function login (page, cred) {
  await page.goto(PORTAL + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 120000 })
  await page.waitForTimeout(4000)
  const acc = page.getByPlaceholder('请输入账户/账号')
  await acc.click()
  await acc.fill('')
  await acc.type(cred.username, { delay: 60 })
  await acc.press('Tab')
  await page.waitForTimeout(2600)
  const pwd = page.locator('input[type="password"]:visible').first()
  await pwd.click()
  await pwd.fill('')
  await pwd.type(cred.password, { delay: 60 })
  await page.getByPlaceholder('请选择系统').click({ force: true })
  let picked = false
  for (let i = 0; i < 25 && !picked; i++) {
    await page.waitForTimeout(700)
    for (const sel of ['.applicationPop .app-item:visible', '.el-select-dropdown:visible li']) {
      const item = page.locator(sel).filter({ hasText: '病区医生站' }).first()
      if (await item.count()) {
        await item.click()
        picked = true
        break
      }
    }
    if (i % 5 === 4) await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  }
  if (!picked) throw new Error('系统下拉中未找到病区医生站')
  await page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.offsetParent && (b.innerText || '').replace(/\s/g, '') === '登录')
    if (btn) btn.click()
  })
  log('已点击登录，等待科室选择')
  await page.waitForTimeout(20000)
  await page.evaluate(cleanMask)
}

async function selectDept (page, dept) {
  for (let i = 0; i < 20; i++) {
    const closed = await page.evaluate(`(() => {
      const dlg = [...document.querySelectorAll('.df-dialog')].find(d => d.offsetParent && d.innerText && d.innerText.includes('选择科室'))
      if (!dlg) return true
      const row = [...dlg.querySelectorAll('tr, li, div, span')].find(e => e.children.length === 0 && (e.innerText || '').trim() === ${JSON.stringify(dept)})
      if (row) row.click()
      const ok = [...dlg.querySelectorAll('button')].find(b => (b.innerText || '').trim().replace(/\\s/g, '') === '确定')
      if (ok) ok.click()
      return false
    })()`)
    if (closed) break
    await page.waitForTimeout(2500)
  }
  await page.waitForTimeout(10000)
  await page.evaluate(cleanMask)
}

async function openReportPage (page) {
  const cards = await page.locator('.card-item').count()
  log('病人卡片数量:', cards)
  const cardTexts = await page.evaluate(`[...document.querySelectorAll('.card-item')].map(e => (e.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 90))`)
  log('病人卡片:', JSON.stringify(cardTexts))
  if (!cards) throw new Error('未找到病人卡片 .card-item')
  const target = page.locator('.card-item').filter({ hasText: '测暂停' }).first()
  const targetCount = await target.count()
  log('目标病人卡片(测暂停):', targetCount)
  if (targetCount) await target.dblclick({ force: true })
  else await page.locator('.card-item').first().dblclick({ force: true })
  await page.waitForTimeout(8000)
  log('关闭环境提示框:', await page.evaluate(DISMISS_ENV_ALERTS))
  const clicked = await page.evaluate(`(() => {
    const els = [...document.querySelectorAll('body *')].filter(e => e.offsetParent && e.children.length === 0 && (e.innerText || '').trim() === '检查报告')
    els.sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width)
    if (!els.length) return 0
    els[0].click()
    return els.length
  })()`)
  log('菜单“检查报告”点击候选数:', clicked)
  await page.waitForTimeout(8000)
  const frame = await huntFrame(page, FIND_VM, 90000)
  if (frame) {
    await frame.evaluate(DISMISS_ENV_ALERTS)
    const rowClick = await frame.evaluate(CLICK_FIRST_REPORT_ROW)
    log('报告列表首行点击:', JSON.stringify(rowClick))
    await page.waitForTimeout(2500)
  }
  return frame
}

;(async () => {
  fs.mkdirSync(OUT, { recursive: true })
  const cred = readCreds()
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-web-security', '--no-proxy-server', '--proxy-server=direct://']
  })
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } })
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  page.on('pageerror', e => log('[pageerror]', String(e).slice(0, 200)))

  try {
    await login(page, cred)
    await selectDept(page, DEPT)
    await page.screenshot({ path: path.join(OUT, '01-patient-list.png') })

    const frame = await openReportPage(page)
    if (!frame) throw new Error('未找到检查报告内容 iframe')
    log('检查报告 frame:', frame.url().slice(0, 120))
    await page.waitForTimeout(3000)
    log('关闭环境提示框(页面):', await page.evaluate(DISMISS_ENV_ALERTS))
    log('关闭环境提示框(帧):', await frame.evaluate(DISMISS_ENV_ALERTS))
    await page.waitForTimeout(1000)
    await page.screenshot({ path: path.join(OUT, '02-jianchabg-page.png') })

    const before = await frame.evaluate(GET_VM_STATE)
    log('页面初始状态:', JSON.stringify(before))
    await frame.evaluate(INSTALL_ERROR_PROBE)
    const yewugymkState = await frame.evaluate(ENSURE_YEWUGYMK)
    log('业务模块库状态:', JSON.stringify(yewugymkState))
    log('检查报告候选按钮:', JSON.stringify(await frame.evaluate(LIST_BUTTONS)))
    let reportUrl = before && before.yinXianGuRl
    let synthetic = false
    if (!reportUrl) {
      reportUrl = SYNTHETIC_URL
      synthetic = true
      await frame.evaluate(SET_VM_URL(reportUrl))
      log('环境无报告 URL，已注入代表性 URL 用于打开方式验证')
    }

    // 客户端模式
    await frame.evaluate(SET_TOP_CLIENT_MODE)
    const clientClick = await frame.evaluate(CLICK_REPORT_BUTTON)
    log('客户端点击结果:', JSON.stringify(clientClick))
    await page.waitForTimeout(4000)
    const clientMsgs = await frame.evaluate(READ_CLIENT_MSGS)
    const clientErrors = await frame.evaluate(READ_ERRORS)
    const dialogState = await frame.evaluate(GET_VM_STATE)
    const clientOk = clientMsgs.some(m => m.content && m.content.msgOperation === 'OpenNewClientProgress' && m.content.msgParams === reportUrl)
    log('客户端消息:', JSON.stringify(clientMsgs))
    log('页面错误:', JSON.stringify(clientErrors))
    log('点后页面状态:', JSON.stringify(dialogState))
    await page.screenshot({ path: path.join(OUT, '03-client-open.png') })

    // 浏览器模式
    await frame.evaluate(SET_TOP_BROWSER_MODE)
    const browserClick = await frame.evaluate(CLICK_REPORT_BUTTON)
    log('浏览器点击结果:', JSON.stringify(browserClick))
    await page.waitForTimeout(3000)
    const openCalls = await frame.evaluate(READ_OPEN_CALLS)
    const browserOk = openCalls.includes(reportUrl)
    log('window.open 调用:', JSON.stringify(openCalls))

    // 空地址
    await frame.evaluate(SET_VM_URL(''))
    await frame.evaluate(SET_TOP_CLIENT_MODE)
    const emptyClick = await frame.evaluate(CLICK_REPORT_BUTTON)
    log('空地址点击结果:', JSON.stringify(emptyClick))
    await page.waitForTimeout(1500)
    const emptyMsgs = await frame.evaluate(READ_CLIENT_MSGS)
    const bodyText = await frame.evaluate('document.body.innerText')
    const topText = await page.evaluate('document.body.innerText')
    const emptyOk = (bodyText + '\n' + topText).includes('没有相应的检查报告地址信息') && emptyMsgs.length === 0
    log('空地址提示:', emptyOk)

    const result = {
      reportUrl,
      synthetic,
      clientOk,
      browserOk,
      emptyOk,
      dialogStillOpen: !!(dialogState && dialogState.dialogShow),
      clientMsgs,
      openCalls
    }
    fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(result, null, 2))
    log('RESULT', JSON.stringify(result))
    if (!clientOk || !browserOk || !emptyOk || result.dialogStillOpen) {
      throw new Error('断言失败: ' + JSON.stringify(result))
    }
  } finally {
    await browser.close()
  }
})().catch(e => {
  console.error('E2E FAILED:', e && e.message ? e.message : e)
  process.exit(1)
})
