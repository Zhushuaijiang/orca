const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const dist = path.resolve(process.env.DFHIS_DIST || path.join(__dirname, '../code/df-web-menzhenysz/dist'))
const port = Number(process.env.DFHIS_DIST_PORT || 8022)
const mime = {
  '.js': 'application/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.map': 'application/json'
}

http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' })
    return res.end()
  }
  const url = new URL(req.url, 'http://127.0.0.1')
  let file = path.resolve(dist, '.' + decodeURIComponent(url.pathname))
  if (file !== dist && !file.startsWith(dist + path.sep)) {
    res.writeHead(403)
    return res.end()
  }
  if (url.pathname === '/') file = path.join(dist, 'index.html')
  fs.stat(file, (error, stat) => {
    if (error || stat.isDirectory()) file = path.join(dist, 'index.html')
    fs.readFile(file, (readError, body) => {
      if (readError) {
        res.writeHead(404, { 'Access-Control-Allow-Origin': '*' })
        return res.end()
      }
      res.writeHead(200, {
        'Content-Type': mime[path.extname(file)] || 'application/octet-stream',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store'
      })
      res.end(body)
    })
  })
}).listen(port, '0.0.0.0', () => console.log(`DFHIS-33073 dist listening on ${port}`))
