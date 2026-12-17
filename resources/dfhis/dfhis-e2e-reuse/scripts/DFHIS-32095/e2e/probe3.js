/* DFHIS-32095 正式验证：真实 UI 流程 + 真实规则引擎。
 * 仅改写 getMenZhenShouYeXx 响应：152 winbff 在 hunyindm 为空时会整条吞掉首页记录
 * （实测 null/''/主索引空 均返回 dtoZjMenZhenBrXx=null → QLExpress NPE），
 * 无法构造"记录在且婚姻为空"；故在边界注入 {hunYinDm:null} 模拟该数据条件。
 * jiaoYan 规则校验为引擎真实执行（已用 REPLAY 独立证明 hunYinDm:null 时真实命中提醒级规则）。
 */
const { chromium } = require('playwright-core')
const SHOT = (n) => `shots/DFHIS-32095-${n}.png`

async function main () {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-web-security', '--disable-site-isolation-trials']
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  await context.addInitScript(() => {
    try {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-menzhenysz', '//localhost:8022')
    } catch (e) {}
  })
  // 边界模拟：仅当 shouye 记录被 152 后端吞掉（null）时注入最小首页对象（婚姻为空）
  await context.route('**/getMenZhenShouYeXx**', async route => {
    const resp = await route.fetch()
    try {
      const json = await resp.json()
      const br = json.returnData && json.returnData.dtoZjMenZhenBrXx
      console.log('[route] getMenZhenShouYeXx 命中, dtoZjMenZhenBrXx:', br ? `present hunYinDm=${br.hunYinDm}` : 'null')
      if (json.returnData && !json.returnData.dtoZjMenZhenBrXx) {
        json.returnData.dtoZjMenZhenBrXx = { bingRenId: '1546446', jiuZhenId: '158953', hunYinDm: null, hunYinMc: null }
        console.log('[route] 注入模拟首页记录(hunYinDm=null)')
        return route.fulfill({ response: resp, body: JSON.stringify(json) })
      }
      if (br) {
        br.hunYinDm = null
        br.hunYinMc = null
        console.log('[route] 改写首页记录婚姻为空(模拟数据条件)')
        return route.fulfill({ response: resp, body: JSON.stringify(json) })
      }
      return route.fulfill({ response: resp, body: JSON.stringify(json) })
    } catch (e) {
      console.log('[route] 处理异常:', e.message)
      return route.continue()
    }
  })
  const page = await context.newPage()
  page.on('request', req => {
    if (req.url().includes('GuiZeYqGz/jiaoYan')) {
      try {
        const body = JSON.parse(req.postData() || '{}')
        const br = (body.guiZeProperties || {}).dtoZjMenZhenBrXx
        console.log('[jiaoYan req] dtoZjMenZhenBrXx:', br === null ? 'null' : (br ? `present hunYinDm=${br.hunYinDm}` : 'missing'))
      } catch (e) { console.log('[jiaoYan req] 解析失败') }
    }
  })
  page.on('response', async resp => {
    if (resp.url().includes('GuiZeYqGz/jiaoYan')) {
      try { console.log('[jiaoYan resp]', (await resp.text()).slice(0, 400)) } catch (e) {}
    }
  })
  // 登录 → 门诊医生站 → 耳鼻喉科门诊
  await page.goto('http://192.168.1.151:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  const inputs = page.locator('input')
  await inputs.nth(0).fill('DBA')
  await inputs.nth(1).fill(process.env.E2E_PASSWORD)
  await inputs.nth(2).click()
  await page.waitForTimeout(2000)
  await page.getByText('门诊医生站', { exact: false }).first().click()
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  await page.getByText('耳鼻喉科门诊', { exact: true }).waitFor({ timeout: 30000 })
  await page.getByText('耳鼻喉科门诊', { exact: true }).click()
  await page.getByRole('button', { name: '确定' }).click()
  await page.waitForTimeout(12000)
  // 双击 测试试 行触发接诊校验
  const dblTarget = async () => page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.dx-data-row'))
    const visible = rows.filter(r => r.offsetParent !== null && r.getBoundingClientRect().height > 0)
    const row = visible.find(r => (r.innerText || '').includes('测试试'))
    if (!row) return null
    row.scrollIntoView({ block: 'center' })
    const rect = row.getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
  })
  const waitConfirm = async (ms) => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      const has = await page.evaluate(() => (document.body.innerText || '').includes('门诊首页婚姻不能为空'))
      if (has) return true
      await page.waitForTimeout(1000)
    }
    return false
  }
  const pt = await dblTarget()
  console.log('目标行:', JSON.stringify(pt))
  await page.mouse.dblclick(pt.x, pt.y)
  if (!await waitConfirm(60000)) throw new Error('第一次触发：确认弹窗未出现')
  await page.waitForTimeout(1000)
  await page.screenshot({ path: SHOT('cdss-confirm-dialog') })
  console.log('弹窗截图完成')
  // 点 否 → 应中断接诊，停留在病人列表
  await page.getByRole('button', { name: '否' }).first().click()
  await page.waitForTimeout(4000)
  await page.screenshot({ path: SHOT('after-click-no') })
  const stillList = await page.evaluate(() => (document.body.innerText || '').includes('未就诊'))
  console.log('点否后仍在病人列表(含未就诊):', stillList)
  // 再触发一次，点 是 → 应继续接诊进入病历页
  const pt2 = await dblTarget()
  if (!pt2) throw new Error('第二次触发：目标行未找到')
  await page.mouse.dblclick(pt2.x, pt2.y)
  if (!await waitConfirm(60000)) throw new Error('第二次触发：确认弹窗未出现')
  await page.waitForTimeout(1000)
  await page.screenshot({ path: SHOT('cdss-confirm-dialog-2nd') })
  await page.getByRole('button', { name: '是' }).first().click()
  await page.waitForTimeout(15000)
  await page.screenshot({ path: SHOT('after-click-yes') })
  const inBl = await page.evaluate(() => (document.body.innerText || '').includes('门诊病历'))
  console.log('点是后进入门诊病历页:', inBl)
  await browser.close()
}
main().catch(e => { console.error('VERIFY_ERROR:', e.message); process.exit(1) })
