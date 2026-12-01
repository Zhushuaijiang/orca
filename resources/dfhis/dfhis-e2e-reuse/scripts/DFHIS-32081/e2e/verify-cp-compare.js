// DFHIS-32081 决定性对比：同一病人的床位排 CP 颜色 vs 右侧详情 CP 颜色
const { chromium } = require('playwright-core')
const fs = require('fs')

const PASSWORD = fs.readFileSync('/tmp/e2e_password.txt', 'utf8').trim()

async function loginAndSelect (page, patientName) {
  // 选中指定病人卡片（DOM click 触发事件委托），返回该卡片 + 右侧详情 CP 颜色
  const clicked = await page.evaluate((n) => {
    const cards = Array.from(document.querySelectorAll('.is-card'))
    let target = null
    for (const c of cards) {
      if ((c.innerText || '').includes(n)) { target = c; break }
    }
    if (!target) return false
    target.click()
    return true
  }, patientName).catch(() => false)
  await page.waitForTimeout(3000)
  const colors = await page.evaluate(() => {
    const grab = (rootSel) => {
      const out = []
      const root = rootSel ? document.querySelector(rootSel) : document
      if (!root) return out
      root.querySelectorAll('.icon-item-render').forEach(el => {
        if ((el.innerText || '').trim() === 'CP') {
          const cs = getComputedStyle(el)
          out.push(cs.backgroundImage || '')
        }
      })
      return out
    }
    // 找指定病人卡片内的 CP
    const bedAll = grab('.card-list')
    return { bedAll, right: grab('.right-info-content') }
  }).catch(() => ({ bedAll: [], right: [] }))
  return { clicked, colors }
}

async function main () {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-web-security', '--disable-site-isolation-trials']
  })
  const context = await browser.newContext({ viewport: { width: 1900, height: 1100 } })
  await context.addInitScript(() => {
    try {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-zhuyuanhsz', '//localhost:8017')
    } catch (e) {}
  })
  const page = await context.newPage()

  await page.goto('http://192.168.1.151:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  const inputs = page.locator('input')
  await inputs.nth(0).fill('DBA')
  await inputs.nth(1).fill(PASSWORD)
  await inputs.nth(2).click()
  await page.waitForTimeout(2000)
  await page.getByText('病区医生站', { exact: false }).first().click()
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /登\s*录/ }).click()

  const dl = Date.now() + 150000
  while (Date.now() < dl) {
    if (await page.evaluate(() => (document.body.innerText || '').includes('选择病区')).catch(() => false)) break
    await page.waitForTimeout(1500)
  }
  await page.getByPlaceholder('请输入名称或者拼音').first().fill('呼吸与危重症')
  await page.waitForTimeout(2000)
  await page.getByText('呼吸与危重症医学科一病区', { exact: true }).first().click()
  await page.waitForTimeout(1500)
  await page.getByRole('button', { name: '确定' }).first().click()
  await page.waitForTimeout(6000)
  await page.getByText('病人列表').first().click().catch(() => {})
  const dl2 = Date.now() + 120000
  while (Date.now() < dl2) {
    if (await page.evaluate(() => (document.body.innerText || '').includes('在院病人')).catch(() => false)) break
    await page.waitForTimeout(1500)
  }
  console.log('--- 到达病人列表，展开右侧详情 ---')
  await page.evaluate(() => {
    const toggles = Array.from(document.querySelectorAll('.right-info-box [class*=toggle]'))
    const t = toggles[toggles.length - 1]
    if (t) t.click()
  }).catch(() => {})
  await page.waitForTimeout(2000)

  // 找到床位排上所有病人的卡片文本+CP颜色映射
  const bedMap = await page.evaluate(() => {
    const map = {}
    document.querySelectorAll('.is-card').forEach(c => {
      const t = (c.innerText || '').replace(/\n/g, ' ').slice(0, 40)
      const cp = []
      c.querySelectorAll('.icon-item-render').forEach(el => {
        if ((el.innerText || '').trim() === 'CP') {
          cp.push(getComputedStyle(el).backgroundImage || '')
        }
      })
      if (cp.length) map[t] = cp
    })
    return map
  }).catch(() => ({}))
  console.log('--- 床位排含CP的病人及颜色 ---')
  for (const [k, v] of Object.entries(bedMap)) {
    const color = v[0].includes('255, 172, 102') ? '橙(变异)' : v[0].includes('211, 211, 211') ? '灰(出径)' : v[0].includes('200, 169, 255') ? '紫(入径)' : '未知'
    console.log(`  ${k} -> ${color}`)
  }

  // 分别选中紫色/橙色/灰色病人，对比右侧
  const targets = []
  for (const [k, v] of Object.entries(bedMap)) {
    if (v[0].includes('200, 169, 255')) targets.push({ name: k, expect: '紫' })
    if (v[0].includes('255, 172, 102')) targets.push({ name: k, expect: '橙' })
    if (v[0].includes('211, 211, 211')) targets.push({ name: k, expect: '灰' })
    if (targets.length >= 4) break
  }
  console.log('--- 开始逐病人对比 ---')
  for (const t of targets) {
    // 从卡片文本提取病人姓名（取第一个词）
    const nameParts = t.name.split(' ')
    const patientName = nameParts.find(p => !/床|^\d+$/.test(p)) || t.name
    const { clicked, colors } = await loginAndSelect(page, patientName)
    console.log(`选中 ${patientName}(${t.expect}): clicked=${clicked} 右侧CP数=${colors.right.length}`)
    if (colors.right.length) {
      const r = colors.right[0]
      const rc = r.includes('255, 172, 102') ? '橙' : r.includes('211, 211, 211') ? '灰' : r.includes('200, 169, 255') ? '紫' : r
      console.log(`  => 右侧 CP 颜色: ${rc}（床位排期望 ${t.expect}）`)
    }
    await page.screenshot({ path: `shots/32081-cmp-${t.expect}-${Date.now()}.png` })
  }
  await browser.close()
}
main().catch(e => { console.error(e); process.exit(1) })
