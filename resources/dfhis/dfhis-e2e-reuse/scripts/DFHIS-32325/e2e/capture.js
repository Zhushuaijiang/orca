/* DFHIS-32325 多次手术病人查询"病历夹"按钮本地渲染与参数分支验证
 * 依赖：df-web-main :9000 / df-web-bui :8034 / df-web-binglizk(worktree) :8008
 * 152 环境部署的 lc-shenqingdanzx 尚未发布新 DTO 字段，
 * 此处对 getBingLiZkDuoCiSsBr 响应注入 bingRenZyId/jiuZhenId/menZhenZyBz
 * （行1=住院 menZhenZyBz 2，行2=门诊 menZhenZyBz 1），验证前端分支与 URL 拼装；
 * 后端字段填充逻辑由共享 df-his-api DTO + ConverterUtil 属性复制覆盖（已编译验证）。
 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const MAIN = 'http://localhost:9000'
const SUB_ENTRY = '//localhost:8008'
const TARGET = '/apps/21/bingRenCx/duoCiShouShuBr'
const USER = process.env.E2E_USER || 'DBA'
const PASSWORD = fs.readFileSync(path.join(__dirname, '.e2e-credential'), 'utf8').trim()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1680, height: 950 } })

  const consoleMsgs = []
  page.on('console', (m) => {
    if (m.type() === 'error') consoleMsgs.push(`error: ${m.text()}`)
  })
  page.on('pageerror', (err) => consoleMsgs.push(`pageerror: ${err.message}`))

  // 拦截病历夹新窗口：window.open 记入 __openCalls 不真正弹窗
  await page.addInitScript(() => {
    window.__openCalls = []
    const rawOpen = window.open.bind(window)
    window.open = function (url, ...rest) {
      window.__openCalls.push(String(url))
      return rawOpen('about:blank', ...rest)
    }
  })

  // 注入新 DTO 字段与合成行：152 环境默认 7 天窗口无多次手术数据（list=[]），
  // 注入两行合成病人（行1 住院 menZhenZyBz=2 / 行2 门诊 menZhenZyBz=1），字段结构与真实响应一致
  const mkRow = (i, menZhenZyBz) => ({
    bingRenXm: `测试患${i}`,
    zhuYuanHao: `ZH000${i}`,
    xingBie: '1',
    xingBieMc: '男',
    nianLing: `${40 + i}岁`,
    bingRenCwBm: `0${i}床`,
    shenQingKsMc: '普外科',
    shouShuMc: '阑尾切除术',
    shouShuMc1: '', shouShuMc2: '', shouShuMc3: '',
    maZuiFf: '1', maZuiFfMc: '全麻',
    shouShuYsXm: '张医生',
    maZuiYsXm: '李麻醉',
    bingRenZyId: `ZY-TEST-000${i}`,
    jiuZhenId: `JZ-TEST-000${i}`,
    menZhenZyBz
  })
  await page.route('**/lc-shenqingdanzx/shouShuXx/getBingLiZkDuoCiSsBr*', async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    const body = json.returnData && typeof json.returnData === 'object' ? json.returnData : null
    if (body && Array.isArray(body.list)) {
      if (body.list.length >= 2) {
        body.list[0].bingRenZyId = 'ZY-TEST-0001'
        body.list[0].jiuZhenId = 'JZ-TEST-0001-A'
        body.list[0].menZhenZyBz = 2
        body.list[1].bingRenZyId = 'ZY-TEST-0002'
        body.list[1].jiuZhenId = 'JZ-TEST-0002'
        body.list[1].menZhenZyBz = 1
      } else {
        body.list = [mkRow(1, 2), mkRow(2, 1)]
        body.totalRows = 2
        body.pageCount = 1
      }
      await route.fulfill({ response, json: { ...json, returnData: body } })
    } else {
      await route.fulfill({ response })
    }
  })
  console.log('[0] getBingLiZkDuoCiSsBr inject armed (row1 住院 / row2 门诊)')

  // 登录
  await page.goto(MAIN, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 30000 })
  const inputs = await page.$$('input[placeholder="请输入账户/账号"]')
  await inputs[inputs.length - 1].fill(USER)
  await inputs[inputs.length - 1].press('Tab')
  await page.fill('input[placeholder="请输入您的密码"]', PASSWORD)
  await sleep(4000)

  const sysInput = await page.$('input[placeholder="请选择系统"]')
  if (sysInput && (await sysInput.boundingBox())) {
    await sysInput.click()
    await sleep(1200)
    const option = await page.$('li:has-text("病历质控")')
    if (option) {
      await option.click()
      console.log('[1] 系统已选：病历质控')
      await sleep(800)
    } else {
      throw new Error('未找到 病历质控 系统选项')
    }
  }
  await page.click('button:has-text("登 录"), button:has-text("登录")')
  await page.waitForFunction(() => !!sessionStorage.getItem('token'), null, { timeout: 60000 })
  console.log('[2] token present')

  // devDebug 覆盖子应用 entry 后直达目标页
  await page.evaluate(
    ([entry]) => {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('web-binglizk', entry)
    },
    [SUB_ENTRY]
  )
  await page.goto(MAIN + TARGET, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#apps-21 table', { timeout: 90000 })
  await sleep(7000)

  // DOM 断言：操作列与病历夹按钮
  const btnCount = await page.$$eval('#apps-21 .el-table button:has-text("病历夹"), #apps-21 table button', (btns) =>
    btns.filter((b) => b.textContent.trim() === '病历夹').length
  )
  console.log('[3] 病历夹按钮数量 =', btnCount)

  const outDir = path.join(__dirname, '..', 'evidence', 'screenshots')
  fs.mkdirSync(outDir, { recursive: true })
  await page.screenshot({ path: path.join(outDir, 'DFHIS-32325-duoCiShouShuBr-page.png'), fullPage: false })

  // 行1（住院）点击病历夹（操作列固定在 df-table__fixed-right 且遮挡主表副本，直接点置顶副本）
  const rowBtn = async (n) => {
    let loc = page
      .locator(`#apps-21 .df-table__fixed-right table tbody tr:nth-child(${n})`)
      .locator('button:has-text("病历夹")')
    if ((await loc.count()) === 0) {
      loc = page
        .locator(`#apps-21 .df-table__body-wrapper table.df-table__body tbody tr:nth-child(${n})`)
        .locator('button:has-text("病历夹")')
    }
    await loc.first().click({ timeout: 15000 })
  }
  await rowBtn(1)
  await sleep(4000)
  const calls1 = await page.evaluate(() => [...window.__openCalls])
  console.log('[4] 行1(住院 menZhenZyBz=2) 打开 URL =', JSON.stringify(calls1))

  // 行2（门诊）点击病历夹
  await rowBtn(2)
  await sleep(4000)
  const calls2 = await page.evaluate(() => [...window.__openCalls])
  console.log('[5] 行2(门诊 menZhenZyBz=1) 打开 URL =', JSON.stringify(calls2))

  const url1 = calls1[calls1.length - 2] || calls1[0] || ''
  const url2 = calls2[calls2.length - 1] || ''
  const pass1 = /bingRenZyId=ZY-TEST-0001/.test(url1) && /code=/.test(url1) && /#\/app/.test(url1)
  const pass2 = /jiuZhenId=JZ-TEST-0002/.test(url2) && !/bingRenZyId/.test(url2) && /#\/app/.test(url2)
  console.log('[6] 住院分支 bingRenZyId 正确 =', pass1)
  console.log('[6] 门诊分支 jiuZhenId 正确 =', pass2)

  console.log('[7] console errors (前8条):')
  consoleMsgs.slice(0, 8).forEach((m) => console.log('   ', m.slice(0, 200)))

  await browser.close()
  if (btnCount > 0 && pass1 && pass2) {
    console.log('RESULT: PASS')
  } else {
    console.log('RESULT: FAIL')
    process.exit(2)
  }
}

main().catch((e) => {
  console.error('E2E ERROR:', e.message)
  process.exit(1)
})
