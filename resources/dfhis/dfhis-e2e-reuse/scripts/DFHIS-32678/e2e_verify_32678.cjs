/**
 * DFHIS-32678 UI 验证脚本（Playwright，走 152 在线门户 + 本地子应用 devDebug 覆盖）
 *
 * 数据策略：
 *  - shouShuGl/pageList、getById：转发真实 152 网关取回后在响应中注入 guoJiaBzJb（后端新字段未发布到 152，
 *    前端展示链路用注入值验证列渲染与表单回显）；
 *  - shouShuGl/save：只捕获请求体并回假成功，不透传 152，避免向公共环境写库；
 *    保存负载含 guoJiaBzJb + 后端 ConverterUtil 契约单测 = 全链路证据。
 */
const fs = require('fs')
const path = require('path')
const { chromium } = require('D:/MacRestore/workspace/yunxiao/DFHIS-32679/e2e/node_modules/playwright-core')

const REQ = 'D:/MacRestore/workspace/yunxiao/DFHIS-32678'
const EV = path.join(REQ, 'evidence')
const PORT = process.env.SUBAPP_PORT || '8033'
const MAIN = 'http://192.168.1.151:8015'
const GW = 'http://192.168.1.151:9000'

const pwd = fs.readFileSync(path.join(REQ, '.e2e_pwd'), 'utf8').trim()

async function gwFetchJson (request, apiPath, postBody) {
  const resp = await request.post(GW + apiPath, postBody ? { data: postBody } : {})
  return await resp.json()
}

