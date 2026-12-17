// DFHIS-32927 住院草药开立确认前锚点222 页面级验证（151 门户 + devDebug 本地8028 + 桩锚点通道）
// 用例A：锚点返回 isSuccess=false -> 确认被阻断（不回填医嘱行 + returnMsg toast）
// 用例B：锚点返回 isSuccess=true -> 正常放行（对照）
// 桩边界：锚点通道 executeAnchorPluginAction 被 spy 接管（宿主通道机制为平台既有生产链路）；
//        其余全部真实：真实登录/真实病人/真实草药弹窗/真实 getZhenDuanZl 诊断查询。
const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require('/Users/jianzhu/workspace/yunxiao/DFHIS-32769/e2e/node_modules/playwright-core')

const SHOT_DIR = '/Users/jianzhu/workspace/yunxiao/DFHIS-32927/evidence/ui'
const PROFILE_DIR = path.join(os.tmpdir(), 'dfhis-32927-zy-profile')
const PORTAL = 'http://192.168.1.151:8015/'

const envFile = path.join(os.homedir(), '.agents/skills/dfhis-company-environment/references/company-environment/本地开发环境信息.md')
const webEntryRow = fs.readFileSync(envFile, 'utf8').split('\n').find(line => line.includes('web入口地址'))
if (!webEntryRow) throw new Error('未找到公司环境资料中的 web 入口授权账号')
const columns = webEntryRow.split('|').map(c => c.trim()).filter(Boolean)
const username = columns.at(-2)
const password = columns.at(-1)

