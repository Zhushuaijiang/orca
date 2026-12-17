// DFHIS-32509 验收：病区医生站诊疗开立 → 规则引擎请求是否携带患者当前有效诊疗医嘱
// 前置：df-web-main:9000(代理152) + df-web-bui:8034 + df-web-zhuyuanysz:8028(本需求改动) + df-web-zhuyuanhsz:8016(病人列表)
// 用法: node accept-32509.js
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const SHOTS = path.resolve(__dirname, '../evidence/screenshots')
const PORTAL = process.env.E2E_PORTAL || 'http://localhost:9001/'
const PASSWORD = (process.env.E2E_PASSWORD || fs.readFileSync(path.resolve(__dirname, '.credential'), 'utf8')).trim()
const OUT = { requests: [], responses: [] }

function shot (page, name) {
  return page.screenshot({ path: path.join(SHOTS, `DFHIS-32509-${name}.png`) })
}

async function clearOverlays (frame) {
  try {
    await frame.evaluate(`(() => {
      document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())
    })()`)
  } catch (e) {}
}

async function main () {
  fs.mkdirSync(SHOTS, { recursive: true })
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1680, height: 1000 } })
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  // 病区医生站 iframe 与门户跨域时，web-bui 需从本地 bui dev server 加载（否则会误加载自身 /apps/00/ 卡“加载中”）
  const BUI_URL = process.env.E2E_BUI_URL || '//localhost:8035'
  await context.addInitScript((url) => {
    try { sessionStorage.setItem('buiDebuggerUrl', url) } catch (e) {}
  }, BUI_URL)

  // 捕获规则引擎请求/响应
  page.on('request', req => {
    if (req.url().includes('easyRulesCommon')) {
      OUT.requests.push({ url: req.url(), method: req.method(), postData: req.postData() })
      console.log('[capture] 规则请求:', req.url())
    }
  })
  page.on('response', async res => {
    if (res.url().includes('easyRulesCommon')) {
      let body = ''
      try { body = await res.text() } catch (e) { body = 'READ_FAIL:' + e.message }
      OUT.responses.push({ url: res.url(), status: res.status(), body })
      console.log('[capture] 规则响应 status:', res.status(), 'body:', body.slice(0, 400))
    }
  })

  try {
    // ---- 登录 ----
    await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.locator('input').first().waitFor({ timeout: 120000 })
    const loginInputs = page.locator('input')
    await loginInputs.nth(0).fill('DBA')
    await loginInputs.nth(1).fill(PASSWORD)
    await loginInputs.nth(2).click()
    await page.waitForTimeout(1500)
    // 系统选择：病区医生站（下拉 or 应用抽屉两种形态）
    let picked = false
    for (let i = 0; i < 40 && !picked; i++) {
      const li = page.locator('.el-select-dropdown:visible li').filter({ hasText: '病区医生站' }).first()
      if (await li.count()) { await li.click(); picked = true; break }
      const drawer = page.locator('.applicationPop:visible').first()
      if (await drawer.count()) {
        const item = drawer.locator('.item-name, .app-item').filter({ hasText: '病区医生站' }).first()
        if (await item.count()) {
          await item.scrollIntoViewIfNeeded().catch(() => {})
          await item.click({ force: true }).catch(() => {})
          picked = true
          break
        }
      } else if (i % 3 === 0) {
        await loginInputs.nth(2).click({ force: true }).catch(() => {})
      }
      await page.waitForTimeout(900)
    }
    console.log('[ok] 选择系统病区医生站:', picked)
    if (!picked) {
      await page.getByText('病区医生站', { exact: false }).first().click().catch(() => {})
      console.log('[warn] 文本兜底点击病区医生站')
    }
    await page.waitForTimeout(1200)
    const loginBtn = page.getByRole('button', { name: /登\s*录/ })
    for (let i = 0; i < 30; i++) {
      if (!(await loginBtn.isDisabled().catch(() => true))) break
      await page.waitForTimeout(1000)
    }
    await loginBtn.click()
    await page.waitForTimeout(4000)
    const deptDialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '选择科室' }).first()
    if (await deptDialog.isVisible().catch(() => false)) {
      const target = deptDialog.getByText('测试住院科室', { exact: true }).first()
      if (await target.count()) await target.click()
      await page.waitForTimeout(400)
      await deptDialog.getByRole('button', { name: /确\s*定/ }).last().click()
    }
    console.log('[ok] 已登录并选择科室')
    await page.waitForTimeout(12000)

    // ---- 等病人列表（app 12 / hsz）加载后截图，再用门户全局事件打开目标病人 ----
    const BING_REN_ZY_ID = process.env.E2E_BINGRENZYID || '154653' // testtest：已有Ⅰ级护理(执行中)
    let listReady = false
    const listDeadline = Date.now() + 120000
    while (Date.now() < listDeadline && !listReady) {
      for (const f of page.frames()) {
        if (f.url().includes('/apps/12/') || f.url().includes('localhost:8016')) {
          const cnt = await f.locator('tr, .chuang-wei-card, .bed-card, [class*="card"]').count().catch(() => 0)
          if (cnt > 3) { listReady = true; break }
        }
      }
      await page.waitForTimeout(2000)
    }
    console.log('[ok] 病人列表就绪:', listReady)
    await page.waitForTimeout(2000)
    await shot(page, '01-patient-list')
    const hasEvent = await page.evaluate(`(() => !!(window.globalEvent && window.globalEvent.emit))()`)
    console.log('[info] window.globalEvent 可用:', hasEvent)
    await page.evaluate(`(() => { window.globalEvent.emit('openPatientTab', {bingRenZyId: '${BING_REN_ZY_ID}', menZhenZyBz: '2'}) })()`)
    console.log('[ok] 已发送 openPatientTab 事件:', BING_REN_ZY_ID)

    // ---- 等病区医生站子应用 frame(8028) 就绪（可能同时存在预加载 iframe，逐个探测） ----
    let ysz = null
    const deadline = Date.now() + 240000
    while (Date.now() < deadline && !ysz) {
      const candidates = page.frames().filter(f => f.url().includes('localhost:8028'))
      for (const f of candidates) {
        try {
          await f.getByText('F1开嘱', { exact: false }).first().waitFor({ timeout: 3000 })
          ysz = f
          break
        } catch (e) {
          try {
            const input = f.locator('#kai-yi-zhu')
            const cnt = await input.count()
            if (cnt > 0) { ysz = f; break }
          } catch (e2) {}
        }
      }
      if (!ysz) await page.waitForTimeout(2000)
    }
    if (!ysz) {
      await shot(page, 'fail-no-ysz-frame')
      throw new Error('病区医生站子应用 frame 未就绪（截图 fail-no-ysz-frame）')
    }
    console.log('[ok] 病区医生站子应用 frame 就绪:', ysz.url().slice(0, 80))
    // 处理可能的开单科室弹窗
    const modalDeadline = Date.now() + 60000
    while (Date.now() < modalDeadline) {
      try {
        const modalText = ysz.getByText('选择开单科室', { exact: true })
        if (await modalText.isVisible({ timeout: 1500 })) {
          await ysz.getByRole('button', { name: '确定' }).first().click({ timeout: 5000 })
          console.log('[ok] 开单科室弹窗已确定')
          break
        }
      } catch (e) {}
      await page.waitForTimeout(1500)
    }
    await page.waitForTimeout(3000)
    await clearOverlays(ysz)
    await shot(page, '02-yizhu-page')

    // ---- 打开 F1 开嘱 ----
    const f1 = ysz.getByText('F1开嘱', { exact: false }).first()
    if (await f1.count()) {
      await f1.click().catch(() => {})
      console.log('[ok] 已点击 F1开嘱')
    } else {
      console.log('[warn] 未见 F1开嘱 按钮，尝试直接操作输入框')
    }
    await page.waitForTimeout(3000)

    // ---- 选择可见的开立输入框（默认“全部”分类输入框即为可见实例）----
    const keyword = process.env.E2E_ZHENLIAO_KEYWORD || '肛周护理'
    let targetInput = null
    for (let i = 0; i < 20 && !targetInput; i++) {
      const all = await ysz.locator('#kai-yi-zhu').all()
      for (const it of all) {
        if (await it.isVisible().catch(() => false)) { targetInput = it; break }
      }
      if (!targetInput) await page.waitForTimeout(1000)
    }
    if (!targetInput) {
      await shot(page, 'fail-no-visible-input')
      throw new Error('未找到可见的诊疗开立输入框（截图 fail-no-visible-input）')
    }
    console.log('[ok] 找到可见开立输入框')
    await targetInput.click({ force: true })
    await targetInput.fill('')
    await targetInput.type(keyword, { delay: 80 })
    console.log('[ok] 已输入关键字:', keyword)
    await page.waitForTimeout(6000)
    await shot(page, '04-search-dropdown')

    // 选择第一个下拉项
    let optionClicked = false
    for (const f of page.frames()) {
      const opt = f.locator('.el-select-dropdown:visible .el-select-dropdown__item, .el-select-dropdown:visible li').filter({ hasText: keyword }).first()
      if (await opt.count()) { await opt.click(); optionClicked = true; console.log('[ok] 已点击下拉项目'); break }
    }
    if (!optionClicked) {
      const fallback = ysz.locator('.el-select-dropdown:visible .el-select-dropdown__item').first()
      if (await fallback.count()) { await fallback.click(); optionClicked = true; console.log('[warn] 关键字未命中，选择了第一项') }
    }
    await page.waitForTimeout(8000)
    await shot(page, '05-after-select')

    // ---- 断言：规则请求载荷 ----
    const req = OUT.requests[OUT.requests.length - 1]
    if (!req) {
      console.log('[assert][FAIL] 未捕获到 easyRulesCommon 请求')
    } else {
      let payload = null
      try { payload = JSON.parse(req.postData) } catch (e) {}
      const yiZhuList = payload && payload.yiZhuList ? payload.yiZhuList : []
      console.log('[assert] 规则请求 yiZhuList 条数:', yiZhuList.length)
      console.log('[assert] 规则请求 yiZhuList:', JSON.stringify(yiZhuList.map(z => ({ yiZhuMc: z.yiZhuMc, yiZhuLx: z.yiZhuLx, xiangMuId: z.xiangMuId, kaiShiSj: z.kaiShiSj })), null, 1).slice(0, 2000))
      const existingItems = yiZhuList.filter(z => z.yiZhuId && z.yiZhuId !== '')
      console.log('[assert] 携带的已有医嘱条数(应有Ⅰ级护理):', existingItems.length, JSON.stringify(existingItems.map(z => z.yiZhuMc)))
    }
    fs.writeFileSync(path.join(__dirname, 'accept-32509.out.json'), JSON.stringify(OUT, null, 2))
    console.log('[done] 输出已写入 accept-32509.out.json')
  } finally {
    await browser.close()
  }
}

main().catch(e => { console.error('[FAIL]', e.message); process.exit(1) })
