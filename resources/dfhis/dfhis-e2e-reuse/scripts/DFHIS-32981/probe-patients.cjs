// 探针：登录→选科室→病人列表状态
const pw = require('../_portable_e2e_env.cjs').loadPlaywright()
const fs = require('fs')
const CRED = JSON.parse(fs.readFileSync(require('../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32856/e2e/.cred'), 'utf8'))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
;(async () => {
  const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--no-proxy-server', '--proxy-server=direct://'] })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  await page.goto('http://localhost:9000/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 120000 })
  await page.waitForTimeout(4000)
  const acc = page.getByPlaceholder('请输入账户/账号')
  await acc.click(); await acc.fill(''); await acc.type(CRED.username, { delay: 60 }); await acc.press('Tab')
  await page.waitForTimeout(2500)
  const pwd = page.getByPlaceholder('请输入您的密码')
  await pwd.click(); await pwd.fill(''); await pwd.type(CRED.password, { delay: 60 })
  await page.getByPlaceholder('请选择系统').click({ force: true })
  let picked = false
  for (let i = 0; i < 25 && !picked; i++) {
    await page.waitForTimeout(700)
    for (const sel of ['.applicationPop .app-item:visible', '.el-select-dropdown:visible li']) {
      const it = page.locator(sel).filter({ hasText: '病区医生站' }).first()
      if (await it.count()) { await it.click(); picked = true; break }
    }
    if (i % 5 === 4) await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  }
  log('系统已选:', picked)
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(e => e.innerText && e.innerText.replace(/\s/g, '') === '登录' && e.offsetParent)
    if (b) b.click()
  })
  await page.waitForTimeout(20000)
  await page.screenshot({ path: require('../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32981/evidence/probe-after-login.png') })
  // 任意对话框状态
  const dlgs = await page.evaluate(() => [...document.querySelectorAll('.df-dialog')].filter(d => d.offsetParent).map(d => (d.innerText || '').replace(/\s+/g, ' ').slice(0, 120)))
  log('可见对话框:', JSON.stringify(dlgs))
  // 科室弹窗处理
  for (let i = 0; i < 20; i++) {
    const closed = await page.evaluate(() => {
      const dlg = [...document.querySelectorAll('.df-dialog')].find(d => d.offsetParent && d.innerText && d.innerText.includes('选择科室'))
      if (!dlg) return true
      const row = [...dlg.querySelectorAll('tr, li, div, span')].find(e => e.children.length === 0 && (e.innerText || '').trim() === '测试住院科室')
      if (row) row.click()
      const ok = [...dlg.querySelectorAll('button')].find(b => b.innerText.trim().replace(/\s/g, '') === '确定')
      if (ok) ok.click()
      return false
    })
    if (closed) break
    await page.waitForTimeout(2500)
  }
  await page.waitForTimeout(12000)
  await page.screenshot({ path: require('../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32981/evidence/probe-after-dept.png') })
  const state = await page.evaluate(() => ({
    cards: document.querySelectorAll('.is-card').length,
    cardTexts: [...document.querySelectorAll('.is-card')].slice(0, 12).map(c => (c.innerText || '').replace(/\s+/g, ' ').slice(0, 60)),
    bodySnippet: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 300)
  }))
  log('卡片数:', state.cards); log('卡片样例:', JSON.stringify(state.cardTexts, null, 1)); log('页面片段:', state.bodySnippet)
  await browser.close()
})().catch(e => { console.error('PROBE ERROR', e); process.exit(1) })
