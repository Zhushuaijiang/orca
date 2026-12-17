// DFHIS-32193 UI 自测（远程门户 + 本地 dist 拦截，模式来自 DFHIS-32047）：
// 门户 http://192.168.1.151:8015 登录（DBA+万能密码，选「基础配置管理系统」），
// context.route 把 /apps/19（df-web-zhushujugl）静态资源全部替换为本地 worktree dist（含本需求改动），
// 进入 收费项目管理 → 搜索「穴位注射」→ 行停用 → 确认 → 「已被下列项目使用」弹窗截图，
// 断言表格类型列显示「给药方式」。弹窗出现后不做任何停用确认，无数据副作用。
// 运行：E2E_PASSWORD=$(cat .e2e_pwd) NODE_PATH=../../DFHIS-32047/e2e/node_modules node shot2-32193.js
const { chromium } = require('playwright-core')
const path = require('path')
const fs = require('fs')

const SHOTS = path.resolve(__dirname, '../evidence/screenshots')
const DIST = path.resolve(__dirname, '../code/df-web-zhushujugl/dist')
fs.mkdirSync(SHOTS, { recursive: true })

const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/x-font-ttf', '.ico': 'image/x-icon', '.gif': 'image/gif', '.jpg': 'image/jpeg' }

async function dismissOverlays (page) {
  await page.evaluate(`(() => { document.querySelectorAll('.df-utils-message-wrapper,.el-message,.v-modal').forEach(e => e.remove()) })()`).catch(() => {})
}

