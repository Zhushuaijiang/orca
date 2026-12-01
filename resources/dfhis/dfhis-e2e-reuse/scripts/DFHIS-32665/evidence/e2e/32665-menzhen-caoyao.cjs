// DFHIS-32665 门诊端（门诊医生站-门诊病历-草药处方页签）煎法分流 UI 验证
// 壳: http://192.168.1.151:8015/  子应用: df-web-menzhenysz @ //localhost:8022 (devDebug 灰度)
// 点击流复用 DFHIS-32217 final 脚本（登录/科室/病人/草药页签/组件定位）
// MODE=probe  抓接口（gy-jichufw/geiYaoFs/getList、canShuXxWh/getList、getByDaiMaLbs）+ 基线截图
// MODE=inject 注入 给药方式 caoYaoYpJf=2（来源=2）或 10091 biaoZhiWei1=2（来源=1）+ 处方_草药煎法第三段免煎，跑 B1/B2
const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require('D:/MacRestore/workspace/yunxiao/DFHIS-32723/e2e/node_modules/playwright-core')

const MODE = process.env.MODE || 'probe'
const SHOT_DIR = path.resolve(__dirname, '..', 'screenshots')
const PROBE_FILE = path.resolve(__dirname, 'probe-menzhen.json')
const PROFILE_DIR = path.join(os.tmpdir(), 'dfhis-32665-mz-profile')
const PORTAL = 'http://192.168.1.151:8015/'

const envFile = path.join(os.homedir(), '.agents/skills/dfhis-company-environment/references/company-environment/本地开发环境信息.md')
const webEntryRow = fs.readFileSync(envFile, 'utf8').split('\n').find(line => line.includes('web入口地址'))
if (!webEntryRow) throw new Error('未找到公司环境资料中的 web 入口授权账号')
const columns = webEntryRow.split('|').map(c => c.trim()).filter(Boolean)
const username = columns.at(-2)
const password = columns.at(-1)

const injectConfig = MODE === 'inject' && fs.existsSync(PROBE_FILE)
  ? JSON.parse(fs.readFileSync(PROBE_FILE, 'utf8'))
  : null
if (MODE === 'inject' && !injectConfig) throw new Error('缺少 probe-menzhen.json，先跑 MODE=probe')

const captured = { geiYaoFs: null, canShu: null, daima10091: null, injections: [], allApiRequests: [] }
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function shot (page, name) {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: true })
  console.log('[shot]', name)
}

function injectCanShu (json, mianJianSeg) {
  let done = null
  const norm = (seg, defId, defMc) => {
    const [id, mc] = String(seg || '').split(':')
    return `${id || defId}:${mc || defMc}`
  }
  const walk = node => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (node && typeof node === 'object') {
      if (node.canShuId === '处方_草药煎法' && typeof node.canShuZhi === 'string') {
        const segs = node.canShuZhi.split('|')
        const base = [norm(segs[0], '202', '代煎'), norm(segs[1], '36', '自煎')]
        node.canShuZhi = [...base, mianJianSeg].join('|')
        done = node.canShuZhi
      }
      Object.values(node).forEach(walk)
    }
  }
  walk(json)
  return done
}

