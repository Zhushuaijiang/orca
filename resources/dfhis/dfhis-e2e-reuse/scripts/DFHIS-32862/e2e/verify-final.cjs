// DFHIS-32862 最终 UI 主路径验证 v3（151门户 + 本地8022灰度）
// 逐病人现场验证：A=默认隐藏/授权可见/下拉字典；B病人=检查治疗正向(保外自费/普通)；
// A病人=处方(西成药)正向。切病人会使主应用镜像覆盖权限注入，每病人重新注入。
// 全程不点保存/收费，修改仅停留在前端内存。
const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32814/e2e/node_modules/playwright-core')

const out = path.resolve(__dirname, '../evidence')
fs.mkdirSync(out, { recursive: true })
const result = { steps: [], errors: [] }
const log = (step, data) => { result.steps.push({ step, ...(data || {}) }); console.log('[step]', step, data ? JSON.stringify(data).slice(0, 320) : '') }

const envFile = path.join(os.homedir(), '.agents/skills/dfhis-company-environment/references/company-environment/本地开发环境信息.md')
const cols = fs.readFileSync(envFile, 'utf8').split('\n').find(l => l.includes('web入口地址')).split('|').map(x => x.trim()).filter(Boolean)
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function loginFlow (page) {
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
}

async function openPatient (page, tabName, rowIndex) {
  if (tabName) {
    await page.getByText(tabName, { exact: true }).first().click({ timeout: 8000 })
    await sleep(5000)
  }
  await page.locator('tr.dx-data-row').nth(rowIndex).dblclick({ timeout: 12000 })
  await page.waitForFunction(() => [...document.querySelectorAll('*')].some(e => e.__vue__ && e.__vue__.getQiangZhiBz && Array.isArray(e.__vue__.tableData)), {}, { timeout: 30000 })
  await sleep(3000)
  const preview = await page.getByText('病历预览模式', { exact: false }).first().isVisible().catch(() => false)
  if (preview) {
    await page.getByText('接诊', { exact: true }).first().click().catch(() => {})
    await sleep(9000)
  }
}

async function readTables (page) {
  return page.evaluate(() => {
    const seen = new Set()
    const stack = [...document.querySelectorAll('*')].map(e => e.__vue__).filter(Boolean)
    let jccz = null; let xcy = null
    while (stack.length) {
      const vm = stack.pop()
      if (seen.has(vm)) continue
      seen.add(vm)
      if (!jccz && vm.getQiangZhiBz && Array.isArray(vm.tableData)) { window.__jccz = vm; jccz = vm }
      if (!xcy && vm.handleZiFeiBzChange && Array.isArray(vm.tableData) && typeof vm.batchZiFei === 'function') { window.__xcy = vm; xcy = vm }
      stack.push(...(vm.$children || []))
    }
    const pick = (vm, key) => vm ? vm.tableData.filter(r => r[key]).map(r => ({ id: r.yiZhuId, mc: r[key], qz: r.qiangZhiBz, sfb1: r.shouFeiBz1 })) : []
    return { jccz: pick(jccz, 'yiZhuMc'), xcy: pick(xcy, 'yaoPinMc'), dict: jccz ? (jccz.qiangZhiBzList || []).map(d => ({ id: d.daiMaId, mc: d.daiMaMc })) : [] }
  })
}

async function injectPermitWithRetry (page) {
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => {
      const vm = window.__jccz
      const store = vm.$store
      const cur = store.state.config.activeCaiDan
      const list = ((cur && cur.anNiuList) || []).filter(b => b.quanXianKjKey !== '批量自费')
      store.commit('config/SET_ACTIVE_CAI_DAN', { ...(cur || {}), anNiuList: [...list, { quanXianKjKey: '批量自费', quanXianKjMc: '批量自费', yunXuSy: '1', quanXianKj: '按钮' }] })
    })
    await sleep(1600)
    const count = await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.innerText.trim() === '批量自费' && b.offsetParent !== null).length)
    if (count >= 2) return count
  }
  return page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.innerText.trim() === '批量自费' && b.offsetParent !== null).length)
}

