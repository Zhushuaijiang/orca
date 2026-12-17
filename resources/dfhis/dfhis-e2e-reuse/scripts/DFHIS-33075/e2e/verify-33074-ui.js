/*
 * DFHIS-33074 UI 验收：152 共享门户 + devDebug 灰度接管本地 df-web-bingangl(8005) / df-web-zhuyuanysz(8029)
 * 覆盖：
 *  A. 病案编目列表：待编目表格出现勾选列；审核按钮默认不显示（按钮权限 defaultPermit=false）
 *  B. 运行时注入按钮权限后：审核按钮可见；未勾选点击提示；勾选后点击弹出批量审核确认框；取消不写数据
 *  C. 打开病案首页（zhuyuanysz 本地包）：基本信息含“住院医疗类型”单选（住院/日间手术），位于联系人证件号码之后
 * 只读：不确认审核、不保存病案首页；仅读取真实数据。
 */
const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require('playwright-core')

const BASE = (process.env.DFHIS_BASE_URL || 'http://192.168.1.152:8015').replace(/\/$/, '')
// YSZ_GRAY=0：病案首页不灰度，用 152 已发布包做基线差分
const YSZ_GRAY = process.env.YSZ_GRAY !== '0'
const OUT = path.resolve(__dirname, '../evidence/screenshots')
fs.mkdirSync(OUT, { recursive: true })
const sleep = ms => new Promise(r => setTimeout(r, ms))

