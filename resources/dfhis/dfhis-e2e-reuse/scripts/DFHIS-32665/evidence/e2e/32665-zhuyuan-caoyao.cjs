// DFHIS-32665 住院端（病区医生站-医嘱开立-草药处方）煎法分流 UI 验证
// 壳: http://192.168.1.151:8015/  子应用: df-web-zhuyuanysz @ //localhost:8028 (devDebug 灰度)
// MODE=probe  只抓接口响应（字典10091/参数/给药方式）+ 打开弹窗基线截图
// MODE=inject 按 probe-zhuyuan.json 注入 biaoZhiWei1=2 与 处方_草药煎法 第三段免煎，跑 A1/A2/A3
// 口令来源: dfhis-company-environment 本地开发环境信息.md web入口地址行（同 32016 配方）
const fs = require('fs')
const path = require('path')
const os = require('os')
const { chromium } = require('D:/MacRestore/workspace/yunxiao/DFHIS-32723/e2e/node_modules/playwright-core')

const MODE = process.env.MODE || 'probe'
const SHOT_DIR = path.resolve(__dirname, '..', 'screenshots')
const PROBE_FILE = path.resolve(__dirname, 'probe-zhuyuan.json')
const PROFILE_DIR = path.join(os.tmpdir(), 'dfhis-32665-zy-profile')
const SUBAPP_HOST = 'localhost:8028'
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
// inject 模式允许无 probe 文件：免煎段在运行时从给药方式行动态挑

const captured = { daima10091: null, canShu: null, geiYaoFsDongTai: null, injections: [], allApiRequests: [] }
const sleep = ms => new Promise(r => setTimeout(r, ms))

async function shot (page, name) {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: true })
  console.log('[shot]', name)
}

// 字典 10091 注入：给 研粉/制膏 项加 biaoZhiWei1=2
function injectDict (json) {
  let injected = null
  const mark = arr => {
    const target = arr.find(i => /研粉/.test(i.daiMaMc || '')) || arr.find(i => /制膏/.test(i.daiMaMc || ''))
    if (target) { target.biaoZhiWei1 = 2; injected = { daiMaId: target.daiMaId, daiMaMc: target.daiMaMc } }
  }
  const data = json && (json.data || json.returnData || json)
  if (data && Array.isArray(data['10091'])) {
    mark(data['10091'])
  } else {
    const walk = node => {
      if (injected) return
      if (Array.isArray(node)) {
        if (node.length && node[0] && typeof node[0] === 'object' && 'daiMaMc' in node[0] && node.some(i => /研粉|制膏/.test(i.daiMaMc || ''))) mark(node)
        else node.forEach(walk)
      } else if (node && typeof node === 'object') Object.values(node).forEach(walk)
    }
    walk(json)
  }
  return injected
}

// 参数【处方_草药煎法】注入第三段免煎（151 现值 '202:代煎|201:' 第二段缺名称，需补全）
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

// 动态查询给药方式：抓取行 + （inject）给草药方行注入 CAOYAOYPJF=2
function handleGeiYaoFsDongTai (json, inject) {
  let capturedRows = null
  let injected = null
  const walk = node => {
    if (Array.isArray(node)) {
      if (node.length && node[0] && typeof node[0] === 'object' && ('GEIYAOFSID' in node[0] || 'geiYaoFsId' in node[0])) {
        if (!capturedRows) capturedRows = node
        if (inject && !injected) {
          const getBz = r => r.CAOYAOFANGGYFSBZ ?? r.caoYaoFangGyFsBz
          const getMc = r => r.GEIYAOFSMC ?? r.geiYaoFsMc ?? ''
          const pool = node.filter(r => [2, '2'].includes(getBz(r)))
          const target = pool.find(r => /研粉|制膏/.test(getMc(r))) || pool.find(r => /另炖/.test(getMc(r))) || pool[0]
          if (target) {
            target.CAOYAOYPJF = 2
            injected = { id: target.GEIYAOFSID ?? target.geiYaoFsId, mc: getMc(target) }
          }
        }
        return
      }
      node.forEach(walk)
      return
    }
    if (node && typeof node === 'object') Object.values(node).forEach(walk)
  }
  walk(json)
  return { capturedRows, injected }
}

