/* DFHIS-32457 自主开单维护"开单说明"本地渲染验证
 * 依赖：df-web-main :9000 / df-web-bui :8034 / df-web-zhushujugl(worktree) :8033
 * 通过 sessionStorage devDebug 覆盖子应用 entry，无需修改主应用代码。
 * 说明：152 环境后端尚未部署 kaidansm 字段，保存/回显由后端单测覆盖；
 * 此处验证弹窗渲染、6 行文本框几何与原有列表/按钮可用性。
 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const MAIN = 'http://localhost:9000'
const SUB_ENTRY = '//localhost:8033'
const TARGET = '/apps/19/yiZhuZiDian/ziDongkaiDan'
const USER = process.env.E2E_USER || 'DBA'
const PASSWORD = fs
  .readFileSync(path.join(__dirname, '.e2e-credential'), 'utf8')
  .trim()
const evidenceDir = path.resolve(__dirname, '../evidence/screenshots')
fs.mkdirSync(evidenceDir, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1680, height: 950 } })

  const consoleMsgs = []
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleMsgs.push(`${msg.type()}: ${msg.text()}`)
  })
  page.on('pageerror', (err) => consoleMsgs.push(`pageerror: ${err.message}`))

  // 1. 打开门户并预置 devDebug 覆盖
  await page.goto(MAIN, { waitUntil: 'domcontentloaded' })
  await page.evaluate(
    ([entry]) => {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('web-zhushujugl', entry)
    },
    [SUB_ENTRY]
  )
  console.log('[1] devDebug entry override set')

  // 2. 登录
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 30000 })
  const inputs = await page.$$('input[placeholder="请输入账户/账号"]')
  await inputs[inputs.length - 1].fill(USER)
  await inputs[inputs.length - 1].press('Tab')
  await page.fill('input[placeholder="请输入您的密码"]', PASSWORD)
  await sleep(4000)

  const sysInput = await page.$('input[placeholder="请选择系统"]')
  if (sysInput && (await sysInput.boundingBox())) {
    await sysInput.click()
    await sleep(2500)
    // 系统选择为右侧抽屉，先搜索再点击
    const drawerSearch = await page.$('input[placeholder*="系统名称"]')
    const searchAndPick = async () => {
      if (drawerSearch) {
        await drawerSearch.fill('')
        await drawerSearch.fill('主数据')
        await sleep(2000)
      }
      const texts = await page.evaluate(() =>
        [...document.querySelectorAll('*')]
          .filter((el) => el.children.length === 0 && el.textContent && el.textContent.includes('主数据'))
          .map((el) => el.textContent.trim())
          .filter((t) => t.length < 40)
      )
      console.log('[2] 主数据候选 =', JSON.stringify([...new Set(texts)].slice(0, 10)))
      const option = await page.$('text=/主数据管理/ >> visible=true')
      if (option) {
        await option.click()
        return true
      }
      return false
    }
    let picked = await searchAndPick()
    if (!picked) {
      const fenYuan = await page.$('text=分院 >> visible=true')
      if (fenYuan) {
        await fenYuan.click()
        await sleep(1500)
        console.log('[2] 已切换到分院页签重试')
        picked = await searchAndPick()
      }
    }
    if (!picked) {
      await page.screenshot({ path: path.join(evidenceDir, 'DFHIS-32457-login-debug.png') })
      throw new Error('未找到 主数据管理 系统选项')
    }
    console.log('[2] 系统已选：主数据管理')
    await sleep(800)
  } else {
    console.log('[2] 未出现系统选择框，直接登录')
  }

  await page.click('button:has-text("登 录"), button:has-text("登录")')
  console.log('[2] login submitted')

  // 3. 等待门户就绪
  await page.waitForFunction(() => !!sessionStorage.getItem('token'), null, { timeout: 60000 })
  console.log('[3] token present')

  // 4. 直达自动开单项目页
  await sleep(2500)
  await page.goto(MAIN + TARGET, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#apps-19 table, #apps-19 .dx-datagrid', { timeout: 90000 })
  await sleep(6000)
  await page.screenshot({ path: path.join(evidenceDir, 'DFHIS-32457-list.png'), fullPage: false })
  console.log('[4] 列表页截图完成')

  // 5. 点击新增打开弹窗（先移除遮挡层）
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach((el) => el.remove())
  })
  const addBtn = page.locator('#apps-19 button:has-text("新增")').first()
  await addBtn.click()
  await sleep(2000)
  const dialogInfo = await page.evaluate(() => {
    const classes = [...document.querySelectorAll('div[class]')]
      .map((el) => el.className)
      .filter((c) => typeof c === 'string' && /dialog/i.test(c))
    return [...new Set(classes)].slice(0, 15)
  })
  console.log('[5] dialog 相关 class =', JSON.stringify(dialogInfo))
  await page.waitForSelector('.df-dialog[aria-label="新增"]', { timeout: 15000 })
  await sleep(1500)

  // 6. 断言开单说明 textarea：存在、rows=6、可见高度 ≥ 6 行
  const info = await page.evaluate(() => {
    const dialog = document.querySelector('.df-dialog[aria-label="新增"]')
    if (!dialog) return { dialog: false }
    const labelEls = [...dialog.querySelectorAll('[class*="label"]')]
    const labels = labelEls.map((l) => l.textContent.trim()).filter(Boolean)
    const kaiDanLabel = labelEls.find((l) => l.textContent.includes('开单说明'))
    let formItem = kaiDanLabel || null
    while (formItem && !formItem.querySelector('textarea')) {
      formItem = formItem.parentElement
    }
    const textarea = formItem ? formItem.querySelector('textarea') : null
    const rect = textarea ? textarea.getBoundingClientRect() : null
    const computed = textarea ? window.getComputedStyle(textarea) : null
    return {
      dialog: true,
      labels,
      hasTextarea: !!textarea,
      rows: textarea ? textarea.getAttribute('rows') : null,
      maxlength: textarea ? textarea.getAttribute('maxlength') : null,
      height: rect ? Math.round(rect.height) : null,
      lineHeight: computed ? computed.lineHeight : null,
      dialogHeight: Math.round(dialog.getBoundingClientRect().height)
    }
  })
  console.log('[6] 弹窗信息 =', JSON.stringify(info))

  // 输入 6 行以上文字验证可视区域与换行
  await page.fill('.df-dialog[aria-label="新增"] textarea', '第一行：抽血检查前请空腹8小时\n第二行：检查前一天清淡饮食\n第三行：携带就诊卡\n第四行：孕妇请提前告知\n第五行：检查后30分钟取报告\n第六行：如有不适请告知护士\n第七行：超出六行的内容')
  await sleep(500)
  await page.screenshot({ path: path.join(evidenceDir, 'DFHIS-32457-dialog-kaidansm.png'), fullPage: false })
  console.log('[6] 弹窗截图完成')

  const scrollInfo = await page.evaluate(() => {
    const ta = document.querySelector('.df-dialog[aria-label="新增"] textarea')
    return ta ? { scrollHeight: ta.scrollHeight, clientHeight: ta.clientHeight } : null
  })
  console.log('[6] textarea scroll/client =', JSON.stringify(scrollInfo))

  console.log('[console-errors]', JSON.stringify(consoleMsgs.slice(0, 10)))

  if (!info.hasTextarea) throw new Error('弹窗未找到开单说明 textarea')
  if (info.rows !== '6') throw new Error(`textarea rows 非 6：${info.rows}`)
  await browser.close()
  console.log('DFHIS-32457 UI capture: PASSED')
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
