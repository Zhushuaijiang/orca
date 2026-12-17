/** 公共：登录门户并进入门诊医生站 + 通用弹层操作 */
const fs = require('fs')
const path = require('path')
const BASE = 'http://localhost:9000'
const log = (...a) => console.log('[e2e]', ...a)

async function login (page) {
  const pwd = fs.readFileSync(path.join(__dirname, '.cred'), 'utf8').trim()
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  await page.getByPlaceholder('请输入账户/账号').fill('DBA')
  await page.getByPlaceholder('请输入您的密码').fill(pwd)
  await page.waitForTimeout(1200)
  await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  // 两种形态：el-select 下拉 或 applicationPop 抽屉，等“门诊医生站”出现
  let picked = false
  for (let i = 0; i < 25 && !picked; i++) {
    await page.waitForTimeout(700)
    const dd = page.locator('.el-select-dropdown:visible li').filter({ hasText: '门诊医生站' }).first()
    if (await dd.count()) { await dd.click(); picked = true; break }
    const item = page.locator('.applicationPop .app-item:visible').filter({ hasText: '门诊医生站' }).first()
    if (await item.count()) { await item.click(); picked = true; break }
    if (i % 5 === 4) await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  }
  if (picked) log('已选择系统：门诊医生站')
  else {
    await page.getByText('门诊医生站', { exact: false }).last().click()
    log('已按文本兜底选择门诊医生站')
  }
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  log('已点击登录')
  await page.waitForTimeout(3000)
  const deptDialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '选择科室' }).first()
  if (await deptDialog.isVisible().catch(() => false)) {
    await deptDialog.getByRole('button', { name: /确\s*定/ }).last().click()
    log('已确认科室选择')
  }
  await page.waitForTimeout(8000)
  log('URL:', page.url())
  // 确保落在病人列表页
  if (!page.url().includes('mzBingRenLb')) {
    await page.goto(BASE + '/apps/04/mzBingRenLb', { waitUntil: 'domcontentloaded' }).catch(() => {})
    await page.waitForTimeout(8000)
    log('导航后URL:', page.url())
  }
  // 等“诊间挂号”按钮出现（子应用挂载完成标志）
  for (let i = 0; i < 30; i++) {
    const ok = await page.getByRole('button', { name: '诊间挂号' }).isVisible().catch(() => false)
    if (ok) break
    await page.waitForTimeout(1000)
  }
}

// 在包含 layerText 的可见弹层中点击文本为 btnText 的按钮（对 fixed 弹窗也有效）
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

// 诊间挂号一个测试病人并进入病历页（慢接口，全程轮询确认提示）
async function registerPatient (page, cardNo, log) {
  log = log || (() => {})
  // 若当前在病历页，先回病人列表
  let ghBtn = await page.getByRole('button', { name: '诊间挂号' }).isVisible().catch(() => false)
  if (!ghBtn) {
    await page.getByText('病人列表', { exact: true }).first().click().catch(() => {})
    await page.waitForTimeout(4000)
  }
  await page.getByRole('button', { name: '诊间挂号' }).click()
  await page.waitForTimeout(3000)
  const card = page.getByPlaceholder('请输入就诊卡号或姓名').last()
  await card.click()
  await card.fill(cardNo)
  await page.keyboard.press('Enter')
  log('已输入卡号:', cardNo)
  const t0 = Date.now()
  let ghClicked = false
  while (Date.now() - t0 < 90000) {
    // 病历页就绪？
    const ready = await page.getByRole('button', { name: /^完\s*成$/ }).last().isVisible().catch(() => false)
    if (ready) { log('已进入病历页'); return true }
    // 确认任意“是否继续”提示
    if (await clickBtnInLayer(page, '是否继续', '确定')) log('已确认继续提示')
    // 医保病人触发的读卡弹窗：取消
    if (await clickBtnInLayer(page, '医保类型', '取消')) log('已关闭读卡弹窗')
    // 挂号按钮可点后点击
    if (!ghClicked) {
      const r = await page.evaluate(`(() => {
        const vis = el => !!(el && el.getClientRects && el.getClientRects().length)
        const btn = [...document.querySelectorAll('button')].filter(vis)
          .find(b => b.textContent.replace(/\\s/g, '') === '挂号' && !b.disabled)
        if (btn) { btn.click(); return true }
        return false
      })()`)
      if (r) { ghClicked = true; log('已点击挂号') }
    }
    await page.waitForTimeout(1500)
  }
  return false
}

module.exports = { login, log, BASE, clickBtnInLayer, registerPatient }
