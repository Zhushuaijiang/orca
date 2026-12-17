'use strict'
// DFHIS-33365 E2E 公共函数：登录 151 门户、进入规则配置系统。口令只从环境变量读取，日志不记录含凭据的请求。
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const PORTAL = process.env.PORTAL || 'http://192.168.1.151:8015'
const SYSTEM_KEYWORD = '规则配置'
const sleep = (ms) => new Promise(r => setTimeout(r, ms))

async function waitFor (fn, timeoutMs = 15000, stepMs = 400) {
  const end = Date.now() + timeoutMs
  let last
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last } catch (e) { last = undefined }
    await sleep(stepMs)
  }
  return last
}

const safeUrl = (u) => String(u || '').split('?')[0].replace(PORTAL, '')
const hasCredential = (u) => /password|danDianDl/i.test(String(u || ''))

function leafTexts (scope) {
  return scope.evaluate(() => Array.from(document.querySelectorAll('a,li,span,div,button,p,td,label'))
    .filter(e => e.children.length === 0 && e.offsetParent !== null && e.textContent.trim().length >= 1 && e.textContent.trim().length <= 20)
    .map(e => e.textContent.trim()).filter((v, i, a) => a.indexOf(v) === i).slice(0, 260))
}

// 登录并选中规则配置系统；rec.requests 只记录 /api/ 请求的方法与路径（丢弃查询串，避免落盘凭据）
async function launch (rec, options = {}) {
  const username = process.env.E2E_USERNAME
  const password = process.env.E2E_PASSWORD
  if (!username || !password) throw new Error('缺少 E2E_USERNAME / E2E_PASSWORD')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, ignoreHTTPSErrors: true })
  await context.addInitScript(({ portal, appName, entry }) => {
    if (location.origin !== portal) return
    try {
      window.chrome = window.chrome || {}
      window.chrome.isDfHisLauncherStart = false
      if (entry) {
        sessionStorage.setItem('devDebug', 'test')
        sessionStorage.setItem(appName, entry)
      }
    } catch (e) {}
  }, { portal: PORTAL, appName: options.appName, entry: options.entry })
  const page = await context.newPage()
  page.on('pageerror', err => rec.pageErrors.push(String(err && err.message || err).slice(0, 300)))
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.map': 'application/json' }
  // 可选：本地构建包经门户同源前缀应答（未命中 404），用于把本地 dist 挂进在线壳
  if (options.distDir) {
    const distDir = options.distDir
    await context.route(`${PORTAL}${options.bundlePrefix}**`, async (route) => {
      const url = new URL(route.request().url())
      const rel = decodeURIComponent(url.pathname.slice(options.bundlePrefix.length))
      let file = path.join(distDir, rel)
      if (!file.startsWith(distDir)) return route.fulfill({ status: 403, body: 'forbidden' })
      if (!rel || (fs.existsSync(file) && fs.statSync(file).isDirectory())) file = path.join(distDir, rel, 'index.html')
      if (!fs.existsSync(file)) { rec.missing.push(rel); return route.fulfill({ status: 404, body: 'not found: ' + rel }) }
      rec.served.push(path.relative(distDir, file))
      return route.fulfill({ status: 200, body: fs.readFileSync(file), contentType: MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' })
    })
  }
  const ROW_FIELDS = ['icd9', 'icd10', 'shouShuMc', 'jiBingMc', 'jianChaXmMc', 'jianYanMd', 'yiZhuXmMc', 'shouFeiXmMc', 'shuRuMa1', 'shouShuJbMc', 'xiangMuLx', 'shouShuMcId', 'jiBingId', 'jianChaXmId', 'jianYanXmId', 'yiZhuXmId', 'shouFeiXmId']
  page.on('response', async (resp) => {
    const u = resp.url()
    if (!/\/api\//.test(u) || hasCredential(u)) return
    const item = { at: Date.now(), method: resp.request().method(), path: safeUrl(u), query: '', body: null }
    try {
      const q = u.split('?')[1] || ''
      item.query = decodeURIComponent(q.replace(/requestID=[0-9a-f]+&?/, '')).slice(0, 400)
      if (resp.request().method() === 'POST' && /getPage$/.test(item.path)) item.body = String(resp.request().postData() || '').slice(0, 300)
      const ct = resp.headers()['content-type'] || ''
      if (/json/.test(ct)) {
        const text = await resp.text()
        let json = null
        try { json = JSON.parse(text) } catch (e) {}
        item.code = json ? json.returnCode : undefined
        item.message = json ? json.returnMessage : undefined
        const d = json && json.returnData
        if (d && typeof d === 'object' && 'totalRows' in d) {
          item.totalRows = d.totalRows
          item.listLength = Array.isArray(d.list) ? d.list.length : undefined
          item.rows = Array.isArray(d.list) ? d.list.slice(0, 100).map(r => { const o = {}; ROW_FIELDS.forEach(k => { if (r && r[k] !== undefined && r[k] !== null && r[k] !== '') o[k] = r[k] }); return o }) : []
          if (d.list && d.list[0]) item.rowKeys = Object.keys(d.list[0])
        }
        item.bytes = text.length
      }
    } catch (e) { item.error = String(e && e.message || e).slice(0, 120) }
    rec.requests.push(item)
    if (/shouShuGl\/pageList/.test(item.path) && !rec._nativeHeaders) {
      // 仅内存保存，且不可枚举：JSON.stringify(rec) 落盘时不会带出请求头（含凭据）
      Object.defineProperty(rec, '_nativeHeaders', {
        value: await resp.request().allHeaders().catch(() => null), enumerable: false, writable: true, configurable: true
      })
    }
    if (/getDaiMaDaiMaLb/.test(item.path)) {
      try { rec.gz009 = JSON.parse(await resp.text()) } catch (e) {}
    }
  })
  await page.goto(PORTAL + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  const loginInputs = page.locator('input')
  await loginInputs.nth(0).fill(username)
  await loginInputs.nth(1).fill(password)
  await loginInputs.nth(2).click()
  await page.getByText('请选择系统', { exact: false }).first().waitFor({ timeout: 30000 })
  await page.locator('input[placeholder*="系统名称"]').first().fill(SYSTEM_KEYWORD)
  await sleep(2500)
  const sysItem = page.getByText(SYSTEM_KEYWORD, { exact: false }).first()
  await sysItem.waitFor({ timeout: 30000 })
  rec.systemItem = (await sysItem.innerText()).trim()
  await sysItem.click()
  await sleep(1500)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  await sleep(9000)
  return { browser, context, page }
}

module.exports = { PORTAL, sleep, waitFor, leafTexts, launch, safeUrl, path }