async function clickDropdownItem (page, scope, text) {
  await page.evaluate(scope => {
    const vm = scope === 'jccz' ? window.__jccz : window.__xcy
    const rootEl = scope === 'jccz' ? vm.$el : (document.querySelector('.prescription-container') || vm.$el)
    const btn = [...rootEl.querySelectorAll('button')].find(b => b.innerText.trim() === '批量自费')
    btn && btn.setAttribute('data-e2e', scope === 'jccz' ? 'btn-jccz' : 'btn-cf')
  }, scope)
  const loc = page.locator(scope === 'jccz' ? '[data-e2e="btn-jccz"]' : '[data-e2e="btn-cf"]')
  if (!(await loc.isVisible().catch(() => false))) return false
  await loc.hover()
  await sleep(1300)
  const ok = await page.evaluate(text => {
    const items = [...document.querySelectorAll('.popover-list-item')]
      .filter(p => p.offsetParent !== null && p.getBoundingClientRect().height > 0 && p.textContent.trim() === text)
    if (!items.length) return false
    items[0].click()
    return true
  }, text)
  await page.mouse.move(5, 5).catch(() => {})
  await sleep(400)
  return ok
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server'] })
  const page = await browser.newPage({ viewport: { width: 1720, height: 1000 } })
  page.setDefaultTimeout(22000)
  page.on('pageerror', e => result.errors.push('pageerror:' + (e.message || '').slice(0, 160)))
  page.on('console', m => { if (m.type() === 'error') result.errors.push((m.text() || '').slice(0, 160)) })
  page.on('request', req => {
    if (req.url().includes('localhost:8022')) { result.localAssets = result.localAssets || []; if (result.localAssets.length < 10) result.localAssets.push(req.url().slice(0, 130)) }
  })
  await page.addInitScript(() => {
    sessionStorage.setItem('devDebug', 'test')
    sessionStorage.setItem('df-web-menzhenysz', '//localhost:8022')
  })
  await loginFlow(page)
  await sleep(2000)
  log('login-done')

  const done = { hidden: false, dropdown: false, jcczPos: false, cfPos: false }
  const shots = { n: 0 }
  const shotName = name => { shots.n += 1; return path.join(out, `${String(shots.n).padStart(2, '0')}-${name}.png`) }

  for (const [tab, row] of [[null, 0], [null, 1], ['已接诊', 0], ['已接诊', 1], ['未就诊', 0], ['未就诊', 1]]) {
    if (done.hidden && done.dropdown && done.jcczPos && done.cfPos) break
    let tables = null
    try {
      await openPatient(page, tab, row)
      tables = await readTables(page)
    } catch (e) {
      log('open-failed', { tab: tab || '默认', row, msg: (e.message || '').slice(0, 80) })
      await page.getByText('病人列表', { exact: true }).first().click().catch(() => {})
      await sleep(4500)
      continue
    }
    const uj = tables.jccz.filter(r => Number(r.sfb1) === 0)
    const ux = tables.xcy.filter(r => Number(r.sfb1) === 0)
    log('patient', { tab: tab || '默认', row, jccz: tables.jccz.length, unchargedJccz: uj.length, xcy: tables.xcy.length, unchargedXcy: ux.length })
    const needHere = (uj.length && !done.jcczPos) || (ux.length && !done.cfPos) || (!done.hidden) || (!done.dropdown)
    if (!needHere) { await page.getByText('病人列表', { exact: true }).first().click().catch(() => {}); await sleep(4500); continue }

    // A. 默认隐藏（每个病人首次都复核）
    if (!done.hidden) {
      const hidden = await page.evaluate(() => [...document.querySelectorAll('button')].filter(b => b.innerText.trim() === '批量自费').length)
      result.defaultHiddenButtonCount = hidden
      log('A-default-hidden', { count: hidden })
      await page.screenshot({ path: shotName('default-hidden'), fullPage: true })
      done.hidden = true
    }

    // B. 注入权限 -> 两处可见
    const visible = await injectPermitWithRetry(page)
    result.afterPermitVisible = visible
    log('B-permit-visible', { count: visible })
    if (visible < 2) { await page.getByText('病人列表', { exact: true }).first().click().catch(() => {}); await sleep(4500); continue }
    await page.screenshot({ path: shotName('permit-visible'), fullPage: true })

    // C. 下拉 = 字典
    if (!done.dropdown) {
      const items = await page.evaluate(() => {
        const btn = [...window.__jccz.$el.querySelectorAll('button')].find(b => b.innerText.trim() === '批量自费')
        btn && btn.setAttribute('data-e2e', 'btn-jccz')
      }).then(() => page.locator('[data-e2e="btn-jccz"]').hover()).then(() => sleep(1300)).then(() => page.evaluate(() => [...document.querySelectorAll('.popover-list-item')].filter(p => p.offsetParent !== null && p.getBoundingClientRect().height > 0).map(p => p.textContent.trim()))).catch(() => null)
      await page.mouse.move(5, 5).catch(() => {})
      if (items) {
        result.jcczDropdown = items
        result.dropdownEqualsDict = JSON.stringify(items) === JSON.stringify(tables.dict.map(d => d.mc))
        log('C-dropdown', { items, dictEqual: result.dropdownEqualsDict })
        await page.screenshot({ path: shotName('dropdown'), fullPage: true })
        done.dropdown = true
      }
    }

    // D. 检查治疗正向：保外自费 -> 普通
    if (uj.length && !done.jcczPos) {
      const ids = uj.slice(0, 2).map(r => r.id)
      await page.evaluate(selIds => { window.__jccz.$refs.dxTable.getInstance().selectRows(selIds, true) }, ids)
      await sleep(900)
      const ok1 = await clickDropdownItem(page, 'jccz', '保外自费')
      await sleep(1700)
      const r1 = await page.evaluate(selIds => selIds.map(id => {
        const r = window.__jccz.tableData.find(x => String(x.yiZhuId) === String(id))
        return { mc: r.yiZhuMc, qz: r.qiangZhiBz, zfb: r.ziFeiBz }
      }), ids)
      result.jcczBaowai = { clicked: ok1, rows: r1, ok: ok1 && r1.length > 0 && r1.every(r => Number(r.qz) === 3 && r.zfb === 1) }
      log('D1-jccz-baowai', result.jcczBaowai)
      await page.screenshot({ path: shotName('jccz-baowai'), fullPage: true })

      const ok2 = await clickDropdownItem(page, 'jccz', '普通')
      await sleep(1700)
      const r2 = await page.evaluate(selIds => selIds.map(id => {
        const r = window.__jccz.tableData.find(x => String(x.yiZhuId) === String(id))
        return { mc: r.yiZhuMc, qz: r.qiangZhiBz, zfb: r.ziFeiBz }
      }), ids)
      result.jcczPutong = { clicked: ok2, rows: r2, ok: ok2 && r2.length > 0 && r2.every(r => Number(r.qz) === 0 && r.zfb === 0) }
      log('D2-jccz-putong', result.jcczPutong)
      await page.screenshot({ path: shotName('jccz-putong'), fullPage: true })
      done.jcczPos = result.jcczBaowai.ok && result.jcczPutong.ok
    }

    // F. 处方(西成药)正向
    if (ux.length && !done.cfPos) {
      const ids = ux.slice(0, 2).map(r => r.id)
      const selMode = await page.evaluate(selIds => {
        const vm = window.__xcy
        if (!vm) return 'no-vm'
        const inst = vm.$refs.dxTableRef && vm.$refs.dxTableRef.getInstance && vm.$refs.dxTableRef.getInstance()
        if (inst) { inst.selectRows(selIds, true); return 'grid' }
        vm.multipleSelection = selIds.map(id => vm.tableData.find(r => String(r.yiZhuId) === String(id)))
        return 'manual'
      }, ids).catch(e => 'err:' + e.message.slice(0, 60))
      await sleep(1000)
      const ok4 = await clickDropdownItem(page, 'cf', '保外自费')
      await sleep(1800)
      const r4 = await page.evaluate(selIds => selIds.map(id => {
        const r = window.__xcy.tableData.find(x => String(x.yiZhuId) === String(id))
        return r ? { mc: r.yaoPinMc, qz: r.qiangZhiBz, zfb: r.ziFeiBz } : { missing: true }
      }), ids)
      result.cfBaowai = { selectMode: selMode, clicked: ok4, rows: r4, ok: ok4 && r4.length > 0 && r4.every(r => r.qz !== undefined && Number(r.qz) === 3) }
      log('F-cf-baowai', result.cfBaowai)
      await page.screenshot({ path: shotName('cf-baowai'), fullPage: true })
      await clickDropdownItem(page, 'cf', '普通').catch(() => {})
      await sleep(1500)
      done.cfPos = !!result.cfBaowai.ok
    }

    await page.getByText('病人列表', { exact: true }).first().click().catch(() => {})
    await sleep(4500)
  }

  result.consoleErrors = result.errors.slice(0, 20)
  fs.writeFileSync(path.join(out, 'result-final.json'), JSON.stringify(result, null, 2))
  console.log('FINAL', JSON.stringify({
    defaultHidden: result.defaultHiddenButtonCount,
    afterPermit: result.afterPermitVisible,
    dropdownEqualsDict: result.dropdownEqualsDict,
    jcczBaowai: result.jcczBaowai && result.jcczBaowai.ok,
    jcczPutong: result.jcczPutong && result.jcczPutong.ok,
    cfBaowai: result.cfBaowai && result.cfBaowai.ok,
    errorCount: result.errors.length
  }))
  await browser.close()
})().catch(e => {
  result.fatal = e.message
  fs.writeFileSync(path.join(out, 'result-final.json'), JSON.stringify(result, null, 2))
  console.error('FATAL', e.message)
  process.exit(1)
})
