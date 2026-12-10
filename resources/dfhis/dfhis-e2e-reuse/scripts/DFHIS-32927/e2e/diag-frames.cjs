// 诊断：151 门户住院病人 iframe 实际 src 与 devDebug 替换是否生效
const fs = require('fs')
const os = require('os')
const path = require('path')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32769/e2e/node_modules/playwright-core')
const PORTAL = 'http://192.168.1.151:8015/'
const PROFILE_DIR = path.join(os.tmpdir(), 'dfhis-32927-diag-profile')
const envFile = path.join(os.homedir(), '.agents/skills/dfhis-company-environment/references/company-environment/本地开发环境信息.md')
const webEntryRow = fs.readFileSync(envFile, 'utf8').split('\n').find(line => line.includes('web入口地址'))
const columns = webEntryRow.split('|').map(c => c.trim()).filter(Boolean)
const username = columns.at(-2), password = columns.at(-1)
const sleep = ms => new Promise(r => setTimeout(r, ms))
;(async () => {
  fs.rmSync(PROFILE_DIR, { recursive: true, force: true })
  const context = await chromium.launchPersistentContext(PROFILE_DIR, { channel: 'chrome', headless: true, ignoreHTTPSErrors: true, viewport: { width: 1600, height: 1000 }, args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server'] })
  const page = context.pages()[0] || await context.newPage()
  await page.addInitScript(() => {
    sessionStorage.setItem('devDebug', 'test')
    sessionStorage.setItem('df-web-zhuyuanysz', '//localhost:8028')
  })
  await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  const accountInput = page.getByPlaceholder('请输入账户/账号')
  await accountInput.waitFor({ state: 'visible', timeout: 20000 })
  await accountInput.fill(username)
  await page.getByPlaceholder('请输入您的密码').fill(password)
  await sleep(1200)
  await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)?.click() })
  await sleep(500)
  await page.getByPlaceholder('请选择系统').click({ force: true })
  await page.getByText('【100101】病区医生站', { exact: true }).click()
  await sleep(500)
  await page.getByRole('button', { name: '登 录' }).click()
  await sleep(12000)
  await page.evaluate(() => {
    try {
      const cells = [...document.querySelectorAll('div.cell')]
      const target = cells.find(el => el.textContent.trim() === '测试科室') || cells.find(el => el.textContent.trim().includes('测试'))
      if (!target) return
      const table = target.closest('.df-table')?.__vue__
      const row = table?.data?.find(item => Object.values(item).includes(target.textContent.trim()))
      if (table && row && typeof table.$parent?.handleCurrentChange === 'function') {
        table.setCurrentRow(row); table.$parent.handleCurrentChange(row)
        if (typeof table.$parent?.$parent?.handleConfirm === 'function') { table.$parent.$parent.handleConfirm(); return }
      }
      target.click()
    } catch (_) {}
  })
  await sleep(3000)
  await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)?.click() })
  await sleep(8000)
  await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.is-card')].filter(c => c.getBoundingClientRect().width > 0)
    const target = cards.find(c => (c.getAttribute('title') || '').includes('测试测试')) || cards[0]
    const vm = target?.__vue__
    if (vm?.handleDbClick) vm.handleDbClick(); else target?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })
  await sleep(12000)
  const frames = page.frames().map(f => ({ name: f.name(), url: f.url().slice(0, 160) }))
  console.log('FRAMES:', JSON.stringify(frames, null, 1))
  const devKeys = await page.evaluate(() => ({ devDebug: sessionStorage.getItem('devDebug'), zhu: sessionStorage.getItem('df-web-zhuyuanysz') }))
  console.log('sessionStorage:', JSON.stringify(devKeys))
  const iframes = await page.evaluate(() => [...document.querySelectorAll('iframe')].map(i => ({ name: i.name, src: (i.src || '').slice(0, 160), visible: i.getBoundingClientRect().width > 0 })))
  console.log('IFRAMES:', JSON.stringify(iframes, null, 1))
  await context.close()
})().catch(e => { console.error('FATAL', e); process.exit(1) })