;(async () => {
  fs.rmSync(PROFILE_DIR, { recursive: true, force: true })
  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    channel: 'chrome',
    headless: true,
    ignoreHTTPSErrors: true,
    viewport: { width: 1600, height: 1000 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  const page = context.pages()[0] || await context.newPage()
  const consoleErrors = []
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)) })
  page.on('pageerror', e => consoleErrors.push('pageerror:' + e.message.slice(0, 200)))
  page.on('dialog', d => {
    console.log('[dialog]', d.type(), d.message().slice(0, 200))
    consoleErrors.push(`native-dialog:${d.type()}:${d.message().slice(0, 200)}`)
    d.accept().catch(() => {})
  })
  page.on('request', req => {
    try {
      const url = req.url()
      const host = new URL(url).host
      captured.hostCounts = captured.hostCounts || {}
      captured.hostCounts[host] = (captured.hostCounts[host] || 0) + 1
      if (req.resourceType() === 'xhr' || req.resourceType() === 'fetch') {
        if (/canShu|jiChuZd|DongTaiCx|geiYaoFs|GeiYaoFs|daima|DaiMa/i.test(url)) {
          captured.allApiRequests.push({ method: req.method(), url: url.slice(0, 200), post: (req.postData() || '').slice(0, 200) })
        }
      }
      // 子应用挂载证据：入口 html / config.json / app.js
      if (/menzhen|8022|config\.json|app\.js/.test(url) && req.resourceType() !== 'xhr') {
        captured.subappRequests = captured.subappRequests || []
        captured.subappRequests.push(url.slice(0, 160))
      }
    } catch (_) {}
  })

  // 门诊病历初始化综合接口（含 dtoGyGeiYaoFsList 给药方式，驼峰键）
  await context.route(/\/winbff-linchuangmz\/menZhenBingLi\/getMenZhenBlInitData/, async route => {
    try {
      const resp = await route.fetch()
      const text = await resp.text()
      let json
      try { json = JSON.parse(text) } catch (_) { return route.fulfill({ response: resp }) }
      const rows = json?.returnData?.dtoGyGeiYaoFsList || json?.data?.dtoGyGeiYaoFsList || null
      if (rows && !captured.geiYaoFs) {
        captured.geiYaoFs = {
          rowCount: rows.length,
          caoYaoRows: rows.filter(r => [2, '2'].includes(r.caoYaoFangGyFsBz ?? r.CAOYAOFANGGYFSBZ))
            .map(r => ({ id: r.geiYaoFsId ?? r.GEIYAOFSID, mc: r.geiYaoFsMc ?? r.GEIYAOFSMC, keys: Object.keys(r).slice(0, 40) })),
          mianJianCandidates: rows.filter(r => /免/.test(r.geiYaoFsMc ?? r.GEIYAOFSMC ?? ''))
            .map(r => ({ id: r.geiYaoFsId ?? r.GEIYAOFSID, mc: r.geiYaoFsMc ?? r.GEIYAOFSMC })),
          sampleKeys: Object.keys(rows[0]).slice(0, 50)
        }
        captured.geiYaoFsRows = rows
      }
      if (MODE === 'inject' && rows) {
        const getBz = r => r.caoYaoFangGyFsBz ?? r.CAOYAOFANGGYFSBZ
        const getMc = r => r.geiYaoFsMc ?? r.GEIYAOFSMC ?? ''
        const pool = rows.filter(r => [2, '2'].includes(getBz(r)))
        const target = pool.find(r => /研粉/.test(getMc(r))) || pool.find(r => /制膏/.test(getMc(r))) || pool.find(r => /另炖/.test(getMc(r))) || pool[0]
        if (target) {
          target.caoYaoYpJf = 2
          captured.injections.push({ api: 'getMenZhenBlInitData', injected: { id: target.geiYaoFsId ?? target.GEIYAOFSID, mc: getMc(target), caoYaoYpJf: 2 } })
        }
        return route.fulfill({ response: resp, body: JSON.stringify(json) })
      }
      return route.fulfill({ response: resp })
    } catch (e) { console.error('[route mzInitData]', e.message); return route.continue() }
  })
  // 给药方式列表（旧独立接口，兜底保留）
  await context.route(/\/gy-jichufw\/geiYaoFs\/getList/, async route => {
    try {
      const resp = await route.fetch()
      const text = await resp.text()
      let json
      try { json = JSON.parse(text) } catch (_) { return route.fulfill({ response: resp }) }
      let rows = null
      const walk = node => {
        if (rows) return
        if (Array.isArray(node)) { if (node.length && node[0] && typeof node[0] === 'object' && ('geiYaoFsId' in node[0] || 'GEIYAOFSID' in node[0])) rows = node; return }
        if (node && typeof node === 'object') Object.values(node).forEach(walk)
      }
      walk(json)
      if (rows && !captured.geiYaoFs) {
        captured.geiYaoFs = {
          rowCount: rows.length,
          caoYaoRows: rows.filter(r => [2, '2'].includes(r.caoYaoFangGyFsBz ?? r.CAOYAOFANGGYFSBZ))
            .map(r => ({ id: r.geiYaoFsId ?? r.GEIYAOFSID, mc: r.geiYaoFsMc ?? r.GEIYAOFSMC, keys: Object.keys(r).slice(0, 40) })),
          mianJianCandidates: rows.filter(r => /免/.test(r.geiYaoFsMc ?? r.GEIYAOFSMC ?? ''))
            .map(r => ({ id: r.geiYaoFsId ?? r.GEIYAOFSID, mc: r.geiYaoFsMc ?? r.GEIYAOFSMC })),
          sampleKeys: Object.keys(rows[0]).slice(0, 50)
        }
        captured.geiYaoFsRows = rows
      }
      if (MODE === 'inject' && rows) {
        const getBz = r => r.caoYaoFangGyFsBz ?? r.CAOYAOFANGGYFSBZ
        const getMc = r => r.geiYaoFsMc ?? r.GEIYAOFSMC ?? ''
        const pool = rows.filter(r => [2, '2'].includes(getBz(r)))
        const target = pool.find(r => /研粉/.test(getMc(r))) || pool.find(r => /制膏/.test(getMc(r))) || pool.find(r => /另炖/.test(getMc(r))) || pool[0]
        if (target) {
          target.caoYaoYpJf = 2
          captured.injections.push({ api: 'geiYaoFs/getList', injected: { id: target.geiYaoFsId ?? target.GEIYAOFSID, mc: getMc(target), caoYaoYpJf: 2 } })
        }
        return route.fulfill({ response: resp, body: JSON.stringify(json) })
      }
      return route.fulfill({ response: resp })
    } catch (e) { console.error('[route geiYaoFs]', e.message); return route.continue() }
  })
  // 参数
  let runtimeMianJianSeg = injectConfig?.mianJianSeg || null
  await context.route(/\/canShuXxWh\/getList/, async route => {
    try {
      const resp = await route.fetch()
      const text = await resp.text()
      let json
      try { json = JSON.parse(text) } catch (_) { return route.fulfill({ response: resp }) }
      const items = []
      const walk = node => {
        if (Array.isArray(node)) { node.forEach(walk); return }
        if (node && typeof node === 'object') {
          if (node.canShuId && node.canShuZhi !== undefined) items.push({ canShuId: node.canShuId, canShuZhi: node.canShuZhi })
          else Object.values(node).forEach(walk)
        }
      }
      walk(json)
      const want = ['处方_草药煎法', '医嘱开立_草药代煎默认方式', '草药医嘱_煎法来源']
      const hits = items.filter(i => want.includes(i.canShuId))
      if (hits.length) captured.canShu = { ...(captured.canShu || {}), ...Object.fromEntries(hits.map(i => [i.canShuId, i.canShuZhi])) }
      if (MODE === 'inject') {
        if (!runtimeMianJianSeg) {
          const rows = captured.geiYaoFsRows
          if (rows && rows.length) {
            const getId = r => String(r.geiYaoFsId ?? r.GEIYAOFSID ?? '')
            const getMc = r => r.geiYaoFsMc ?? r.GEIYAOFSMC ?? ''
            const pool = rows.filter(r => getId(r) && !['202', '36', '201'].includes(getId(r)))
            // “免煎”精确优先；否则口服；再否则第一条普通记录（仅演示，名称统一写 免煎）
            const t = pool.find(r => /免煎/.test(getMc(r)))
            if (t) runtimeMianJianSeg = `${getId(t)}:${getMc(t)}`
            else {
              const t2 = pool.find(r => /口服/.test(getMc(r))) || pool[0]
              if (t2) runtimeMianJianSeg = `${getId(t2)}:免煎`
            }
          }
        }
        if (runtimeMianJianSeg) {
          const done = injectCanShu(json, runtimeMianJianSeg)
          if (done) captured.injections.push({ api: 'canShuXxWh/getList', 处方_草药煎法: done })
        } else {
          captured.injections.push({ api: 'canShuXxWh/getList', skipped: '免煎段未就绪（给药方式行未抓到）' })
        }
        return route.fulfill({ response: resp, body: JSON.stringify(json) })
      }
      return route.fulfill({ response: resp })
    } catch (e) { console.error('[route canshu]', e.message); return route.continue() }
  })
  // 字典 10091（来源=1 兜底）
  await context.route(/\/gy-jichufw\/jiChuZd\/getByDaiMaLbs/, async route => {
    try {
      const resp = await route.fetch()
      const text = await resp.text()
      let json
      try { json = JSON.parse(text) } catch (_) { return route.fulfill({ response: resp }) }
      const data = json && (json.data || json.returnData || json)
      if (data && data['10091'] && !captured.daima10091) {
        captured.daima10091 = data['10091'].map(i => ({ daiMaId: i.daiMaId, daiMaMc: i.daiMaMc, keys: Object.keys(i) }))
      }
      if (MODE === 'inject' && data && Array.isArray(data['10091'])) {
        const target = data['10091'].find(i => /研粉/.test(i.daiMaMc || '')) || data['10091'].find(i => /制膏/.test(i.daiMaMc || ''))
        if (target) {
          target.biaoZhiWei1 = 2
          captured.injections.push({ api: 'getByDaiMaLbs', injected: { daiMaId: target.daiMaId, daiMaMc: target.daiMaMc } })
        }
        return route.fulfill({ response: resp, body: JSON.stringify(json) })
      }
      return route.fulfill({ response: resp })
    } catch (e) { console.error('[route daima]', e.message); return route.continue() }
  })

  const result = { mode: MODE, assertions: [] }
  try {
    await page.addInitScript(() => {
      sessionStorage.setItem('devDebug', 'test')
      // 注意：8022 被其它需求残留 dev server 占用时本服务会 +1（App running at 日志为准），当前实际 8023
      sessionStorage.setItem('df-web-menzhenysz', '//localhost:8023')
    })
    await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await sleep(2500)
    await page.locator('input[placeholder*="账号"], input[placeholder*="账户"], input[placeholder*="工号"]').first().fill(username)
    await page.locator('input[type="password"]').first().fill(password)
    await page.locator('input[placeholder*="请选择系统"], input[placeholder*="系统"]').first().click()
    await sleep(1500)
    await page.locator('text=【040101】门诊医生站').first().click()
    await sleep(1200)
    await page.locator('button:has-text("登 录"), button:has-text("登录")').first().click()
    await sleep(6000)
    // 选择科室：对话框内点 皮肤科门诊，再点该对话框的确定
    await page.evaluate(() => {
      const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(d => d.getBoundingClientRect().width > 0 && d.innerText.includes('选择科室'))
      if (!dlg) return
      const cell = [...dlg.querySelectorAll('*')].find(el => el.children.length === 0 && el.textContent.trim() === '皮肤科门诊')
      cell?.click()
    })
    await sleep(1500)
    await page.evaluate(() => {
      const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(d => d.getBoundingClientRect().width > 0 && d.innerText.includes('选择科室'))
      const ok = dlg && [...dlg.querySelectorAll('button')].find(b => b.innerText.replace(/\s/g, '') === '确定')
      ok?.click()
    })
    await sleep(8000)
    // 科室框若仍在，再补一次
    await page.evaluate(() => {
      const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(d => d.getBoundingClientRect().width > 0 && d.innerText.includes('选择科室'))
      const ok = dlg && [...dlg.querySelectorAll('button')].find(b => b.innerText.replace(/\s/g, '') === '确定')
      ok?.click()
    })
    await sleep(6000)
    await shot(page, 'mz-00-patient-list.png')

    // 病人列表默认状态过滤可能为空：先按姓名搜“测试”
    const countRows = () => page.evaluate(() =>
      [...document.querySelectorAll('tr')].filter(tr => tr.getBoundingClientRect().width > 0 && tr.querySelector('td')).length)
    let rowCount = await countRows()
    console.log('[patient-list] rows=', rowCount)
    if (!rowCount) {
      const search0 = page.getByPlaceholder('请输入就诊卡号或姓名').first()
      await search0.click().catch(() => {})
      await search0.fill('测试').catch(() => {})
      await page.keyboard.press('Enter').catch(() => {})
      await sleep(5000)
      rowCount = await countRows()
      console.log('[patient-list] rows after search=', rowCount)
    }
    if (!rowCount) await shot(page, 'mz-00b-empty-list.png')

    // 诊间挂号一个当天就诊（历史就诊打开是 isChaKan 只读，无法演示代煎可编辑态）
    async function tryRegister () {
      await page.getByRole('button', { name: '诊间挂号' }).click()
      // 等诊间挂号弹层就绪（init 异步；弹层可能是 df-dialog 或 drawer）
      let dlgInput = null
      for (let i = 0; i < 25; i++) {
        await sleep(1000)
        dlgInput = await page.evaluateHandle(() => {
          const inps = [...document.querySelectorAll('input')].filter(i2 =>
            /就诊卡号或姓名|卡号|姓名/.test(i2.placeholder || '') && i2.getBoundingClientRect().width > 0)
          // 取在弹层（fixed/absolute 祖先）里的那个；没有就取最后一个可见的
          const inOverlay = inps.find(i2 => {
            let p = i2
            while (p) {
              const pos = getComputedStyle(p).position
              if (pos === 'fixed' || p.classList?.contains('df-drawer') || p.classList?.contains('df-dialog') || p.classList?.contains('el-dialog__wrapper')) return true
              p = p.parentElement
            }
            return false
          })
          return inOverlay || inps[inps.length - 1] || null
        })
        const ok = await dlgInput.evaluate(n => !!n).catch(() => false)
        if (ok) {
          // 确认不是主列表搜索框（主列表那个不在弹层里且页面无弹层时才算失败）
          const overlay = await dlgInput.evaluate(n => {
            let p = n
            while (p) {
              const pos = getComputedStyle(p).position
              if (pos === 'fixed' || p.classList?.contains('df-drawer') || p.classList?.contains('df-dialog') || p.classList?.contains('el-dialog__wrapper')) return true
              p = p.parentElement
            }
            return false
          })
          if (overlay) break
          dlgInput = null
        }
        dlgInput = null
      }
      if (!dlgInput) {
        captured.registerDebug = await page.evaluate(() => {
          const overlays = [...document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper, .df-drawer, .el-drawer, [class*=modal], [class*=dialog], [class*=drawer]')]
            .filter(d => d.getBoundingClientRect().width > 0)
            .map(d => ({ cls: (d.className || '').toString().slice(0, 80), text: (d.innerText || '').slice(0, 100) }))
          return { overlays: overlays.slice(0, 10), bodyHasGuaHao: document.body.innerText.includes('挂号') }
        }).catch(e => ({ error: e.message }))
        console.log('[register] 诊间挂号弹窗未出现', JSON.stringify(captured.registerDebug))
        await shot(page, 'mz-00c-register-debug.png')
        return false
      }
      await dlgInput.click()
      await dlgInput.fill('测试')
      await page.keyboard.press('Enter')
      console.log('[register] 已输入 测试')
      const t0 = Date.now()
      let ghClicked = false
      while (Date.now() - t0 < 90000) {
        if (page.url().includes('menZhenBl')) return true
        // 病历页就绪标志（完成按钮）
        if (await page.getByRole('button', { name: /^完\s*成$/ }).last().isVisible().catch(() => false)) return true
        // 各类确认弹窗
        const handled = await page.evaluate(() => {
          const vis = el => !!(el && el.getClientRects().length)
          for (const btn of [...document.querySelectorAll('.df-message-box button, .el-message-box button')].filter(vis)) {
            const t = btn.textContent.replace(/\s/g, '')
            const boxText = btn.closest('.df-message-box, .el-message-box')?.textContent || ''
            if (t === '确定' && /是否继续/.test(boxText)) { btn.click(); return '是否继续-确定' }
            if (t === '取消' && /医保类型/.test(boxText)) { btn.click(); return '医保类型-取消' }
          }
          return ''
        })
        if (handled) console.log('[register] 处理弹窗:', handled)
        // 挂号按钮
        if (!ghClicked) {
          ghClicked = await page.evaluate(() => {
            const vis = el => !!(el && el.getClientRects().length)
            const dlgs = [...document.querySelectorAll('.df-dialog, .el-dialog')].filter(vis)
            for (const d of dlgs) {
              const btn = [...d.querySelectorAll('button')].filter(vis)
                .find(b => b.textContent.replace(/\s/g, '') === '挂号' && !b.disabled)
              if (btn) { btn.click(); return true }
            }
            return false
          })
          if (ghClicked) console.log('[register] 已点击挂号')
        }
        await sleep(1500)
      }
      return false
    }
    let registered = false
    try {
      registered = await tryRegister()
      console.log('[register] result=', registered)
    } catch (e) { console.log('[register] error:', e.message) }
    await sleep(5000)

    // 打开患者病历：搜“测试”，点第一条“已接诊/未就诊”行的“接诊”按钮
    let opened = page.url().includes('menZhenBl')
    if (!opened) {
      const search = page.getByPlaceholder('请输入就诊卡号或姓名').first()
      await search.click().catch(() => {})
      await search.fill('测试').catch(() => {})
      await page.keyboard.press('Enter').catch(() => {})
      await sleep(5000)
      const pick = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('tr')].filter(tr => {
          if (tr.getBoundingClientRect().width <= 0 || !tr.querySelector('td')) return false
          return [...tr.querySelectorAll('button, span, a')].some(b => b.innerText.trim() === '接诊' && b.getBoundingClientRect().width > 0)
        })
        const row = rows.find(tr => /已接诊|未就诊/.test(tr.innerText)) || rows[0]
        if (!row) return null
        const btn = [...row.querySelectorAll('button, span, a')].find(b => b.innerText.trim() === '接诊' && b.getBoundingClientRect().width > 0)
        btn.click()
        return { via: '接诊btn', row: (row.innerText || '').slice(0, 80) }
      })
      console.log('[patient] open:', JSON.stringify(pick))
      await sleep(8000)
      // 接诊确认等弹框
      for (let i = 0; i < 3; i++) {
        const cf = page.locator('.df-message-box__btns button:has-text("确定"), .df-message-box__btns button:has-text("确 定")')
        if (await cf.count()) { await cf.first().click().catch(() => {}); await sleep(4000) } else break
      }
      opened = page.url().includes('menZhenBl')
    }
    if (!opened) throw new Error('未打开患者病历')
    await shot(page, 'mz-01-menzhenbl.png')

    // 病历页默认预览模式（btnData.jiezhen=false → 全表单只读）：点“接诊”切可编辑
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.innerText.trim() === '接诊' && b.getBoundingClientRect().width > 0 && !b.disabled)
      btn?.click()
    })
    await sleep(3000)
    for (let i = 0; i < 3; i++) {
      const cf = page.locator('.df-message-box__btns button:has-text("确定"), .df-message-box__btns button:has-text("确 定")')
      if (await cf.count()) { await cf.first().click().catch(() => {}); await sleep(3000) } else break
    }
    await sleep(2000)

    // 打开草药处方页签并定位 cmpCaoYaoCf
    await page.evaluate(() => {
      const btns = [...document.querySelectorAll('button, .df-permit-button')]
      const cyBtn = btns.find(b => (b.innerText || '').includes('草药处方'))
      let el = cyBtn
      while (el) { if (el.__vue__ && typeof el.__vue__.addCaoYaoTab === 'function') { el.__vue__.addCaoYaoTab(); break } el = el.parentElement }
    })
    await sleep(6000)
    const compOk = await page.evaluate(() => {
      const candidates = []
      const collect = root => {
        const stack = [root]
        while (stack.length) {
          const cur = stack.pop()
          if (!cur) continue
          if (cur.$refs && cur.$refs.leftTable && typeof cur.$refs.leftTable.addEditingSlot === 'function' && cur.$refs.rightTable) candidates.push(cur)
          ;(cur.$children || []).forEach(ch => stack.push(ch))
        }
      }
      const btns = [...document.querySelectorAll('button, .df-permit-button')]
      const cyBtn = btns.find(b => (b.innerText || '').includes('草药处方'))
      let el = cyBtn
      while (el) {
        if (el.__vue__ && typeof el.__vue__.addCaoYaoTab === 'function') { collect(el.__vue__); break }
        el = el.parentElement
      }
      if (!candidates.length) return { ok: false }
      // 优先 CmpCaoYaoCf（含 feiJianZhi 计算属性），否则第一个候选
      const named = candidates.find(c => c.$options?.name === 'CmpCaoYaoCf')
      const withFj = candidates.find(c => c.$options?.computed && 'feiJianZhi' in c.$options.computed)
      window.__caoyao = named || withFj || candidates[0]
      return { ok: true, name: window.__caoyao.$options?.name, candidateNames: candidates.map(c => c.$options?.name) }
    })
    console.log('[compOk]', JSON.stringify(compOk))
    if (!compOk || !compOk.ok) throw new Error('cmpCaoYaoCf 未找到')
    await sleep(2000)
    await shot(page, 'mz-02-caoyao-tab.png')

    const readComp = () => page.evaluate(() => {
      const comp = window.__caoyao
      if (!comp) return null
      const cbEl = comp.$refs.daiJianCheckbox?.$el
      const input = cbEl?.querySelector('input')
      return {
        jianFaLy: comp.canShuList?.['草药医嘱_煎法来源'],
        canShuJianFa: comp.canShuList?.['处方_草药煎法'],
        canShuDaiJianMs: comp.canShuList?.['医嘱开立_草药代煎默认方式'],
        zhongYaoCfLx: comp.originalChuFangData?.zhongYaoCfLx,
        jianFaValue: comp.jianFaValue,
        jianFaMc: comp.jianFaMc,
        jianFaOptions: (comp.jianFaOptions || []).map(o => ({ value: o.value, label: o.label, caoYaoYpJf: o.caoYaoYpJf, biaoZhiWei1: o.biaoZhiWei1 })),
        feiJianZhi: comp.feiJianZhi === undefined ? null : Boolean(comp.feiJianZhi),
        shouFeiBz: comp.originalChuFangData?.shouFeiBz,
        isChaKan: comp.isChaKan,
        xieDingBz: comp.originalChuFangData?.xieDingBz,
        isDaiJian: comp.isDaiJian,
        daiJianTs: comp.daiJianTs,
        checkboxDisabled: cbEl ? cbEl.classList.contains('is-disabled') : null,
        checkboxChecked: cbEl ? cbEl.classList.contains('is-checked') : null,
        inputDisabled: input ? input.disabled : null
      }
    })

    // UI 切换煎法（重试 3 次，最后组件级兜底）
    const selectJianFa = async label => {
      for (let attempt = 0; attempt < 3; attempt++) {
        await page.evaluate(() => {
          const comp = window.__caoyao
          const el = comp.$refs.jianFaSelect?.$el
          ;(el?.querySelector('.df-input__inner') || el)?.click()
        })
        await sleep(1200)
        const clicked = await page.evaluate(l => {
          const items = [...document.querySelectorAll('.df-select-dropdown__item')]
            .filter(li => li.getBoundingClientRect().width > 0)
          const t = items.find(li => li.innerText.trim() === l) || items.find(li => li.innerText.includes(l))
          if (t) { t.click(); return { ok: true, text: t.innerText.trim() } }
          return { ok: false, available: items.map(li => li.innerText.trim()) }
        }, label)
        if (clicked.ok) { await sleep(2000); return clicked }
        // 可能第一次点击把已展开的下拉关掉了，再试
        await sleep(800)
      }
      // 组件级兜底：与 UI change 同链路 handleJianFaChange
      const fb = await page.evaluate(l => {
        const comp = window.__caoyao
        const opt = (comp.jianFaOptions || []).find(o => o.label === l || (o.label || '').includes(l))
        if (!opt) return { ok: false, via: 'component', err: 'no option ' + l }
        comp.jianFaValue = opt.value
        comp.handleJianFaChange(opt.value)
        return { ok: true, via: 'component', value: opt.value, label: opt.label }
      }, label)
      await sleep(2000)
      return fb
    }

    const base = await readComp()
    console.log('[comp]', JSON.stringify(base))
    result.base = base

    if (MODE === 'inject') {
      // B2: 饮片煎法（无标志）→ 代煎按参数默认可勾选
      const yinPianOpt = (base.jianFaOptions || []).find(o => !([2, '2'].includes(o.caoYaoYpJf) || [2, '2'].includes(o.biaoZhiWei1)))
      if (yinPianOpt && (!base.jianFaValue || base.feiJianZhi)) {
        await selectJianFa(yinPianOpt.label)
      }
      const b2 = await readComp()
      await shot(page, 'mz-B2-yinpian-daijian-default.png')
      result.assertions.push({
        id: 'B2',
        jianFa: b2.jianFaMc,
        feiJianZhi: b2.feiJianZhi,
        isDaiJian: b2.isDaiJian,
        checkboxDisabled: b2.checkboxDisabled,
        checkboxChecked: b2.checkboxChecked,
        inputDisabled: b2.inputDisabled,
        expect: '饮片煎法: 代煎按参数默认, feiJianZhi=false, 复选框可用',
        pass: b2.feiJianZhi === false && b2.inputDisabled === false
      })

      // B1: 注入标志的煎法 → 代煎未勾且禁用
      const feiJianLabel = (captured.injections.find(i => i.api === 'getMenZhenBlInitData')?.injected?.mc)
        || (captured.injections.find(i => i.api === 'geiYaoFs/getList')?.injected?.mc)
        || (captured.injections.find(i => i.api === 'getByDaiMaLbs')?.injected?.daiMaMc) || '另炖'
      const sel = await selectJianFa(feiJianLabel)
      console.log('[selectJianFa]', JSON.stringify(sel))
      const b1 = await readComp()
      await shot(page, 'mz-B1-feijianzhi-daijian-disabled.png')
      result.assertions.push({
        id: 'B1',
        jianFa: b1.jianFaMc,
        selectResult: sel,
        feiJianZhi: b1.feiJianZhi,
        isDaiJian: b1.isDaiJian,
        daiJianTs: b1.daiJianTs,
        checkboxDisabled: b1.checkboxDisabled,
        checkboxChecked: b1.checkboxChecked,
        inputDisabled: b1.inputDisabled,
        expect: '非煎制煎法: feiJianZhi=true, 代煎不勾选且禁用',
        pass: b1.feiJianZhi === true && b1.isDaiJian === false && b1.inputDisabled === true
      })

      // B2b: 切回饮片煎法恢复
      if (yinPianOpt) {
        await selectJianFa(yinPianOpt.label)
        const b2b = await readComp()
        await shot(page, 'mz-B2b-yinpian-restored.png')
        result.assertions.push({
          id: 'B2b',
          jianFa: b2b.jianFaMc,
          feiJianZhi: b2b.feiJianZhi,
          isDaiJian: b2b.isDaiJian,
          inputDisabled: b2b.inputDisabled,
          expect: '切回饮片煎法: feiJianZhi=false, 代煎恢复',
          pass: b2b.feiJianZhi === false && b2b.inputDisabled === false
        })
      }
    }

    result.captured = captured
    result.consoleErrors = consoleErrors.slice(0, 20)
    fs.writeFileSync(path.resolve(__dirname, `result-menzhen-${MODE}.json`), JSON.stringify(result, null, 2))
    if (MODE === 'probe') fs.writeFileSync(PROBE_FILE, JSON.stringify({ captured }, null, 2))
    const fails = result.assertions.filter(a => a.pass === false)
    console.log(fails.length ? `ASSERT_FAIL ${JSON.stringify(fails)}` : 'ALL_OK')
  } catch (e) {
    result.error = e.message
    result.captured = captured
    result.consoleErrors = consoleErrors.slice(0, 20)
    fs.writeFileSync(path.resolve(__dirname, `result-menzhen-${MODE}.json`), JSON.stringify(result, null, 2))
    if (MODE === 'probe') fs.writeFileSync(PROBE_FILE, JSON.stringify({ captured }, null, 2))
    await shot(page, 'mz-99-error.png').catch(() => {})
    throw e
  } finally {
    await context.close()
  }
})().catch(e => { console.error(e.stack || e.message); process.exitCode = 1 })
