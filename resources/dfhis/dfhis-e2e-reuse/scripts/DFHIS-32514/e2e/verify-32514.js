// DFHIS-32514 UI 运行时验证：模板编辑器 → 模板维护，搜索「告知书」后所有命中分支全部展开。
// 栈：本地 df-web-main(:9000, 代理 152 网关) + df-web-bui(:8034) + df-web-mobanbjq 修复 worktree(:8021)
// 运行：node verify-32514.js  （E2E_PASSWORD 从同目录 .cred.txt 读取）
const { chromium } = require('playwright-core')
const path = require('path')
const fs = require('fs')

const SHOTS = path.resolve(__dirname, '../evidence/screenshots')
fs.mkdirSync(SHOTS, { recursive: true })

const credLine = fs.readFileSync(path.resolve(__dirname, '.cred.txt'), 'utf8').trim()
const PASSWORD = credLine.split('|')[1]
if (!PASSWORD) throw new Error('未读取到万能密码')

const consoleErrors = []
const consoleWarnings = []

async function removeMasks (page) {
  await page.evaluate(`(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .df-message, .df-modal__wrapper,.v-modal, .df-loading-mask').forEach(e => e.remove())
  })()`).catch(() => {})
}

async function main () {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 2000 } })
  const page = await context.newPage()
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 300))
  })
  page.on('pageerror', e => consoleErrors.push('[pageerror] ' + String(e.message).slice(0, 300)))

  try {
    // 1. 登录本地门户（工号 DBA + 万能密码 + 选择系统）
    await page.goto('http://localhost:9000/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.locator('input').first().waitFor({ timeout: 60000 })
    const loginInputs = page.locator('input')
    await loginInputs.nth(0).fill('DBA')
    await loginInputs.nth(1).fill(PASSWORD)
    await loginInputs.nth(2).click()
    await page.waitForTimeout(2500)
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32514-00-login-system-select.png') })
    // 系统选择是右侧面板列表，直接点「模板编辑器」(710101)
    const sysOption = page.getByText('模板编辑器', { exact: false }).first()
    await sysOption.waitFor({ timeout: 20000 })
    const sysName = (await sysOption.textContent()).trim()
    console.log('选择系统:', sysName)
    await sysOption.click()
    await page.waitForTimeout(800)
    await page.getByRole('button', { name: /登\s*录/ }).first().click()
    await page.waitForTimeout(10000)
    await removeMasks(page)
    const okBtn = page.getByRole('button', { name: '确 定' }).or(page.getByRole('button', { name: '确定' })).first()
    if (await okBtn.isVisible().catch(() => false)) await okBtn.click().catch(() => {})
    await page.waitForTimeout(6000)
    console.log('登录后 URL:', page.url())
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32514-01-portal-home.png') })

    // 2. 顶部菜单 → 基础维护 → 模板维护
    await page.getByText('菜单', { exact: true }).first().click()
    await page.waitForTimeout(2500)
    await page.getByText('模板维护', { exact: true }).first().click()
    // qiankun 子路由切换 + 树加载，等 df-tree 节点渲染
    await page.waitForSelector('.df-tree-node', { timeout: 90000 })
    await page.waitForTimeout(5000)
    await removeMasks(page)
    console.log('模板维护页 URL:', page.url())
    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32514-02-mobanwh-initial.png') })

    // 3. 搜索框输入「告知书」回车
    const searchInput = page.locator('input[placeholder="请输入模板名称按回车查询"]')
    await searchInput.waitFor({ timeout: 30000 })
    await searchInput.fill('告知书')
    await searchInput.press('Enter')
    // 等待树重新加载（loading 消失 + 节点出现）
    await page.waitForTimeout(1000)
    await page.waitForSelector('.df-tree-node', { timeout: 60000 })
    await page.waitForTimeout(4000)
    await removeMasks(page)

    // 4. 断言：收集树的展开状态（可序列化字符串返回）
    const treeStateJson = await page.evaluate(`(() => {
      const out = { totalNodes: 0, expandedBranches: [], collapsedBranches: [], visibleLeafs: [] }
      const walk = (el, depth) => {
        const label = (el.querySelector(':scope > .df-tree-node__content .custom-tree-node') || {}).textContent || ''
        const isExpanded = el.classList.contains('is-expanded')
        const childWrapper = el.querySelector(':scope > .df-tree-node__children')
        const hasChildren = !!childWrapper && childWrapper.children.length > 0
        const visible = el.offsetParent !== null
        out.totalNodes++
        if (hasChildren) {
          const rec = { name: label.trim(), depth, expanded: isExpanded, visible }
          ;(isExpanded ? out.expandedBranches : out.collapsedBranches).push(rec)
          if (isExpanded) Array.from(childWrapper.children).forEach(c => walk(c, depth + 1))
        } else if (visible) {
          out.visibleLeafs.push(label.trim())
        }
      }
      document.querySelectorAll('.df-tree > .df-tree-node').forEach(n => walk(n, 0))
      return JSON.stringify(out)
    })()`)
    const treeState = JSON.parse(treeStateJson)
    console.log('树节点总数(含展开递归):', treeState.totalNodes)
    console.log('已展开分支数:', treeState.expandedBranches.length)
    treeState.expandedBranches.forEach(b => console.log('  [展开]', '  '.repeat(b.depth) + b.name))
    console.log('未展开分支数:', treeState.collapsedBranches.length)
    treeState.collapsedBranches.forEach(b => console.log('  [折叠]', '  '.repeat(b.depth) + b.name))
    console.log('可见叶子(文书)数:', treeState.visibleLeafs.length)
    const hitLeafs = treeState.visibleLeafs.filter(n => n.includes('告知书'))
    console.log('可见且命中「告知书」的文书:', JSON.stringify(hitLeafs))

    await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32514-03-search-gaozhishu-expanded.png'), fullPage: false })

    // 树区域可能超出 viewport，滚动树容器截第二张
    const scrolled = await page.evaluate(`(() => {
      const tree = document.querySelector('.el-tree')
      if (!tree) return false
      const scrollBox = tree.closest('div[style*="overflow: auto"]') || tree.parentElement
      if (scrollBox) { scrollBox.scrollTop = scrollBox.scrollHeight; return true }
      return false
    })()`)
    if (scrolled) {
      await page.waitForTimeout(800)
      await page.screenshot({ path: path.join(SHOTS, 'DFHIS-32514-04-search-gaozhishu-scrolled.png') })
    }

    const pass = treeState.expandedBranches.length > 1 && treeState.collapsedBranches.length === 0 && hitLeafs.length > 0
    console.log('RESULT=' + JSON.stringify({
      pass,
      expandedBranches: treeState.expandedBranches.length,
      collapsedBranches: treeState.collapsedBranches.length,
      hitLeafs,
      consoleErrorCount: consoleErrors.length
    }))
  } finally {
    console.log('--- console 错误 (' + consoleErrors.length + ') ---')
    consoleErrors.slice(0, 20).forEach(e => console.log('  [console.error]', e))
    await browser.close()
  }
}
main().catch(e => { console.error(e); process.exit(1) })
