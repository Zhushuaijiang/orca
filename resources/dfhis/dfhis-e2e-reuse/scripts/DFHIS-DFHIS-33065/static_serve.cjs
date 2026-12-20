// 主壳本地静态栈：prod dist 壳 + /api→152:9000、/apps→152:8015 同路径反代
// 替代已失效的 devServer 路线（RC_2.16.1 登录升级后 loadWebBui 悬置→壳白页，见同目录 README）。
// 来源 DFHIS-DFHIS-33065 验证会话（2026-11-05 跑通）；口令不落盘——token-dump 用 token_dump.cjs 本地重新生成。
const http = require('http')
const fs = require('fs')
const path = require('path')
const DIST = process.env.SHELL_DIST || require('../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-33065/code/df-web-main/dist')
const PORT = Number(process.env.SHELL_PORT || 9100)
const MIME = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.map': 'application/json', '.gz': 'application/gzip', '.xls': 'application/vnd.ms-excel' }
function proxyApps (req, res) {
  const opts = { host: '192.168.1.152', port: 8015, path: req.url, method: req.method, headers: { ...req.headers, host: '192.168.1.152:8015' } }
  const p = http.request(opts, pr => {
    const h = { ...pr.headers }
    res.writeHead(pr.statusCode, h)
    pr.pipe(res)
  })
  p.on('error', e => { res.writeHead(502); res.end('apps-proxy-err ' + e.message) })
  req.pipe(p)
}

function proxy (req, res) {
  const opts = { host: '192.168.1.152', port: 9000, path: req.url.replace(/^\/api/, ''), method: req.method, headers: { ...req.headers, host: '192.168.1.152:9000' } }
  const p = http.request(opts, pr => {
    res.writeHead(pr.statusCode, pr.headers)
    pr.pipe(res)
  })
  p.on('error', e => { res.writeHead(502); res.end('proxy-err ' + e.message) })
  req.pipe(p)
}
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x')
  if (u.pathname === '/api' || u.pathname.startsWith('/api/')) return proxy(req, res)
  if (u.pathname === '/apps' || u.pathname.startsWith('/apps/')) return proxyApps(req, res)
  let p = decodeURIComponent(u.pathname)
  let f = path.join(DIST, p === '/' ? 'index.html' : p)
  if (!f.startsWith(DIST)) { res.writeHead(403); return res.end() }
  fs.stat(f, (err, st) => {
    if (err || st.isDirectory()) {
      // SPA fallback to index.html for shell routes
      f = path.join(DIST, 'index.html')
    }
    fs.readFile(f, (e, buf) => {
      if (e) { res.writeHead(404); return res.end('nf') }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' })
      res.end(buf)
    })
  })
}).listen(PORT, () => console.log('static shell on :' + PORT))
