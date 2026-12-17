// DFHIS-32862 证据截图补拍：滚动到工具栏区域截视口图（按钮可见/下拉展开/处方区/改后行）
const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32814/e2e/node_modules/playwright-core')
const out = path.resolve(__dirname, '../evidence/upload2')
fs.mkdirSync(out, { recursive: true })
const envFile = path.join(os.homedir(), '.agents/skills/dfhis-company-environment/references/company-environment/本地开发环境信息.md')
const cols = fs.readFileSync(envFile, 'utf8').split('\n').find(l => l.includes('web入口地址')).split('|').map(x => x.trim()).filter(Boolean)
const sleep = ms => new Promise(r => setTimeout(r, ms))

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server'] })
  const page = await browser.newPage({ viewport: { width: 1720, height: 1000 } })
  page.setDefaultTimeout(22000)
  await page.addInitScript(() => {
    sessionStorage.setItem('devDebug', 'test')
    sessionStorage.setItem('df-web-menzhenysz', '//localhost:8022')
  })
  // 复用 8022 需重启 dev server —— 由外层负责；这里直接走
  await page.goto('http://192.168.1.151:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await sleep(3000)
  await page.locator('input[placeholder*="账号"], input[placeholder*="账户"], input[placeholder*="工号"]').first().fill(cols.at(-2))
  await page.locator('input[type="password"]').first().fill(cols.at(-1))
  await page.locator('input[placeholder*="请选择系统"], input[placeholder*="系统"]').first().click()
  await sleep(1500)
  await page.getByText('【040101】门诊医生站', { exact: true }).first().click()
  await page.locator('button:has-text("登 录"), button:has-text("登录")').first().click()
  await sleep(7000)
  await page.evaluate(() => {
    const dlg = [...document.querySelectorAll('.df-dialog,.el-dialog')].find(d => d.getBoundingClientRect().width > 0 && d.innerText.includes('选择科室'))
    const cell = dlg && [...dlg.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim() === '皮肤科门诊')
    cell && cell.click()
  })
  await sleep(1000)
  await page.evaluate(() => {
    const dlg = [...document.querySelectorAll('.df-dialog,.el-dialog')].find(d => d.getBoundingClientRect().width > 0 && d.innerText.includes('选择科室'))
    const btn = dlg && [...dlg.querySelectorAll('button')].find(b => b.innerText.replace(/\s/g, '') === '确定')
    btn && btn.click()
  })
  await sleep(8000)
  await page.locator('tr.dx-data-row').first().dblclick({ timeout: 15000 })
  await page.waitForFunction(() => [...document.querySelectorAll('*')].some(e => e.__vue__ && e.__vue__.getQiangZhiBz && Array.isArray(e.__vue__.tableData)), {}, { timeout: 40000 })
  await sleep(3000)
  const preview = await page.getByText('病历预览模式', { exact: false }).first().isVisible().catch(() => false)
  if (preview) { await page.getByText('接诊', { exact: true }).first().click().catch(() => {}); await sleep(9000) }

  const findVms = () => page.evaluate(() => {
    const stack = [...document.querySelectorAll('*')].map(e => e.__vue__).filter(Boolean)
    const seen = new Set()
    let jccz = null; let xcy = null
    while (stack.length) {
      const v = stack.pop()
      if (seen.has(v)) continue
      seen.add(v)
      if (!jccz && v.getQiangZhiBz && Array.isArray(v.tableData)) { window.__jccz = v; jccz = true }
      if (!xcy && v.handleZiFeiBzChange && Array.isArray(v.tableData) && typeof v.batchZiFei === 'function') { window.__xcy = v; xcy = true }
      stack.push(...(v.$children || []))
    }
    return { jccz: !!jccz, xcy: !!xcy }
  })
  await findVms()

  // 1. 默认隐藏（滚动到检查治疗工具栏）
  await page.evaluate(() => {
    const vm = window.__jccz
    const title = [...vm.$el.querySelectorAll('*')].find(e => !e.children.length && e.textContent.trim() === '检查治疗')
    title && title.scrollIntoView({ block: 'center' })
  })
  await sleep(800)
  await page.screenshot({ path: path.join(out, 'e1-default-hidden.png') })

  // 注入权限
  await page.evaluate(() => {
    const vm = window.__jccz
    const store = vm.$store
    const cur = store.state.config.activeCaiDan
    const list = ((cur && cur.anNiuList) || []).filter(b => b.quanXianKjKey !== '批量自费')
    store.commit('config/SET_ACTIVE_CAI_DAN', { ...(cur || {}), anNiuList: [...list, { quanXianKjKey: '批量自费', quanXianKjMc: '批量自费', yunXuSy: '1', quanXianKj: '按钮' }] })
  })
  await sleep(1800)
  await page.screenshot({ path: path.join(out, 'e2-permit-visible.png') })

  // 2. 下拉展开（检查治疗）
  await page.evaluate(() => {
    const vm = window.__jccz
    const btn = [...vm.$el.querySelectorAll('button')].find(b => b.innerText.trim() === '批量自费')
    btn && btn.setAttribute('data-e2e', 'btn-jccz')
  })
  await page.locator('[data-e2e="btn-jccz"]').hover()
  await sleep(1500)
  await page.screenshot({ path: path.join(out, 'e3-jccz-dropdown.png') })

  // 3. 处方区按钮 + 下拉
  await page.evaluate(() => {
    const vm = window.__xcy
    const root = document.querySelector('.prescription-container')
    const btn = root && [...root.querySelectorAll('button')].find(b => b.innerText.trim() === '批量自费')
    btn && btn.setAttribute('data-e2e', 'btn-cf') && btn.scrollIntoView({ block: 'center' })
  })
  await sleep(800)
  const cfBtn = page.locator('[data-e2e="btn-cf"]')
  if (await cfBtn.isVisible().catch(() => false)) {
    await cfBtn.hover()
    await sleep(1500)
    await page.screenshot({ path: path.join(out, 'e4-cf-dropdown.png') })

    // 4. 处方正向：勾选未收费药品行 -> 保外自费 -> 滚动到该行截图
    const ux = await page.evaluate(() => window.__xcy.tableData.filter(r => r.yaoPinMc && Number(r.shouFeiBz) !== 1).map(r => r.yiZhuId))
    if (ux.length) {
      const inst = await page.evaluate(() => window.__xcy.$refs.dxTableRef.getInstance())
      await page.evaluate(ids => { window.__xcy.$refs.dxTableRef.getInstance().selectRows(ids, true) }, ux.slice(0, 1))
      await sleep(900)
      await cfBtn.hover()
      await sleep(1300)
      await page.evaluate(() => {
        const items = [...document.querySelectorAll('.popover-list-item')].filter(p => p.offsetParent !== null && p.getBoundingClientRect().height > 0 && p.textContent.trim() === '保外自费')
        items[0] && items[0].click()
      })
      await sleep(2000)
      // 滚动表格横向到自费状态列并定位到该行
      await page.evaluate(id => {
        const vm = window.__xcy
        const grid = vm.$refs.dxTableRef.getInstance()
        try { grid.scrollToElement(id, 'qiangZhiBz') } catch (e) {}
        setTimeout(() => { try { grid.focus && grid.focus() } catch (e) {} }, 300)
      }, ux[0])
      await sleep(1200)
      await page.screenshot({ path: path.join(out, 'e5-cf-baowai.png') })
      const rowState = await page.evaluate(id => {
        const r = window.__xcy.tableData.find(x => String(x.yiZhuId) === String(id))
        return r && { mc: r.yaoPinMc, qz: r.qiangZhiBz, zfb: r.ziFeiBz }
      }, ux[0])
      console.log('ROW_AFTER', JSON.stringify(rowState))
      // 还原普通
      await cfBtn.hover().catch(() => {})
      await sleep(1300)
      await page.evaluate(() => {
        const items = [...document.querySelectorAll('.popover-list-item')].filter(p => p.offsetParent !== null && p.getBoundingClientRect().height > 0 && p.textContent.trim() === '普通')
        items[0] && items[0].click()
      }).catch(() => {})
    } else {
      console.log('NO_UNCHARGED_XCY')
    }
  }
  await browser.close()
  console.log('DONE')
})().catch(e => { console.error('FATAL', e.message); process.exit(1) })
