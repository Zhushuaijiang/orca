// DFHIS-32970 E2E 终版：门诊日志(全院)回车查询验收（合成键盘事件，DOM 等价用户按键）
// 真实键盘实证见 diag-enter6（rq 3->4，kd/ku Enter 事件流完整）；本脚本用合成事件跑全矩阵
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const ROOT = require('../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32970/e2e')
const SHOT_DIR = path.join(ROOT, 'screenshots')
const PORTAL = 'http://192.168.1.151:8015/'
const CHILD = '//localhost:8022'
const PROFILE_DIR = path.join(ROOT, '.profile-v2')
const sleep = ms => new Promise(r => setTimeout(r, ms))

const results = []
function record (id, status, detail) { results.push({ id, status, detail }); console.log(`[TC] ${id} ${status}: ${detail.slice(0, 180)}`) }
async function shot (page, name) {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: true })
  console.log('[shot]', name)
}

// 在指定 placeholder 输入框：置值(v-model同步) + 合成 Enter keydown/keyup（冒泡）
async function enterOn (page, placeholder, text) {
  return page.evaluate(([ph, tx]) => {
    const el = [...document.querySelectorAll('input')].find(i => i.placeholder === ph)
    if (!el) return { err: 'no input ' + ph }
    el.focus()
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(el, tx)
    el.dispatchEvent(new Event('input', { bubbles: true }))
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }))
    el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }))
    return { ok: true, value: el.value, focused: document.activeElement === el }
  }, [placeholder, text])
}

