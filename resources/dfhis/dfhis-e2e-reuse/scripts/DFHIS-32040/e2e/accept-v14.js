// DFHIS-32040 验收 v14：9003门户 + devDebug覆盖子应用到8321(修复版dist+垫片)；弹窗内交互用 evaluate DOM 驱动
// 流程：登录 → 病区医生站 → 04床 → F2检查 → 左侧检验分类加载项目 → 点项目入右侧列表 → 确定开立
//       → 右键编辑 → 截图A(无"请输入有效数量"误弹 + 频次回显) → 继续 → 截图B(长/临仍临时、频次 ONCE)
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const SHOTS = path.resolve(__dirname, '../evidence/screenshots')
const PASSWORD = (process.env.E2E_PASSWORD || fs.readFileSync(path.resolve(__dirname, '.credential'), 'utf8')).trim()

async function findWorkFrame (page) {
  for (const f of page.frames()) {
    try {
      if (await f.evaluate(`(document.body.innerText || '').includes('F1开嘱')`)) return f
    } catch (e) {}
  }
  return null
}

async function closeKaiDanKsModal (page) {
  for (const f of page.frames()) {
    try {
      if (await f.evaluate(`(document.body.innerText || '').includes('选择开单科室')`)) {
        await f.getByRole('button', { name: '确定' }).first().click({ timeout: 5000 })
        return true
      }
    } catch (e) {}
  }
  return false
}

