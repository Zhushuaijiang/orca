/**
 * DFHIS-33166 医保信息-关联诊断下拉遮挡"确定"按钮：152 门户真实环境取证脚本（v3）。
 *
 * v3 相比 v2 的关键改进：
 *  1) 不再依赖 Vue 实例探针强制开关联诊断行，改为在浏览器侧拦截参数接口
 *     /api/gy-jichufw/canShuXxWh/getList，把【门诊病历_启用医嘱与诊断绑定模式】置为 1，
 *     组件按真实代码路径渲染关联诊断（152 库中该参数为 0，巩留现网为启用）。
 *     不修改数据库，不改服务端。
 *  2) 提示框（df-utils-message-wrapper，position:fixed，offsetParent 为 null）改用
 *     getBoundingClientRect 判定可见并关闭，避免遮挡"确定"按钮导致命中点测量失真。
 *
 * USE_LOCAL_BUI=1：把 /apps/00/** 灰度替换为本地修复后构建（d0a0d0e）。
 * USE_LOCAL_BUI=0：使用 152 已部署 BUI（缺陷态，commit d655c3f）。
 */
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')

const BASE = process.env.BASE_URL || 'http://192.168.1.152:8015'
const DIST = process.env.LOCAL_BUI_DIST || path.resolve(__dirname, '../code/df-web-bui/dist')
const USE_LOCAL_BUI = process.env.USE_LOCAL_BUI === '1'
const MODE = USE_LOCAL_BUI ? 'after-local-bui' : 'before-deployed-bui'
const OUT = path.join(__dirname, 'shots', MODE)
fs.mkdirSync(OUT, { recursive: true })

const PARAM_ID = '门诊病历_启用医嘱与诊断绑定模式'

const envText = fs.readFileSync(path.join(process.env.HOME, '.dfhis-e2e-env'), 'utf8')
const envMap = {}
envText.split('\n').forEach(line => {
  const i = line.indexOf('=')
  if (i > 0) envMap[line.slice(0, i).trim()] = line.slice(i + 1).trim()
})
const ACCOUNT = envMap.DFHIS_USERNAME || 'DBA'
const PASSWORD = envMap.DFHIS_PASSWORD

const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args)
const result = { mode: MODE, base: BASE, useLocalBui: USE_LOCAL_BUI, steps: [], failedApis: [], errors: [] }

const MIME = {
  '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.map': 'application/json', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf'
}

async function shot (page, name) {
  await page.screenshot({ path: path.join(OUT, name + '.png') })
  log('shot', name)
}

function localFileFor (rel) {
  if (!rel || rel.includes('..')) return null
  const file = path.join(DIST, rel)
  if (fs.existsSync(file) && fs.statSync(file).isFile()) return file
  if (/^js\/app\.[0-9a-f]+\.js$/.test(rel)) {
    const hit = fs.readdirSync(path.join(DIST, 'js')).find(f => /^app\.[0-9a-f]+\.js$/.test(f))
    if (hit) return path.join(DIST, 'js', hit)
  }
  if (/^css\/app\.[0-9a-f]+\.css$/.test(rel)) {
    const hit = fs.readdirSync(path.join(DIST, 'css')).find(f => /^app\.[0-9a-f]+\.css$/.test(f))
    if (hit) return path.join(DIST, 'css', hit)
  }
  return null
}

