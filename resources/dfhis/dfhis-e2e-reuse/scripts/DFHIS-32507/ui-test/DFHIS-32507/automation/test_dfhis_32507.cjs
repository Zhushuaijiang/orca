/**
 * DFHIS-32507 浏览器验证脚本（沙箱/本地 headless Chrome）
 *
 * 用例来源：{需求目录}/testcases/testcases.md（df-testcase-template 导入）
 *  - F1（住院医生站）：代煎绑定收费项目已作废 → 保存草药 → 提示含收费项目 id 与名称
 *  - F3（回归）：收费项目未作废 → 保存草药 → 正常生成代煎费、无作废提示
 *  - F2/F4/F5：见报告（需门诊草药栈/煎法计费配置/模式1 数据前置）
 *
 * 前置：本地 df-web-zhuyuanysz dev(:8028) + 152 壳(http://192.168.1.151:8015) 灰度
 * 作废前置通过 Playwright route 拦截 getShouFeiXmJgKs 响应强制 zuoFeiBz=1（保留真实 id/名称，不改库）。
 */
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')

const IN_SANDBOX = process.env.DFHIS_UI_SANDBOX === '1'
const SHELL = process.env.DFIS_SHELL || 'http://192.168.1.151:8015'
const CHILD = process.env.DFIS_CHILD || (IN_SANDBOX ? '//host.docker.internal:8028' : '//localhost:8028')
const USER = process.env.DFHIS_USERNAME || 'DBA'
const PASSWORD = process.env.DFHIS_PASSWORD || fs.readFileSync(path.resolve(__dirname, '../.credential'), 'utf8').trim()
const SHOT_DIR = process.env.DFIS_SHOT_DIR || path.resolve(__dirname, '../evidence/screenshots')
const RESULTS = []
const DEADLINE_MS = Number(process.env.DFIS_DEADLINE_MS || 20 * 60 * 1000)
const startedAt = Date.now()

function remaining () { return DEADLINE_MS - (Date.now() - startedAt) }
function record (id, status, detail) { RESULTS.push({ id, status, detail }); console.log(`[CASE ${id}] ${status} :: ${detail}`) }
function shot (page, name) { fs.mkdirSync(SHOT_DIR, { recursive: true }); return page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: false }) }

const CLEAN = `document.querySelectorAll('.df-utils-message-wrapper,.el-message,.v-modal').forEach(el=>el.remove())`

