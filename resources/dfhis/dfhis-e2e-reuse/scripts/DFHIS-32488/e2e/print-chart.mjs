/**
 * 体温单打印排版验证：
 * 在真实 Chromium 打印管线（与客户端 WebView2 同一引擎）下打印改造前/后 HTML，
 * 输出 PDF 供 PyMuPDF 量测页边距与内容区域。
 */
import { chromium } from 'playwright-core'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const OUT_DIR = path.join(__dirname, 'artifacts')
const CHROME = process.env.CHROMIUM_PATH || `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell`
// 与客户端壳打印一致：A4 + 管线默认 0.4 英寸页边距（HTML 内 @page 会覆盖它）
const LAUNCHER_PRINT_MARGIN = { top: '0.4in', bottom: '0.4in', left: '0.4in', right: '0.4in' }

fs.mkdirSync(OUT_DIR, { recursive: true })

const browser = await chromium.launch({ executablePath: CHROME })
const page = await browser.newPage()
await page.goto(process.env.CHART_CHECK_URL || 'http://127.0.0.1:8791/chart-print-check.html')
await page.waitForFunction(() => Boolean(window.__PRINT_CHECK__))
const check = await page.evaluate(() => window.__PRINT_CHECK__)
console.log('contentBox(px):', JSON.stringify(check.contentBox))
console.log('pageCount:', check.defaultPageCount)

async function printHtml (name, html) {
  const htmlPath = path.join(OUT_DIR, `${name}.html`)
  fs.writeFileSync(htmlPath, html)
  const p = await browser.newPage()
  await p.goto('file://' + htmlPath)
  await p.pdf({
    path: path.join(OUT_DIR, `${name}.pdf`),
    format: 'A4',
    printBackground: true,
    margin: LAUNCHER_PRINT_MARGIN
  })
  await p.close()
}

await printHtml('before-legacy', check.legacyHtml)
await printHtml('after-default', check.defaultHtml)
await printHtml('after-zero-margin', check.zeroMarginHtml)
await printHtml('after-custom-margin', check.customHtml)
await browser.close()
console.log('artifacts written to', OUT_DIR)
