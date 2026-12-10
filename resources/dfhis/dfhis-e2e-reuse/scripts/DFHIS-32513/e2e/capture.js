// DFHIS-32513 视觉验证：用修复前/后的生产 Painter 代码渲染 CircleCross2 并截图对比
const path = require('path')
const fs = require('fs')
const { chromium } = require('playwright-core')

const dir = __dirname
const outDir = path.resolve(dir, '../evidence/screenshots')
fs.mkdirSync(outDir, { recursive: true })

async function capture (painterFile, outName) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 640, height: 320 } })
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()) })
  await page.goto('file://' + path.join(dir, 'harness.html') + '?painter=' + painterFile)
  await page.waitForFunction('window.__renderDone === true', { timeout: 10000 })
  await page.screenshot({ path: path.join(outDir, outName) })
  await browser.close()
  if (errors.length) throw new Error('browser errors: ' + errors.join('; '))
  console.log('captured', outName)
}

;(async () => {
  await capture('Painter-before.js', 'DFHIS-32513-circlecross2-before.png')
  await capture('Painter.js', 'DFHIS-32513-circlecross2-after.png')
})().catch(err => { console.error(err.message); process.exit(1) })