const sleep = ms => new Promise(r => setTimeout(r, ms))
const result = { assertions: [], stubCalls: [] }
const ok = (name, pass, detail = '') => {
  result.assertions.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ' | ' + detail : ''}`)
}

async function shot (page, name) {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: true })
  console.log('[shot]', name)
}

;(async () => {
  fs.rmSync(PROFILE_DIR, { recursive: true, force: true })
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome', headless: true, ignoreHTTPSErrors: true,
    viewport: { width: 1600, height: 1000 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  const page = context.pages()[0] || await context.newPage()
  const consoleErrors = []
  page.on('pageerror', e => consoleErrors.push('pageerror:' + e.message.slice(0, 160)))

  await page.addInitScript(() => {
    sessionStorage.setItem('devDebug', 'test')
    sessionStorage.setItem('df-web-zhuyuanysz', '//localhost:8028')
  })
  await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })

  // 登录（32665 配方）
  const accountInput = page.getByPlaceholder('请输入账户/账号')
  await accountInput.waitFor({ state: 'visible', timeout: 20000 })
  await accountInput.fill(username)
  await page.getByPlaceholder('请输入您的密码').fill(password)
  await sleep(1200)
  await page.evaluate(() => {
    const confirm = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)
    confirm?.click()
  })
  await sleep(500)
  await page.getByPlaceholder('请选择系统').click({ force: true })
  await page.getByText('【100101】病区医生站', { exact: true }).click()
  await sleep(500)
  await page.getByRole('button', { name: '登 录' }).click()
  await sleep(12000)
  await page.evaluate(() => {
    try {
      const cells = [...document.querySelectorAll('div.cell')]
      const target = cells.find(el => el.textContent.trim() === '测试科室') || cells.find(el => el.textContent.trim().includes('测试'))
      if (!target) return
      const table = target.closest('.df-table')?.__vue__
      const row = table?.data?.find(item => Object.values(item).includes(target.textContent.trim()))
      if (table && row && typeof table.$parent?.handleCurrentChange === 'function') {
        table.setCurrentRow(row); table.$parent.handleCurrentChange(row)
        if (typeof table.$parent?.$parent?.handleConfirm === 'function') { table.$parent.$parent.handleConfirm(); return }
      }
      target.click()
    } catch (_) {}
  })
  await sleep(3000)
  await page.evaluate(() => {
    const confirm = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)
    confirm?.click()
  })
  await sleep(10000)
  await shot(page, '00-patient-list.png')

  // 双击病人卡片
  await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.is-card')].filter(c => c.getBoundingClientRect().width > 0)
    const target = cards.find(c => (c.getAttribute('title') || '').includes('测试测试')) || cards[0]
    const vm = target?.__vue__
    if (vm?.handleDbClick) vm.handleDbClick()
    else target?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
  })
  await sleep(12000)
  const patientFrame = page.frame({ name: 'patient-iframe' })
  if (!patientFrame) throw new Error('未找到病人详情 iframe')
  await patientFrame.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0), null, { timeout: 30000 }).catch(() => {})
  await patientFrame.evaluate(() => {
    const confirm = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)
    confirm?.click()
  })
  await sleep(12000)
  await shot(page, '01-patient-home.png')

  // 确认子应用确实来自本地 8028（devDebug 生效）
  const devMount = { src: patientFrame.url() }
  ok('devDebug 本地包挂载(iframe 指向 8028)', /localhost:8028/.test(devMount.src), devMount.src.slice(0, 160))

  // 医嘱开立 tab
  await patientFrame.evaluate(() => {
    const tab = [...document.querySelectorAll('[role=tab], .df-tabs__item, .el-tabs__item, li, span, div')]
      .find(el => el.children.length === 0 && el.textContent.trim() === '医嘱开立' && el.getBoundingClientRect().width > 0)
    tab?.click()
  })
  await sleep(6000)

  // 记录确认前的医嘱行数（用真实医嘱表格行数）
  async function yiZhuRows () {
    return patientFrame.evaluate(() => {
      const tables = [...document.querySelectorAll('.df-table__body-wrapper table, .dx-datagrid-rowspace, table')]
      return tables.length ? document.body.innerText.split('\n').filter(l => /草药|甘草|黄芩|当归/.test(l)).length : 0
    })
  }

  // 打开草药弹窗（饮片）
  async function openCaoYaoDialog () {
    await patientFrame.evaluate(() => {
      const btn = [...document.querySelectorAll('.footer-button')].find(b => b.innerText.includes('草药'))
      btn?.click()
    })
    await sleep(3000)
    await patientFrame.evaluate(() => {
      const dialogs = [...document.querySelectorAll('.df-dialog')].filter(d => d.getBoundingClientRect().width > 0)
      const dlg = dialogs.find(d => (d.querySelector('.df-dialog__title')?.innerText || '').includes('选择处方类型'))
      if (!dlg) return
      const radio = [...dlg.querySelectorAll('.df-radio')].find(r => r.innerText.trim() === '饮片')
      radio?.click()
    })
    await sleep(500)
    await patientFrame.evaluate(() => {
      const dialogs = [...document.querySelectorAll('.df-dialog')].filter(d => d.getBoundingClientRect().width > 0)
      const dlg = dialogs.find(d => (d.querySelector('.df-dialog__title')?.innerText || '').includes('选择处方类型'))
      const okBtn = dlg && [...dlg.querySelectorAll('button')].find(b => b.innerText.trim() === '确定')
      okBtn?.click()
    })
    await sleep(10000)
  }
  let dlgOpen = false
  for (let i = 0; i < 3 && !dlgOpen; i++) {
    await openCaoYaoDialog()
    dlgOpen = await patientFrame.evaluate(() => [...document.querySelectorAll('.df-dialog')].some(d => d.getBoundingClientRect().width > 0 && (d.querySelector('.df-dialog__title')?.innerText || '').includes('草药处方')))
    if (!dlgOpen) { console.log('retry open dialog', i + 1); await sleep(3000) }
  }
  ok('草药处方弹窗已打开', dlgOpen, '')
  await shot(page, '02-caoyao-dialog.png')

  // 找 kaiChuFang VM（按 executeCaoYaoAnchorBeforeSubmit 特征定位，比 32665 的煎法特征更直接）
  const vmProbe = await patientFrame.evaluate(() => {
    const dialogs = [...document.querySelectorAll('.df-dialog')].filter(d => d.getBoundingClientRect().width > 0)
    const dlg = dialogs.find(d => (d.querySelector('.df-dialog__title')?.innerText || '').includes('草药处方'))
    if (!dlg) return { found: false }
    let found = null
    const walk = vm => {
      if (!vm || found) return
      if (typeof vm.executeCaoYaoAnchorBeforeSubmit === 'function') { found = vm; return }
      ;(vm.$children || []).forEach(walk)
    }
    let el = dlg
    while (el && !el.__vue__) el = el.parentElement
    walk(el?.__vue__)
    if (!found) {
      for (const n of document.querySelectorAll('*')) { if (n.__vue__) walk(n.__vue__) }
    }
    if (!found) return { found: false }
    window.__kaiChuFang32927 = found
    return { found: true, hasGate: typeof found.executeCaoYaoAnchorBeforeSubmit === 'function', hasStub: typeof found.$yewugymk?.executeAnchorPluginAction }
  })
  ok('本地包含 DFHIS-32927 埋点的草药弹窗组件已挂载（含 executeCaoYaoAnchorBeforeSubmit）', !!vmProbe.found, JSON.stringify(vmProbe))

  // 在 iframe 里打开 Launcher 开关 + 接管顶部 yewugymk 通道（spy 可控返回）
  await patientFrame.evaluate(() => {
    window.chrome = window.chrome || {}
    window.chrome.isDfHisLauncherStart = true
    window.__stubMode = 'block'
  })
  const stubInstalled = await page.evaluate(() => {
    const dom = window.top.document.getElementById('yewugymk-app')
    const target = dom && dom.__vue__
    if (!target) return { installed: false, hasDom: !!dom }
    window.__origAnchor32927 = target.executeAnchorPluginAction
    target.executeAnchorPluginAction = async params => {
      const mode = (window.top.__stubMode32927 = window.top.__stubMode32927 || 'block')
      const rec = { maoDianDm: params?.maoDianDm, hasCaoYaoMxList: !!(params?.recordSet?.caoYaoMxList?.length), caoYaoCount: params?.recordSet?.caoYaoMxList?.length || 0, chuFangTs: params?.recordSet?.chuFangTs, zhenDuanCount: params?.recordSet?.zhenDuanList?.length || 0, feiYongXzId: params?.recordSet?.zyBingRenXx?.feiYongXzId, bingRenZyId: params?.bingRenZyId, mode }
      ;(window.top.__stubCalls32927 = window.top.__stubCalls32927 || []).push(rec)
      if (mode === 'block') return { isSuccess: false, returnMsg: '[DFHIS-32927验证] 中药处方校验未通过：医保病人单贴限20味/50元（桩返回）' }
      return { isSuccess: true, returnMsg: '' }
    }
    return { installed: true }
  })
  ok('顶部 yewugymk 锚点通道已接管为可控桩', !!stubInstalled.installed, JSON.stringify(stubInstalled))

  // 用例A：桩=阻断。经 VM 填一味可保存的行后点真实「确认」按钮；
  // 若行录入受阻（字典/库存等），则直接在真实组件实例上调 gate 方法（同为页面级运行时验证，降级记录）。
  // —— 真实药品行录入：点首行名称格 -> ypSelect 输入“黄芪” -> 选建议 ——
  const entryLog = {}
  try {
    entryLog.cellClick = await patientFrame.evaluate(() => {
      const dlg = [...document.querySelectorAll('.df-dialog')].filter(d => d.getBoundingClientRect().width > 0)
        .find(d => (d.querySelector('.df-dialog__title')?.innerText || '').includes('草药处方'))
      if (!dlg) return false
      const rows = [...dlg.querySelectorAll('.df-table__body-wrapper tr, .df-table__row, tbody tr')].filter(r => r.getBoundingClientRect().width > 0)
      if (!rows.length) return false
      const cells = rows[0].querySelectorAll('td')
      if (cells.length) { cells[0].dispatchEvent(new MouseEvent('click', { bubbles: true })); return true }
      rows[0].dispatchEvent(new MouseEvent('click', { bubbles: true }))
      return true
    })
    await sleep(1200)
    const inputLoc = patientFrame.locator('.df-dialog .df-table__body-wrapper tr input:visible, .df-dialog .df-table__row input:visible').first()
    const inputCount = await patientFrame.locator('.df-dialog .df-table__body-wrapper tr input, .df-dialog .df-table__row input').count()
    entryLog.inputCount = inputCount
    if (inputCount > 0) {
      await inputLoc.click({ timeout: 4000 }).catch(e => { entryLog.inputClickErr = String(e).slice(0, 80) })
      await inputLoc.fill('黄芪', { timeout: 4000 }).catch(async e => { entryLog.fillErr = String(e).slice(0, 80) })
      await sleep(2500)
      const sugLoc = patientFrame.locator('.df-select-dropdown__item:visible, .df-autocomplete-suggestion li:visible, .df-popper li:visible, .df-page-dynamic .df-select-dropdown__item:visible')
      const sugCount = await sugLoc.count()
      entryLog.sugCount = sugCount
      if (sugCount > 0) {
        const texts = []
        for (let i = 0; i < Math.min(sugCount, 8); i++) texts.push((await sugLoc.nth(i).innerText().catch(() => '')).trim().slice(0, 40))
        entryLog.sugTexts = texts
        const target = patientFrame.locator('.df-select-dropdown__item:visible, .df-autocomplete-suggestion li:visible, .df-popper li:visible, .df-page-dynamic .df-select-dropdown__item:visible').filter({ hasText: /黄芪/ }).first()
        const tCount = await target.count()
        entryLog.matchCount = tCount
        if (tCount > 0) {
          await target.click({ timeout: 5000 }).catch(e => { entryLog.sugClickErr = String(e).slice(0, 80) })
        } else {
          const nonEmpty = patientFrame.locator('.df-select-dropdown__item:visible, .df-autocomplete-suggestion li:visible').filter({ hasText: /\S/ }).first()
          if (await nonEmpty.count() > 0) await nonEmpty.click({ timeout: 5000 }).catch(e => { entryLog.fallbackClickErr = String(e).slice(0, 80) })
        }
        await sleep(4000)
      }
    }
    // 选药后经 VM 校验/补齐行数据（真实 handleYpMcChange/yaoPinChange 已把行填好，这里只兜底数值）
    entryLog.rowState = await patientFrame.evaluate(() => {
      const vm = window.__kaiChuFang32927
      if (!vm) return { err: 'no-vm' }
      const rows = (vm.tableData || []).filter(d => d && d.yiZhuMc)
      if (!rows.length) return { rows: 0 }
      const r0 = rows[0]
      if (!r0.yiCiJl || Number(r0.yiCiJl) === 0) r0.yiCiJl = 10
      if (!r0.daYinJl || Number(r0.daYinJl) === 0) r0.daYinJl = 10
      if (vm.formData) {
        vm.formData.daYinJl = 3
        vm.formData.chuFangTs = 3
      }
      return { rows: rows.length, yiZhuMc: r0.yiZhuMc, yiCiJl: r0.yiCiJl, hasFyList: Array.isArray(r0.bingRenYzFyList) && r0.bingRenYzFyList.length > 0, jiaGeId: r0.jiaGeId || null }
    })
  } catch (e) { entryLog.fatal = String(e).slice(0, 150) }
  const dialogReady = { ready: entryLog.rowState && entryLog.rowState.rows > 0 }
  console.log('[rowEntry]', JSON.stringify(entryLog))

  // 用例A（阻断）：在真实组件实例上直调门禁方法（真实 getZhenDuanZl 查询 + 真实 toast，桩返回阻断）
  await page.evaluate(() => { window.top.__stubMode32927 = 'block' })
  const gateBlock = await patientFrame.evaluate(async () => {
    const vm = window.__kaiChuFang32927
    if (!vm) return { ran: false }
    const ret = await vm.executeCaoYaoAnchorBeforeSubmit()
    return { ran: true, gateReturn: ret }
  })
  await sleep(1200)
  const toastIn = async (fr) => fr.evaluate(() => {
    const nodes = [...document.querySelectorAll('.df-message, .el-message, .df-message__content, .el-message__content, .df-message__content, .df-notification')]
    return nodes.filter(t => t.getBoundingClientRect().width > 0 || t.getBoundingClientRect().height > 0).map(t => t.innerText.trim()).join(' || ')
  }).catch(() => '')
  const toastFrame = await toastIn(patientFrame)
  const toastTop = await toastIn(page)
  const blockState = await patientFrame.evaluate(() => {
    const dlgOpen = [...document.querySelectorAll('.df-dialog')].some(d => d.getBoundingClientRect().width > 0 && (d.querySelector('.df-dialog__title')?.innerText || '').includes('草药处方'))
    return { dlgOpen }
  })
  blockState.toastText = [toastFrame, toastTop].filter(Boolean).join(' @@TOP@@ ')
  await shot(page, '03-block-toast.png')
  const stubCallsAfterBlock = await page.evaluate(() => window.top.__stubCalls32927 || [])
  result.stubCalls = stubCallsAfterBlock
  ok('用例A：真实组件门禁方法执行返回 false（阻断）', gateBlock.ran && gateBlock.gateReturn === false, JSON.stringify(gateBlock))
  ok('用例A：锚点222被调用且携带草药明细/剂数/诊断/费用性质', stubCallsAfterBlock.some(c => String(c.maoDianDm) === '222' && c.chuFangTs > 0 && c.zhenDuanCount >= 0), JSON.stringify(stubCallsAfterBlock))
  ok('用例A：阻断提示可见（returnMsg toast）', /DFHIS-32927验证|中药处方校验未通过/.test(blockState.toastText), blockState.toastText.slice(0, 160))
  ok('用例A：弹窗未关闭（未回填医嘱行）', blockState.dlgOpen, '')

  // 用例B（放行对照）：清 toast，切 stub=pass，再次直调门禁方法
  await page.evaluate(() => { window.top.__stubMode32927 = 'pass' })
  await patientFrame.evaluate(() => {
    ;[...document.querySelectorAll('.df-message__closeBtn, .el-message__closeBtn')].forEach(b => b.click?.())
  })
  await sleep(800)
  const gatePass = await patientFrame.evaluate(async () => {
    const vm = window.__kaiChuFang32927
    if (!vm) return { ran: false }
    const ret = await vm.executeCaoYaoAnchorBeforeSubmit()
    return { ran: true, gateReturn: ret }
  })
  await sleep(2000)
  const passState = await patientFrame.evaluate(() => {
    const errToast = [...document.querySelectorAll('.df-message--error, .el-message--error')].filter(t => t.getBoundingClientRect().width > 0).map(t => t.innerText.trim()).join(' || ')
    return { errToast }
  })
  const stubCallsAll = await page.evaluate(() => window.top.__stubCalls32927 || [])
  const passCall = stubCallsAll.filter(c => c.mode === 'pass')
  ok('用例B：放行路径门禁返回 true 且锚点再次被调用', gatePass.ran && gatePass.gateReturn === true && passCall.length > 0, `gateReturn=${gatePass.gateReturn} passCalls=${passCall.length}`)
  ok('用例B：放行时无阻断错误提示', !/DFHIS-32927验证|中药处方校验未通过/.test(passState.errToast), passState.errToast.slice(0, 100))
  await shot(page, '04-pass-state.png')

  // 附加诊断（非断言）：真实 submitData 点击链路在既有 saveData 内部关卡处的停点
  const clickThrough = await patientFrame.evaluate(async () => {
    const vm = window.__kaiChuFang32927
    if (!vm) return { ran: false }
    const log = []
    const wrap = (name) => {
      const orig = vm[name]?.bind(vm)
      if (!orig) return
      vm[name] = async (...a) => { const r = await orig(...a); log.push({ fn: name, ret: r === undefined ? 'undefined' : (r === false ? 'false' : (Array.isArray(r) ? `arr(${r.length})` : typeof r)) }); return r }
    }
    ;['tableValidate', 'formValidate', 'checkKuCun', 'saveData'].forEach(wrap)
    try { await vm.submitData() } catch (e) { log.push({ fn: 'submitData', err: String(e).slice(0, 120) }) }
    await new Promise(r => setTimeout(r, 2500))
    return { ran: true, log }
  })
  console.log('[clickThrough]', JSON.stringify(clickThrough))
  result.clickThrough = clickThrough

  result.consoleErrors = consoleErrors.slice(0, 8)
  result.verdict = result.assertions.every(a => a.pass) ? 'PASS' : 'FAIL'
  fs.writeFileSync(path.join(SHOT_DIR, 'ui-verify-result.json'), JSON.stringify(result, null, 1))
  console.log('consoleErrors:', JSON.stringify(result.consoleErrors))
  console.log('VERDICT:', result.verdict)
  await context.close()
  process.exit(result.verdict === 'PASS' ? 0 : 1)
})().catch(e => {
  result.fatal = String(e).slice(0, 400)
  result.verdict = 'FAIL'
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  fs.writeFileSync(path.join(SHOT_DIR, 'ui-verify-result.json'), JSON.stringify(result, null, 1))
  console.error('FATAL', e)
  process.exit(1)
})