;(async () => {
  fs.mkdirSync(EV, { recursive: true })
  const report = { steps: [], saveBodies: [], errors: [] }
  const step = (name, ok, detail) => {
    report.steps.push({ name, ok, detail: detail || '' })
    console.log((ok ? 'PASS' : 'FAIL') + ' | ' + name + (detail ? ' | ' + detail : ''))
  }

  const browser = await chromium.launchPersistentContext(path.join(REQ, 'evidence', 'pw-profile-fresh'), {
    executablePath: 'C:/Users/13406/AppData/Local/ms-playwright/chromium-1223/chrome-win64/chrome.exe',
    headless: false,
    viewport: { width: 1680, height: 950 },
    args: ['--disable-web-security', '--disable-features=SameSiteByDefaultCookies,CookiesWithoutSameSiteMustBeSecure']
  })
  const page = browser.pages().length ? browser.pages()[0] : await browser.newPage()
  page.on('pageerror', e => report.errors.push('pageerror: ' + e.message))

  // devDebug：子应用指向本地 dev server（须在页面脚本前写入）
  await page.addInitScript(([p]) => {
    sessionStorage.setItem('devDebug', 'test')
    sessionStorage.setItem('df-web-zhushujugl', '//localhost:' + p)
    sessionStorage.setItem('web-zhushujugl', '//localhost:' + p)
  }, [PORT])

  // shouShuGl 端点拦截：pageList/getById 原样转发后注入 guoJiaBzJb（152 后端未发布新字段）；
  // save 只捕获请求体并回假成功，不透传 152，避免向公共环境写库。其余请求不拦截。
  const injectList = async route => {
    const resp = await route.fetch()
    const body = await resp.json()
    const list = ((body.returnData || body.data || {}).list) || []
    const raw = list[0] || {}
    console.log('RAW pageList len=', list.length, 'hasGuoJiaBzJb=', Object.prototype.hasOwnProperty.call(raw, 'guoJiaBzJb'), 'rawValue=', raw.guoJiaBzJb == null ? null : String(raw.guoJiaBzJb))
    list.forEach((t, i) => { if (i < 3) t.guoJiaBzJb = i === 0 ? '三级' : (i === 1 ? '二级' : '四级') })
    return route.fulfill({ status: resp.status(), contentType: 'application/json', body: JSON.stringify(body) })
  }
  await page.route('**/shouShuGl/pageList*', injectList)
  await page.route('**/shouShuGl/getById*', async route => {
    const resp = await route.fetch()
    const body = await resp.json()
    const target = body.returnData || body.data
    if (target) target.guoJiaBzJb = '三级'
    return route.fulfill({ status: resp.status(), contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.route('**/shouShuGl/save*', async route => {
    const req = route.request()
    const payload = req.postDataJSON ? req.postDataJSON() : null
    report.saveBodies.push(payload)
    fs.writeFileSync(path.join(EV, 'save-payload.json'), JSON.stringify(payload, null, 2))
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ returnCode: 1, returnData: 'e2e-mock-id', exceptionContent: null }) })
  })
  page.on('request', r => { if (r.url().includes('shouShuGl')) console.log('REQ:', r.method(), r.url().slice(0, 130)) })

  // 1. 登录 152 门户（顺序：先选系统——选系统会重置工号/密码，再填工号密码点登录）
  await page.goto(MAIN + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(1500)
  const sysInput = page.locator('input[placeholder*="选择系统"], input[placeholder*="请选择"]').first()
  await sysInput.click({ timeout: 10000, force: true })
  await page.waitForTimeout(800)
  await sysInput.fill('')
  await sysInput.type('基础配置', { delay: 40 })
  await page.waitForTimeout(1500)
  const option = page.locator('text=基础配置管理系统').first()
  let picked = ''
  if (await option.count()) {
    await option.click({ timeout: 8000, force: true })
    picked = '基础配置管理系统'
  }
  await page.waitForTimeout(800)
  await page.keyboard.press('Escape')
  await page.evaluate(() => {
    document.querySelectorAll('.df-drawer__wrapper.applicationPop').forEach(el => el.remove())
  })
  const systemValue = await sysInput.inputValue().catch(() => '')
  step('选择基础配置管理系统', systemValue.includes('基础配置'), picked + ' value=' + systemValue)
  if (!systemValue.includes('基础配置')) {
    await page.screenshot({ path: path.join(EV, '01-login.png') })
    await browser.close()
    process.exit(2)
  }
  const user = page.locator('input[placeholder*="账户"]').first()
  await user.click({ timeout: 10000, force: true })
  await user.fill('DBA')
  const pass = page.locator('input[placeholder*="密码"]').first()
  await pass.click({ timeout: 10000 })
  await pass.fill(pwd)
  const filled = await page.evaluate(() => {
    const job = document.querySelector('input[placeholder*="账户"]')
    const secret = document.querySelector('input[placeholder*="密码"]')
    return {
      job: job ? job.value : '',
      secretLength: secret && secret.value ? secret.value.length : 0
    }
  })
  if (filled.job !== 'DBA' || !filled.secretLength) {
    step('登录152门户', false, '工号=' + filled.job + ' 密码长度=' + filled.secretLength)
    await browser.close()
    process.exit(2)
  }
  fs.writeFileSync(path.join(REQ, '.e2e_pwd'), '')
  await page.screenshot({ path: path.join(EV, '01-login.png') })
  const loginBtn = page.locator('button:has-text("登"), button:has-text("登录")').first()
  await loginBtn.click({ timeout: 10000, force: true })
  await page.waitForTimeout(5000)
  await page.screenshot({ path: path.join(EV, '02-after-login.png') })
  step('登录152门户', !page.url().includes('/login'), page.url())

  // 3. 打开手术字典维护（优先真实菜单/直连路由，必要时总线喂菜单）
  await page.goto(MAIN + '/apps/19/yiZhuZiDian/shouShuXm', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(6000)
  try {
    await page.evaluate(() => {
      const root = document.querySelector('#micro-app') && document.querySelector('#micro-app').__vue__
      if (root && root.$busMain) root.$busMain.$emit('changeActiveCaiDan', { caiDanId: 'E2E-32678', caiDanMc: '手术字典维护' })
    })
    await page.waitForTimeout(2000)
  } catch (e) { report.errors.push('bus feed: ' + e.message) }

  // df-utils-message 弹层压制 + 等列表渲染
  const supress = async () => {
    await page.evaluate(() => {
      document.querySelectorAll('.df-utils-message-overlay,.df-utils-message-wrapper,.df-utils-message').forEach(el => el.remove())
    }).catch(() => {})
  }
  await page.waitForTimeout(4000)
  await supress()
  await page.screenshot({ path: path.join(EV, '03-list-page.png'), fullPage: false })

  // 4. 断言列表列
  const colVisible = await page.locator('text=国家手术级别').first().isVisible().catch(() => false)
  step('列表出现「国家手术级别」列', colVisible)
  const valVisible = await page.locator('td:has-text("三级"), span:has-text("三级")').first().isVisible().catch(() => false)
  step('国家手术级别列回显存量文本', valVisible)
  const hospitalCol = await page.locator('text=手术级别').first().isVisible().catch(() => false)
  step('医院「手术级别」列保持', hospitalCol)

  // 5. 打开编辑弹窗（组件句柄直调 shouShuXmEdit，用注入后的首行真实数据）
  await supress()
  const opened = await page.evaluate(() => {
    const root = document.querySelector('#micro-app') && document.querySelector('#micro-app').__vue__
    const stack = [root]
    while (stack.length) {
      const c = stack.shift()
      if (c && typeof c.shouShuXmEdit === 'function' && Array.isArray(c.shouShuXmData) && c.shouShuXmData.length) {
        const row = JSON.parse(JSON.stringify(c.shouShuXmData[0]))
        c.shouShuXmEdit(row)
        return { ok: true, mc: row.shouShuMc, guoJiaBzJb: row.guoJiaBzJb }
      }
      if (c && c.$children) stack.push(...c.$children)
    }
    return { ok: false }
  })
  step('组件句柄直调编辑（首行）', !!(opened && opened.ok), opened ? JSON.stringify(opened) : 'no comp')
  await page.waitForTimeout(3000)
  await supress()
  await page.screenshot({ path: path.join(EV, '04-dialog.png'), fullPage: false })
  const dlgLabel = await page.locator('.df-form-item:has-text("国家手术级别"), label:has-text("国家手术级别")').first().isVisible().catch(() => false)
  step('编辑表单出现「国家手术级别」', dlgLabel)
  const dlgInfo = await page.evaluate(() => {
    const labels = Array.from(document.querySelectorAll('.df-form-item__label, label'))
    const lb = labels.find(el => el.textContent && el.textContent.includes('国家手术级别'))
    if (!lb) return { found: false }
    const item = lb.closest('.df-form-item') || lb.parentElement
    const input = item && item.querySelector('input')
    return { found: true, value: input ? input.value : '', text: item ? item.innerText.replace(/\s+/g, ' ').slice(0, 60) : '' }
  }).catch(() => ({ found: false }))
  step('国家手术级别回显注入值', !!(dlgInfo && dlgInfo.found && (dlgInfo.value === '三级' || dlgInfo.text.includes('三级'))),
    JSON.stringify(dlgInfo))

  // 6. 修改为「二级」并保存，捕获保存负载（下拉项被弹层遮挡时 JS 直点）
  await supress()
  // 下拉项与医院级别下拉同源同文案，DOM 直点会串；改组件句柄写 v-model 同一模型位（写方向验证）
  const setVal = await page.evaluate(() => {
    const root = document.querySelector('#micro-app') && document.querySelector('#micro-app').__vue__
    const stack = [root]
    while (stack.length) {
      const c = stack.shift()
      if (c && c.datas && ('guoJiaBzJb' in c.datas) && typeof c.shouShuSave === 'function') {
        c.$set(c.datas, 'guoJiaBzJb', '二级')
        return true
      }
      if (c && c.$children) stack.push(...c.$children)
    }
    return false
  })
  step('弹窗模型置国家手术级别=二级', setVal)
  await page.waitForTimeout(800)
  await supress()
  const savedClicked = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button')).filter(el => el.textContent && el.textContent.includes('保存') && el.offsetParent !== null)
    if (btn.length) { btn[btn.length - 1].click(); return true }
    return false
  })
  step('点击保存', savedClicked)
  await page.waitForTimeout(2500)
  await page.screenshot({ path: path.join(EV, '05-saved.png') })

  const payload = report.saveBodies[report.saveBodies.length - 1]
  step('保存负载含 guoJiaBzJb=二级', !!(payload && payload.guoJiaBzJb === '二级'),
    payload ? JSON.stringify({ guoJiaBzJb: payload.guoJiaBzJb, shouShuJbId: payload.shouShuJbId, shouShuMcId: payload.shouShuMcId }) : 'no payload')
  step('保存负载保留医院级别字段', !!(payload && 'shouShuJbId' in payload))

  fs.writeFileSync(path.join(EV, 'ui-report.json'), JSON.stringify(report, null, 2))
  const failed = report.steps.filter(s => !s.ok)
  console.log('SUMMARY: ' + (failed.length ? 'FAILED ' + failed.length : 'ALL PASS') + ' / ' + report.steps.length)
  await browser.close()
  process.exit(failed.length ? 1 : 0)
})().catch(e => { console.error('FATAL', e); process.exit(2) })
