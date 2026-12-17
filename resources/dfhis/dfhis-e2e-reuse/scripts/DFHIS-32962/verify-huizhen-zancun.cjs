// DFHIS-32962 会诊暂存按钮 E2E：151:8015 壳登录病区医生站，buiDebuggerUrl 挂本地生产构建 BUI，
// 会诊查询-接收-申请中 行 -> 接受 -> 断言完成旁出现暂存 -> 暂存(校验请求 dtoState=1/状态不变) -> 取消接受还原。
const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const buiEntry = process.env.DFHIS_BUI_ENTRY || 'http://localhost:8036/apps/00/'
const outDir = process.env.DFHIS_OUT_DIR || path.join(__dirname, 'out')
const deptPref = process.env.DFHIS_DEPT || '综合外科'
fs.mkdirSync(outDir, { recursive: true })

const requests = []
const responses = []
const consoleErrors = []
const saveHuiZhenDanPayloads = []
const outcomes = []
let failure = null

function addOutcome (id, status, reason) { outcomes.push({ id, status, reason }) }

async function firstVisible (locators) {
  for (const locator of locators) {
    const count = Math.min(await locator.count().catch(() => 0), 40)
    for (let i = 0; i < count; i++) {
      const c = locator.nth(i)
      if (await c.isVisible().catch(() => false)) return c
    }
  }
  return null
}

async function acrossFrames (page, factories) {
  for (const frame of page.frames()) {
    const hit = await firstVisible(factories.map(f => f(frame)))
    if (hit) return hit
  }
  return null
}

async function shot (page, name) {
  await page.screenshot({ path: path.join(outDir, name), fullPage: true }).catch(() => {})
}

