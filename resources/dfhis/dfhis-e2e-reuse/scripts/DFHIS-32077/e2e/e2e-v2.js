/* eslint-disable */
// DFHIS-32077 开立证明非本人权限 e2e v2（双态 + 路由改写 kaiDanYs 模拟他人开立）
const { chromium } = require('playwright-core')
const path = require('path')
const fs = require('fs')
const PASSWORD = fs.readFileSync(path.join(__dirname, '.password'), 'utf8').trim()
const SUBAPP = 'df-web-menzhenysz'
const PORT = 8020
const SHELL = 'http://192.168.1.151:8015'
const SHOTS = path.join(__dirname, 'shots')
fs.mkdirSync(SHOTS, { recursive: true })
const wait = (ms) => new Promise(r => setTimeout(r, ms))

async function main () {
  const context = await chromium.launchPersistentContext(path.join(SHOTS, '.profile-v2'), {
    channel: 'chrome', headless: true, viewport: { width: 1680, height: 980 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-sandbox']
  })
  const page = context.pages()[0] || await context.newPage()
  page.on('dialog', d => d.accept().catch(() => {}))

  // 拦截开关
  let qxResult = false        // panDuanSanJiQx 返回值（false=严格/无权限；true=宽松/有权限）
  let rewriteKaiDan = true   // 是否把证明列表首行 kaiDanYs 改写为他人
  await page.route('**/quanXianGl/panDuanSanJiQx**', async route => {
    console.log('[route] panDuanSanJiQx →', qxResult)
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ returnCode: 1, returnData: qxResult }) })
  })
  await page.route('**/getListYiLiaoZmsByConditions**', async route => {
    const res = await route.fetch()
    let json = {}
    try { json = await res.json() } catch (e) {}
    if (rewriteKaiDan && Array.isArray(json.returnData) && json.returnData.length > 0) {
      json.returnData = json.returnData.map((row, idx) => idx === 0 ? { ...row, kaiDanYs: 'OTHER_DOC', kaiDanYsXm: '测试他人医生' } : row)
      console.log('[route] getListYiLiaoZmsByConditions 已改写首行 kaiDanYs → 他人')
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
    } else {
      await route.continue()
    }
  })

  // ---- 登录 ----
  await page.goto(SHELL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.evaluate(({ SUBAPP, PORT }) => {
    sessionStorage.setItem('devDebug', 'test')
    sessionStorage.setItem(SUBAPP, `//localhost:${PORT}`)
  }, { SUBAPP, PORT })
  await page.goto(SHELL + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input.form-input[placeholder="请输入账户/账号"]', { timeout: 30000 })
  await page.fill('input.form-input[placeholder="请输入账户/账号"]', 'DBA')
  await page.keyboard.press('Tab')
  await page.waitForTimeout(3500)
  await page.click('input.form-input[placeholder="请选择系统"]')
  await page.waitForSelector('.applicationPop', { timeout: 15000 })
  await page.waitForTimeout(1500)
  await page.evaluate(() => {
    const t = Array.from(document.querySelectorAll('.applicationPop li.app-item')).find(el => (el.innerText || '').includes('门诊医生站'))
    if (t) t.click()
  })
  await page.waitForTimeout(1000)
  await page.fill('input.form-input[type="password"]', PASSWORD)
  await page.click('button:has-text("登 录")').catch(() => page.click('button:has-text("登录")'))
  await page.waitForTimeout(10000)

  // ---- 选择科室（点叶子 SPAN + 确定）----
  await page.waitForFunction(() => (document.body.innerText || '').includes('选择科室'), { timeout: 30000 }).catch(() => {})
  await page.waitForTimeout(2000)
  await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('span, div, p'))
    const targets = all.filter(el => (el.innerText || '').trim() === '康复科门诊')
    const leaf = targets[targets.length - 1]
    if (leaf) leaf.click()
  })
  await wait(800)
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button')).find(el => (el.innerText || '').trim() === '确定' && el.offsetParent !== null)
    if (b) b.click()
  })
  await page.waitForTimeout(7000)
  console.log('URL1:', page.url())

  // ---- 门诊病人列表：勾选状态 + 搜索 ----
  await page.waitForFunction(() => (document.body.innerText || '').includes('病人姓名'), { timeout: 30000 }).catch(() => {})
  await page.waitForTimeout(2000)
  // 勾选全部就诊状态
  await page.evaluate(() => {
    const labels = ['未就诊', '保留中', '检查中', '已完成']
    labels.forEach(lb => {
      const el = Array.from(document.querySelectorAll('label, span')).find(e => (e.innerText || '').trim() === lb && e.offsetParent !== null)
      if (el) el.click()
    })
  })
  await wait(2000)
  // 科室 radio
  await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('label, span')).find(e => (e.innerText || '').trim() === '科室' && e.offsetParent !== null)
    if (el) el.click()
  })
  await wait(2500)
  // 搜索 病人姓名 = 卢洪河
  await page.evaluate(() => {
    const bar = Array.from(document.querySelectorAll('.df-search-bar-item')).find(el => (el.innerText || '').includes('病人姓名'))
    const input = bar && bar.querySelector('input')
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(input, '卢洪河')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
      input.dispatchEvent(new Event('blur', { bubbles: true }))
    }
    return !!input
  })
  await wait(5000)
  const rows1 = await page.evaluate(() => Array.from(document.querySelectorAll('.dx-data-row')).map(el => (el.innerText || '').replace(/\n+/g, ' ').trim()).filter(t => t && t.length > 3).slice(0, 8))
  console.log('ROWS_AFTER_SEARCH:', JSON.stringify(rows1))
  await page.screenshot({ path: path.join(SHOTS, 'v2-1-patient-list.png') })

  // ---- 双击打开患者 ----
  const dbl = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dx-data-row'))
    const target = rows.find(el => (el.innerText || '').includes('卢洪河'))
    if (!target) return { ok: false, rows: rows.length }
    target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    return { ok: true }
  })
  console.log('OPEN_PATIENT:', JSON.stringify(dbl))
  await wait(9000)
  console.log('URL2:', page.url())
  await page.screenshot({ path: path.join(SHOTS, 'v2-2-patient-opened.png') })

  // ---- 点击 开立证明 tab ----
  const tabClick = await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('span, div, li, a'))
    const target = all.find(el => (el.innerText || '').trim() === '开立证明' && el.children.length === 0)
    if (!target) return { ok: false }
    target.click()
    return { ok: true, tag: target.tagName }
  })
  console.log('TAB_CLICK:', JSON.stringify(tabClick))
  await wait(10000)
  console.log('URL3:', page.url())
  await page.screenshot({ path: path.join(SHOTS, 'v2-3-kaiLiZm.png') })

  // ---- Phase A：他人 + 严格（qxResult=false, rewriteKaiDan=true）----
  await page.waitForTimeout(3000)
  const aState = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dx-data-row, [class*=row]')).map(el => (el.innerText || '').replace(/\n+/g, ' ').trim()).filter(t => t && t.length > 5 && t.length < 200).slice(0, 10)
    const btns = Array.from(document.querySelectorAll('button')).map(el => ({ text: (el.innerText || '').trim().slice(0, 6), disabled: el.disabled || (el.className || '').toString().includes('is-disabled') })).filter(b => ['新增', '完成', '删除', '打印', '审签'].includes(b.text))
    const signer = Array.from(document.querySelectorAll('*')).find(el => (el.innerText || '').trim() === '测试他人医生') ? '他人医生签名可见' : '无'
    return { rows, btns, signer }
  })
  console.log('PHASE_A rows:', JSON.stringify(aState.rows))
  console.log('PHASE_A buttons:', JSON.stringify(aState.btns), 'signer:', aState.signer)
  await page.screenshot({ path: path.join(SHOTS, 'v2-4-phaseA-strict-other.png') })

  // ---- Phase B：宽松（store 注入 value=true）----
  const flip = await page.evaluate(() => {
    const QX = '诊断证明_允许修改其他人开立的证明'
    const root = document.querySelector('#app') || document.querySelector('[data-app]')
    const vue = root && root.__vue__
    if (!vue || !vue.$store) return { ok: false }
    const cur = (vue.$store.state.config.sanJiQxList || []).filter(q => q.key !== QX)
    vue.$store.commit('config/SET_SAN_JI_QUAN_XIAN_LIST', cur.concat([{ key: QX, value: true }]))
    return { ok: true }
  })
  console.log('PHASE_B_FLIP:', JSON.stringify(flip))
  await wait(1500)
  const bState = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button')).map(el => ({ text: (el.innerText || '').trim().slice(0, 6), disabled: el.disabled || (el.className || '').toString().includes('is-disabled') })).filter(b => ['新增', '完成', '删除', '打印', '审签'].includes(b.text))
    return { btns }
  })
  console.log('PHASE_B buttons:', JSON.stringify(bState.btns))
  await page.screenshot({ path: path.join(SHOTS, 'v2-5-phaseB-loose-other.png') })

  // ---- Phase C：本人 + 严格（回写 kaiDanYs，重新进入页面）----
  rewriteKaiDan = false
  qxResult = false
  // 关闭当前患者 tab / 重新打开以重新拉取列表（走 /apps/04 重载子应用）
  await page.goto(SHELL + '/apps/04/mzBingRenLb', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {})
  await wait(10000)
  console.log('URL4:', page.url())
  const dbl2 = await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dx-data-row'))
    const target = rows.find(el => (el.innerText || '').includes('卢洪河'))
    if (!target) return { ok: false, rows: rows.length }
    target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    return { ok: true }
  })
  console.log('OPEN_PATIENT_AGAIN:', JSON.stringify(dbl2))
  await wait(9000)
  await page.evaluate(() => {
    const all = Array.from(document.querySelectorAll('span, div, li, a'))
    const target = all.find(el => (el.innerText || '').trim() === '开立证明' && el.children.length === 0)
    if (target) target.click()
  })
  await wait(10000)
  const cState = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button')).map(el => ({ text: (el.innerText || '').trim().slice(0, 6), disabled: el.disabled || (el.className || '').toString().includes('is-disabled') })).filter(b => ['新增', '完成', '删除', '打印', '审签'].includes(b.text))
    return { btns }
  })
  console.log('PHASE_C buttons:', JSON.stringify(cState.btns))
  await page.screenshot({ path: path.join(SHOTS, 'v2-6-phaseC-own-strict.png') })

  await context.close()
}
main().catch(e => { console.log('E2E_FAIL', String(e).slice(0, 800)); process.exit(1) })