// 把参数接口返回里【门诊病历_启用医嘱与诊断绑定模式】置 1（浏览器侧条件构造，不改库）
function patchParam (payload) {
  let changed = 0
  const walk = node => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node && typeof node === 'object') {
      if (node.canShuId === PARAM_ID) {
        node.canShuZhi = '1'
        changed++
      }
      Object.keys(node).forEach(k => walk(node[k]))
    }
  }
  walk(payload)
  return changed
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, ignoreHTTPSErrors: true })

  // 1) 参数接口拦截：浏览器侧把绑定模式参数置 1
  await context.route('**/api/gy-jichufw/canShuXxWh/getList*', async route => {
    const response = await route.fetch()
    const body = await response.text()
    try {
      const payload = JSON.parse(body)
      const n = patchParam(payload)
      if (n) {
        log('param-patched', n, PARAM_ID)
        result.steps.push({ step: 'paramPatch', changed: n })
      }
      return route.fulfill({ status: 200, body: JSON.stringify(payload), headers: { 'content-type': 'application/json' } })
    } catch (e) {
      return route.fulfill({ status: response.status(), body, headers: { 'content-type': response.headers()['content-type'] || 'application/json' } })
    }
  })

  // 2) 本地 BUI 灰度替换（仅修复态需要）
  if (USE_LOCAL_BUI) {
    await context.route('**/apps/00/**', async route => {
      try {
        const url = new URL(route.request().url())
        let rel = decodeURIComponent(url.pathname).replace(/^\/apps\/00\//, '')
        if (!rel) rel = 'index.html'
        if (rel === 'index.html') {
          const body = fs.readFileSync(path.join(DIST, 'index.html'))
          log('serve-local-bui index.html')
          return route.fulfill({ status: 200, body, headers: { 'content-type': MIME['.html'] } })
        }
        const file = localFileFor(rel)
        if (file) {
          const body = fs.readFileSync(file)
          const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream'
          log('serve-local-bui', rel, '->', path.basename(file), body.length)
          return route.fulfill({ status: 200, body, headers: { 'content-type': type } })
        }
        return route.continue()
      } catch (e) {
        return route.continue()
      }
    })
    log('local BUI interception enabled for /apps/00/** from', DIST)
  }

  const page = await context.newPage()
  page.on('pageerror', e => { log('PAGEERROR', e.message.slice(0, 200)); result.errors.push(e.message.slice(0, 300)) })
  page.on('response', async res => {
    if (res.status() >= 400) {
      const hit = { status: res.status(), url: res.url().slice(0, 200) }
      result.failedApis.push(hit)
      log('HTTP-ERR', hit.status, hit.url)
    }
  })

  log('goto', BASE)
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(4000)
  await shot(page, '01-login')

  // 登录
  await page.getByPlaceholder('请输入账户/账号').fill(ACCOUNT).catch(async () => page.locator('input').first().fill(ACCOUNT))
  await page.getByPlaceholder('请输入您的密码').fill(PASSWORD).catch(async () => page.locator('input[type="password"]').first().fill(PASSWORD))
  await page.waitForTimeout(800)
  await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  await page.waitForTimeout(2500)
  for (let i = 0; i < 20; i++) {
    const item = page.locator('.applicationPop .app-item:visible, .el-select-dropdown:visible li, .df-select-dropdown:visible li').filter({ hasText: '门诊医生站' }).first()
    if (await item.count()) { await item.click().catch(() => {}); log('selected 门诊医生站'); break }
    await page.waitForTimeout(500)
  }
  await page.getByRole('button', { name: /登\s*录/ }).click().catch(() => page.click('button:has-text("登")'))
  await page.waitForTimeout(9000)
  await page.evaluate(`document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())`).catch(() => {})
  await shot(page, '02-after-login')

  // 选择科室
  const deptDialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '选择科室' }).first()
  if (await deptDialog.isVisible().catch(() => false)) {
    const dept = process.env.DEPT_NAME || '皮肤科门诊'
    const picked = await page.evaluate((name) => {
      const dlg = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper')].find(e => e.offsetParent && e.innerText.includes('选择科室'))
      if (!dlg) return null
      const els = [...dlg.querySelectorAll('*')].filter(e => e.children.length === 0 && (e.innerText || '').trim() === name)
      if (els.length) { els[0].click(); return name }
      const any = [...dlg.querySelectorAll('*')].filter(e => e.children.length === 0 && /门诊$/.test((e.innerText || '').trim()))
      if (any.length) { any[0].click(); return any[0].innerText.trim() }
      return null
    }, dept)
    log('dept picked', picked)
    result.steps.push({ step: 'dept', picked })
    await page.waitForTimeout(1200)
    await deptDialog.getByRole('button', { name: /确\s*定/ }).last().click().catch(() => {})
    await page.waitForTimeout(9000)
  }
  await page.evaluate(`document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())`).catch(() => {})
  await shot(page, '03-patient-list')
  const listText = await page.evaluate(() => document.body.innerText.slice(0, 1200))
  log('list text:\n' + listText)
  result.listText = listText

  // 打开第一个病人（DevExtreme 行双击）
  const rowText = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.dx-datagrid-rowsview .dx-data-row, .dx-datagrid tr.dx-data-row')]
    if (!rows.length) return null
    const cells = [...rows[0].querySelectorAll('td')].map(td => (td.innerText || '').trim()).filter(Boolean)
    return cells.slice(0, 6).join(' | ')
  })
  log('first row', rowText)
  result.steps.push({ step: 'firstRow', rowText })

  await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.dx-datagrid-rowsview .dx-data-row, .dx-datagrid tr.dx-data-row')]
    if (!rows.length) return
    rows[0].dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }))
  })
  await page.waitForTimeout(4000)
  await page.locator('.dx-datagrid-rowsview .dx-data-row').first().dblclick({ force: true }).then(() => true).catch(() => false)
  await page.waitForTimeout(9000)
  await page.evaluate(`document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())`).catch(() => {})
  await shot(page, '04-patient-open')

  // 打开医保信息弹窗
  const yibaoOpened = await page.evaluate(() => {
    const cands = [...document.querySelectorAll('img[title], i[title], span[title], a[title]')].filter(e => e.offsetParent && /医保|规定病种|医保信息/.test(e.getAttribute('title') || ''))
    if (cands.length) { cands[0].click(); return cands[0].getAttribute('title') }
    return null
  })
  log('yibao trigger', yibaoOpened)
  result.steps.push({ step: 'yibaoTrigger', yibaoOpened })
  await page.waitForTimeout(7000)

  // 关掉可能遮挡弹窗的提示框（fixed 定位，offsetParent 为 null，用 rect 判定）
  const dismissed = await page.evaluate(() => {
    const visible = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
    const boxes = [...document.querySelectorAll('.df-utils-message-wrapper, .el-message-box, .df-message-box')].filter(visible)
    let n = 0
    boxes.forEach(box => {
      const btn = [...box.querySelectorAll('button, .df-button, .el-button')].find(b => /确\s*定/.test(b.innerText || ''))
      if (btn) { btn.click(); n++ }
    })
    return { count: boxes.length, clicked: n }
  })
  log('dismissed message boxes:', JSON.stringify(dismissed))
  result.steps.push({ step: 'dismissMessages', dismissed })
  await page.waitForTimeout(1500)
  await shot(page, '05-yibao-dialog')

  // 关联诊断行是否渲染
  const hasRow = await page.evaluate(() => {
    const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(e => e.offsetParent && e.innerText.includes('医保信息'))
    if (!dlg) return false
    return [...dlg.querySelectorAll('*')].some(e => e.children.length === 0 && (e.innerText || '').trim() === '关联诊断')
  })
  log('关联诊断 row rendered:', hasRow)
  result.steps.push({ step: 'guanLianRowRendered', hasRow })

  // 打开关联诊断下拉
  const opened = await page.evaluate(() => {
    const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(e => e.offsetParent && e.innerText.includes('医保信息'))
    if (!dlg) return 'no-dialog'
    const input = dlg.querySelector('input[placeholder*="关联诊断"], .df-page-select input, .el-select input')
    if (!input) return 'no-input'
    input.scrollIntoView({ block: 'center' })
    input.click()
    return 'clicked'
  })
  log('open dropdown', opened)
  result.steps.push({ step: 'openDropdown', opened })
  await page.waitForTimeout(4000)
  await shot(page, '06-dropdown-open')

  const geo = await page.evaluate(() => {
    const R = r => (r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom), right: Math.round(r.right) } : null)
    const vis = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
    const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(e => e.offsetParent && e.innerText.includes('医保信息'))
    const panels = [...document.querySelectorAll('.df-select-dropdown, .el-select-dropdown, .df-select-dropdown__wrap, .df-page-select-dropdown')].filter(vis)
    const panel = panels.map(e => ({ el: e, r: e.getBoundingClientRect() })).sort((a, b) => (b.r.width * b.r.height) - (a.r.width * a.r.height))[0]
    const confirm = dlg ? [...dlg.querySelectorAll('button, .df-button, .el-button')].find(b => /确\s*定/.test(b.innerText || '')) : null
    const cr = confirm ? confirm.getBoundingClientRect() : null
    let covered = null
    if (confirm && cr) {
      const x = cr.left + cr.width / 2
      const y = cr.top + cr.height / 2
      const hit = document.elementFromPoint(x, y)
      covered = {
        x: Math.round(x), y: Math.round(y),
        topElement: hit ? (hit.className || hit.tagName) : null,
        topText: hit ? (hit.innerText || '').trim().slice(0, 40) : null,
        isConfirmButton: hit ? !!hit.closest('button') && /确\s*定/.test(hit.closest('button').innerText || '') : null,
        insideDropdown: hit ? !!hit.closest('.df-select-dropdown, .el-select-dropdown') : null
      }
    }
    const body = dlg ? dlg.querySelector('.df-dialog__body, .el-dialog__body') : null
    const footer = dlg ? dlg.querySelector('.df-dialog__footer, .el-dialog__footer') : null
    const dr = dlg ? dlg.getBoundingClientRect() : null
    const pr = panel ? panel.r : null
    return {
      panelRect: R(pr),
      panelClass: panel ? panel.el.className : null,
      panelAttachedToBody: panel ? panel.el.parentElement === document.body : null,
      panelInsideDialog: !!(pr && dr && pr.left >= dr.left - 1 && pr.right <= dr.right + 1 && pr.top >= dr.top - 1 && pr.bottom <= dr.bottom + 1),
      panelText: panel ? panel.el.innerText.slice(0, 300) : null,
      confirmRect: R(cr),
      dialogRect: R(dr),
      bodyRect: body ? R(body.getBoundingClientRect()) : null,
      bodyScrollHeight: body ? body.scrollHeight : null,
      footerRect: footer ? R(footer.getBoundingClientRect()) : null,
      covered
    }
  })
  result.geometry = geo
  log('geometry', JSON.stringify(geo))
  await shot(page, '07-dropdown-geometry')

  fs.writeFileSync(path.join(__dirname, 'yibao-dropdown-result-' + MODE + '.json'), JSON.stringify(result, null, 2))
  await browser.close()
  log('DONE', MODE)
})().catch(err => {
  console.error('FATAL', err.message)
  fs.writeFileSync(path.join(__dirname, 'yibao-dropdown-result-' + MODE + '.json'), JSON.stringify({ ...result, fatal: err.message }, null, 2))
  process.exit(1)
})