// 从给药方式行里挑免煎段：名称含“免”优先，否则挑一条非代煎/自煎的真实记录
function pickMianJianSeg (rows) {
  if (!rows || !rows.length) return null
  const getId = r => String(r.GEIYAOFSID ?? r.geiYaoFsId ?? '')
  const getMc = r => r.GEIYAOFSMC ?? r.geiYaoFsMc ?? ''
  const pool = rows.filter(r => getId(r) && !['202', '36', '201'].includes(getId(r)))
  const target = pool.find(r => /免/.test(getMc(r))) || pool.find(r => /口服/.test(getMc(r))) || pool[0]
  return target ? `${getId(target)}:${/免/.test(getMc(target)) ? getMc(target) : '免煎'}` : null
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
      if (req.resourceType() === 'xhr' || req.resourceType() === 'fetch') {
        const url = req.url()
        if (/canShu|jiChuZd|DongTaiCx|geiYaoFs|GeiYaoFs|daima|DaiMa/i.test(url)) {
          captured.allApiRequests.push({ method: req.method(), url: url.slice(0, 200), post: (req.postData() || '').slice(0, 200) })
        }
      }
    } catch (_) {}
  })

  // 接口拦截：先 fetch 真响应，按需改写后 fulfill（注意 URL 带 ?requestID，必须用正则或尾部通配）
  let runtimeMianJianSeg = injectConfig?.mianJianSeg || null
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
      if (MODE === 'inject') {
        const inj = injectDict(json)
        if (inj) captured.injections.push({ api: 'getByDaiMaLbs', injected: inj })
        return route.fulfill({ response: resp, body: JSON.stringify(json) })
      }
      return route.fulfill({ response: resp })
    } catch (e) { console.error('[route daima]', e.message); return route.continue() }
  })
  await context.route(/\/gy-jichufw\/canShuXxWh\/getList/, async route => {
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
        if (!runtimeMianJianSeg) runtimeMianJianSeg = pickMianJianSeg(captured.geiYaoFsRows)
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
  await context.route(/\/DongTaiCx\/getShuJuList/, async route => {
    try {
      // 只接管子应用（localhost:8028 代理后端）的给药方式查询；壳层 151 的请求放行
      if (!route.request().url().includes(SUBAPP_HOST)) return route.continue()
      const postData = route.request().postData() || ''
      if (!postData.includes('给药方式')) return route.continue()
      const resp = await route.fetch()
      const text = await resp.text()
      let json
      try { json = JSON.parse(text) } catch (_) { return route.fulfill({ response: resp }) }
      const { capturedRows, injected } = handleGeiYaoFsDongTai(json, MODE === 'inject')
      if (capturedRows && !captured.geiYaoFsRows) {
        captured.geiYaoFsRows = capturedRows
        captured.geiYaoFsDongTai = {
          postData: postData.slice(0, 300),
          rowCount: capturedRows.length,
          caoYaoRows: capturedRows.filter(r => [2, '2'].includes(r.CAOYAOFANGGYFSBZ ?? r.caoYaoFangGyFsBz))
            .map(r => ({ id: r.GEIYAOFSID ?? r.geiYaoFsId, mc: r.GEIYAOFSMC ?? r.geiYaoFsMc })),
          mianJianCandidates: capturedRows.filter(r => /免/.test(r.GEIYAOFSMC ?? r.geiYaoFsMc ?? ''))
            .map(r => ({ id: r.GEIYAOFSID ?? r.geiYaoFsId, mc: r.GEIYAOFSMC ?? r.geiYaoFsMc })),
          sampleKeys: Object.keys(capturedRows[0]).slice(0, 50)
        }
      }
      if (injected) captured.injections.push({ api: 'DongTaiCx/getShuJuList 给药方式', injected: { ...injected, CAOYAOYPJF: 2 } })
      return route.fulfill({ response: resp, body: JSON.stringify(json) })
    } catch (e) { console.error('[route dongtai]', e.message); return route.continue() }
  })

  const result = { mode: MODE, assertions: [] }
  try {
    await page.addInitScript(() => {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-zhuyuanysz', '//localhost:8028')
    })
    await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
    const accountInput = page.getByPlaceholder('请输入账户/账号')
    await accountInput.waitFor({ state: 'visible', timeout: 20000 })
    await accountInput.fill(username)
    await page.getByPlaceholder('请输入您的密码').fill(password)
    await sleep(1200)
    await page.evaluate(() => {
      const confirm = [...document.querySelectorAll('button')]
        .find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)
      confirm?.click()
    })
    await sleep(500)
    await page.getByPlaceholder('请选择系统').click({ force: true })
    await page.getByText('【100101】病区医生站', { exact: true }).click()
    await sleep(500)
    await page.getByRole('button', { name: '登 录' }).click()
    await sleep(12000)

    // 科室：优先 测试科室
    await page.evaluate(() => {
      try {
        const cells = [...document.querySelectorAll('div.cell')]
        const target = cells.find(el => el.textContent.trim() === '测试科室') || cells.find(el => el.textContent.trim().includes('测试'))
        if (!target) return
        const table = target.closest('.df-table')?.__vue__
        const row = table?.data?.find(item => Object.values(item).includes(target.textContent.trim()))
        if (table && row && typeof table.$parent?.handleCurrentChange === 'function') {
          table.setCurrentRow(row)
          table.$parent.handleCurrentChange(row)
          if (typeof table.$parent?.$parent?.handleConfirm === 'function') {
            table.$parent.$parent.handleConfirm()
            return
          }
        }
        target.click()
      } catch (_) {}
    })
    await sleep(3000)
    await page.evaluate(() => {
      const confirm = [...document.querySelectorAll('button')]
        .find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)
      confirm?.click()
    })
    await sleep(10000)
    await shot(page, 'zy-00-patient-list.png')

    // 病人卡片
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
    await patientFrame.waitForFunction(() => [...document.querySelectorAll('button')]
      .some(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0), null, { timeout: 30000 }).catch(() => {})
    await patientFrame.evaluate(() => {
      const confirm = [...document.querySelectorAll('button')]
        .find(b => b.innerText.trim() === '确定' && b.getBoundingClientRect().width > 0)
      confirm?.click()
    })
    await sleep(12000)
    await shot(page, 'zy-01-patient-home.png')

    // 确保在医嘱开立页
    await patientFrame.evaluate(() => {
      const tab = [...document.querySelectorAll('[role=tab], .df-tabs__item, .el-tabs__item, li, span, div')]
        .find(el => el.children.length === 0 && el.textContent.trim() === '医嘱开立' && el.getBoundingClientRect().width > 0)
      tab?.click()
    })
    await sleep(6000)

    // 打开草药弹窗（type: 0=饮片 1=颗粒 2=膏方）
    async function openCaoYaoDialog (radioLabel) {
      await patientFrame.evaluate(() => {
        const btn = [...document.querySelectorAll('.footer-button')].find(b => b.innerText.includes('草药'))
        btn?.click()
      })
      await sleep(3000)
      // 选择处方类型弹窗
      await patientFrame.evaluate(label => {
        const dialogs = [...document.querySelectorAll('.df-dialog')].filter(d => d.getBoundingClientRect().width > 0)
        const dlg = dialogs.find(d => (d.querySelector('.df-dialog__title')?.innerText || '').includes('选择处方类型'))
        if (!dlg) return
        const radio = [...dlg.querySelectorAll('.df-radio')].find(r => r.innerText.trim() === label)
        radio?.click()
      }, radioLabel)
      await sleep(500)
      await patientFrame.evaluate(() => {
        const dialogs = [...document.querySelectorAll('.df-dialog')].filter(d => d.getBoundingClientRect().width > 0)
        const dlg = dialogs.find(d => (d.querySelector('.df-dialog__title')?.innerText || '').includes('选择处方类型'))
        const ok = dlg && [...dlg.querySelectorAll('button')].find(b => b.innerText.trim() === '确定')
        ok?.click()
      })
      await sleep(10000)
    }

    async function closeCaoYaoDialog () {
      await patientFrame.evaluate(() => {
        const dialogs = [...document.querySelectorAll('.df-dialog')].filter(d => d.getBoundingClientRect().width > 0)
        const dlg = dialogs.find(d => (d.querySelector('.df-dialog__title')?.innerText || '').includes('草药处方'))
        if (!dlg) return
        const cancel = [...dlg.querySelectorAll('button')].find(b => /取消|关闭/.test(b.innerText.trim()))
        if (cancel) cancel.click()
        else dlg.querySelector('.df-dialog__close, .df-dialog__headerbtn')?.click()
      })
      await sleep(1500)
      // 确认框渲染在 iframe 文档内，需在 patientFrame 里点
      await patientFrame.evaluate(() => {
        const btn = [...document.querySelectorAll('.df-message-box button, .el-message-box button')]
          .find(b => /确\s*定/.test(b.innerText.trim()) && b.getBoundingClientRect().width > 0)
        btn?.click()
      }).catch(() => {})
      await sleep(3000)
      // 兜底：还在就点 X
      await patientFrame.evaluate(() => {
        const dialogs = [...document.querySelectorAll('.df-dialog')].filter(d => d.getBoundingClientRect().width > 0)
        const dlg = dialogs.find(d => (d.querySelector('.df-dialog__title')?.innerText || '').includes('草药处方'))
        dlg?.querySelector('.df-dialog__headerbtn')?.click()
      })
      await sleep(2000)
    }

    // 消隐 message-box（服务错误等），避免遮挡证据截图
    async function clearMsgBoxes () {
      await patientFrame.evaluate(() => {
        ;[...document.querySelectorAll('.df-message-box, .el-message-box')].forEach(box => {
          if (box.getBoundingClientRect().width <= 0) return
          const ok = [...box.querySelectorAll('button')].find(b => /确\s*定/.test(b.innerText.trim()))
          ok?.click()
        })
      }).catch(() => {})
      await sleep(800)
    }

    // 找 kaiChuFang 组件 VM（含 daiJianBz/jianFaList/disabledDaiJian）
    async function findKaiChuFang () {
      return patientFrame.evaluate(() => {
        const dialogs = [...document.querySelectorAll('.df-dialog')].filter(d => d.getBoundingClientRect().width > 0)
        const dlg = dialogs.find(d => (d.querySelector('.df-dialog__title')?.innerText || '').includes('草药处方'))
        if (!dlg) return null
        let found = null
        for (const el2 of dlg.querySelectorAll('*')) {
          const vm = el2.__vue__
          if (vm && 'disabledDaiJian' in vm && Array.isArray(vm.jianFaList)) { found = vm; break }
        }
        if (!found) {
          let el = dlg
          while (el && !el.__vue__) el = el.parentElement
          const walk = vm => {
            if (!vm || found) return
            if ('disabledDaiJian' in vm && Array.isArray(vm.jianFaList)) { found = vm; return }
            ;(vm.$children || []).forEach(walk)
          }
          walk(el?.__vue__)
        }
        if (!found) return null
        window.__kaiChuFang = found
        const cbLabel = [...dlg.querySelectorAll('.df-checkbox')].find(c => c.innerText.includes('代煎'))
        const input = cbLabel?.querySelector('input') || null
        return {
          title: dlg.querySelector('.df-dialog__title')?.innerText,
          type: found.type,
          jianFaList: found.jianFaList.map(i => ({ daiMaId: i.daiMaId, daiMaMc: i.daiMaMc, biaoZhiWei1: i.biaoZhiWei1, caoYaoYpJf: i.caoYaoYpJf })),
          jianFaId: found.formData?.jianFaId,
          jianFaMc: found.formData?.jianFaMc,
          daiJianBz: found.daiJianBz,
          disabledDaiJian: found.disabledDaiJian,
          daiJianTs: found.formData?.daiJianTs,
          canShuJianFa: found.canShuDic?.['处方_草药煎法'],
          canShuDaiJianMs: found.canShuDic?.['医嘱开立_草药代煎默认方式'],
          jianFaLy: found.canShuDic?.['草药医嘱_煎法来源'],
          checkboxDisabled: cbLabel ? cbLabel.classList.contains('is-disabled') : null,
          checkboxChecked: cbLabel ? cbLabel.classList.contains('is-checked') : null,
          inputDisabled: input ? input.disabled : null
        }
      })
    }

    // 切煎法（UI 点击下拉）
    async function selectJianFa (name) {
      await patientFrame.evaluate(() => {
        const dlg = [...document.querySelectorAll('.df-dialog')].find(d => d.getBoundingClientRect().width > 0 && (d.querySelector('.df-dialog__title')?.innerText || '').includes('草药处方'))
        const item = [...dlg.querySelectorAll('.df-form-item')].find(f => (f.querySelector('.df-form-item__label')?.innerText || '').trim() === '煎法')
        item.querySelector('.df-select')?.click()
      })
      await sleep(1200)
      const clicked = await patientFrame.evaluate(n => {
        const items = [...document.querySelectorAll('.df-select-dropdown__item')]
          .filter(li => li.getBoundingClientRect().width > 0)
        const t = items.find(li => li.innerText.trim() === n) || items.find(li => li.innerText.includes(n))
        if (t) { t.click(); return { ok: true, text: t.innerText.trim() } }
        return { ok: false, available: items.map(li => li.innerText.trim()) }
      }, name)
      await sleep(2000)
      return clicked
    }

    // ========== 饮片弹窗 ==========
    await openCaoYaoDialog('饮片')
    await shot(page, `zy-02-caoyao-yinpian-${MODE}.png`)
    const base = await findKaiChuFang()
    if (!base) throw new Error('草药弹窗(饮片)未打开或 kaiChuFang 组件未找到')
    console.log('[dialog]', JSON.stringify(base))
    result.base = base

    if (MODE === 'inject') {
      // A2: 默认煎法（饮片煎法）→ 代煎按参数默认
      const defName = base.jianFaList.find(i => i.daiMaId === base.jianFaId)?.daiMaMc || base.jianFaMc
      const isFeiJianDefault = base.jianFaList.find(i => i.daiMaId === base.jianFaId)
      const defaultIsYinPian = !([2, '2'].includes(isFeiJianDefault?.biaoZhiWei1) || [2, '2'].includes(isFeiJianDefault?.caoYaoYpJf))
      if (!defaultIsYinPian) {
        // 默认煎法正好是被注入项，先切到水煎做 A2
        await selectJianFa('水煎')
      }
      const a2 = await findKaiChuFang()
      await clearMsgBoxes()
      await shot(page, 'zy-A2-yinpian-daijian-default.png')
      result.assertions.push({
        id: 'A2',
        jianFa: a2.jianFaMc,
        daiJianBz: a2.daiJianBz,
        disabledDaiJian: a2.disabledDaiJian,
        checkboxChecked: a2.checkboxChecked,
        checkboxDisabled: a2.checkboxDisabled,
        inputDisabled: a2.inputDisabled,
        expect: '饮片煎法: 代煎按参数默认(可勾选), disabledDaiJian=false',
        pass: a2.disabledDaiJian === false && a2.inputDisabled === false
      })

      // A1: 选注入标志的非煎制煎法 → 代煎未勾且禁用
      const feiJianName = (captured.injections.find(i => i.api === 'DongTaiCx/getShuJuList 给药方式')?.injected?.mc)
        || (captured.injections.find(i => i.api === 'getByDaiMaLbs')?.injected?.daiMaMc) || '研粉'
      const sel = await selectJianFa(feiJianName)
      console.log('[selectJianFa]', JSON.stringify(sel))
      const a1 = await findKaiChuFang()
      await clearMsgBoxes()
      await shot(page, 'zy-A1-feijianzhi-daijian-disabled.png')
      result.assertions.push({
        id: 'A1',
        jianFa: a1.jianFaMc,
        selectResult: sel,
        daiJianBz: a1.daiJianBz,
        disabledDaiJian: a1.disabledDaiJian,
        daiJianTs: a1.daiJianTs,
        checkboxChecked: a1.checkboxChecked,
        checkboxDisabled: a1.checkboxDisabled,
        inputDisabled: a1.inputDisabled,
        expect: '非煎制煎法: 代煎不勾选且禁用 (daiJianBz=0, disabledDaiJian=true, input.disabled=true)',
        pass: Number(a1.daiJianBz) === 0 && a1.disabledDaiJian === true && a1.inputDisabled === true && a1.checkboxDisabled === true
      })

      // A2b: 切回水煎 → 代煎恢复默认
      await selectJianFa('水煎')
      const a2b = await findKaiChuFang()
      await clearMsgBoxes()
      await shot(page, 'zy-A2b-shuijian-restored.png')
      result.assertions.push({
        id: 'A2b',
        jianFa: a2b.jianFaMc,
        daiJianBz: a2b.daiJianBz,
        disabledDaiJian: a2b.disabledDaiJian,
        inputDisabled: a2b.inputDisabled,
        expect: '切回饮片煎法: 代煎恢复参数默认且不禁用',
        pass: a2b.disabledDaiJian === false && a2b.inputDisabled === false && Number(a2b.daiJianBz) === 1
      })

      // A3: 颗粒剂弹窗 → 代煎禁用（现状保持）
      await closeCaoYaoDialog()
      await openCaoYaoDialog('颗粒')
      await sleep(3000)
      const a3 = await findKaiChuFang()
      if (a3) {
        await clearMsgBoxes()
        await shot(page, 'zy-A3-keliji-daijian-disabled.png')
        result.assertions.push({
          id: 'A3',
          title: a3.title,
          type: a3.type,
          daiJianBz: a3.daiJianBz,
          disabledDaiJian: a3.disabledDaiJian,
          checkboxDisabled: a3.checkboxDisabled,
          inputDisabled: a3.inputDisabled,
          expect: '颗粒剂: 代煎禁用',
          pass: a3.inputDisabled === true
        })
      } else {
        result.assertions.push({ id: 'A3', pass: false, error: '颗粒剂弹窗未打开' })
      }
    }

    result.captured = captured
    result.consoleErrors = consoleErrors.slice(0, 20)
    fs.writeFileSync(path.resolve(__dirname, `result-zhuyuan-${MODE}.json`), JSON.stringify(result, null, 2))
    if (MODE === 'probe') fs.writeFileSync(PROBE_FILE, JSON.stringify({ captured }, null, 2))
    const fails = result.assertions.filter(a => a.pass === false)
    console.log(fails.length ? `ASSERT_FAIL ${JSON.stringify(fails)}` : 'ALL_OK')
  } catch (e) {
    // 失败也落盘已抓到的接口数据，便于 probe 调试
    result.error = e.message
    result.captured = captured
    result.consoleErrors = consoleErrors.slice(0, 20)
    fs.writeFileSync(path.resolve(__dirname, `result-zhuyuan-${MODE}.json`), JSON.stringify(result, null, 2))
    if (MODE === 'probe') fs.writeFileSync(PROBE_FILE, JSON.stringify({ captured }, null, 2))
    await shot(page, 'zy-99-error.png').catch(() => {})
    throw e
  } finally {
    await context.close()
  }
})().catch(e => { console.error(e.stack || e.message); process.exitCode = 1 })
