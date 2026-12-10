// 公共库：路由拦截 + 登录 + 选科室 + 进病人
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')

const SHOT_DIR = path.resolve(__dirname, '../evidence/screenshots')
const PASSWORD = fs.readFileSync(path.resolve(__dirname, '.credential'), 'utf8').trim()
const PORTAL = 'http://localhost:9002'

// 8028 -> 8030 (DFHIS-32044 修复 worktree), 8034 -> 8036 (df-web-bui)
async function setupRoutes (context) {
  const remap = async (route, from, to) => {
    const req = route.request()
    const url = req.url().replace(from, to)
    try {
      const resp = await route.fetch({ url })
      const headers = { ...resp.headers() }
      delete headers['content-encoding']
      delete headers['content-length']
      const body = await resp.body()
      await route.fulfill({ status: resp.status(), headers, body })
    } catch (e) {
      console.log('[route fail]', req.url().slice(0, 100), String(e).slice(0, 100))
      await route.abort()
    }
  }
  await context.route('http://localhost:8028/**', route => remap(route, 'localhost:8028', 'localhost:8030'))
  await context.route('http://localhost:8034/**', route => remap(route, 'localhost:8034', 'localhost:8036'))
}

async function newPage (browser) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  await setupRoutes(context)
  const page = await context.newPage()
  page.on('pageerror', () => {})
  return page
}

const cleanMask = `document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())`

async function login (page) {
  await page.goto(PORTAL + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(3500)
  await page.fill('input[placeholder="请输入账户/账号"]', 'DBA')
  await page.click('input[type="password"]')
  await page.waitForTimeout(5000)
  await page.click('input[placeholder="请选择系统"]')
  await page.waitForTimeout(5000)
  await page.evaluate(`(() => {
    const li = [...document.querySelectorAll('.applicationPop ul li.app-item')].find(li => li.innerText.includes('病区医生站'))
    if (li) li.click()
  })()`)
  await page.waitForTimeout(1500)
  await page.fill('input[type="password"]', PASSWORD)
  await page.waitForTimeout(500)
  await page.evaluate(cleanMask)
  await page.click('button:has-text("登")')
  await page.waitForTimeout(10000)
  await page.evaluate(cleanMask)
}

async function selectDept (page, deptName) {
  await page.evaluate(`(() => {
    const items = [...document.querySelectorAll('*')].filter(e => e.children.length === 0 && e.innerText && e.innerText.trim() === '${deptName}')
    if (items.length) items[items.length - 1].click()
  })()`)
  await page.waitForTimeout(800)
  await page.evaluate(`(() => {
    const btns = [...document.querySelectorAll('button')].filter(b => b.offsetParent && b.innerText.trim().replace(/\\s+/g,'') === '确定')
    if (btns.length) btns[btns.length - 1].click()
  })()`)
  await page.waitForTimeout(6000)
  await page.evaluate(cleanMask)
}

// 点击可见的文本叶子元素
async function clickText (page, text, exact = true) {
  return page.evaluate(`(() => {
    const els = [...document.querySelectorAll('body *')].filter(e => e.offsetParent && e.children.length === 0 && e.innerText && (${exact} ? e.innerText.trim() === '${text}' : e.innerText.includes('${text}')))
    if (!els.length) return 0
    els[els.length - 1].click()
    return els.length
  })()`)
}

async function shot (page, name) {
  await page.screenshot({ path: path.join(SHOT_DIR, `DFHIS-32044-${name}.png`) })
  console.log('[shot]', name)
}

async function launch () {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  return browser
}

module.exports = { SHOT_DIR, PASSWORD, PORTAL, launch, newPage, login, selectDept, clickText, shot, cleanMask }