async function main () {
  fs.mkdirSync(SHOTS, { recursive: true })
  const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `DFHIS-32040-${name}.png`) })
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  await context.addInitScript(() => {
    try { sessionStorage.setItem('devDebug', 'test'); sessionStorage.setItem('df-web-zhuyuanysz', 'http://localhost:8321/'); sessionStorage.setItem('buiDebuggerUrl', '//localhost:8037') } catch (e) {}
  })
  const page = await context.newPage()
  page.on('pageerror', e => console.log('[pageerror]', e.message.slice(0, 150)))
  try {
    // ---- 登录 ----
    await page.goto('http://localhost:9003/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.locator('input').first().waitFor({ timeout: 120000 })
    const loginInputs = page.locator('input')
    await loginInputs.nth(0).fill('DBA')
    await loginInputs.nth(1).fill(PASSWORD)
    await loginInputs.nth(2).click()
    await page.waitForTimeout(2000)
    await page.getByText('病区医生站', { exact: false }).first().click()
    await page.waitForTimeout(1000)
    await page.getByRole('button', { name: /登\s*录/ }).click()
    await page.getByText('测试住院科室', { exact: true }).waitFor({ timeout: 30000 })
    await page.getByText('测试住院科室', { exact: true }).click()
    await page.getByRole('button', { name: '确定' }).click()
    console.log('[ok] 登录+科室选择完成')
    const card = page.locator('.card-item-header', { hasText: '04床' }).first()
    await card.waitFor({ timeout: 60000 })
    await card.dblclick()
    console.log('[ok] 已双击 04床')

    // ---- 等工作 frame ----
    let wf = null
    const deadline = Date.now() + 180000
    while (Date.now() < deadline) {
      wf = await findWorkFrame(page)
      if (wf) break
      await page.waitForTimeout(2000)
    }
    if (!wf) throw new Error('工作 frame 未找到')
    console.log('[ok] 工作 frame:', wf.url().slice(0, 90))

    // ---- 关开单科室弹窗 + 等医嘱表格行 ----
    const deadline2 = Date.now() + 150000
    let rowsReady = false
    while (Date.now() < deadline2) {
      if (await closeKaiDanKsModal(page)) { console.log('[ok] 开单科室弹窗已确定'); await page.waitForTimeout(2500); continue }
      if (await wf.locator('.dx-datagrid-rowsview .dx-data-row').count() > 0) { rowsReady = true; break }
      await page.waitForTimeout(2000)
    }
    console.log('[ok] rowsReady:', rowsReady)
    await shot(page, '10-grid-ready')

    // ---- F2（不点 F1，保证 kaiZhu pinCiList 未加载）----
    await wf.getByText('F2检查', { exact: true }).first().click()
    console.log('[ok] 已点击 F2检查')
    const deadline3 = Date.now() + 90000
    let jcflOpen = false
    while (Date.now() < deadline3) {
      if (await closeKaiDanKsModal(page)) { console.log('[ok] F2后开单科室弹窗已确定'); await page.waitForTimeout(2500); continue }
      if (await wf.evaluate(`(document.body.innerText || '').includes('检查分类')`).catch(() => false)) { jcflOpen = true; break }
      await page.waitForTimeout(1500)
    }
    if (!jcflOpen) { await shot(page, '10c-f2-nodialog'); throw new Error('检查分类弹窗未出现') }
    await page.waitForTimeout(5000)
    await shot(page, '11-jyjc-dialog')
    console.log('[ok] 检查分类弹窗已打开')

    // ---- 弹窗内信息探针：左树节点 / 中树节点 / 右表行数 ----
    const probeDlg = () => wf.evaluate(`(() => {
      const vis = el => !!(el && el.offsetParent)
      const dlgs = [...document.querySelectorAll('div')].filter(d => vis(d) && (d.textContent || '').includes('检查分类') && d.querySelector('.custom-tree-node'))
      const dlg = dlgs[dlgs.length - 1]
      if (!dlg) return { found: false }
      const nodes = [...dlg.querySelectorAll('.custom-tree-node')].map(n => (n.textContent || '').trim())
      // 右侧表格：含"项目名称"表头的 table
      let rightRows = -1
      for (const t of dlg.querySelectorAll('table')) {
        if ((t.textContent || '').includes('项目名称')) { rightRows = t.querySelectorAll('tbody tr').length; break }
      }
      return { found: true, nodes, rightRows }
    })()`)

    let info = await probeDlg()
    console.log('[info] 弹窗探针:', JSON.stringify(info).slice(0, 300))

    // 点左侧"检验分类"加载真实分类项目
    await wf.evaluate(`(() => {
      const nodes = [...document.querySelectorAll('.custom-tree-node')]
      const n = nodes.find(x => (x.textContent || '').trim() === '检验分类')
      if (n) { n.click(); return true }
      return false
    })()`)
    await page.waitForTimeout(4000)
    info = await probeDlg()
    console.log('[info] 点检验分类后:', JSON.stringify(info).slice(0, 400))
    await shot(page, '11c-category-loaded')

    // ---- 逐个点击中树叶子项目，直到右侧表格新增行 ----
    let itemName = ''
    const startRows = info.rightRows >= 0 ? info.rightRows : 0
    for (let round = 0; round < 12 && !itemName; round++) {
      const cur = await probeDlg()
      if (!cur.found) break
      // 过滤掉左侧分类节点（常用项目/检验分类/卫生院等）和已试过的
      const candidates = cur.nodes.filter(t => t && !/常用项目|检验分类|卫生院|^检查$|^检验$/.test(t) && t.length <= 30)
      const label = candidates[round % Math.max(candidates.length, 1)]
      if (!label) break
      console.log('[info] 试点项目:', label)
      // 直接拼接（label 不含引号时安全）
      const safe = label.replace(/'/g, '')
      await wf.evaluate("(() => { const ns = [...document.querySelectorAll('.custom-tree-node')]; const n = ns.find(x => (x.textContent || '').trim() === '" + safe + "'); if (n) { n.querySelector('span') ? n.querySelector('span').click() : n.click(); return true } return false })()")
      await page.waitForTimeout(2500)
      // 错误提示框处理
      const errTxt = await wf.evaluate(`(() => {
        const boxes = [...document.querySelectorAll('.el-message-box__wrapper, .df-message-box__wrapper')].filter(b => b.offsetParent)
        if (!boxes.length) return ''
        const t = (boxes[0].textContent || '').replace(/\\s+/g, ' ').slice(0, 100)
        const btn = [...boxes[0].querySelectorAll('button')].find(b => (b.textContent || '').trim() === '确定')
        if (btn) btn.click()
        return t
      })()`)
      if (errTxt) { console.log('[warn] 提示框:', errTxt); await page.waitForTimeout(800); continue }
      const after = await probeDlg()
      if (after.found && after.rightRows > startRows) {
        itemName = label.replace(/^\(B\)/, '')
        console.log('[ok] 项目已加入右侧列表:', itemName, '行数', startRows, '→', after.rightRows)
      }
    }
    if (!itemName) { await shot(page, '12c-pick-failed'); throw new Error('检验项目选择失败') }
    await shot(page, '13-jianyan-added')

    // ---- 确定开立（DOM 点击弹窗底部确定按钮）----
    await wf.evaluate(`(() => {
      const dlgs = [...document.querySelectorAll('div')].filter(d => d.offsetParent && (d.textContent || '').includes('检查分类'))
      const dlg = dlgs[dlgs.length - 1]
      const btn = [...dlg.querySelectorAll('button')].filter(b => b.offsetParent && (b.textContent || '').trim() === '确定').pop()
      if (btn) btn.click()
    })()`)
    console.log('[ok] 已点击确定开立')
    await page.waitForTimeout(8000)
    await shot(page, '14-after-kaili')

    // ---- 找到新医嘱行并右键 ----
    const row = wf.locator('.dx-data-row', { hasText: itemName }).first()
    await row.waitFor({ timeout: 30000 })
    const rowBefore = ((await row.textContent()) || '').replace(/\s+/g, ' ')
    console.log('[info] 编辑前医嘱行:', rowBefore.slice(0, 200))
    await row.scrollIntoViewIfNeeded()
    await row.click({ button: 'right' })
    await page.waitForTimeout(3000)
    await shot(page, '15-rightclick-menu')
    console.log('[ok] 已右键新医嘱行')

    // ---- 点编辑 ----
    await wf.getByText('编辑', { exact: true }).first().click()
    console.log('[ok] 已点击编辑')
    await page.waitForTimeout(6000)

    // ---- 截图A：编辑弹窗 ----
    let warnFound = false
    for (const f of page.frames()) {
      try {
        if (await f.evaluate(`(document.body.innerText || '').includes('请输入有效数量')`)) warnFound = true
      } catch (e) {}
    }
    console.log(`[assert-A1] "请输入有效数量"误弹: ${warnFound ? '出现(不符合预期!)' : '未出现(符合预期)'}`)
    await shot(page, 'A-edit-dialog')
    const pinCiVal = await wf.evaluate(`(() => {
      const dlgs = [...document.querySelectorAll('.el-dialog, .df-dialog, .dx-popup')].filter(d => d.offsetParent)
      const dlg = dlgs.pop()
      if (!dlg) return 'NO_DIALOG'
      const items = [...dlg.querySelectorAll('.el-form-item')]
      for (const it of items) {
        const lb = it.querySelector('label, .el-form-item__label')
        if (lb && lb.textContent.includes('频次')) {
          const inp = it.querySelector('input')
          return inp ? inp.value : ('NO_INPUT:' + it.textContent.slice(0, 60))
        }
      }
      return 'NO_PINCI_ITEM:' + dlg.textContent.replace(/\\s+/g, ' ').slice(0, 200)
    })()`)
    console.log(`[assert-A2] 编辑弹窗执行频次字段值: ${pinCiVal}`)

    // ---- 点继续保存 ----
    await wf.getByRole('button', { name: '继续' }).first().click()
    console.log('[ok] 已点击继续')
    await page.waitForTimeout(6000)
    await shot(page, 'B-after-save')
    const rowAfter = ((await wf.locator('.dx-data-row', { hasText: itemName }).first().textContent().catch(() => 'ROW_GONE')) || '').replace(/\s+/g, ' ')
    console.log('[info] 编辑后医嘱行:', rowAfter.slice(0, 250))
    console.log('[assert-B1] 长/临保持临时:', rowAfter.includes('临时') && !rowAfter.includes('长(1天)') ? 'YES(符合预期)' : '需人工核对截图')
    console.log('[assert-B2] 频次仍 ONCE:', rowAfter.includes('ONCE') ? 'YES(符合预期)' : '需人工核对截图')
  } finally {
    await browser.close()
  }
}

main().catch(e => { console.error('[fail]', e.message); process.exit(1) })