;(async () => {
  let browser
  let context
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
    })
    context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
    await context.addInitScript(entry => {
      window.chrome = { ...window.chrome, isDfHisLauncherStart: false }
      sessionStorage.setItem('buiDebuggerUrl', entry)
    }, buiEntry)
    const page = await context.pages()[0] || await context.newPage()
    // 关键：壳与子应用会各自加载同名微应用 web-gymk-bui，部署版先占位会覆盖 buiDebuggerUrl 实例。
    // 按网络层路由拦截（DFHIS-32134 先例）：把 151 的 /apps/00/** 全部回源本地 dist，保证任何加载方都拿到本需求构建。
    await page.route(/https?:\/\/192\.168\.1\.151:8015\/apps\/00\/.*/, async route => {
      const localUrl = route.request().url().replace(/^https?:\/\/[^/]+\/apps\/00\//, 'http://localhost:8036/apps/00/')
      try {
        const response = await route.fetch({ url: localUrl })
        await route.fulfill({ response })
      } catch (e) {
        await route.continue()
      }
    })
    page.on('request', req => {
      if (req.url().includes('saveHuiZhenDan')) {
        try { saveHuiZhenDanPayloads.push({ url: req.url(), body: JSON.parse(req.postData()) }) } catch (e) { saveHuiZhenDanPayloads.push({ url: req.url(), body: String(req.postData()).slice(0, 2000) }) }
      }
      requests.push(req.url())
    })
    page.on('response', async res => {
      const u = res.url()
      if (/getBasicsBingRenXx|getHuiZhenDanById|getListHuiZhenLieBiao/.test(u)) {
        responses.push({ url: u.split('?')[0].slice(0, 120), status: res.status(), body: (await res.text().catch(() => '')).slice(0, 400) })
      }
    })
    page.on('console', m => { if (['error', 'warning'].includes(m.type())) consoleErrors.push(m.type() + ': ' + m.text().slice(0, 300)) })
    page.on('pageerror', e => consoleErrors.push('pageerror: ' + String(e.message).slice(0, 300)))

    // 登录
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForTimeout(15000)
    const user = await acrossFrames(page, [f => f.getByPlaceholder('请输入账户/账号'), f => f.getByPlaceholder('请输入账号'), f => f.locator('input[placeholder*="账户"]')])
    const pass = await acrossFrames(page, [f => f.getByPlaceholder('请输入您的密码'), f => f.getByPlaceholder('请输入密码'), f => f.locator('input[type="password"]')])
    if (!user || !pass) throw new Error('登录输入框不可见')
    await user.fill(process.env.DFHIS_USERNAME || '')
    await user.press('Tab')
    await page.waitForTimeout(2500)
    await pass.fill(process.env.DFHIS_PASSWORD || '')
    const sysInput = await acrossFrames(page, [f => f.getByPlaceholder('请选择系统'), f => f.locator('input[placeholder*="系统"]')])
    if (sysInput) {
      await sysInput.click()
      await page.waitForTimeout(2500)
      const st = await acrossFrames(page, [
        f => f.locator('li.app-item', { hasText: '病区医生站' }).first(),
        f => f.getByText('病区医生站', { exact: true }),
        f => f.locator('li.app-item', { hasText: '病区医生' }).first()
      ])
      if (!st) throw new Error('系统抽屉无病区医生站')
      await st.click()
      await page.waitForTimeout(800)
    }
    const loginBtn = await acrossFrames(page, [f => f.getByRole('button', { name: /登\s*录/ }), f => f.getByText(/登\s*录/, { exact: true })])
    if (!loginBtn) throw new Error('登录按钮不可见')
    await loginBtn.click()
    await page.waitForTimeout(3000)
    // 选科室
    const deptDialog = await acrossFrames(page, [f => f.getByText('选择科室', { exact: true }), f => f.getByText('选择病区', { exact: true })])
    if (deptDialog) {
      const cand = await acrossFrames(page, [f => f.getByText(deptPref, { exact: false }), f => f.getByText('综合外科'), f => f.getByText('综合内一病区'), f => f.getByText('测试住院科室'), f => f.getByText('测试病区')])
      if (!cand) throw new Error('科室弹窗无候选科室（' + deptPref + ' 等）')
      await cand.click()
      const confirm = await acrossFrames(page, [f => f.getByRole('button', { name: /确\s*定/ }), f => f.getByRole('button', { name: /进\s*入/ })])
      if (confirm) await confirm.click()
    }
    await page.waitForTimeout(6000)
    await shot(page, '01-logged-in.png')
    addOutcome('UI-001', 'passed', '151 壳真实登录病区医生站并选择科室')

    // 菜单 -> 会诊查询
    const menu = await acrossFrames(page, [f => f.getByText('菜单', { exact: true }), f => f.getByRole('button', { name: '菜单' })])
    if (!menu) throw new Error('未找到菜单入口')
    await menu.click()
    await page.waitForTimeout(1200)
    const item = await acrossFrames(page, [f => f.getByText('会诊查询', { exact: true })])
    if (!item) throw new Error('菜单无会诊查询')
    await item.click()
    await page.waitForTimeout(6000)
    await shot(page, '02-huizhenchaxun.png')

    // 本地 BUI 灰度加载校验
    const localHits = requests.filter(u => u.includes('localhost:8036'))
    if (!localHits.some(u => /\.js|\.css/.test(u))) throw new Error('本地 BUI 资源未被加载: ' + localHits.slice(0, 5).join(','))
    const fatal = consoleErrors.filter(t => /bootstrap|mount|webpack.*error/i.test(t))
    if (fatal.length) throw new Error('本地 BUI 挂载错误: ' + fatal[0])
    addOutcome('UI-002', 'passed', '本地生产构建 BUI 经 buiDebuggerUrl 加载(' + localHits.length + ' 请求)')

    // 接收 radio
    const radioJs = await acrossFrames(page, [f => f.getByText('接收', { exact: true })])
    if (!radioJs) throw new Error('未找到接收单选')
    await radioJs.click()
    await page.waitForTimeout(2500)

    // 扩大申请时间范围（默认近几日查不到 8 月的历史会诊单；带回读校验重试）
    async function widenDates () {
      for (const frame of page.frames()) {
        const inputs = frame.locator('.df-search-bar input, form input, .df-search-bar-item input')
        const count = await inputs.count().catch(() => 0)
        if (!count) continue
        const dateInputs = []
        for (let i = 0; i < count && dateInputs.length < 2; i++) {
          const inp = inputs.nth(i)
          const val = await inp.inputValue().catch(() => '')
          if (/^\d{4}-\d{2}-\d{2}/.test(val)) dateInputs.push(inp)
        }
        if (!dateInputs.length) continue
        try {
          await dateInputs[0].click()
          await dateInputs[0].fill('2026-07-01 00:00:00')
          await page.keyboard.press('Enter')
          await page.waitForTimeout(600)
          await dateInputs[0].press('Tab')
          if (dateInputs[1]) {
            await dateInputs[1].click()
            await dateInputs[1].fill('2026-11-02 23:59:59')
            await page.keyboard.press('Enter')
            await page.waitForTimeout(600)
            await dateInputs[1].press('Tab')
          }
          const v0 = await dateInputs[0].inputValue().catch(() => '')
          if (v0.startsWith('2026-07-01')) return true
        } catch (e) { /* try next frame */ }
      }
      return false
    }
    let datesOk = false
    for (let attempt = 0; attempt < 3 && !datesOk; attempt++) {
      datesOk = await widenDates()
      if (!datesOk) await page.waitForTimeout(1000)
    }
    if (!datesOk) throw new Error('申请时间范围改写失败')
    const queryBtn = await acrossFrames(page, [f => f.getByRole('button', { name: '查\s*询' }), f => f.locator('button', { hasText: '查询' })])
    if (queryBtn) await queryBtn.click()
    await page.waitForTimeout(4000)
    await shot(page, '03-jieshou-list.png')

    // 找申请中行 -> 详情（操作列可能在横向滚动区外，用存在性+自动滚动点击）
    async function acrossFramesPresent (page, factories) {
      for (const frame of page.frames()) {
        for (const factory of factories) {
          const loc = factory(frame)
          if (await loc.count().catch(() => 0)) return loc.first()
        }
      }
      return null
    }
    // DevExtreme 虚拟列：先横向滚到最右让操作列(详情)渲染
    for (let k = 0; k < 8; k++) {
      for (const frame of page.frames()) {
        await frame.evaluate(() => {
          document.querySelectorAll('.dx-scrollable-container').forEach(el => {
            if (el.scrollWidth > el.clientWidth) el.scrollLeft = el.scrollWidth
          })
        }).catch(() => {})
      }
      await page.waitForTimeout(400)
    }
    await shot(page, '03b-scrolled-right.png')
    const rowSel = process.env.DFHIS_ROW_TEXT || '测暂停'
    // 详情按钮（dx 虚拟列可能不渲染）失败时回退：直接调页面 vm 的 openHuiZhenSq（与详情按钮同一代码路径）
    const detailBtn = await acrossFramesPresent(page, [
      f => f.locator('tr', { hasText: rowSel }).locator('button', { hasText: '详情' }),
      f => f.locator('tr', { hasText: '申请中' }).locator('button', { hasText: '详情' }),
      f => f.locator('button', { hasText: '详情' })
    ])
    if (detailBtn) {
      await detailBtn.click({ timeout: 10000 })
    } else {
      addOutcome('UI-003-note', 'warning', 'dx 虚拟列未渲染详情按钮，改用 vm.openHuiZhenSq 同路径打开')
      const opened = await page.evaluate(async (rowText) => {
        const vms = []
        for (const el of document.querySelectorAll('*')) {
          const vm = el.__vue__
          if (vm && vm.$options && vm.$options.name === 'HuiZhenChaXun') vms.push(vm)
        }
        const vm = vms.find(v => (typeof v.handleDeltailClick === 'function' || typeof v.openHuiZhenSq === 'function') && v.$el && v.$el.isConnected)
        if (!vm) return 'page-vm-not-found:' + vms.length
        const pt = (vm.$children || []).find(c => c.$options.name === 'PutongHuiZhen' || (c.$refs && c.$refs.puTongHuiZhenTable))
        if (!pt) return 'list-vm-not-found'
        const rows = pt.puTongHuiZhenData || []
        const row = rows.find(r => r.xingMing === rowText && String(r.shenQingDanZt) === '1') || rows.find(r => String(r.shenQingDanZt) === '1') || rows.find(r => r.xingMing === rowText && String(r.shenQingDanZt) === '2')
        if (!row) return 'row-not-found:' + rows.length
        if (typeof vm.handleDeltailClick === 'function') { vm.handleDeltailClick(row) } else { await vm.openHuiZhenSq(row) }
        return 'opened:' + row.huiZhenDanId + '/' + row.menZhenZyBz
      }, rowSel).catch(e => 'evaluate-error:' + e.message)
      if (!String(opened).startsWith('opened:')) throw new Error('vm 打开会诊弹窗失败: ' + opened)
    }
    let dlg = null
    for (let w = 0; w < 15 && !dlg; w++) {
      await page.waitForTimeout(1000)
      dlg = await acrossFrames(page, [f => f.getByText('会诊申请', { exact: true }), f => f.locator('.df-dialog:visible, .df-dialog__wrapper:visible').first()])
    }
    if (!dlg) {
      fs.writeFileSync(path.join(outDir, 'api-responses.json'), JSON.stringify(responses.slice(-12), null, 2))
      throw new Error('会诊申请弹窗未打开')
    }
    await shot(page, '04-dialog-status1.png')

    // 接受（精确匹配，避免命中 取消接受/接受并完成）；若已处于已接受状态(完成可见)则跳过接受直接验证
    const acceptBtn = await acrossFrames(page, [
      f => f.locator('.dialog-footer').getByText('接受', { exact: true })
    ])
    const completeEarly = await acrossFrames(page, [f => f.locator('.dialog-footer').getByText('完成', { exact: true })])
    if (!acceptBtn && !completeEarly) { addOutcome('UI-003', 'blocked', '当前账号非被邀方且无完成按钮'); throw new Error('无接受/完成按钮') }
    if (acceptBtn) {
    // 该环境普通会诊启用到达时间必填，先填写到达时间（当前时间）
    const ddSjInput = await acrossFrames(page, [
      f => f.locator('.df-form-item', { hasText: '到达时间' }).locator('input').first()
    ])
    if (ddSjInput) {
      // 到达时间必须不大于会诊时间(huiZhenJsSj)：读会诊时间后填其前一分钟
      let nowStr = ''
      const hzSjInput = await acrossFrames(page, [f => f.locator('.df-form-item', { hasText: '会诊时间' }).locator('input').first()])
      const hzSjVal = hzSjInput ? await hzSjInput.inputValue().catch(() => '') : ''
      const base = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(hzSjVal || '') ? new Date(hzSjVal.replace(/-/g, '/')) : new Date()
      const dd = new Date(base.getTime() - 60 * 1000)
      const pad = n => String(n).padStart(2, '0')
      nowStr = `${dd.getFullYear()}-${pad(dd.getMonth() + 1)}-${pad(dd.getDate())} ${pad(dd.getHours())}:${pad(dd.getMinutes())}:${pad(dd.getSeconds())}`
      try {
        await ddSjInput.click()
        await ddSjInput.fill(nowStr)
        await page.keyboard.press('Enter')
        await page.waitForTimeout(600)
      } catch (e) { /* 到达时间可能未启用 */ }
    }
    await acceptBtn.click()
    await page.waitForTimeout(1200)
    // 捕获确认框与 toast
    const mbSeen = await acrossFrames(page, [f => f.locator('.df-message-box, .el-message-box, .df-modal-wrapper')])
    const okBtn = mbSeen ? await acrossFrames(page, [f => f.getByRole('button', { name: /确\s*定/ })]) : null
    if (okBtn) { await okBtn.click() } else { fs.writeFileSync(path.join(outDir, 'accept-diag.json'), JSON.stringify({ mbSeen: !!mbSeen })) }
    const toastTexts = []
    for (let t = 0; t < 5; t++) {
      await page.waitForTimeout(700)
      for (const frame of page.frames()) {
        const msgs = frame.locator('.df-message, .el-message, .df-message--warning, .df-message--error')
        const c = await msgs.count().catch(() => 0)
        for (let i = 0; i < c; i++) toastTexts.push(await msgs.nth(i).innerText().catch(() => ''))
      }
    }
    fs.writeFileSync(path.join(outDir, 'toasts.json'), JSON.stringify([...new Set(toastTexts)]))
    await page.waitForTimeout(1500)
    }
    await shot(page, '05-accepted.png')

    // 断言完成+暂存（精确匹配：完成 不等于 接受并完成/取消完成）
    const completeBtn = await acrossFrames(page, [
      f => f.locator('.dialog-footer').getByText('完成', { exact: true })
    ])
    const zanCunBtn = await acrossFrames(page, [
      f => f.locator('.dialog-footer').getByText('暂存', { exact: true })
    ])
    if (!completeBtn) throw new Error('接受后完成按钮不可见（数据/权限异常）')
    if (!zanCunBtn) {
      const diag = await page.evaluate(() => {
        const footers = [...document.querySelectorAll('.dialog-footer')]
        const res = performance.getEntriesByType('resource').map(r => r.name).filter(u => u.includes('8036') || u.includes('apps/00'))
        const footerVm = footers.map(f => {
          let vm = f.__vue__
          // footer 的直接 vm 可能是 button 容器，向上找有 buttons data 的组件
          let cur = f
          while (cur && !cur.__vue__) cur = cur.parentElement
          vm = cur ? cur.__vue__ : null
          const owner = vm && vm.$options ? vm.$options.name + '/' + (vm.$options.__file || '') : 'none'
          const btns = vm && Array.isArray(vm.buttons) ? vm.buttons.map(b => b.label + ':' + (b.visible !== false ? 'v' : 'h')).join(',') : (vm ? 'no-buttons-data' : 'no-vm')
          const hasZanCunFn = vm && typeof vm.zanCun === 'function'
          const shuXieMs = vm ? vm.shuXieMs : undefined
          const msWorkflow = vm && typeof vm.shouldUseMenZhenHuiZhenWorkflow === 'function' ? vm.shouldUseMenZhenHuiZhenWorkflow() : 'n/a'
          return { owner, btns, hasZanCunFn, shuXieMs, msWorkflow, lx: vm && vm.huiZhenForm ? vm.huiZhenForm.huiZhenLx : undefined, filterButtons: vm && vm.filterButtons ? vm.filterButtons.map(b => b.label).join(',') : 'n/a' }
        })
        return { footerTexts: footers.map(f => f.innerText.replace(/\s+/g, ' ')), footerVm, localRes: res.slice(0, 8), buiUtils: typeof window.DFBuiUtils !== 'undefined' ? Object.keys(window.DFBuiUtils).slice(0, 10) : 'none' }
      }).catch(e => ({ error: e.message }))
      fs.writeFileSync(path.join(outDir, 'zancun-missing-diag.json'), JSON.stringify(diag, null, 2))
      throw new Error('完成旁未出现暂存按钮: ' + JSON.stringify(diag).slice(0, 300))
    }
    const footerLoc = await acrossFrames(page, [f => f.locator('.dialog-footer')])
    const footerText = footerLoc ? await footerLoc.innerText().catch(() => '') : '(footer未定位)'
    addOutcome('UI-003', 'passed', '接受后完成旁出现暂存按钮；footer=' + String(footerText).replace(/\s+/g, ' ').slice(0, 120))

    // 填会诊意见 -> 暂存
    const opinion = await acrossFrames(page, [f => f.locator('.df-form-item', { hasText: '会诊意见' }).locator('textarea')])
    if (opinion) {
      await opinion.fill('')
      await opinion.fill('DFHIS-32962 E2E 暂存验证 ' + new Date().toISOString().slice(0, 19))
    }
    const mark = saveHuiZhenDanPayloads.length
    await zanCunBtn.click()
    await page.waitForTimeout(3500)
    const toastOk = await acrossFrames(page, [f => f.getByText('暂存成功')]).catch(() => null)
    await shot(page, '06-zancun-done.png')
    const payload = saveHuiZhenDanPayloads.slice(mark).map(p => Array.isArray(p.body) ? p.body[0] : p.body).find(b => b && String(b.dtoState) === '1')
    if (!payload) throw new Error('暂存未发出 saveHuiZhenDan dtoState=1 请求，收到:' + JSON.stringify(saveHuiZhenDanPayloads.slice(mark)).slice(0, 300))
    if (String(payload.shenQingDanZt) !== '2') throw new Error('暂存改了状态: shenQingDanZt=' + payload.shenQingDanZt)
    if (!(payload.huiZhenYj || '').includes('DFHIS-32962')) throw new Error('暂存未携带会诊意见')
    const dialogStill = await acrossFrames(page, [f => f.getByText('会诊申请', { exact: true })])
    if (!dialogStill) throw new Error('暂存后弹窗被关闭')
    addOutcome('UI-004', 'passed', '暂存请求 dtoState=1/shenQingDanZt=2/含意见；提示=' + (toastOk ? '暂存成功' : '(toast 已过期)') + '；弹窗保持打开')

    // 还原：取消接受（精确匹配）
    const cancelAcc = await acrossFrames(page, [f => f.locator('.dialog-footer').getByText('取消接受', { exact: true })])
    if (cancelAcc) {
      await cancelAcc.click()
      await page.waitForTimeout(1000)
      const ok2 = await acrossFrames(page, [f => f.getByRole('button', { name: /确\s*定/ })])
      if (ok2) await ok2.click()
      await page.waitForTimeout(2500)
      await shot(page, '07-restored.png')
      addOutcome('UI-005', 'passed', '已点取消接受将会诊单还原为申请中')
    } else {
      addOutcome('UI-005', 'warning', '未见取消接受按钮，未还原')
    }
  } catch (e) {
    failure = e
  } finally {
    fs.writeFileSync(path.join(outDir, 'outcomes.json'), JSON.stringify(outcomes, null, 2))
    fs.writeFileSync(path.join(outDir, 'api-responses.json'), JSON.stringify(responses.slice(-30), null, 2))
    fs.writeFileSync(path.join(outDir, 'requests.txt'), requests.filter(u => !u.includes('data:')).join('\n'))
    fs.writeFileSync(path.join(outDir, 'console.txt'), consoleErrors.join('\n'))
    fs.writeFileSync(path.join(outDir, 'saveHuiZhenDan.json'), JSON.stringify(saveHuiZhenDanPayloads, null, 2).slice(0, 20000))
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
  }
  if (failure) {
    console.error('E2E FAILED:', failure.message)
    process.exit(1)
  }
  console.log('E2E PASSED', JSON.stringify(outcomes))
})()
