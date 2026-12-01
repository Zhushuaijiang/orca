const { chromium } = require('playwright-core')
const fs = require('fs')

const MAIN = 'http://localhost:9000'
const PW = fs.readFileSync(__dirname + '/.pw.txt', 'utf8').trim()
const SHOT_DIR = __dirname + '/shots'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const log = (...a) => console.log('[e2e]', ...a)

async function clearOverlays (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper,.el-message,.v-modal').forEach(el => el.remove())
  })
}

async function setup (page) {
  await page.goto(MAIN, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(5000)
  await page.fill('input[placeholder="请输入账户/账号"]', 'DBA')
  await page.fill('input[placeholder="请输入您的密码"]', PW)
  await page.click('input[placeholder="请选择系统"]')
  await sleep(1500)
  await page.evaluate(() => {
    const t = Array.from(document.querySelectorAll('li')).find(li => li.innerText.includes('180102'))
    if (t) t.click()
  })
  await sleep(1000)
  await page.click('button:has-text("登 录")')
  await sleep(9000)
  await page.goto(MAIN + '/apps/18/ZhuYuanShouShuFyLr', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(12000)
  await page.evaluate(() => {
    const dates = Array.from(document.querySelectorAll('input[placeholder="开始日期"], input[placeholder="结束日期"]'))
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(dates[0], '2026-08-01')
    dates[0].dispatchEvent(new Event('input', { bubbles: true }))
    setter.call(dates[1], '2026-09-03')
    dates[1].dispatchEvent(new Event('input', { bubbles: true }))
  })
  await sleep(800)
  const q = page.locator('input[placeholder="请输入姓名/床号/健康号/住院号"]')
  await q.first().click({ force: true })
  await page.keyboard.type('240000705')
  await sleep(400)
  await page.evaluate(() => {
    const b = Array.from(document.querySelectorAll('button, .df-button, span')).find(x => x.offsetParent && x.innerText.trim() === '查询')
    if (b) b.click()
  })
  await sleep(6000)
  await clearOverlays(page)
  await page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('[class*=dx-data-row]')).filter(r => r.offsetParent)
    const row = rows.find(r => r.innerText.includes('唐测试'))
    if (row) row.click()
  })
  await sleep(5000)
  await clearOverlays(page)
  await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('*')).filter(e => e.__vue__)
    const pageVm = els.map(e => e.__vue__).find(v => v.$options && v.$options.name === 'ZhuYuanShouShuFyLr')
    if (pageVm && pageVm.$refs && pageVm.$refs.zhuYuanFeiYongLrUc) pageVm.$refs.zhuYuanFeiYongLrUc.addNewRow()
  })
  await sleep(4000)
  await clearOverlays(page)
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1680, height: 1050 } })
  page.on('pageerror', err => log('pageerror:', err.message.slice(0, 150)))
  await setup(page)

  // 组件级真实链路：真实接口 getHaoCaiKc + 真实 querySelectListWeiCai
  const prep = await page.evaluate(async () => {
    const els = Array.from(document.querySelectorAll('*')).filter(e => e.__vue__)
    const pageVm = els.map(e => e.__vue__).find(v => v.$options && v.$options.name === 'ZhuYuanShouShuFyLr')
    const uc = pageVm && pageVm.$refs && pageVm.$refs.zhuYuanFeiYongLrUc
    if (!uc) return { err: 'no-uc' }
    const row = uc.tableData[0]
    if (!row) return { err: 'no-row' }
    row.xiangMuLx = 4
    row.kuCunGlBz = 0
    row.xiangMuId = '04'
    row.jiaGeId = '04'
    row.keShiDuiYing = await uc.getHaoCaiKc(row, '04')
    const cur = uc.currentKeShi || {}
    row.zhiXingKs = cur.keShiId
    row.zhiXingKsMc = cur.keShiMc
    return {
      curKeShi: cur.keShiMc + '(' + cur.keShiId + ')',
      keShiDuiYingLen: (row.keShiDuiYing || []).length,
      keShiDuiYingFirst3: (row.keShiDuiYing || []).slice(0, 3).map(k => k.KESHIMC + '/' + k.KUCUNSL),
      zhiXingKsIdx: (row.keShiDuiYing || []).findIndex(k => String(k.KESHIID) === String(cur.keShiId))
    }
  })
  log('prep:', JSON.stringify(prep, null, 1))

  // 断言查询结果第一行
  const qres = await page.evaluate(async () => {
    const els = Array.from(document.querySelectorAll('*')).filter(e => e.__vue__)
    const pageVm = els.map(e => e.__vue__).find(v => v.$options && v.$options.name === 'ZhuYuanShouShuFyLr')
    const uc = pageVm && pageVm.$refs && pageVm.$refs.zhuYuanFeiYongLrUc
    const row = uc.tableData[0]
    const res = await uc.querySelectListWeiCai({ page: 1, pagesize: 20, keyword: '' }, row)
    return {
      total: res.total,
      firstRow: res.list[0] ? res.list[0].KESHIMC + '(' + res.list[0].KESHIID + ') 库存' + res.list[0].KUCUNSL : 'EMPTY',
      first3: res.list.slice(0, 3).map(i => i.KESHIMC),
      zhiXingKs: row.zhiXingKs,
      pass: res.list[0] && String(res.list[0].KESHIID) === String(row.zhiXingKs)
    }
  })
  log('querySelectListWeiCai result:', JSON.stringify(qres, null, 1))

  // UI：单元格填充显示 + 打开执行科室下拉截图
  await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('*')).filter(e => e.__vue__)
    const pageVm = els.map(e => e.__vue__).find(v => v.$options && v.$options.name === 'ZhuYuanShouShuFyLr')
    const uc = pageVm && pageVm.$refs && pageVm.$refs.zhuYuanFeiYongLrUc
    const row = uc.tableData[0]
    row.xiangMuMc = '卫材（DFHIS-32292 验证行）'
    uc.$set ? null : null
  })
  await sleep(1500)
  await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('*')).filter(e => e.__vue__)
    const pageVm = els.map(e => e.__vue__).find(v => v.$options && v.$options.name === 'ZhuYuanShouShuFyLr')
    const uc = pageVm && pageVm.$refs && pageVm.$refs.zhuYuanFeiYongLrUc
    uc.switchToEditingSlot('zhiXingKs', 0)
  })
  await sleep(3500)
  await clearOverlays(page)
  await page.screenshot({ path: SHOT_DIR + '/14-zhixingks-dropdown.png' })
  const dropdown = await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll('.df-select-dropdown li, [class*=df-select-dropdown] li, .df_select_page li')).filter(o => o.offsetParent)
    return items.slice(0, 6).map(o => o.innerText.replace(/\s+/g, '|'))
  })
  log('dropdown items:', JSON.stringify(dropdown))
  await browser.close()
  log('PASS' === (qres.pass ? 'PASS' : 'FAIL') ? 'RUNTIME_ASSERT:' + (qres.pass ? 'PASS' : 'FAIL') : '')
})().catch(e => { console.error('FATAL', e.message); process.exit(1) })
