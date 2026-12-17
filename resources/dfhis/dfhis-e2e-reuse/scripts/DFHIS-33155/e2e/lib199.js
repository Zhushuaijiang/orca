/** DFHIS-33155 复现脚本：诊间挂号→收取挂号费→不完成接诊→删除诊查费→保存 */
const fs = require('fs')
const path = require('path')

const BASE = process.env.DFHIS_BASE_URL || 'http://192.168.199.101:8015'
const SHOTS = path.join(__dirname, 'shots')
const log = (...a) => console.log('[e2e]', ...a)
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name + '.png') }).then(() => log('截图:', name)).catch(() => {})

function readPassword () {
  const value = process.env.E2E_PASSWORD || process.env.DFHIS_PASSWORD
  if (!value) throw Error('Set E2E_PASSWORD or DFHIS_PASSWORD')
  return value
}

const clickBtnInLayer = (page, layerText, btnText) => page.evaluate(`(() => {
  const vis = el => !!(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none')
  const btns = [...document.querySelectorAll('button')].filter(vis)
  for (const btn of btns) {
    if (btn.textContent.replace(/\\s/g, '') !== '${btnText}' || btn.disabled) continue
    let p = btn
    for (let i = 0; i < 12 && p; i++) {
      if (vis(p) && p.textContent && p.textContent.includes('${layerText}')) { btn.click(); return true }
      p = p.parentElement
    }
  }
  return false
})()`).catch(() => false)

async function tryLogin (page, pwd) {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 60000 })
  await page.getByPlaceholder('请输入账户/账号').fill('DBA')
  await page.getByPlaceholder('请输入您的密码').fill(pwd)
  await page.waitForTimeout(1000)
  await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  let picked = false
  for (let i = 0; i < 25 && !picked; i++) {
    await page.waitForTimeout(700)
    // 199 上门诊医生站显示为【040101】门（急）诊医生站（含插入的「（急）」，不能按连续子串「门诊医生站」匹配）
    const dd = page.locator('.el-select-dropdown:visible li, .applicationPop .app-item:visible').filter({ hasText: '门（急）诊医生站' }).first()
    if (await dd.count()) { await dd.click(); picked = true; break }
    if (i % 5 === 4) await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  }
  if (!picked) await page.getByText('门（急）诊医生站', { exact: false }).last().click().catch(() => {})
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  await page.waitForTimeout(4000)
  // 登录失败探测：还在登录页或有错误提示
  const err = await page.evaluate(`(() => {
    const vis = el => !!(el && el.getClientRects().length)
    const msg = [...document.querySelectorAll('.df-message, .el-message, .df-utils-message-wrapper')].filter(vis).map(e => e.textContent).join('|')
    const stillLogin = !!document.querySelector('input[placeholder="请输入您的密码"]')
    return { msg, stillLogin }
  })()`)
  if (err.stillLogin || /错误|失败|不正确/.test(err.msg || '')) return { ok: false, msg: err.msg }
  const deptDialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '选择科室' }).first()
  if (await deptDialog.isVisible().catch(() => false)) {
    await deptDialog.getByRole('button', { name: /确\s*定/ }).last().click()
    log('已确认科室选择')
  }
  await page.waitForTimeout(8000)
  return { ok: true, url: page.url() }
}

async function login (page) {
  const pwd = readPassword()
  const candidates = [pwd]
  for (let i = 0; i < candidates.length; i++) {
    const r = await tryLogin(page, candidates[i])
    if (r.ok) { log('登录成功 (候选#' + i + ')', r.url || ''); return true }
    log('登录候选#' + i + '失败', r.msg || '')
    if (i < candidates.length - 1) {
      // 回登录页重试
      await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {})
      await page.waitForTimeout(2000)
    }
  }
  return false
}

async function gotoPatientList (page) {
  if (!page.url().includes('mzBingRenLb')) {
    // 从登录落点 URL 取当前门诊应用号（如 /apps/07），再进病人列表
    const m = page.url().match(/\/apps\/(\d+)\//)
    const appId = m ? m[1] : '04'
    await page.goto(BASE + '/apps/' + appId + '/mzBingRenLb', { waitUntil: 'domcontentloaded' }).catch(() => {})
    await page.waitForTimeout(8000)
    log('导航后URL:', page.url())
  }
  for (let i = 0; i < 30; i++) {
    const ok = await page.getByRole('button', { name: '诊间挂号' }).isVisible().catch(() => false)
    if (ok) return true
    await page.waitForTimeout(1000)
  }
  return false
}


module.exports = { BASE, login, gotoPatientList }