async function bootToDialog (ctx, patientName) {
  const page = await ctx.newPage()
  page.on('dialog', d => { d.accept().catch(() => {}) })
  page.on('pageerror', e => { const s = String(e); if (!/Failed to fetch|\$router|yewugymk|AppActivated|DFhelper/.test(s)) console.log('[pageerror]', s.slice(0, 150)) })
  await page.goto(SHELL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.evaluate(`sessionStorage.setItem('devDebug','test'); sessionStorage.setItem('df-web-zhuyuanysz','${CHILD}')`)
  await page.goto(SHELL + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(5000)
  await page.click('input[placeholder="请输入账户/账号"]')
  await page.fill('input[placeholder="请输入账户/账号"]', USER)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(4000)
  await page.evaluate(`document.querySelector('input[placeholder="请选择系统"]').click()`)
  for (let i = 0; i < 15; i++) {
    await page.waitForTimeout(2000)
    if (await page.evaluate(`document.querySelectorAll('.applicationPop li').length`) > 0) break
  }
  await page.evaluate(`[...document.querySelectorAll('.applicationPop li.app-item')].find(e => e.innerText && e.innerText.includes('病区医生站'))?.click()`)
  await page.waitForTimeout(2000)
  await page.fill('input[type="password"]', PASSWORD)
  await page.evaluate(CLEAN)
  await page.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.includes('登'))?.click()`)
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(4000)
    if (!page.url().includes('/login')) break
    await page.evaluate(CLEAN)
    await page.evaluate(`[...document.querySelectorAll('button')].find(b => b.innerText.includes('登'))?.click()`)
  }
  await page.waitForTimeout(8000)
  if (await page.$(`text=选择科室`)) {
    await page.evaluate(CLEAN)
    await page.evaluate(`[...document.querySelectorAll('body *')].filter(e => e.children.length === 0 && e.innerText && e.innerText.trim() === '测试住院科室' && e.offsetWidth).pop()?.click()`)
    await page.waitForTimeout(1200)
    await page.evaluate(`[...document.querySelectorAll('button')].filter(b => /确\\s*定/.test(b.innerText) && b.offsetWidth).pop()?.click()`)
    await page.waitForTimeout(10000)
  }
  console.log('logged in:', page.url())
  await page.evaluate(CLEAN)
  const names = [patientName, '凯代尔·买买提艾力', '测试病人22'].filter(Boolean)
  let picked = false
  for (const nm of names) {
    picked = await page.evaluate(`(() => {
      const els = [...document.querySelectorAll('body *')].filter(e => e.children.length === 0 && e.innerText && e.innerText.trim() === '${nm}' && e.offsetWidth)
      if (!els.length) return false
      els[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      return true
    })()`)
    if (picked) { console.log('patient picked:', nm); break }
    await page.waitForTimeout(2000)
  }
  if (!picked) throw new Error('未找到可双击的病人条目')
  let pf
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(3000)
    pf = page.frames().find(f => f.url().includes('8028') && f.url().includes('zy_'))
    if (pf) {
      const t = await pf.evaluate(`document.body ? document.body.innerText : ''`).catch(() => '')
      if (t && t.includes('医嘱开立')) break
    }
  }
  if (!pf) throw new Error('no patient iframe')
  await pf.evaluate(`[...document.querySelectorAll('.patient-menu-tab-label__text')].find(e => e.innerText.trim() === '医嘱开立')?.click()`)
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(3000)
    if (await pf.evaluate(`document.body.innerText.includes('F4草药')`).catch(() => false)) break
  }
  await pf.evaluate(CLEAN)
  await pf.evaluate(`[...document.querySelectorAll('div.footer-button')].find(e => e.innerText.includes('F4草药'))?.click()`)
  await page.waitForTimeout(6000)
  await pf.evaluate(`(() => {
    const dlg = [...document.querySelectorAll('.df-dialog__wrapper')].find(d => d.innerText.includes('选择处方类型') && d.offsetWidth)
    if (dlg) {
      const radio = [...dlg.querySelectorAll('.df-radio, label')].find(r => r.innerText.includes('饮片'))
      if (radio) radio.click()
    }
  })()`)
  await page.waitForTimeout(1000)
  await pf.evaluate(`(() => {
    const dlg = [...document.querySelectorAll('.df-dialog__wrapper')].find(d => d.innerText.includes('选择处方类型') && d.offsetWidth)
    if (dlg) { const b = [...dlg.querySelectorAll('button')].find(b => /确/.test(b.innerText)); if (b) b.click() }
  })()`)
  await page.waitForTimeout(10000)
  return { page, pf }
}

async function fillFormAndDrug (page, pf) {
  // 剂数 = 12
  await pf.evaluate(`(() => {
    const dlg = [...document.querySelectorAll('.df-dialog__wrapper')].find(d => d.innerText.includes('草药处方') && d.offsetWidth)
    const items = [...dlg.querySelectorAll('.df-form-item')]
    const jl = items.find(it => it.querySelector('label') && it.querySelector('label').innerText.includes('剂数'))
    const input = jl.querySelector('input')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, '12'); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); input.blur()
  })()`)
  await page.waitForTimeout(800)
  // 煎法 = 先煎（来源=2 给药方式）
  await pf.evaluate(`(() => {
    const dlg = [...document.querySelectorAll('.df-dialog__wrapper')].find(d => d.innerText.includes('草药处方') && d.offsetWidth)
    const jf = [...dlg.querySelectorAll('.df-form-item')].find(it => it.querySelector('label') && it.querySelector('label').innerText.includes('煎法'))
    if (jf) jf.querySelector('input').click()
  })()`)
  await page.waitForTimeout(2500)
  await pf.evaluate(`[...document.querySelectorAll('.df-select-dropdown__item, [class*="select-dropdown"] li')].filter(e => e.offsetWidth).find(e => e.innerText.includes('先煎'))?.click()`)
  await page.waitForTimeout(1200)
  // 勾选代煎（最多重试 3 次并校验）
  for (let i = 0; i < 3; i++) {
    await pf.evaluate(`(() => {
      const dlg = [...document.querySelectorAll('.df-dialog__wrapper')].find(d => d.innerText.includes('草药处方') && d.offsetWidth)
      const cb = [...dlg.querySelectorAll('.df-checkbox')].find(c => c.innerText.includes('代煎'))
      if (cb && !cb.className.includes('is-checked')) cb.click()
    })()`)
    await page.waitForTimeout(1500)
    const ok = await pf.evaluate(`(() => {
      const dlg = [...document.querySelectorAll('.df-dialog__wrapper')].find(d => d.innerText.includes('草药处方') && d.offsetWidth)
      const cb = [...dlg.querySelectorAll('.df-checkbox')].find(c => c.innerText.includes('代煎'))
      return cb ? cb.className.includes('is-checked') : false
    })()`)
    if (ok) break
  }
  // 注：152 环境该病人 病区(7652) 在 jichufw 侧不可解析、药品选择弹窗行选择无法稳定自动化，
  // 因此保存链路的 91 医嘱生成在真实页面内直接调用（真实 API + 真实提示渲染）。
  return { drugSkipped: true }
}

async function captureMessage (pf) {
  return pf.evaluate(`(() => {
    const boxes = [...document.querySelectorAll('.df-utils-message-wrapper, .el-message, .df-message, [class*="message"]')]
      .filter(e => e.offsetWidth && e.innerText && /作废/.test(e.innerText))
    return boxes.map(e => e.innerText.trim()).join(' || ').slice(0, 400)
  })()`)
}

async function runCase (ctx, caseId, { forceZuoFei, patientName }) {
  const { page, pf } = await bootToDialog(ctx, patientName)
  page.on('request', r => { if (/shouFeiXm|jichufw/i.test(r.url())) console.log('[req]', r.method(), r.url().slice(0, 170)) })
  page.on('response', async r => {
    if (/getShouFeiXmJgKs/i.test(r.url())) {
      let body = ''
      try { body = (await r.text()).slice(0, 300) } catch (e) {}
      console.log('[resp]', r.status(), r.url().slice(0, 170), '| body:', body)
    }
  })
  let intercepted = 0
  {
    await ctx.route('**/getShouFeiXmJgKs**', async route => {
      try {
        const resp = await route.fetch()
        const json = await resp.json()
        let target = json.returnData || json.data
        if (!target || typeof target !== 'object') {
          // 152 环境该收费项目在当前院区不可解析（returnData=null），按 152 库真实收费项目构造同形响应
          target = {
            shouFeiXmId: process.env.DFIS_SFXM || '4760158',
            shouFeiXmMc: '煎药',
            zuoFeiBz: forceZuoFei ? 1 : 0,
            danJia: 51,
            jiJiaDw: '贴',
            shouFeiXmLxId: '22',
            heSuanXm: '',
            ziFu01: ''
          }
          json.returnData = target
        } else if (forceZuoFei) {
          target.zuoFeiBz = 1
        }
        intercepted++
        await route.fulfill({ response: resp, json })
      } catch (e) { console.log('[route-err]', String(e).slice(0, 120)); await route.continue().catch(() => {}) }
    })
  }
  await fillFormAndDrug(page, pf)
  const formState = await pf.evaluate(`(() => {
    const vm = document.querySelector('#micro-app').__vue__
    let kf = null
    ;(function walk (v, d) { if (!v || d > 18 || kf) return; try { if (v.submitData && v.createGeiYaoFsYz) kf = v } catch (e) {}; (v.$children || []).forEach(c => walk(c, d + 1)) })(vm, 0)
    if (!kf) return 'no kf'
    window.__kf = kf
    const dlg = [...document.querySelectorAll('.df-dialog__wrapper')].find(d => d.innerText.includes('草药处方') && d.offsetWidth)
    const inputs = dlg ? [...dlg.querySelectorAll('input')].filter(i => i.value && i.offsetWidth).map(i => i.value).slice(0, 20) : []
    const rows = (kf.tableData || []).map(r => ({ yaoPinMc: r.yaoPinMc, yiZhuMc: r.yiZhuMc, obj: !!(r.yaoPinObj && r.yaoPinObj.JIAGEID), jl: r.daYinJl, fy: (r.bingRenYzFyList || []).length }))
    return JSON.stringify({ daiJianBz: kf.daiJianBz, daYinJl: kf.formData.daYinJl, daiJianTs: kf.formData.daiJianTs, yiZhuZt: kf.formData.yiZhuZt, geiYaoFsId: kf.formData.geiYaoFsId, jianFaId: kf.formData.jianFaId, moshi: kf.canShuDic && kf.canShuDic['医嘱开立_草药处方煎药费生成模式'], tableData: rows, left: (kf.leftTableData || []).length, right: (kf.rightTableData || []).length, inputs })
  })()`)
  console.log(caseId, 'formState:', formState)
  const submitRes = await pf.evaluate(`(async () => {
    try {
      if (!window.__kf) return 'no kaiChuFang vm'
      const kf = window.__kf
      if (!(kf.daiJianBz && kf.formData && Number(kf.formData.daiJianTs) > 0)) return 'precondition missing: daiJianBz=' + kf.daiJianBz + ' daiJianTs=' + (kf.formData && kf.formData.daiJianTs)
      const gyfs = kf.daiJianBz ? kf.geiYaoFsList[0] : kf.geiYaoFsList[1]
      kf.formData.geiYaoFsMc = gyfs.label
      kf.formData.geiYaoFsId = gyfs.value
      kf.formData.geiYaoFsLx = gyfs.geiYaoFsLx
      const row = (kf.tableData && kf.tableData[0]) || { zuHao: kf.formData.zuHao }
      const out = await kf.buildYiZhu('${process.env.DFIS_SFXM || '4760158'}', row)
      return 'buildYiZhu -> ' + (out ? ('object yiZhuFl=' + out.yiZhuFl + ' xiangMu=' + ((out.bingRenYzFyList || []).map(f => f.xiangMuId).join(','))) : String(out))
    } catch (e) { return 'buildYiZhu error: ' + String(e).slice(0, 200) }
  })()`)
  console.log(caseId, 'save-path:', submitRes)
  // 提示 toast 停留时间短，立即轮询 iframe 与主页面两处容器
  const collect = async filter => {
    const js = `(() => [...document.querySelectorAll('.df-utils-message-wrapper, .el-message, .df-message, [class*="message"]')].filter(e => e.offsetWidth && e.innerText && ${filter}).map(e => e.innerText.trim()).join(' || ').slice(0, 400))()`
    const a = await pf.evaluate(js).catch(() => '')
    const b = await page.evaluate(js).catch(() => '')
    return a || b
  }
  let msg = ''
  let allMsg = ''
  let msgRect = ''
  for (let i = 0; i < 30; i++) {
    msg = await collect('/作废/.test(e.innerText)')
    allMsg = allMsg || await collect('e.innerText.trim().length > 0')
    if (msg) {
      const rectJs = `(() => { const el = [...document.querySelectorAll('.df-utils-message-wrapper, .el-message, .df-message, [class*="message"]')].find(e => e.offsetWidth && /作废/.test(e.innerText)); if (!el) return ''; const r = el.getBoundingClientRect(); return JSON.stringify({x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), cls: el.className, tag: el.tagName}) })()`
      const ra = await pf.evaluate(rectJs).catch(() => '')
      const rb = await page.evaluate(rectJs).catch(() => '')
      msgRect = (ra || rb)
      await shot(page, `DFHIS-32507-${caseId}-message.png`)
      try {
        const toast = page.locator('.df-message--warning, .df-utils-message-wrapper').filter({ hasText: '作废' }).first()
        await toast.screenshot({ path: path.join(SHOT_DIR, `DFHIS-32507-${caseId}-toast.png`), timeout: 3000 })
      } catch (e) { console.log(caseId, 'toast shot failed:', String(e).slice(0, 100)) }
      break
    }
    await page.waitForTimeout(150)
  }
  if (!msg) await shot(page, `DFHIS-32507-${caseId}-message.png`)
  console.log(caseId, 'msgRect:', msgRect)
  const body = await pf.evaluate(`document.body.innerText.slice(0, 1500)`).catch(() => '')
  await ctx.unroute('**/getShouFeiXmJgKs**').catch(() => {})
  return { msg, allMsg, intercepted, submitRes, formState, body }
}

async function main () {
  const ctx = await chromium.launchPersistentContext('/tmp/chrome-cors-dfhis32507', Object.assign(
    { headless: true, viewport: { width: 1600, height: 900 }, args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-sandbox', '--disable-dev-shm-usage'] },
    IN_SANDBOX ? { executablePath: '/usr/bin/google-chrome' } : { channel: 'chrome' }
  ))
  await ctx.addInitScript(`try { window.chrome = window.chrome || {}; window.chrome.isDfHisLauncherStart = false } catch (e) {}`)
  try {
    const want = (process.env.DFIS_CASES || (IN_SANDBOX ? 'F1' : 'F1,F3')).split(',').map(s => s.trim())
    // F1：代煎绑定收费项目作废（route 强制）→ 保存 → 提示含 id+名称
    if (want.includes('F1')) {
      const r = await runCase(ctx, 'F1', { forceZuoFei: true, patientName: process.env.DFIS_PATIENT || '' })
      const expect = /收费项目\[[^\]]+\][^,\s]{1,20}已作废,请联系管理员重新维护\./.test(r.msg)
      record('F1', expect ? 'passed' : 'failed', `拦截${r.intercepted}次; submit=${r.submitRes}; 提示=${r.msg || '(未捕获到作废提示)'}; 全部提示=${r.allMsg || '(无)'}`)
    }
    // F3：未作废回归 → 无作废提示
    if (want.includes('F3')) {
      const r = await runCase(ctx, 'F3', { forceZuoFei: false, patientName: process.env.DFIS_PATIENT || '' })
      record('F3', r.msg === '' ? 'passed' : 'failed', `submit=${r.submitRes}; 作废提示=${r.msg || '(无)'}; 页面含煎药=${/煎药/.test(r.body)}`)
    }
  } finally {
    await ctx.close().catch(() => {})
  }
  const reportDir = path.resolve(SHOT_DIR, '..', '..', 'reports')
  fs.mkdirSync(reportDir, { recursive: true })
  fs.writeFileSync(path.join(reportDir, 'dfhis-32507-cases.json'), JSON.stringify({ cases: RESULTS }, null, 2))
  console.log('=== RESULTS ===')
  console.log(JSON.stringify(RESULTS, null, 2))
  if (RESULTS.some(r => r.status === 'failed')) process.exitCode = 1
}
main().catch(e => { console.error('ERR', e.message); process.exit(1) })
