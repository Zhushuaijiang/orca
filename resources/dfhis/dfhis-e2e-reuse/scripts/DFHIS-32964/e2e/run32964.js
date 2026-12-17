// DFHIS-32964 决定性 E2E：151 壳 + 灰度挂本地 8017 df-web-zhuyuanhsz（HEAD 45b8f023）。
// 用例A（治疗卡，BIAOZHIWEI1=2）：A1 新增方案保存 / A2 编辑保存 / A3 删除清理，
//   断言无 selectedData pageerror + 保存成功提示 + 方案列表回显；弹窗内无「给药方式类型」「领药方式」。
// 用例B（注射卡，BIAOZHIWEI1=1 回归）：新增保存成功且「给药方式类型」字段在场，删除清理。
// 登录链抄自 dfhis-e2e-reuse scripts/DFHIS-32076/e2e/probe.js（已验证 keeper）。
// 用法：node run32964.js [--target=治疗卡] [--regression=注射卡]
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const BASE = 'http://192.168.1.151:8015'
const SHOTS = path.join(__dirname, '..', 'evidence')
fs.mkdirSync(SHOTS, { recursive: true })
const arg = k => (process.argv.find(a => a.startsWith('--' + k + '=')) || '').split('=')[1] || ''
const TARGET = arg('target') || '治疗卡'
const REGRESS = arg('regression') || '注射卡'
const NAME_A = 'E2E测试32964'
const NAME_A2 = 'E2E测试32964改'
const NAME_B = 'E2E回归32964'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const errors = [] // {t, text, src}
const failures = []
const checks = []
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`)
  checks.push({ name, ok, detail: detail || '' })
  if (!ok) failures.push(name)
}
const selectedDataErrorsSince = t0 => errors.filter(e => e.t >= t0 - 200 && /selectedData/i.test(e.text))

async function main () {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-web-security', '--disable-site-isolation-trials']
  })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  await context.addInitScript(() => {
    try {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-zhuyuanhsz', '//localhost:8017')
    } catch (e) {}
  })
  const page = await context.newPage()
  page.on('pageerror', e => errors.push({ t: Date.now(), text: 'PAGEERROR ' + String(e && e.message).slice(0, 300), src: 'pageerror' }))
  page.on('console', m => {
    if (m.type() === 'error') errors.push({ t: Date.now(), text: 'CONSOLE ' + m.text().slice(0, 300), src: 'console' })
  })

  // ---------- 登录 ----------
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  const inputs = page.locator('input')
  await inputs.nth(0).fill('DBA')
  await inputs.nth(1).fill(process.env.E2E_PASSWORD || process.env.DFHIS_PASSWORD)
  await inputs.nth(2).click()
  await page.waitForTimeout(2000)
  await page.getByText('病区护士站', { exact: false }).first().click()
  await page.waitForTimeout(1000)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  const deadline = Date.now() + 150000
  while (Date.now() < deadline) {
    const has = await page.evaluate(() => (document.body.innerText || '').includes('选择病区')).catch(() => false)
    if (has) break
    await page.waitForTimeout(1500)
  }
  await page.getByPlaceholder('请输入名称或者拼音').first().fill('综合外一')
  await page.waitForTimeout(2000)
  await page.getByText('综合外一病区', { exact: true }).first().click()
  await page.waitForTimeout(1500)
  await page.getByRole('button', { name: '确定' }).first().click()
  await page.waitForTimeout(6000)

  // ---------- 导航卡管理 ----------
  await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('*'))
      .filter(e => (e.innerText || '').trim() === '菜单' && e.offsetParent && (e.innerText || '').length < 10)
    if (els.length) els[els.length - 1].click()
  })
  await sleep(4000)
  const menuOk = await page.evaluate(t => {
    const els = Array.from(document.querySelectorAll('*'))
      .filter(e => e.children.length === 0 && (e.innerText || '').trim() === t && e.offsetParent)
    if (els.length) { els[els.length - 1].click(); return true }
    return false
  }, '卡管理')
  await sleep(8000)
  if (!menuOk || !page.url().includes('yiZhuDaYinKaGuanLi')) {
    await page.goto(BASE + '/apps/12/yiZhuDaYinKaGuanLi', { waitUntil: 'domcontentloaded', timeout: 60000 })
  }
  const dl = Date.now() + 120000
  while (Date.now() < dl) {
    const ok = await page.evaluate(() => !!document.querySelector('i[title="表单界面设置"]'))
    if (ok) break
    await sleep(2000)
  }
  await sleep(2500)
  check('导航卡管理页', page.url().includes('yiZhuDaYinKaGuanLi'), page.url())

  // ---------- 页内工具（在可见 df-dialog 内操作） ----------
  const visDialog = () => page.evaluateHandle(() => {
    const wraps = Array.from(document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper'))
    const vis = wraps.filter(w => getComputedStyle(w).display !== 'none' && (w.innerText || '').includes('住院医嘱查询条件设置'))
    return vis.length ? vis[vis.length - 1] : null
  }).then(h => h.asElement())
  const clickTab = t => page.evaluate(name => {
    const els = Array.from(document.querySelectorAll('[class*=df-tabs__item], [role=tab]'))
      .filter(e => (e.innerText || '').trim() === name && e.offsetParent)
    if (els.length) { els[els.length - 1].click(); return true }
    return false
  }, t)
  const clickGear = () => page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('i[title="表单界面设置"]')).filter(e => e.offsetParent)
    if (els.length) { els[els.length - 1].click(); return true }
    return false
  })
  const dlgText = async () => (await visDialog()) ? page.evaluate(d => d.innerText || '', await visDialog()) : ''
  const dlgBtn = t => page.evaluateHandle(txt => {
    const d = Array.from(document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper'))
      .filter(w => getComputedStyle(w).display !== 'none' && (w.innerText || '').includes('住院医嘱查询条件设置')).pop()
    if (!d) return null
    const btns = Array.from(d.querySelectorAll('button'))
      .filter(b => (b.innerText || '').replace(/\s/g, '') === txt && b.offsetParent)
    return btns.length ? btns[btns.length - 1] : null
  }, t).then(h => h.asElement())
  const nameInput = () => page.evaluateHandle(() => {
    const d = Array.from(document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper'))
      .filter(w => getComputedStyle(w).display !== 'none' && (w.innerText || '').includes('住院医嘱查询条件设置')).pop()
    if (!d) return null
    const item = Array.from(d.querySelectorAll('.df-form-item, .el-form-item'))
      .find(f => ((f.querySelector('.df-form-item__label, .el-form-item__label') || {}).innerText || '').includes('方案名称'))
    return item ? item.querySelector('input') : null
  }).then(h => h.asElement())
  const visDlgEl = () => page.evaluate(() => {
    const wraps = Array.from(document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper'))
    const vis = wraps.filter(w => getComputedStyle(w).display !== 'none' && (w.innerText || '').includes('住院医嘱查询条件设置'))
    return vis.length ? vis[vis.length - 1] : null
  })
  // dx 固定列会复制行：方案名所在行与可见操作按钮行分属两张表，按 sectionRowIndex 对齐
  const rowAction = (planName, action) => page.evaluateHandle(([p, a]) => {
    const d = Array.from(document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper'))
      .filter(w => getComputedStyle(w).display !== 'none' && (w.innerText || '').includes('住院医嘱查询条件设置')).pop()
    if (!d) return null
    const rows = Array.from(d.querySelectorAll('tr.dx-data-row'))
    const named = rows.filter(r => Array.from(r.querySelectorAll('td')).some(td => (td.innerText || '').trim() === p))
    if (!named.length) return null
    const idxs = new Set(named.map(r => r.sectionRowIndex))
    const cands = []
    for (const r of rows) {
      if (!idxs.has(r.sectionRowIndex)) continue
      for (const b of Array.from(r.querySelectorAll('button, a'))) {
        if ((b.innerText || '').trim() === a) cands.push(b)
      }
    }
    const visBtn = cands.filter(b => b.offsetParent)
    const btn = visBtn.length ? visBtn[visBtn.length - 1] : (cands.length ? cands[cands.length - 1] : null)
    if (btn) { btn.scrollIntoView({ block: 'center' }); return btn }
    return null
  }, [planName, action]).then(h => h.asElement())
  const hasRow = async p => {
    return page.evaluate(name => {
      const d = Array.from(document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper'))
        .filter(w => getComputedStyle(w).display !== 'none' && (w.innerText || '').includes('住院医嘱查询条件设置')).pop()
      if (!d) return false
      return Array.from(d.querySelectorAll('tr.dx-data-row'))
        .some(r => Array.from(r.querySelectorAll('td')).some(td => (td.innerText || '').trim() === name))
    }, p)
  }
  const inputVal = async () => page.evaluate(() => {
    const d = Array.from(document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper'))
      .filter(w => getComputedStyle(w).display !== 'none' && (w.innerText || '').includes('住院医嘱查询条件设置')).pop()
    if (!d) return ''
    const item = Array.from(d.querySelectorAll('.df-form-item, .el-form-item'))
      .find(f => ((f.querySelector('.df-form-item__label, .el-form-item__label') || {}).innerText || '').includes('方案名称'))
    const inp = item ? item.querySelector('input') : null
    return inp ? inp.value : ''
  })
  // 会话开始前清理历史遗留的 E2E 方案行（含上次失败运行残留）
  const cleanupE2eRows = async names => {
    for (let round = 0; round < 6; round++) {
      let acted = false
      for (const n of names) {
        if (!(await hasRow(n))) continue
        const del = await rowAction(n, '删除')
        if (!del) { console.log('[cleanup] 找不到', n, '的删除按钮'); continue }
        await del.click().catch(() => {})
        await sleep(1200)
        const ok = await confirmBox('确定删除')
        if (!ok) { console.log('[cleanup] 未出现确定删除按钮 for', n); continue }
        acted = true
        await sampleToasts(4000)
        await sleep(1200)
      }
      if (!acted) break
    }
    const left = []
    for (const n of names) if (await hasRow(n)) left.push(n)
    return left
  }
  const sampleToasts = async (ms, shotPath) => {
    const seen = new Set()
    const t0 = Date.now()
    let shot = false
    while (Date.now() - t0 < ms) {
      const txt = await page.evaluate(() =>
        Array.from(document.querySelectorAll('.df-message, .el-message'))
          .map(e => (e.innerText || '').trim()).filter(Boolean)).catch(() => [])
      txt.forEach(t => seen.add(t))
      if (shotPath && !shot && txt.length) {
        shot = true
        await page.screenshot({ path: shotPath }).catch(() => {})
      }
      await sleep(400)
    }
    return Array.from(seen)
  }
  const confirmBox = t => page.evaluate(txt => {
    const btns = Array.from(document.querySelectorAll('button'))
      .filter(b => (b.innerText || '').replace(/\s/g, '') === txt && b.offsetParent)
    if (btns.length) { btns[btns.length - 1].click(); return true }
    return false
  }, t)

  // ---------- 用例A：目标卡（BIAOZHIWEI1=2） ----------
  console.log(`\n===== 用例A 目标卡: ${TARGET} =====`)
  check(`A-切换到${TARGET}页签`, await clickTab(TARGET))
  await sleep(3000)
  check(`A-点击齿轮(表单界面设置)`, await clickGear())
  let dlg = null
  for (let i = 0; i < 10 && !dlg; i++) { dlg = await visDialog(); if (!dlg) await sleep(1000) }
  check('A-住院医嘱查询条件设置弹窗打开', !!dlg)
  await sleep(1500)
  const txtA = await dlgText()
  check('A-弹窗无「给药方式类型」字段(BIAOZHIWEI1=2)', !txtA.includes('给药方式类型'))
  check('A-弹窗无「领药方式」字段(BIAOZHIWEI1=2)', !txtA.includes('领药方式'))
  check('A-弹窗有「给药方式」字段(不受影响)', txtA.includes('给药方式'))
  const leftA = await cleanupE2eRows([NAME_A, NAME_A2])
  check('A-历史E2E残留清理完成', leftA.length === 0, JSON.stringify(leftA))

  // A1 新增
  const addBtn = await dlgBtn('新增')
  check('A1-点击新增', !!addBtn && (await addBtn.click().then(() => true).catch(() => false)))
  await sleep(800)
  const inp = await nameInput()
  check('A1-定位方案名称输入框', !!inp)
  await inp.fill(NAME_A)
  await sleep(300)
  await page.screenshot({ path: path.join(SHOTS, 'A-target-dialog-filled.png') })
  const tA1 = Date.now()
  const saveBtn1 = await dlgBtn('保存配置')
  check('A1-点击保存配置', !!saveBtn1 && (await saveBtn1.click().then(() => true).catch(() => false)))
  const toastsA1 = await sampleToasts(5000, path.join(SHOTS, 'A1-save-toast.png'))
  console.log('[A1-toasts]', JSON.stringify(toastsA1))
  check('A1-出现「保存成功」提示', toastsA1.some(t => t.includes('保存成功')), toastsA1.join(' | '))
  await sleep(1000)
  check('A1-方案列表回显新增行', await hasRow(NAME_A))
  const errA1 = selectedDataErrorsSince(tA1)
  check('A1-保存后3秒窗口无 selectedData 错误', errA1.length === 0, JSON.stringify(errA1.map(e => e.text.slice(0, 120))))
  await page.screenshot({ path: path.join(SHOTS, 'A1-save-success-list.png') })

  // A2 编辑（走 currentRow 分支——修复的另一处 ?. 防护）
  const editBtn = await rowAction(NAME_A, '编辑')
  check('A2-点击行内编辑', !!editBtn && (await editBtn.click().then(() => true).catch(() => false)))
  await sleep(1500)
  const editVal = await inputVal()
  check('A2-编辑态回填方案名(currentRow分支生效)', editVal === NAME_A, `input=${editVal}`)
  const inp2 = await nameInput()
  check('A2-定位方案名称输入框(编辑)', !!inp2)
  await inp2.fill(NAME_A2)
  await sleep(300)
  const tA2 = Date.now()
  const saveBtn2 = await dlgBtn('保存配置')
  check('A2-点击保存配置', !!saveBtn2 && (await saveBtn2.click().then(() => true).catch(() => false)))
  const toastsA2 = await sampleToasts(5000, path.join(SHOTS, 'A2-save-toast.png'))
  console.log('[A2-toasts]', JSON.stringify(toastsA2))
  check('A2-出现「保存成功」提示', toastsA2.some(t => t.includes('保存成功')), toastsA2.join(' | '))
  await sleep(1000)
  check('A2-行名更新为编辑后名称', await hasRow(NAME_A2))
  check('A2-旧方案名行已不存在(真编辑非新增)', !(await hasRow(NAME_A)))
  const errA2 = selectedDataErrorsSince(tA2)
  check('A2-保存后3秒窗口无 selectedData 错误', errA2.length === 0, JSON.stringify(errA2.map(e => e.text.slice(0, 120))))
  await page.screenshot({ path: path.join(SHOTS, 'A2-edit-save-success.png') })

  // A3 清理删除
  const delBtn = await rowAction(NAME_A2, '删除')
  check('A3-点击行内删除', !!delBtn && (await delBtn.click().then(() => true).catch(() => false)))
  await sleep(1000)
  check('A3-确认删除弹窗出现', await page.evaluate(() => (document.body.innerText || '').includes('确定要删除方案')))
  check('A3-点击确定删除', await confirmBox('确定删除'))
  const toastsA3 = await sampleToasts(5000)
  console.log('[A3-toasts]', JSON.stringify(toastsA3))
  check('A3-删除成功', toastsA3.some(t => t.includes('删除成功')), toastsA3.join(' | '))
  await sleep(1000)
  check('A3-方案行已清除', !(await hasRow(NAME_A2)))
  await page.screenshot({ path: path.join(SHOTS, 'A3-deleted.png') })
  const cancelBtn = await dlgBtn('取消')
  if (cancelBtn) await cancelBtn.click().catch(() => {})
  await sleep(1000)

  // ---------- 用例B：回归卡（BIAOZHIWEI1≠2） ----------
  console.log(`\n===== 用例B 回归卡: ${REGRESS} =====`)
  check(`B-切换到${REGRESS}页签`, await clickTab(REGRESS))
  await sleep(3000)
  check('B-点击齿轮(表单界面设置)', await clickGear())
  dlg = null
  for (let i = 0; i < 10 && !dlg; i++) { dlg = await visDialog(); if (!dlg) await sleep(1000) }
  check('B-弹窗打开', !!dlg)
  await sleep(1500)
  const txtB = await dlgText()
  check('B-「给药方式类型」字段在场(回归不变)', txtB.includes('给药方式类型'))
  check('B-「领药方式」字段在场(回归不变)', txtB.includes('领药方式'))
  const leftB = await cleanupE2eRows([NAME_B])
  check('B-历史E2E残留清理完成', leftB.length === 0, JSON.stringify(leftB))
  const addBtnB = await dlgBtn('新增')
  check('B-点击新增', !!addBtnB && (await addBtnB.click().then(() => true).catch(() => false)))
  await sleep(800)
  const inpB = await nameInput()
  check('B-定位方案名称输入框', !!inpB)
  await inpB.fill(NAME_B)
  await sleep(300)
  await page.screenshot({ path: path.join(SHOTS, 'B-regress-dialog-filled.png') })
  const tB = Date.now()
  const saveBtnB = await dlgBtn('保存配置')
  check('B-点击保存配置', !!saveBtnB && (await saveBtnB.click().then(() => true).catch(() => false)))
  const toastsB = await sampleToasts(5000, path.join(SHOTS, 'B-save-toast.png'))
  console.log('[B-toasts]', JSON.stringify(toastsB))
  check('B-出现「保存成功」提示', toastsB.some(t => t.includes('保存成功')), toastsB.join(' | '))
  await sleep(1000)
  check('B-方案列表回显新增行', await hasRow(NAME_B))
  const errB = selectedDataErrorsSince(tB)
  check('B-保存后3秒窗口无 selectedData 错误', errB.length === 0, JSON.stringify(errB.map(e => e.text.slice(0, 120))))
  await page.screenshot({ path: path.join(SHOTS, 'B-save-success.png') })
  // B 清理
  const delBtnB = await rowAction(NAME_B, '删除')
  if (delBtnB) {
    await delBtnB.click().catch(() => {})
    await sleep(1000)
    await confirmBox('确定删除')
    await sampleToasts(4000)
    await sleep(1000)
    check('B-清理删除完成', !(await hasRow(NAME_B)))
    await page.screenshot({ path: path.join(SHOTS, 'B-deleted.png') })
  }

  // ---------- 总评 ----------
  const selectedDataAll = errors.filter(e => /selectedData/i.test(e.text))
  check('全程无 selectedData 相关错误(pageerror/console)', selectedDataAll.length === 0, JSON.stringify(selectedDataAll.map(e => e.text.slice(0, 150))))
  const otherPageErrors = errors.filter(e => e.src === 'pageerror' && !/selectedData|请用专用浏览器/i.test(e.text))
  console.log('[其他pageerror(记录不阻断)]', JSON.stringify(otherPageErrors.map(e => e.text.slice(0, 120))))

  fs.writeFileSync(path.join(SHOTS, 'run32964-result.json'), JSON.stringify({ checks, errors, target: TARGET, regression: REGRESS, testedHead: process.env.TESTED_HEAD || '45b8f023', devServer: 'localhost:8017' }, null, 2))
  fs.writeFileSync(path.join(SHOTS, 'pageerror-console-log.txt'), errors.map(e => new Date(e.t).toISOString() + ' [' + e.src + '] ' + e.text).join('\n') || '(无)')
  await browser.close()
  console.log('\nRESULT=' + JSON.stringify({ pass: failures.length === 0, failed: failures, total: checks.length }))
  process.exit(failures.length === 0 ? 0 : 2)
}
main().catch(e => { console.error('FATAL:', String(e).slice(0, 400)); process.exit(1) })
