// 验证：把 /apps/23/** 的请求换成修复分支的本地 dist，断言查重列表走 BFF 且显示余额/最近就诊日期
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')
const { log, shot, login, gotoDangAn, searchName, readDuplicateTable } = require('./lib152')

if (!process.env.PATIENT_NAME_B64) {
  console.error('需要设置 PATIENT_NAME_B64（目标患者姓名的 base64），脚本不内置患者姓名')
  process.exit(2)
}
const PATIENT_NAME = Buffer.from(process.env.PATIENT_NAME_B64, 'base64').toString('utf8')
if (!process.env.DANGAN_DIST) {
  console.error('需要设置 DANGAN_DIST（已构建的子应用 dist 目录）')
  process.exit(2)
}
const DIST = process.env.DANGAN_DIST

const MIME = {
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.eot': 'application/vnd.ms-fontobject',
  '.ico': 'image/x-icon'
}

function resolveLocal (urlPath) {
  let rel = urlPath.replace(/^\/apps\/23\/?/, '')
  const hasExt = /\.[a-z0-9]+$/i.test(rel)
  const candidate = path.join(DIST, rel)
  if (rel === '' || !hasExt || !fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
    return path.join(DIST, 'index.html')
  }
  return candidate
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--no-proxy-server', '--proxy-server=direct://'] })
  const context = await browser.newContext({ viewport: { width: 1760, height: 940 } })
  const page = await context.newPage()

  const served = []
  const apiCalls = []
  const serveLocal = async route => {
    const url = new URL(route.request().url())
    const file = resolveLocal(url.pathname)
    served.push({ path: url.pathname, file: path.relative(DIST, file) })
    await route.fulfill({
      status: 200,
      contentType: MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      body: fs.readFileSync(file)
    })
  }
  await context.route('**/apps/23', serveLocal)
  await context.route('**/apps/23/', serveLocal)
  await context.route('**/apps/23/**', serveLocal)
  page.on('request', req => {
    const u = req.url()
    if (/bingrenxssh|winbff-linchuanggy/i.test(u)) {
      apiCalls.push({ method: req.method(), url: u.replace(/^https?:\/\/[^/]+/, ''), body: (req.postData() || '').slice(0, 300) })
    }
  })
  page.on('response', async res => {
    const u = res.url()
    if (/bingrenxssh|winbff-linchuanggy/.test(u)) {
      try {
        const j = JSON.parse(await res.text())
        const data = j.returnData ?? j.data
        log('响应', res.status(), u.replace(/^https?:\/\/[^/]+/, ''), JSON.stringify(Array.isArray(data) ? data.slice(0, 2) : data).slice(0, 700))
      } catch (e) {}
    }
  })

  try {
    await login(page)
    await gotoDangAn(page)
    const localAssets = served.filter(s => s.path.startsWith('/apps/23/') && s.path !== '/apps/23/')
    log('本地 dist 服务资源数:', localAssets.length, JSON.stringify(localAssets.slice(0, 5)))
    log('入口是否回本地 index.html:', JSON.stringify(served.find(s => s.path === '/apps/23/' || s.path === '/apps/23/index.html')))
    await shot(page, '06-修复版页面' + (process.env.SHOT_TAG || ''))
    await searchName(page, PATIENT_NAME)
    await shot(page, '07-修复版查重' + (process.env.SHOT_TAG || ''))
    const table = await readDuplicateTable(page)
    log('表头:', JSON.stringify(table.heads))
    log('行数:', table.count)
    log('前几行:', JSON.stringify(table.rows))
    log('查重接口:', JSON.stringify(apiCalls))
  } finally {
    await browser.close()
  }
})().catch(e => { console.error('FATAL', e.message); process.exit(1) })