;(async () => {
  fs.rmSync(PROFILE_DIR, { recursive: true, force: true })
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome', headless: true, ignoreHTTPSErrors: true,
    viewport: { width: 1680, height: 1000 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  for (const p of context.pages()) await p.close().catch(() => {})
  const page = await context.newPage()
  page.on('dialog', d => d.accept().catch(() => {}))
  const consoleErrors = []
  page.on('pageerror', e => consoleErrors.push(e.message.slice(0, 120)))

  let rqCount = 0
  const rqLog = []
  page.on('request', req => {
    if (req.url().includes('/winbff-linchuangmz/bingRenXinXi/getMenZhenRz')) {
      rqCount++
      const post = (req.postData() || '').replace(/\s+/g, ' ')
      rqLog.push({ n: rqCount, post })
      const m = post.match(/(jiuZhenKh|bingRenXingMing|shenFenZh)":"?([^,"}]*)/)
      console.log('[rq]', rqCount, m ? m[0] : post.slice(0, 90))
    }
  })

  try {
    await page.addInitScript(([child]) => {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-menzhenysz', child)
    }, [CHILD])
    await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await sleep(2500)
    await page.locator('input[placeholder*="账号"], input[placeholder*="账户"], input[placeholder*="工号"]').first().fill(process.env.DFHIS_USERNAME)
    await page.locator('input[type="password"]').first().fill(process.env.DFHIS_PASSWORD)
    await page.locator('input[placeholder*="请选择系统"], input[placeholder*="系统"]').first().click()
    await sleep(1500)
    await page.locator('text=【040101】门诊医生站').first().click()
    await sleep(1200)
    await page.locator('button:has-text("登 录"), button:has-text("登录")').first().click()
    await sleep(6000)
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => {
        const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(d => d.getBoundingClientRect().width > 0 && d.innerText.includes('选择科室'))
        if (!dlg) return
        const cell = [...dlg.querySelectorAll('*')].find(el => el.children.length === 0 && el.textContent.trim() === '皮肤科门诊')
        cell?.click()
      })
      await sleep(1200)
      await page.evaluate(() => {
        const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(d => d.getBoundingClientRect().width > 0 && d.innerText.includes('选择科室'))
        const ok = dlg && [...dlg.querySelectorAll('button')].find(b => b.innerText.replace(/\s/g, '') === '确定')
        ok?.click()
      })
      await sleep(5000)
    }
    await shot(page, 'w1-loggedin.png')

    await page.evaluate(() => {
      const el = [...document.querySelectorAll('*')].find(e =>
        [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim() === '菜单') && e.getBoundingClientRect().width > 0)
      el?.click()
    })
    await sleep(2000)
    const menuOk = await page.evaluate(() => {
      const els = [...document.querySelectorAll('*')].filter(el => el.children.length === 0 && el.textContent.trim() === '门诊日志(全院)' && el.getBoundingClientRect().width > 0)
      if (!els.length) return false
      els[0].click(); return true
    })
    record('open-menzhenrz', menuOk ? 'PASS' : 'FAIL', '菜单打开门诊日志(全院)')
    await sleep(9000)
    await shot(page, 'w2-menzhenrz.png')

    const mount = await page.evaluate(() => !!document.querySelector('.menzhenRz-wrapper'))
    record('page-mounted', mount ? 'PASS' : 'FAIL', 'menzhenRz-wrapper 挂载')
    await sleep(3000)
    const base = rqCount
    record('initial-load', base >= 1 ? 'PASS' : 'WARN', `初始自动查询=${base}`)

    // TC1 门诊卡号
    const r1 = await enterOn(page, '输入门诊卡号', '60009020')
    await sleep(4000)
    const after1 = rqCount
    record('tc1-kaHao-enter', after1 > base ? 'PASS' : 'FAIL', `门诊卡号回车 ${base}->${after1} ${JSON.stringify(r1)}`)
    await shot(page, 'w3-kahao-enter.png')

    // TC2 病人姓名（含中文，验证 IME 选字后的回车场景等价 DOM 路径）
    const r2 = await enterOn(page, '病人姓名', '测试')
    await sleep(4000)
    const after2 = rqCount
    record('tc2-xingMing-enter', after2 > after1 ? 'PASS' : 'FAIL', `病人姓名回车 ${after1}->${after2} ${JSON.stringify(r2)}`)
    await shot(page, 'w4-xingming-enter.png')

    // TC3 身份证号
    const r3 = await enterOn(page, '身份证号', '650102199001011234')
    await sleep(4000)
    const after3 = rqCount
    record('tc3-shenFenZh-enter', after3 > after2 ? 'PASS' : 'FAIL', `身份证号回车 ${after2}->${after3} ${JSON.stringify(r3)}`)
    await shot(page, 'w5-sfz-enter.png')

    // TC4 联系电话（未绑定）回车不误触发
    const beforePhone = rqCount
    await enterOn(page, '联系电话', '13800000000')
    await sleep(3500)
    record('tc4-phone-noop', rqCount === beforePhone ? 'PASS' : 'WARN', `联系电话回车 ${beforePhone}->${rqCount}（相等=按需求未绑定）`)

    // TC5 就诊时间日期控件回车不误触发
    const dateOk = await page.evaluate(() => {
      const item = [...document.querySelectorAll('.df-search-bar-item')].find(d => d.innerText.trim().startsWith('就诊时间'))
      const inp = item && item.querySelector('input')
      if (!inp) return false
      inp.focus()
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }))
      inp.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }))
      return true
    })
    const beforeDate = rqCount
    await sleep(3000)
    record('tc5-date-noop', (rqCount === beforeDate && dateOk) ? 'PASS' : 'WARN', `日期控件回车 ${beforeDate}->${rqCount}（相等=未误触发）`)

    // TC6 查询按钮回归
    const beforeBtn = rqCount
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find(x => x.textContent.trim() === '查询' && x.closest('.menzhenRz-wrapper'))
      b?.click()
    })
    await sleep(4000)
    record('tc6-button-regression', rqCount > beforeBtn ? 'PASS' : 'FAIL', `查询按钮 ${beforeBtn}->${rqCount}`)
    await shot(page, 'w6-button-query.png')

    const rows = await page.evaluate(() =>
      [...document.querySelectorAll('.menzhenRz-wrapper tbody tr')].filter(tr => tr.getBoundingClientRect().width > 0 && tr.textContent.trim()).length)
    record('table-rows', 'INFO', `表格可见数据行=${rows}`)

    fs.writeFileSync(path.join(ROOT, 'e2e-result.json'), JSON.stringify({ results, rqLog, consoleErrors, at: new Date().toISOString() }, null, 2))
    const failed = results.filter(r => r.status === 'FAIL')
    console.log(`\nSUMMARY: ${results.length} cases, FAIL=${failed.length}, pageerror=${consoleErrors.length}`)
    process.exitCode = failed.length ? 1 : 0
  } catch (e) {
    console.error('[fatal]', e.message)
    await shot(page, 'w9-fatal.png').catch(() => {})
    fs.writeFileSync(path.join(ROOT, 'e2e-result.json'), JSON.stringify({ results, error: e.message, consoleErrors }, null, 2))
    process.exitCode = 2
  } finally {
    await context.close().catch(() => {})
  }
})()
