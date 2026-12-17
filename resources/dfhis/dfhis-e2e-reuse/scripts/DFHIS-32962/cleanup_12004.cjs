// DFHIS-32962 数据清理：把早期迭代遗留为已接受的 12004 还原为申请中
const { chromium } = require('playwright-core')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
async function firstVisible (locators) {
  for (const locator of locators) {
    const count = Math.min(await locator.count().catch(() => 0), 40)
    for (let i = 0; i < count; i++) { const c = locator.nth(i); if (await c.isVisible().catch(() => false)) return c }
  }
  return null
}
async function acrossFrames (page, factories) {
  for (const frame of page.frames()) { const hit = await firstVisible(factories.map(f => f(frame))); if (hit) return hit }
  return null
}
;(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server'] })
  const context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
  await context.addInitScript(() => { window.chrome = { ...window.chrome, isDfHisLauncherStart: false } })
  const page = await context.newPage()
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(15000)
  const user = await acrossFrames(page, [f => f.getByPlaceholder('请输入账户/账号'), f => f.getByPlaceholder('请输入账号')])
  const pass = await acrossFrames(page, [f => f.getByPlaceholder('请输入您的密码'), f => f.getByPlaceholder('请输入密码')])
  await user.fill(process.env.DFHIS_USERNAME || ''); await user.press('Tab'); await page.waitForTimeout(2500)
  await pass.fill(process.env.DFHIS_PASSWORD || '')
  const sysInput = await acrossFrames(page, [f => f.getByPlaceholder('请选择系统')])
  if (sysInput) { await sysInput.click(); await page.waitForTimeout(2000); const st = await acrossFrames(page, [f => f.locator('li.app-item', { hasText: '病区医生站' }).first(), f => f.getByText('病区医生站', { exact: true })]); await st.click(); await page.waitForTimeout(800) }
  const loginBtn = await acrossFrames(page, [f => f.getByRole('button', { name: /登\s*录/ }), f => f.getByText(/登\s*录/, { exact: true })])
  await loginBtn.click(); await page.waitForTimeout(3000)
  const deptDialog = await acrossFrames(page, [f => f.getByText('选择科室', { exact: true }), f => f.getByText('选择病区', { exact: true })])
  if (deptDialog) { const cand = await acrossFrames(page, [f => f.getByText('综合内一病区')]); await cand.click(); const confirm = await acrossFrames(page, [f => f.getByRole('button', { name: /确\s*定/ })]); if (confirm) await confirm.click() }
  await page.waitForTimeout(6000)
  const menu = await acrossFrames(page, [f => f.getByText('菜单', { exact: true })]); await menu.click(); await page.waitForTimeout(1200)
  const item = await acrossFrames(page, [f => f.getByText('会诊查询', { exact: true })]); await item.click(); await page.waitForTimeout(6000)
  // 接收 + 日期放宽
  const radioJs = await acrossFrames(page, [f => f.getByText('接收', { exact: true })]); await radioJs.click(); await page.waitForTimeout(2000)
  for (const frame of page.frames()) {
    const inputs = frame.locator('.df-search-bar input, form input, .df-search-bar-item input')
    const count = await inputs.count().catch(() => 0)
    const dts = []
    for (let i = 0; i < count && dts.length < 1; i++) { const v = await inputs.nth(i).inputValue().catch(() => ''); if (/^\d{4}-\d{2}-\d{2}/.test(v)) dts.push(inputs.nth(i)) }
    if (dts.length) { await dts[0].click(); await dts[0].fill('2026-07-01 00:00:00'); await page.keyboard.press('Enter'); await dts[0].press('Tab'); await page.waitForTimeout(800) }
  }
  const q = await acrossFrames(page, [f => f.locator('button', { hasText: '查询' })]); if (q) await q.click()
  await page.waitForTimeout(4000)
  const r = await page.evaluate(() => {
    for (const el of document.querySelectorAll('*')) {
      const vm = el.__vue__
      if (vm && vm.$options && vm.$options.name === 'HuiZhenChaXun' && typeof vm.handleDeltailClick === 'function' && vm.$el && vm.$el.isConnected) {
        const pt = (vm.$children || []).find(c => c.$options.name === 'PutongHuiZhen')
        if (!pt) return 'no-list'
        const row = (pt.puTongHuiZhenData || []).find(x => String(x.huiZhenDanId) === '12004')
        if (!row) return 'no-12004:' + (pt.puTongHuiZhenData || []).length
        vm.handleDeltailClick(row)
        return 'opened'
      }
    }
    return 'no-vm'
  })
  console.log('open:', r)
  if (r !== 'opened') { await browser.close(); process.exit(1) }
  let dlg = null
  for (let w = 0; w < 15 && !dlg; w++) { await page.waitForTimeout(1000); dlg = await acrossFrames(page, [f => f.getByText('会诊申请', { exact: true })]) }
  if (!dlg) { console.error('dialog not open'); await browser.close(); process.exit(1) }
  await page.waitForTimeout(2500)
  const cancel = await acrossFrames(page, [f => f.locator('.dialog-footer').getByText('取消接受', { exact: true })])
  if (!cancel) { console.error('no 取消接受'); await page.screenshot({ path: 'out/cleanup-fail.png', fullPage: true }); await browser.close(); process.exit(1) }
  await cancel.click(); await page.waitForTimeout(1000)
  const ok = await acrossFrames(page, [f => f.getByRole('button', { name: /确\s*定/ })])
  if (ok) await ok.click()
  await page.waitForTimeout(3000)
  await page.screenshot({ path: 'out/cleanup-12004.png', fullPage: true })
  console.log('cleanup done')
  await browser.close()
})().catch(e => { console.error('CLEANUP FAILED:', e.message); process.exit(1) })
