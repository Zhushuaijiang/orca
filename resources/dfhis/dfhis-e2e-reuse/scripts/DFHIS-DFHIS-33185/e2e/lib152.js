// 152 壳登录与挂号收费档案管理导航的复用助手
const fs = require('fs')
const path = require('path')

const BASE = process.env.DFHIS_BASE || 'http://192.168.1.152:8015'
const SHOTS = path.join(__dirname, 'shots')
const log = (...a) => console.log('[e2e]', ...a)
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name + '.png') }).then(() => log('截图:', name)).catch(e => log('截图失败:', name, e.message))

function creds () {
  const txt = fs.readFileSync(process.env.HOME + '/.dfhis-e2e-env', 'utf8')
  const get = k => (txt.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim()
  return { username: get('DFHIS_USERNAME'), password: get('DFHIS_PASSWORD') }
}

async function login (page, systemName = '挂号收费') {
  const { username, password } = creds()
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 60000 })
  await page.getByPlaceholder('请输入账户/账号').fill(username)
  await page.getByPlaceholder('请输入账户/账号').press('Tab')
  await page.waitForTimeout(3000)
  await page.getByPlaceholder('请输入您的密码').fill(password)
  await page.waitForTimeout(500)
  await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  let picked = false
  for (let i = 0; i < 20 && !picked; i++) {
    await page.waitForTimeout(700)
    const item = page.locator('.el-select-dropdown:visible li, .applicationPop .app-item:visible').filter({ hasText: systemName }).first()
    if (await item.count()) { await item.click(); picked = true; break }
    if (i % 5 === 4) await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  }
  if (!picked) throw new Error('登录系统下拉未找到: ' + systemName)
  const loginBtn = page.getByRole('button', { name: /登\s*录/ }).first()
  if (await loginBtn.isEnabled().catch(() => false)) await loginBtn.click()
  else await page.locator('button:has-text("登")').first().click({ force: true })
  await page.waitForTimeout(6000)
  if (await page.getByPlaceholder('请输入您的密码').count()) throw new Error('登录失败，仍停留在登录页')
  log('登录成功:', page.url())
}

async function gotoDangAn (page) {
  await page.evaluate(() => {
    history.pushState({}, '', '/apps/23/dangAnGl')
    dispatchEvent(new PopStateEvent('popstate'))
  })
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(1000)
    const ready = await page.evaluate(() => document.body.innerText.includes('病人查重信息'))
    if (ready) break
  }
  await page.waitForTimeout(1500)
  log('档案管理就绪:', page.url())
}

async function searchName (page, name) {
  const input = page.locator('input[placeholder="姓名"]').first()
  await input.click()
  await input.fill(name)
  await page.locator('input[placeholder="姓名"]').first().press('Tab')
  await page.waitForTimeout(4000)
}

async function readDuplicateTable (page) {
  return page.evaluate(() => {
    const vis = el => !!(el && el.getClientRects && el.getClientRects().length && getComputedStyle(el).display !== 'none')
    const heads = [...document.querySelectorAll('.df-table th, .el-table th, table th')].filter(vis).map(th => th.innerText.trim()).filter(Boolean)
    const rows = []
    for (const tr of [...document.querySelectorAll('.df-table tbody tr, .el-table tbody tr, table tbody tr')].filter(vis)) {
      const cells = [...tr.querySelectorAll('td')].map(td => td.innerText.trim())
      if (cells.length) rows.push(cells.slice(0, 14))
    }
    return { heads: heads.slice(0, 20), rows: rows.slice(0, 8), count: rows.length }
  })
}

module.exports = { BASE, SHOTS, log, shot, creds, login, gotoDangAn, searchName, readDuplicateTable }