function loadPassword () {
  if (process.env.DFHIS_PASSWORD) return process.env.DFHIS_PASSWORD
  const envFile = path.join(os.homedir(), '.dfhis-e2e-env')
  const line = fs.readFileSync(envFile, 'utf8').split(/\r?\n/).find(x => x.startsWith('DFHIS_PASSWORD='))
  if (!line) throw new Error('~/.dfhis-e2e-env 缺少 DFHIS_PASSWORD')
  return line.slice('DFHIS_PASSWORD='.length).trim().replace(/^['"]|['"]$/g, '')
}

const failures = []
const notes = []
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`)
  if (!ok) failures.push(name)
}
const shot = async (page, name) => {
  const file = path.join(OUT, name)
  await page.screenshot({ path: file }).catch(() => {})
  return file
}

async function pickSystem (page, systemName, branchTab) {
  await page.getByPlaceholder(/请选择系统/).first().click().catch(() => {})
  await sleep(1500)
  if (branchTab) {
    await page.evaluate(t => {
      const el = Array.from(document.querySelectorAll('*')).find(e => e.children.length === 0 && e.offsetParent && (e.innerText || '').trim().includes(t))
      if (el) el.click()
    }, branchTab)
    await sleep(1500)
  }
  const search = page.getByPlaceholder(/请输入系统名称/).first()
  if (await search.count().catch(() => 0)) {
    await search.fill(systemName).catch(() => {})
    await sleep(1200)
  }
  for (let i = 0; i < 20; i++) {
    await sleep(600)
    const picked = await page.evaluate(name => {
      const els = Array.from(document.querySelectorAll('*'))
        .filter(e => e.children.length === 0 && e.offsetParent &&
          (e.innerText || '').trim().includes(name) && (e.innerText || '').trim().length < 60)
      if (!els.length) return null
      const el = els[els.length - 1]
      el.scrollIntoView({ block: 'center' })
      el.click()
      return (el.innerText || '').trim()
    }, systemName)
    if (picked) return picked
    if (i % 5 === 4) {
      await page.getByPlaceholder(/请选择系统/).first().click({ force: true }).catch(() => {})
      if (await search.count().catch(() => 0)) await search.fill(systemName).catch(() => {})
    }
  }
  return false
}

async function login (page) {
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  const user = page.getByPlaceholder(/请输入(账户|账号)/).first()
  await user.waitFor({ state: 'visible', timeout: 60000 })
  await user.fill(process.env.E2E_USER || 'DBA')
  await user.press('Tab')
  await sleep(2600)
  await page.getByPlaceholder(/请输入.*密码/).first().fill(loadPassword())
  // 病案编目菜单挂在应用 200101「医院综合查询系统」（总院）下，不是 201101「病案系统」；
  // 选错应用时门户菜单面板为空、activeCaiDan 建不起来（152 gy_caidan 实证）
  const picked = await pickSystem(page, '医院综合查询', '总院')
  notes.push('选择系统（总院-医院综合查询系统 200101）: ' + picked)
  if (!picked) throw new Error('未选择系统 医院综合查询系统')
  await page.getByRole('button', { name: /登\s*录/ }).first().click()
  await sleep(6000)
}

async function handleDeptDialog (page) {
  for (let i = 0; i < 4; i++) {
    const present = await page.evaluate(() => (document.body.innerText || '').includes('选择科室'))
    if (!present) return
    await page.evaluate(() => {
      const card = Array.from(document.querySelectorAll('.df-card')).find(e => e.offsetParent)
      if (card) { card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); card.click() }
    })
    await sleep(1000)
    await page.evaluate(() => {
      const dlg = Array.from(document.querySelectorAll('.df-dialog__wrapper, .df-dialog, [class*="dialog"]'))
        .find(d => (d.innerText || '').includes('选择科室'))
      const scope = dlg || document
      const btn = Array.from(scope.querySelectorAll('button')).find(b => b.offsetParent && (b.innerText || '').trim() === '确定')
      if (btn) btn.click()
    })
    await sleep(5000)
  }
}

async function waitMounted (page, selector, attempts, interval) {
  for (let i = 0; i < attempts; i++) {
    const ok = await page.evaluate(sel => !!document.querySelector(sel), selector).catch(() => false)
    if (ok) return true
    await sleep(interval)
  }
  return false
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--window-size=1720,950'] })
  const context = await browser.newContext({ viewport: { width: 1720, height: 950 } })
  await context.addInitScript(yszGray => {
    // 被 abort/about:blank 的 frame 里 sessionStorage 会抛 SecurityError，包 try 保证其余注入照常执行
    try {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-bingangl', '//localhost:8005')
      // 灰度键必须在 boot 前写入：src/config/apps/index.js 在模块加载时就定型 entry，boot 后再写无效
      if (yszGray) sessionStorage.setItem('df-web-zhuyuanysz', '//localhost:8029')
    } catch (e) {}
    // fixed 定位弹层的 offsetParent 为 null，可见性统一用 getClientRects 判定
    window.__vis = e => {
      if (!e || !e.getClientRects || !e.getClientRects().length) return false
      const b = e.getBoundingClientRect()
      if (b.width < 2 || b.height < 2) return false
      const s = getComputedStyle(e)
      return s.visibility !== 'hidden' && s.display !== 'none'
    }
  }, YSZ_GRAY)
  // zhuyuanysz dev server 的 /api 代理写死 192.168.199.101，改写到当前门户网关，避免空数据/服务端错误
  let rewritten = 0
  await context.route('**/api/**', async route => {
    const url = route.request().url()
    if (url.startsWith('http://localhost:8029/api/')) {
      rewritten++
      return route.continue({ url: url.replace('http://localhost:8029', BASE) })
    }
    return route.continue()
  })
  // 病案首页 iframe 是跨域独立运行（localhost:8029 vs 门户 152），src/plugins/df-bui.js loadWebBui
  // 走 isCross 分支：buiUrl = window.location.origin + '/apps/00/'。dev server 没有该路径，
  // history fallback 会回医生站自己的 index.html，import-html-entry 二次执行 app.js 抛
  // "Cannot redefine property: $router"，onMount 永不回调 -> await loadWebBui() 悬置 -> iframe 白页。
  // 这里把本地 /apps/00/ 回源到门户真实 bui 包（Node 侧 fetch 后 fulfill，绕开无 CORS 头的限制）。
  let buiProxied = 0
  await context.route(/\/apps\/00\//, async route => {
    const url = route.request().url()
    if (!/^http:\/\/localhost:(8029|8005)\//.test(url)) return route.continue()
    buiProxied++
    try {
      const resp = await route.fetch({ url: url.replace(/^http:\/\/localhost:(8029|8005)/, BASE) })
      return route.fulfill({ response: resp })
    } catch (e) {
      return route.continue()
    }
  })

  const page = await context.newPage()
  const consoleErrors = []
  const pageErrors = []
  const auditCalls = []
  const local8005 = []
  const local8029 = []
  page.on('console', m => {
    if (m.type() !== 'error') return
    const t = m.text()
    if (/DFhelper|Permissions policy|ws:\/\/|ERR_CONNECTION_REFUSED.*(17790|sockjs)|PLUGIN===/.test(t)) return
    consoleErrors.push(t.slice(0, 300))
  })
  page.on('pageerror', e => pageErrors.push({ msg: String(e && e.message).slice(0, 200), stack: String(e && e.stack || '').split('\n').slice(0, 4).join(' | ').slice(0, 400) }))
  page.on('request', r => {
    const u = r.url()
    try {
      const p = new URL(u).pathname
      if (p.endsWith('/shenHeBingAnSy')) auditCalls.push(`${r.method()} ${p}`)
    } catch (e) {}
  })
  page.on('response', r => {
    if (r.url().includes('localhost:8005')) local8005.push(`${r.status()} ${r.request().method()} ${r.url().slice(0, 120)}`)
    if (r.url().includes('localhost:8029')) local8029.push(`${r.status()} ${r.request().method()} ${r.url().slice(0, 120)}`)
  })

  try {
    await login(page)
    await handleDeptDialog(page)
    // 必须走菜单点击：直达 URL 不会建立 activeCaiDan（按钮权限上下文），会误判权限与注册行为
    const clickLeaf = txt => page.evaluate(t => {
      const els = Array.from(document.querySelectorAll('*'))
        .filter(e => e.children.length === 0 && (e.innerText || '').trim() === t && window.__vis(e))
      if (els.length) { const el = els[els.length - 1]; el.scrollIntoView({ block: 'center' }); el.click(); return true }
      return false
    }, txt)
    const menuBtn = await page.evaluate(() => {
      const els = Array.from(document.querySelectorAll('*'))
        .filter(e => (e.innerText || '').trim() === '菜单' && window.__vis(e) && (e.innerText || '').length < 10)
      if (els.length) { els[els.length - 1].click(); return true }
      return false
    })
    notes.push('点击顶部菜单按钮: ' + menuBtn)
    await sleep(4000)
    let menuClicked = await clickLeaf('病案编目')
    if (!menuClicked) {
      await clickLeaf('病案管理')
      await sleep(3000)
      menuClicked = await clickLeaf('病案编目')
    }
    notes.push('菜单点击病案编目: ' + menuClicked)
    await sleep(8000)
    await handleDeptDialog(page)
    let mounted = await waitMounted(page, '.bingan-page', 10, 3000)
    if (!mounted || !page.url().includes('BingLiGuiDang')) {
      notes.push('菜单未命中，回退直达 URL（activeCaiDan 可能为空）')
      for (let attempt = 1; attempt <= 3 && !mounted; attempt++) {
        await page.goto(BASE + '/apps/20/BingLiGuiDang', { waitUntil: 'domcontentloaded', timeout: 60000 })
        await sleep(6000)
        await handleDeptDialog(page)
        mounted = await waitMounted(page, '.bingan-page', 12, 3000)
        notes.push(`导航尝试${attempt}: mounted=${mounted} url=${page.url()}`)
        if (!mounted) await sleep(5000)
      }
    }
    check('病案编目页面挂载（.bingan-page）', mounted, page.url())
    if (!mounted) throw new Error('页面未挂载')
    notes.push('病案首页承载方式: 编目页 childDialog iframe（src=xiTongId 10 应用 entry）')
    check('本地 df-web-bingangl(8005) 资源 2xx', local8005.some(x => x.startsWith('2')), local8005.slice(0, 3).join(' ; ') || '无')

    // 等待待编目表格数据行
    let rowCount = 0
    for (let i = 0; i < 20; i++) {
      rowCount = await page.locator('.bingan-page .dx-data-row').count().catch(() => 0)
      if (rowCount > 0) break
      await sleep(1500)
    }
    check('待编目列表有数据行', rowCount > 0, `rows=${rowCount}`)

    // 定位页面组件 / 审核按钮组件
    // 注意：.bingan-page 挂在 df-layout 子组件上，其 __vue__ 不是页面组件；
    // 插槽内容的 $parent 是页面组件，故从按钮组件向上/从 $root 全树查找持有 batchAudit 的实例。
    const vmFound = await page.evaluate(() => {
      const collect = root => {
        const seen = new Set()
        const queue = [root]
        const all = []
        while (queue.length) {
          const vm = queue.shift()
          if (!vm || seen.has(vm)) continue
          seen.add(vm)
          all.push(vm)
          ;(vm.$children || []).forEach(c => queue.push(c))
        }
        return all
      }
      const holders = []
      document.querySelectorAll('*').forEach(el => {
        if (el.__vue__ && holders.indexOf(el.__vue__) < 0) holders.push(el.__vue__)
      })
      let all = []
      holders.forEach(h => {
        collect(h.$root || h).forEach(v => { if (all.indexOf(v) < 0) all.push(v) })
        let p = h
        for (let i = 0; i < 30 && p; i++) { if (all.indexOf(p) < 0) all.push(p); p = p.$parent }
      })
      const pageVm = all.find(v => typeof v.batchAudit === 'function')
      const permit = all.find(v => v.permitKey === '病案编目审核')
      window.__e2e = { pageVm, permit }
      return {
        ok: !!(pageVm && permit),
        pageVm: !!pageVm,
        pageVmName: pageVm && pageVm.$options && pageVm.$options.name,
        permit: !!permit,
        vmCount: all.length,
        bingAnShBz: pageVm && pageVm.ruleForm && pageVm.ruleForm.bingAnShBz,
        permitRootType: permit && permit.$el ? permit.$el.nodeType : null
      }
    })
    check('找到批量审核页面组件与审核按钮组件', vmFound.ok, JSON.stringify(vmFound))
    if (!vmFound.ok) throw new Error('未找到组件实例')

    // 门户菜单/按钮注册上下文（用于解释旧壳 registerButtons 抛错条件）
    const menuCtx = await page.evaluate(() => {
      const store = window.__e2e.permit.$store
      const cd = store.state.config && store.state.config.activeCaiDan
      const bl = store.state.menu && store.state.menu.buttonList
      return {
        caiDanId: cd && cd.caiDanId,
        caiDanMc: cd && cd.caiDanMc,
        path: cd && cd.path,
        anNiuListType: cd ? (Array.isArray(cd.anNiuList) ? 'array:' + cd.anNiuList.length : typeof cd.anNiuList) : 'no-activeCaiDan',
        anNiuKeys: cd && Array.isArray(cd.anNiuList) ? cd.anNiuList.map(x => x.quanXianKjKey).slice(0, 12) : null,
        buttonListLen: Array.isArray(bl) ? bl.length : -1,
        registeredAuditKey: Array.isArray(bl) ? bl.some(x => x.quanXianKjKey === '病案编目审核') : false
      }
    })
    notes.push('门户菜单上下文: ' + JSON.stringify(menuCtx))

    // 勾选列：表头 + 数据行复选框存在
    const checkboxInfo = await page.evaluate(() => ({
      header: document.querySelectorAll('.bingan-page .dx-datagrid-headers .dx-checkbox').length,
      rows: document.querySelectorAll('.bingan-page .dx-data-row .dx-checkbox').length
    }))
    check('待编目表格出现勾选列', checkboxInfo.header >= 1 && checkboxInfo.rows >= 1, JSON.stringify(checkboxInfo))

    // 默认不显示：审核按钮组件无根元素（hasRight=false -> 渲染空注释节点），页面上无可见“审核”按钮
    const hiddenInfo = await page.evaluate(() => {
      const visibleAudit = Array.from(document.querySelectorAll('.bingan-page button'))
        .filter(b => b.offsetParent && (b.innerText || '').replace(/\s/g, '') === '审核').length
      const permit = window.__e2e.permit
      return {
        visibleAudit,
        permitRootType: permit.$el ? permit.$el.nodeType : null,
        hasRight: permit.hasRight
      }
    })
    check('审核按钮默认不显示（无可见按钮）', hiddenInfo.visibleAudit === 0, JSON.stringify(hiddenInfo))
    check('审核按钮权限判定为未授权', hiddenInfo.hasRight === false, `hasRight=${hiddenInfo.hasRight}`)
    await shot(page, 'DFHIS-33074-01-编目列表-审核按钮默认隐藏.png')

    // 运行时授予按钮权限（模拟系统管理-按钮权限配置下发），验证按钮出现
    const grant = await page.evaluate(async () => {
      const permit = window.__e2e.permit
      const store = permit.$store
      const cfg = store.state.config
      if (!cfg) return { ok: false, reason: 'store.state.config 不存在' }
      if (!cfg.activeCaiDan) permit.$set(cfg, 'activeCaiDan', {})
      let list = cfg.activeCaiDan.anNiuList
      if (!Array.isArray(list)) {
        permit.$set(cfg.activeCaiDan, 'anNiuList', [])
        list = cfg.activeCaiDan.anNiuList
      }
      if (!list.some(b => b && b.quanXianKjKey === '病案编目审核')) {
        list.push({ quanXianKjKey: '病案编目审核', quanXianKjMc: '病案编目审核', yunXuSy: '1' })
      }
      await new Promise(r => setTimeout(r, 600))
      const root = permit.$el
      return { ok: true, hasRight: permit.hasRight, rootType: root ? root.nodeType : null, visible: !!(root && root.nodeType === 1 && root.offsetParent !== null) }
    })
    check('注入按钮权限后审核按钮可见', !!grant.ok && grant.hasRight === true && grant.visible === true, JSON.stringify(grant))

    if (grant.ok && grant.visible) {
      await page.evaluate(() => { window.__e2e.permit.$el.setAttribute('data-e2e-audit', '1') })

      // 未勾选点击 -> 提示
      await page.click('[data-e2e-audit="1"]')
      await sleep(1200)
      const warnText = await page.evaluate(() => {
        const nodes = Array.from(document.querySelectorAll('.df-message, .df-message__content, [class*="message"]'))
          .filter(n => window.__vis(n))
        return nodes.map(n => (n.innerText || '').trim()).filter(Boolean).join(' | ').slice(0, 300)
      })
      check('未勾选点击审核提示先勾选', warnText.includes('请先勾选要审核的病案'), warnText)

      // 勾选第一行
      await page.locator('.bingan-page .dx-data-row .dx-checkbox').first().click()
      await sleep(1200)
      const selected = await page.evaluate(() => {
        const vm = window.__e2e.pageVm
        return { count: Array.isArray(vm.multipleSelection) ? vm.multipleSelection.length : -1 }
      })
      check('勾选数据行后 multipleSelection 有值', selected.count >= 1, JSON.stringify(selected))
      await shot(page, 'DFHIS-33074-02-编目列表-勾选与审核按钮可见.png')

      // 点击审核 -> 弹出确认框 -> 取消（不写数据）
      await page.click('[data-e2e-audit="1"]')
      let confirmText = ''
      for (let i = 0; i < 10; i++) {
        await sleep(800)
        confirmText = await page.evaluate(() => {
          const dlg = Array.from(document.querySelectorAll('.df-message-box__wrapper, .df-dialog__wrapper, [class*="message-box"]'))
            .find(d => window.__vis(d) && (d.innerText || '').includes('确定审核已勾选的'))
          return dlg ? (dlg.innerText || '').replace(/\s+/g, ' ').slice(0, 300) : ''
        })
        if (confirmText) break
      }
      check('勾选后点击审核弹出批量审核确认框', /确定审核已勾选的\s*\d+\s*份病案/.test(confirmText), confirmText)
      await shot(page, 'DFHIS-33074-03-批量审核确认框.png')
      const cancelled = await page.evaluate(() => {
        const dlg = Array.from(document.querySelectorAll('.df-message-box__wrapper, .df-dialog__wrapper, [class*="message-box"]'))
          .find(d => window.__vis(d) && (d.innerText || '').includes('确定审核已勾选的'))
        if (!dlg) return false
        const btn = Array.from(dlg.querySelectorAll('button')).find(b => b.offsetParent && (b.innerText || '').trim() === '取消')
        if (!btn) return false
        btn.click()
        return true
      })
      await sleep(1500)
      check('取消确认框（不执行审核写入）', cancelled === true && auditCalls.length === 0, `cancelled=${cancelled} auditCalls=${JSON.stringify(auditCalls)}`)

      // 打开病案首页：第一行“编码”（操作列 virtual 渲染，可能需横向滚动；兜底走按钮真实 click 回调）
      if (rowCount > 0) {
        const clickInfo = await page.evaluate(() => {
          const leaves = Array.from(document.querySelectorAll('button, span, a, div'))
            .filter(e => window.__vis(e) && (e.innerText || '').replace(/\s/g, '') === '编码')
          const info = leaves.map(e => ({ tag: e.tagName, cls: String(e.className).slice(0, 60) }))
          // 优先表格操作列里的按钮
          const inRow = leaves.find(e => e.closest('.dx-datagrid') || e.closest('.dx-data-row'))
          const target = inRow || leaves[0]
          if (target) {
            target.scrollIntoView({ block: 'center', inline: 'center' })
            target.click()
            return { clicked: true, via: 'dom', candidates: info.slice(0, 6) }
          }
          const vm = window.__e2e.pageVm
          const row = vm && Array.isArray(vm.tableData) && vm.tableData[0]
          if (row && vm.operationButtons && vm.operationButtons[0]) {
            vm.operationButtons[0].click(row)
            return { clicked: true, via: 'operationButtons[0].click(row)', candidates: info.slice(0, 6), bingAnBrXh: row.bingAnBrXh }
          }
          return { clicked: false, candidates: info.slice(0, 6) }
        })
        notes.push('点击编码: ' + JSON.stringify(clickInfo))
        // 病案首页在编目页由 iframe 承载（bing-li-gui-dang/childDialog.vue：appName==='df-web-zhuyuanysz' 时
        // 不挂 qiankun 容器而用 iframe，src = xiTongId '10' 应用 entry，devDebug 下即本地 8029）
        // 因此文本不在主文档，必须进 frame 断言
        let syFrame = null
        const frameUrls = []
        // YSZ_GRAY=0 为基线差分：病案首页用 152 已发布 /apps/10/ 包（与门户同源），
        // 用于证明改动前无该字段，并对照跨域灰度下 bui 包报错是否为 harness 引入
        const needle = YSZ_GRAY ? '8029' : '/apps/10'
        const wantText = YSZ_GRAY ? '住院医疗类型' : '联系人证件号码'
        for (let i = 0; i < 45 && !syFrame; i++) {
          await sleep(2000)
          const handles = await page.$$('iframe')
          for (const h of handles) {
            const src = (await h.getAttribute('src').catch(() => '')) || ''
            if (!src.includes(needle)) continue
            const f = await h.contentFrame().catch(() => null)
            if (!f) continue
            if (frameUrls.indexOf(f.url()) < 0) frameUrls.push(f.url())
            const has = await f.evaluate(t => (document.body.innerText || '').includes(t), wantText).catch(() => false)
            if (has) { syFrame = f; break }
          }
        }
        const homeOk = !!syFrame
        notes.push('病案首页 iframe: ' + JSON.stringify({ found: homeOk, gray: YSZ_GRAY, urls: frameUrls.slice(0, 4) }))
        if (YSZ_GRAY) {
          check('病案首页出现“住院医疗类型”', homeOk, homeOk ? syFrame.url().slice(0, 90) : '45 次轮询未出现')
          check('病案首页由本地 df-web-zhuyuanysz(8029) 包渲染', local8029.some(x => x.startsWith('2')), local8029.slice(0, 3).join(' ; ') || '无')
        } else {
          check('基线：152 已发布病案首页正常渲染', homeOk, homeOk ? syFrame.url().slice(0, 90) : '45 次轮询未出现')
          const absent = homeOk ? await syFrame.evaluate(() => !(document.body.innerText || '').includes('住院医疗类型')).catch(() => false) : false
          check('基线：已发布病案首页不含“住院医疗类型”', absent, String(absent))
          if (homeOk) await shot(page, 'DFHIS-33074-00-基线-病案首页无住院医疗类型.png')
        }
        if (!homeOk) {
          const diag = await page.evaluate(() => {
            const body = (document.body.innerText || '').replace(/\s+/g, ' ')
            return {
              url: location.href,
              iframes: Array.from(document.querySelectorAll('iframe')).map(f => ({ src: (f.getAttribute('src') || '').slice(0, 80), vis: window.__vis(f) })),
              dialogs: Array.from(document.querySelectorAll('.df-dialog__title')).map(e => (e.innerText || '').trim()).slice(0, 6),
              bodySnippet: body.slice(0, 200)
            }
          })
          notes.push('病案首页未出现诊断: ' + JSON.stringify(diag).slice(0, 900))
          const frameDiags = []
          for (const f of page.frames()) {
            if (!f.url().includes(needle)) continue
            const info = await f.evaluate(() => ({
              url: location.href.slice(0, 110),
              appLen: (document.querySelector('#app') && document.querySelector('#app').innerHTML.length) || 0,
              hasToken: !!sessionStorage.getItem('token'),
              text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 260)
            })).catch(e => ({ err: String(e && e.message || e).slice(0, 120) }))
            frameDiags.push(info)
          }
          notes.push(needle + ' frame 诊断: ' + JSON.stringify(frameDiags).slice(0, 1400))
          await shot(page, 'DFHIS-33074-98-病案首页未出现.png')
        }
        if (homeOk && YSZ_GRAY) {
          const radioInfo = await syFrame.evaluate(() => {
            const vis = e => { const r = e.getClientRects(); if (!r.length) return false; const b = e.getBoundingClientRect(); return b.width > 2 && b.height > 2 }
            const texts = Array.from(document.querySelectorAll('*')).filter(e => e.children.length === 0 && vis(e))
            const labelEl = texts.find(e => (e.innerText || '').trim() === '住院医疗类型')
            const contactEl = texts.find(e => (e.innerText || '').trim() === '联系人证件号码')
            const orderOk = !!(labelEl && contactEl && (contactEl.compareDocumentPosition(labelEl) & Node.DOCUMENT_POSITION_FOLLOWING))
            const item = labelEl ? (labelEl.closest('.df-form-item') || labelEl.parentElement) : null
            const radios = item ? Array.from(item.querySelectorAll('label, .df-radio, [class*="radio"]')).map(r => (r.innerText || '').trim()).filter(Boolean) : []
            const inputs = item ? Array.from(item.querySelectorAll('input')).map(i => i.type) : []
            return {
              found: !!labelEl,
              hasContact: !!contactEl,
              orderOk,
              radios: radios.slice(0, 10),
              inputs: inputs.slice(0, 6),
              hasInpatient: radios.some(t => t.includes('住院')) && radios.some(t => t.includes('日间手术'))
            }
          })
          check('住院医疗类型为单选，选项含住院/日间手术', radioInfo.found && radioInfo.hasInpatient, JSON.stringify(radioInfo))
          check('住院医疗类型位于联系人证件号码之后', radioInfo.hasContact ? radioInfo.orderOk : false, JSON.stringify({ hasContact: radioInfo.hasContact, orderOk: radioInfo.orderOk }))
          await shot(page, 'DFHIS-33074-04-病案首页-住院医疗类型.png')
        }
      }
    } else {
      check('运行时授予按钮权限（前置条件）', false, JSON.stringify(grant))
    }

    // 环境/框架既有噪声单列（与本次改动无关，逐条给出理由），栈指向本次改动文件的一律按真实错误处理
    //  - Cannot redefine property: $router：vue/vue-router 是 externals 全局，子应用 entry 在同窗重复执行时 Vue.use 二次 defineProperty
    //  - 请用专用浏览器打开：壳探测 DFHIS Launcher，普通浏览器必然抛
    //  - 不存在名称为'xxx'的事件监听：壳 globalEvent 无对应监听者（AppActivated/RouteSwitch 等）
    //  - ResizeObserver loop completed：DevExtreme 表格既有告警
    const noiseRe = /Cannot redefine property: \$router|请用专用浏览器打开|不存在名称为'.*'的事件监听|ResizeObserver loop/
    const srcRe = /src\/(pages|apis|components|utils)|bing-li-gui-dang|batchAudit|BingAnSy|baseInfoFormTemplate/i
    //  - DFhelper.getZiDianAllFenLeiList / getCanShuByKey：仅灰度跨域时出现。病案首页 iframe 源为
    //    localhost:8029，门户在 152，bui 包（/apps/00/js/app.*.js）取不到 window.top.DFhelper 与参数服务。
    //    判据：栈全部落在已发布 bui 包内 + 同源基线运行（YSZ_GRAY=0，病案首页用 152 已发布 /apps/10/）
    //    15/15 全通过且 0 页面报错（evidence/tests/e2e-run-baseline.log）。生产同源部署无此路径。
    const buiHarnessRe = /DFhelper|getCanShuByKey/
    const isBuiHarness = e => buiHarnessRe.test(e.msg) && /\/apps\/00\//.test(e.stack) && !srcRe.test(e.stack)
    const isNoise = e => (noiseRe.test(e.msg) && !srcRe.test(e.stack)) || isBuiHarness(e)
    const genuineErrors = pageErrors.filter(e => !isNoise(e))
    const frameworkNoise = pageErrors.filter(isNoise)
    check('无页面脚本致命错误（排除已核对的环境噪声）', genuineErrors.length === 0, JSON.stringify(genuineErrors.slice(0, 3)))
    if (frameworkNoise.length) notes.push(`环境/框架既有噪声 ${frameworkNoise.length} 条: ` + JSON.stringify(frameworkNoise.slice(0, 3)))
    const buiNoise = pageErrors.filter(isBuiHarness)
    if (buiNoise.length) notes.push(`灰度跨域 bui 噪声 ${buiNoise.length} 条（同源基线 0 报错，栈全在 /apps/00/ 已发布包）`)
    if (consoleErrors.length) notes.push('控制台错误(节选): ' + consoleErrors.slice(0, 5).join(' | '))
    if (rewritten) notes.push(`zhuyuanysz /api 改写次数: ${rewritten}`)
    notes.push(`本地 /apps/00/ 回源门户 bui 次数: ${buiProxied}`)
  } catch (e) {
    check('E2E 执行未中断', false, String(e && e.message || e).slice(0, 400))
    await shot(page, 'DFHIS-33074-99-执行中断.png')
  } finally {
    const result = { base: BASE, failures, notes, consoleErrors: consoleErrors.slice(0, 10), pageErrors, auditCalls, local8005: local8005.slice(0, 10), local8029: local8029.slice(0, 14), at: new Date().toISOString() }
    fs.writeFileSync(path.join(__dirname, 'result.json'), JSON.stringify(result, null, 2))
    console.log('RESULT ' + JSON.stringify({ failures, notes }))
    await context.close()
    await browser.close()
  }
  process.exitCode = failures.length ? 1 : 0
})()
