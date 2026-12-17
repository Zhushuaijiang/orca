/* DFHIS-32272 病种维护“对照疾病”列本地渲染验证
 * 依赖：df-web-main :9000 / df-web-bui :8034 / df-web-chuanranbingbk(worktree) :8083
 * 通过 sessionStorage devDebug 覆盖子应用 entry，无需修改主应用代码。
 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const MAIN = 'http://localhost:9000'
const SUB_ENTRY = '//localhost:8083'
const TARGET = '/apps/75/bingZhongGl/bingZhongWh'
const USER = process.env.E2E_USER || 'DBA'
const PASSWORD = fs
  .readFileSync(path.join(__dirname, '.e2e-credential'), 'utf8')
  .trim()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1680, height: 950 } })

  const consoleMsgs = []
  page.on('console', (msg) => {
    if (msg.type() === 'error' || msg.type() === 'warning') {
      consoleMsgs.push(`${msg.type()}: ${msg.text()}`)
    }
  })
  page.on('pageerror', (err) => consoleMsgs.push(`pageerror: ${err.message}`))

  // 152 环境当前部署的是旧版 df-mic-yiliaogl（无新字段）。此处仅对 getPage 响应
  // 注入真实库 GY_BingZhongDz 聚合出的 duiZhaoJiBingMc（duizhao-map.json，只读查询），
  // 用于验证前端渲染；后端填充逻辑由 BingZhongServiceImplTest 覆盖。
  const duiZhaoMap = JSON.parse(fs.readFileSync(path.join(__dirname, 'duizhao-map.json'), 'utf8'))
  await page.route('**/df-yiliaogl/bingZhong/getPage*', async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    const body = json.returnData && typeof json.returnData === 'object' ? json.returnData : null
    if (body && Array.isArray(body.list)) {
      body.list.forEach((row) => {
        if (row && duiZhaoMap[row.jiBingDm]) {
          row.duiZhaoJiBingMc = duiZhaoMap[row.jiBingDm]
        }
      })
      await route.fulfill({ response, json: { ...json, returnData: body } })
    } else {
      await route.fulfill({ response })
    }
  })
  console.log('[0] getPage mock-inject armed (real GY_BingZhongDz aggregation)')

  // 1. 打开门户并预置 devDebug 覆盖（同 tab 内 sessionStorage 保持）
  await page.goto(MAIN, { waitUntil: 'domcontentloaded' })
  await page.evaluate(
    ([entry]) => {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('web-chuanranbingbk', entry)
    },
    [SUB_ENTRY]
  )
  console.log('[1] devDebug entry override set')

  // 2. 登录：账号 Tab 触发 yonghuChange 加载系统列表
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 30000 })
  const inputs = await page.$$('input[placeholder="请输入账户/账号"]')
  await inputs[inputs.length - 1].fill(USER)
  await inputs[inputs.length - 1].press('Tab')
  await page.fill('input[placeholder="请输入您的密码"]', PASSWORD)
  await sleep(4000)

  // 选择系统：传染病报卡（xiTongId 75）
  const sysInput = await page.$('input[placeholder="请选择系统"]')
  if (sysInput && (await sysInput.boundingBox())) {
    await sysInput.click()
    await sleep(1200)
    const option = await page.$('li:has-text("传染病报卡")')
    if (option) {
      await option.click()
      console.log('[2] 系统已选：传染病报卡')
      await sleep(800)
    } else {
      throw new Error('未找到 传染病报卡 系统选项')
    }
  }

  await page.click('button:has-text("登 录"), button:has-text("登录")')
  console.log('[2] login submitted')

  // 3. 等待门户就绪（token 出现）
  await page.waitForFunction(() => !!sessionStorage.getItem('token'), null, { timeout: 60000 })
  console.log('[3] token present')

  // 4. 直达病种维护
  await sleep(2500)
  await page.goto(MAIN + TARGET, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#apps-75 .bingZhongWh, #apps-75 table', { timeout: 90000 })
  await sleep(6000) // 等接口数据 + 渲染稳定

  // 5. DOM 断言：列头与宽度
  const headers = await page.$$eval('#apps-75 th', (ths) =>
    ths.map((th) => th.textContent.trim()).filter((t) => t && t.length <= 8)
  )
  console.log('[5] 列头 =', JSON.stringify(headers))
  const hasDuiZhao = headers.includes('对照疾病')
  console.log('[5] 对照疾病列存在 =', hasDuiZhao)

  const widths = await page.evaluate(() => {
    const ths = document.querySelectorAll('#apps-75 th')
    const out = {}
    ths.forEach((th) => {
      const label = th.textContent.trim()
      if (label && label.length <= 8) out[label] = Math.round(th.getBoundingClientRect().width)
    })
    return out
  })
  console.log('[5] 列宽(px) =', JSON.stringify(widths))

  // 对照疾病单元格内容抽样（含逗号分隔的多值）
  const duiZhaoSamples = await page.evaluate(() => {
    const idx = [...document.querySelectorAll('#apps-75 th')].findIndex((th) => th.textContent.trim() === '对照疾病')
    const rows = [...document.querySelectorAll('#apps-75 tbody tr')]
    return rows
      .slice(0, 12)
      .map((tr) => {
        const cells = tr.querySelectorAll('td')
        return idx >= 0 && cells[idx] ? cells[idx].textContent.trim() : ''
      })
      .filter(Boolean)
  })
  console.log('[5] 对照疾病抽样(截断120字) =', JSON.stringify(duiZhaoSamples.slice(0, 6).map((s) => s.slice(0, 120))))

  // 6. 截图
  const outDir = path.join(__dirname, '..', 'evidence', 'screenshots')
  fs.mkdirSync(outDir, { recursive: true })
  await page.screenshot({ path: path.join(outDir, 'DFHIS-32272-bingZhongWh-full.png'), fullPage: false })
  const tableWrap = await page.$('#apps-75')
  if (tableWrap) {
    await tableWrap.screenshot({ path: path.join(outDir, 'DFHIS-32272-bingZhongWh-table.png') })
  }
  console.log('[6] screenshots saved')

  const fatal = consoleMsgs.filter((m) =>
    /Unexpected token|Failed to fetch dynamically|blob|Unexpected token '<'|is not defined/i.test(m)
  )
  console.log('[7] console errors/warnings (前10条):')
  consoleMsgs.slice(0, 10).forEach((m) => console.log('   ', m.slice(0, 200)))
  console.log('[7] fatal mount errors =', fatal.length)

  await browser.close()
  if (!hasDuiZhao) {
    console.log('RESULT: FAIL - 对照疾病列未渲染')
    process.exit(2)
  }
  console.log('RESULT: PASS')
}

main().catch((e) => {
  console.error('E2E ERROR:', e.message)
  process.exit(1)
})
