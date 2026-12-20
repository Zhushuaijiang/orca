// DFHIS-31976 DfTuoMinInput 聚焦行为双分支验证（证据专用，不提交业务仓库）
// 运行：NODE_PATH=${YUNXIAO_WORKSPACE:-$HOME/workspace/yunxiao}/DFHIS-31955/e2e/node_modules node tuo-min-focus.cjs
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const BASE = 'http://localhost:8034/demo.html'
const OUT = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-31976/evidence/screenshots')
fs.mkdirSync(OUT, { recursive: true })

const results = []
function record (id, desc, pass, detail) {
  results.push({ id, desc, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id} ${desc} :: ${detail}`)
}

;(async () => {
  const browser = await chromium.launch({ headless: true })

  async function newPage (mask) {
    const page = await browser.newPage({ viewport: { width: 800, height: 500 } })
    page.on('pageerror', e => console.log('PAGEERROR', e.message))
    await page.goto(`${BASE}?mask=${mask}`, { waitUntil: 'networkidle' })
    await page.waitForSelector('.demo-sfz input', { timeout: 30000 })
    return page
  }
  const sfz = page => page.locator('.demo-sfz input')
  const dh = page => page.locator('.demo-dh input')
  const shot = (page, name) => page.screenshot({ path: path.join(OUT, name) })

  // ============ 场景 A：脱敏未启用（mask=0，对应奇台现场明文展示环境） ============
  {
    const page = await newPage(0)
    await shot(page, 'A0-mask0-initial.png')
    const v0 = await sfz(page).inputValue()
    record('A0', 'mask=0 初始展示明文', v0 === '620521200011282674', `sfz="${v0}"`)

    await sfz(page).click()
    await page.waitForTimeout(300)
    const v1 = await sfz(page).inputValue()
    await shot(page, 'A1-mask0-focus-sfz.png')
    record('A1', 'AC-001 非脱敏字段聚焦后原值保留（身份证）', v1 === '620521200011282674', `focus后="${v1}"`)

    // 局部编辑可行性：全选复制场景用键盘选择验证值可编辑
    await dh(page).click()
    await page.waitForTimeout(300)
    const v2 = await dh(page).inputValue()
    await shot(page, 'A2-mask0-focus-dh.png')
    record('A2', 'AC-001 非脱敏字段聚焦后原值保留（电话）', v2 === '12233334444', `focus后="${v2}"`)
    await page.close()
  }

  // ============ 场景 B：脱敏启用（mask=1，shenFenZh 在脱敏清单） ============
  {
    const page = await newPage(1)
    await shot(page, 'B0-mask1-initial.png')
    const m0 = await sfz(page).inputValue()
    record('B0', 'mask=1 初始展示脱敏串', m0 === '620521********2674', `sfz="${m0}"`)
    const p0 = await dh(page).inputValue()
    record('B0b', 'mask=1 非脱敏字段仍展示明文', p0 === '12233334444', `dh="${p0}"`)

    // AC-002 脱敏字段聚焦清空
    await sfz(page).click()
    await page.waitForTimeout(300)
    const m1 = await sfz(page).inputValue()
    await shot(page, 'B1-mask1-focus-sfz-cleared.png')
    record('B1', 'AC-002 脱敏字段聚焦清空待输入', m1 === '', `focus后="${m1}"`)

    // 失焦未改动 → 恢复脱敏展示，模型值不变
    await page.locator('.demo-values').click()
    await page.waitForTimeout(300)
    const m2 = await sfz(page).inputValue()
    await shot(page, 'B2-mask1-blur-restored.png')
    record('B2', '脱敏字段失焦未改动恢复脱敏展示', m2 === '620521********2674', `blur后="${m2}"`)

    // AC-003 眼睛揭示后聚焦回显真实值
    await page.locator('.demo-sfz .df-icon-eye-close').click()
    await page.waitForTimeout(300)
    const m3 = await sfz(page).inputValue()
    await shot(page, 'B3-mask1-revealed.png')
    record('B3', 'AC-003 眼睛揭示后显示真实值', m3 === '620521200011282674', `揭示后="${m3}"`)
    // saveRevealLog 在无后端环境弹出的提示遮罩不自动消失，改用 focus() 直接触发聚焦事件
    await sfz(page).focus()
    await page.waitForTimeout(300)
    const m4 = await sfz(page).inputValue()
    await shot(page, 'B4-mask1-revealed-focus.png')
    record('B4', 'AC-003 揭示后聚焦回显真实值不清空', m4 === '620521200011282674', `focus后="${m4}"`)

    // 非脱敏字段在 mask=1 下聚焦同样不清空
    await dh(page).focus()
    await page.waitForTimeout(300)
    const p1 = await dh(page).inputValue()
    await shot(page, 'B5-mask1-focus-dh.png')
    record('B5', 'AC-004 mask=1 下非脱敏字段聚焦原值保留', p1 === '12233334444', `focus后="${p1}"`)
    await page.close()
  }

  await browser.close()
  const allPass = results.every(r => r.pass)
  fs.writeFileSync(
    require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-31976/evidence/tuo-min-focus-results.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), allPass, results }, null, 2)
  )
  console.log(allPass ? 'ALL PASS' : 'HAS FAILURE')
  process.exit(allPass ? 0 : 1)
})().catch(e => { console.error(e); process.exit(2) })
