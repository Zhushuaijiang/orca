/**
 * DFHIS-32046 一次性实测脚本：152 开发环境“特殊级抗菌药物申请单-感染部位多选”
 * 复用 his_e2e_harness.js 的登录/进系统套路 + yizhu-kaili 技能的 yewugymk 直取组件实例法。
 * 用法: E2E_PASSWORD=*** NODE_PATH=./node_modules node run.js
 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const BASE = 'http://192.168.1.151:8015'
const SHOTS = path.join(__dirname, '..', 'evidence', 'screenshots')
fs.mkdirSync(SHOTS, { recursive: true })
const shot = async (page, name) => {
  const file = path.join(SHOTS, `DFHIS-32046-${name}.png`)
  await page.screenshot({ path: file })
  console.log('截图:', file)
}

async function findWorkFrame (page, marker, urlPart) {
  const matches = []
  for (const f of page.frames()) {
    try {
      const has = await f.evaluate(m => (document.body.innerText || '').includes(m), marker)
      if (has) matches.push(f)
    } catch (e) {}
  }
  if (!matches.length) return null
  if (urlPart) {
    const preferred = matches.find(f => f.url().includes(urlPart))
    if (preferred) return preferred
  }
  return matches[matches.length - 1]
}

async function main () {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  page.setDefaultTimeout(20000)

  // ---- 登录 ----
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  const loginInputs = page.locator('input')
  await loginInputs.nth(0).fill('DBA')
  await loginInputs.nth(1).fill(process.env.E2E_PASSWORD)
  await loginInputs.nth(2).click()
  await page.waitForTimeout(2000)

  // ---- 选系统：病区医生站 ----
  await page.getByText('病区医生站', { exact: false }).first().click()
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /登\s*录/ }).click()

  // ---- 选科室：综合内二病区 ----
  await page.getByText('综合内二病区', { exact: true }).waitFor({ timeout: 30000 })
  await page.getByText('综合内二病区', { exact: true }).click()
  await page.getByRole('button', { name: '确定' }).click()
  await page.waitForTimeout(3000)
  await shot(page, '01-病人列表')

  // ---- 关闭可能的拦截弹窗，选病人 张梦(03床) ----
  for (let i = 0; i < 5; i++) {
    const wrapper = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').first()
    if (!await wrapper.count()) break
    const closeBtn = wrapper.locator('.df-dialog__close, .el-dialog__close, [class*=close]').first()
    if (await closeBtn.count()) { await closeBtn.click().catch(() => {}); await page.waitForTimeout(1200) } else break
  }
  // 默认过滤是“本人”，先切到“科室”
  await page.getByText('科室', { exact: true }).first().click().catch(() => {})
  await page.waitForTimeout(2500)
  // 用病人列表搜索框定位“张梦”，避免长列表翻页（同名隐藏 input 需过滤）
  const candidates = page.locator('input[placeholder*="姓名"], input[placeholder*="床号"]')
  let searchBox = null
  for (let i = 0; i < await candidates.count(); i++) {
    if (await candidates.nth(i).isVisible().catch(() => false)) { searchBox = candidates.nth(i); break }
  }
  if (searchBox) {
    await searchBox.fill('张梦')
    await page.getByRole('button', { name: /查\s*询/ }).first().click().catch(() => {})
    await page.waitForTimeout(3000)
    await shot(page, '01b-搜索张梦后')
    const names = await page.locator('.card-item-header').evaluateAll(els => els.map(e => (e.innerText || '').replace(/\s+/g, ' ').slice(0, 40)))
    console.log('CARDS=' + JSON.stringify(names))
  } else { console.log('WARN: 未找到可见搜索框') }
  let card = page.locator('.card-item-header', { hasText: '张梦' }).first()
  if (!await card.count()) {
    console.log('WARN: 未找到张梦卡片，回退选第一张病人卡')
    card = page.locator('.card-item-header').first()
  }
  await card.waitFor({ timeout: 60000 })
  console.log('选中病人卡:', (await card.innerText()).replace(/\s+/g, ' ').slice(0, 60))
  await card.dblclick()
  await page.waitForURL('**/*yiZhuKaiLi**', { timeout: 60000 })

  // ---- 定位工作 frame ----
  const deadline = Date.now() + 240000
  let wf = null
  while (Date.now() < deadline) {
    wf = await findWorkFrame(page, 'F1开嘱', 'yiZhuKaiLi')
    if (wf && wf.url().includes('yiZhuKaiLi')) break
    wf = null
    await page.waitForTimeout(2000)
  }
  if (!wf) throw new Error('工作 frame 未找到')
  console.log('工作 frame:', wf.url().slice(0, 120))
  await page.waitForTimeout(5000)

  // ---- 处理“选择开单科室”弹窗（可能出现多次） ----
  for (let i = 0; i < 4; i++) {
    const has = await wf.evaluate(() => (document.body.innerText || '').includes('选择开单科室')).catch(() => false)
    if (has) {
      await wf.getByRole('button', { name: '确定' }).first().click().catch(() => {})
      await page.waitForTimeout(2000)
    } else break
  }
  await shot(page, '02-医嘱开立页')

  // ---- F1 开嘱 ----
  await page.mouse.click(700, 500)
  await page.waitForTimeout(500)
  await page.keyboard.press('F1')
  await page.waitForTimeout(4000)
  // F1 后再处理一次开单科室弹窗
  for (let i = 0; i < 3; i++) {
    const has = await wf.evaluate(() => (document.body.innerText || '').includes('选择开单科室')).catch(() => false)
    if (has) {
      await wf.getByRole('button', { name: '确定' }).first().click().catch(() => {})
      await page.waitForTimeout(2000)
    } else break
  }
  await shot(page, '03-F1开嘱后')
  console.log('STEP=F1 done')

  // ---- 字典选择（yewugymk 药品字典，渲染在顶层文档） ----
  await wf.getByText('字典选择', { exact: true }).first().click()
  await page.waitForTimeout(5000)
  await shot(page, '04-字典选择弹窗')
  console.log('FRAMES=' + JSON.stringify(page.frames().map(f => f.url().slice(0, 90))))
  const topInputs = await page.evaluate(() => Array.from(document.querySelectorAll('input')).filter(i => i.offsetParent).map(i => i.placeholder || i.name || i.className).slice(0, 20))
  console.log('TOP_INPUTS=' + JSON.stringify(topInputs))

  // ---- 搜索特殊级抗菌药物（弹窗可能在顶层文档或其它 frame） ----
  let drugInput = null
  let dlgScope = null
  for (const f of [wf, page, ...page.frames()]) {
    const loc = f.locator('input[placeholder*="药品名称"]').first()
    if (await loc.count().catch(() => 0)) { drugInput = loc; dlgScope = f; console.log('药品搜索框所在 frame:', (f.url ? f.url() : 'page').slice(0, 90)); break }
  }
  if (!drugInput) throw new Error('药品搜索框未找到')
  await drugInput.fill('美罗培南')
  await drugInput.press('Enter')
  await page.waitForTimeout(4000)
  await shot(page, '05-药品搜索结果')
  const drugRows = await dlgScope.evaluate(() => Array.from(document.querySelectorAll('table tr, .dx-data-row')).map(r => (r.innerText || '').replace(/\s+/g, ' ').slice(0, 80)).filter(t => t.includes('美罗培南')))
  console.log('DRUG_ROWS=' + JSON.stringify(drugRows))
  // 点击美罗培南行（普通 table 行）
  await dlgScope.getByText('美罗培南', { exact: false }).first().click()
  await page.waitForTimeout(1500)
  await dlgScope.getByRole('button', { name: '生成医嘱' }).first().click().catch(async () => {
    await dlgScope.getByText('生成医嘱', { exact: true }).first().click()
  })
  await page.waitForTimeout(6000)
  await shot(page, '06-生成医嘱后')

  // ---- 抗菌药物弹窗：选“治疗用药”触发感染部位字段 ----
  await wf.getByText('治疗用药', { exact: true }).first().click()
  await page.waitForTimeout(2500)
  await shot(page, '07-治疗用药后')
  const labels = await wf.evaluate(() => Array.from(document.querySelectorAll('.df-form-item__label, .el-form-item__label, label')).map(l => (l.textContent || '').trim()).filter(Boolean).slice(0, 40))
  console.log('LABELS=' + JSON.stringify(labels))

  // ---- 感染部位下拉多选 ----
  await wf.getByPlaceholder('感染部位').first().click({ force: true })
  await page.waitForTimeout(2500)
  await shot(page, '08-感染部位下拉展开')
  const opts = await wf.evaluate(() => Array.from(document.querySelectorAll('.df-select-dropdown__item, .el-select-dropdown__item')).filter(o => o.offsetParent).map(o => (o.innerText || '').trim()).slice(0, 30))
  console.log('OPTIONS=' + JSON.stringify(opts))
  // 选前两个部位
  const items = wf.locator('.df-select-dropdown__item:visible, .el-select-dropdown__item:visible')
  const n = await items.count()
  console.log('可见选项数:', n)
  if (n >= 2) {
    await items.nth(0).click()
    await page.waitForTimeout(800)
    await items.nth(1).click()
    await page.waitForTimeout(800)
  }
  // 收起下拉（点弹窗标题空白处）
  await wf.getByText('抗菌药物', { exact: true }).first().click().catch(() => {})
  await page.waitForTimeout(1200)
  const tags = await wf.evaluate(() => Array.from(document.querySelectorAll('.df-tag, .el-tag')).filter(t => t.offsetParent).map(t => (t.innerText || '').trim()))
  console.log('TAGS=' + JSON.stringify(tags))
  await shot(page, '09-感染部位多选结果')

  // ---- 收尾：取消弹窗，不保存不提交，避免产生测试数据 ----
  const dlg = wf.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').last()
  await dlg.getByRole('button', { name: '取消' }).first().click({ timeout: 10000 }).catch(async () => {
    await page.mouse.click(1188, 803) // 弹窗“取消”按钮坐标兜底
  })
  await page.waitForTimeout(2500)
  await shot(page, '10-取消关闭弹窗')
  console.log('DONE: 未保存未提交，已取消')
  await browser.close()
}

main().catch(async e => { console.error('ERROR:', String(e).slice(0, 500)); process.exit(1) })