async function main () {
  if (!process.env.E2E_PASSWORD) throw new Error('缺少 E2E_PASSWORD')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1680, height: 1000 } })

  let intercepted = 0
  await context.route('**/apps/19/**', async route => {
    const url = new URL(route.request().url())
    let p = decodeURIComponent(url.pathname)
    if (p === '/apps/19' || p === '/apps/19/') p = '/apps/19/index.html'
    const rel = p.replace(/^\/apps\/19\//, '')
    const file = path.join(DIST, rel)
    if (rel && /\.(js|css|png|svg|woff2?|ttf|ico|json|html|gif|jpg)$/.test(rel) && file.startsWith(DIST) && fs.existsSync(file) && !fs.statSync(file).isDirectory()) {
      intercepted++
      if (intercepted <= 5 || rel === 'index.html') console.log('[intercept]', rel.slice(0, 90))
      return route.fulfill({ body: fs.readFileSync(file), contentType: mime[path.extname(file)] || 'application/octet-stream' })
    }
    return route.continue()
  })

  const page = await context.newPage()
  page.on('pageerror', e => console.log('[pageerror]', String(e.message).slice(0, 160)))
  const captures = []
  page.on('response', async res => {
    if (res.url().includes('getAndShouFeiXmJgPage') || res.url().includes('zuoFei1') || res.url().includes('getErrorList')) {
      captures.push({ url: res.url().slice(0, 120), status: res.status(), resp: (await res.text().catch(() => '')).slice(0, 600) })
    }
  })

  // 1. 登录远程门户
  await page.goto('http://192.168.1.151:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 60000 })
  const loginInputs = page.locator('input')
  await loginInputs.nth(0).fill('DBA')
  await loginInputs.nth(1).fill(process.env.E2E_PASSWORD)
  await loginInputs.nth(2).click()
  await page.waitForTimeout(2000)
  const sysOption = page.getByText('基础配置管理系统', { exact: false }).first()
  await sysOption.waitFor({ timeout: 30000 })
  await sysOption.click()
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /登\s*录/ }).first().click()
  await page.waitForTimeout(8000)
  const okBtn = page.getByRole('button', { name: '确 定' }).or(page.getByRole('button', { name: '确定' })).first()
  if (await okBtn.isVisible().catch(() => false)) await okBtn.click().catch(() => {})
  await page.waitForTimeout(8000)
  console.log('登录后 URL:', page.url())

  // 2. 进入收费项目管理（子应用路由，/apps/19 静态资源已被替换为本地 dist）
  await page.goto('http://192.168.1.151:8015/apps/19/feiYongGl/shouFeiXm', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(20000)
  await dismissOverlays(page)
  const box = page.locator('input[placeholder="请输入项目名称/拼音码/标准编码/国家码查询"]').first()
  await box.waitFor({ state: 'attached', timeout: 45000 })
  console.log('收费项目管理页可见, 已拦截资源数:', intercepted)

  // 页面含 3 个 tab（1=核算项目 默认 / 2=收费项目 / 3=收费项目类型），先切到「收费项目」
  const feeTab = page.getByRole('tab', { name: '收费项目', exact: true }).first()
  const feeTabFallback = page.locator('.el-tabs__item').filter({ hasText: '收费项目' }).first()
  const tab = (await feeTab.isVisible().catch(() => false)) ? feeTab : feeTabFallback
  await tab.click()
  await page.waitForTimeout(6000)
  await dismissOverlays(page)
  await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32193-step2-shouFeiXm-page.png') })

  // 3. 搜索「穴位注射」（取当前可见 tab 的搜索框）
  captures.length = 0
  const visibleBox = page.locator('input[placeholder="请输入项目名称/拼音码/标准编码/国家码查询"] >> visible=true').first()
  await visibleBox.fill('穴位注射')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(8000)
  await dismissOverlays(page)
  await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32193-step2b-search-result.png') })
  for (const c of captures) console.log('[api]', c.status, c.url, '\n  ', c.resp.slice(0, 300))

  // 4. 目标行操作列「...」更多按钮（hover 触发 element-ui dropdown）→ 下拉菜单 →「停用」
  // 搜索结果首行即目标行（穴位注射 4759268）；dx 双层中只有 fixed/可见层按钮可交互
  const row = page.locator('tr:visible', { hasText: '穴位注射' }).first()
  await row.waitFor({ timeout: 30000 })
  const moreBtn = page.locator('.df-dropdown-selfdefine:visible').first()
  await moreBtn.waitFor({ state: 'visible', timeout: 15000 })
  await moreBtn.hover()
  await page.waitForTimeout(1500)
  const stopItem = page.locator('.df-dropdown-menu__item:visible', { hasText: '停用' }).first()
  await stopItem.waitFor({ state: 'visible', timeout: 15000 })
  await stopItem.click()
  await page.waitForTimeout(1500)
  const confirmInput = page.locator('.el-message-box__input textarea, .el-message-box textarea').first()
  if (await confirmInput.isVisible().catch(() => false)) {
    await confirmInput.fill('DFHIS-32193 UI 验证（有引用时仅弹窗不落库）')
  }
  await page.getByRole('button', { name: /确\s*定/ }).first().click()
  await page.waitForTimeout(10000)
  await dismissOverlays(page)

  // 5. 「已被下列项目使用」弹窗
  const dlgTitle = page.getByText('已被下列项目使用', { exact: false }).first()
  await dlgTitle.waitFor({ timeout: 30000 })
  await page.waitForTimeout(2500)
  const dialog = page.locator('.el-dialog, .df-dialog').filter({ hasText: '已被下列项目使用' }).first()
  await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32193-step3-zuofei-dialog.png') })

  const dialogText = await dialog.innerText().catch(() => '')
  console.log('弹窗文本:\n' + dialogText.split('\n').slice(0, 30).join('\n'))
  const hasGeiYaoFs = dialogText.includes('给药方式')
  const hasYiZhu = dialogText.includes('医嘱项目')
  console.log(`断言: 给药方式=${hasGeiYaoFs} 医嘱项目=${hasYiZhu}`)

  // 6. 只点「关 闭」或直接结束（自动停用模式的取消会触发停用，避开）
  const closeBtn = page.getByRole('button', { name: /关\s*闭/ }).first()
  if (await closeBtn.isVisible().catch(() => false)) {
    await closeBtn.click().catch(() => {})
    console.log('已点击关闭（无停用副作用）')
  } else {
    console.log('自动停用模式：不点击按钮，直接结束（无副作用）')
  }
  await page.waitForTimeout(1500)
  await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32193-step4-after-close.png') })

  if (!hasGeiYaoFs) { console.log('FAIL: 弹窗未见「给药方式」'); process.exitCode = 1 } else { console.log('PASS: 弹窗类型列显示「给药方式」') }
  await browser.close()
}

main().catch(e => { console.error('E2E ERROR:', e.message); process.exit(1) })
