/* eslint-disable */
// DFHIS-33201 重开修复验证（151 壳 + devDebug 本地子应用）。
// 真实登录、真实患者、真实三级权限接口返回（只延迟、不改写），在新旧两份前端包上跑同一流程做对照：
//   场景一（竞态）：权限接口响应被扣住期间，无权限医生能否打开并修改他人开立的证明、未保存内容是否进入打印稿；
//   场景二（旧缓存）：子应用共享权限缓存里留着「允许」时重新进入页面，是否按最新权限判定。
// 运行：
//   NODE_PATH=<playwright-core 所在 node_modules> PORT=8020 LABEL=fix  EXPECT=fixed  node scripts/e2e-reopen-shell.js
//   NODE_PATH=<playwright-core 所在 node_modules> PORT=8021 LABEL=base EXPECT=defect node scripts/e2e-reopen-shell.js
// 改写说明：151 环境里现有证明都是登录账号本人开立的，列表接口返回里的开单医生统一改写为「其他人」（仅此一处改写）。
const { chromium } = require('playwright-core')
const path = require('path')
const fs = require('fs')

const OUT = path.join(__dirname, '..', 'e2e')
const SHOTS = path.join(OUT, 'shots')
fs.mkdirSync(SHOTS, { recursive: true })

const KEEPER = require('../../_portable_e2e_env.cjs').resolveSkillPath('dfhis-e2e-reuse/scripts/DFHIS-32077/e2e/e2e-v2.js')
const keeper = fs.readFileSync(KEEPER, 'utf8')
function fromKeeper (re, label) {
  const m = re.exec(keeper)
  if (!m) throw new Error('无法从 DFHIS-32077 复用脚本中提取 ' + label)
  return m[1]
}
const QX_ROUTE = fromKeeper(/page\.route\('(\*\*\/quanXianGl\/[^']+)'/, '三级权限接口')
const LIST_ROUTE = fromKeeper(/page\.route\('(\*\*\/getListYiLiaoZmsByConditions[^']*)'/, '证明列表接口')
const ACCOUNT = fromKeeper(/请输入账户\/账号"\]', '([^']+)'/, '登录账号')
const QX_KEY = fromKeeper(/const QX = '([^']+)'/, '三级权限名称')
const OWNER_FIELD = fromKeeper(/idx === 0 \? \{ \.\.\.row, (\w+):/, '开单医生字段')
const PATIENT_A = process.env.PATIENT || fromKeeper(/setter\.call\(input, '([^']+)'\)/, '患者一姓名')
const REWRITE_OWNER = process.env.NO_REWRITE !== '1' // NO_REWRITE=1：不改写开单医生，直接用库里其他医生开立的证明
const OTHER_DOCTOR = 'OTHER-DOCTOR'
const DEPARTMENTS = ['皮肤科门诊', '康复科门诊'] // 优先登录到该患者的就诊科室，病人列表默认范围即可见

const PORT = Number(process.env.PORT || 8020)
const LABEL = process.env.LABEL || 'fix'
const EXPECT = process.env.EXPECT || 'fixed'
// EXPECT=allowed-control：阳性对照，把权限接口改写为「有权限」（仅此模式），证明修复包不会把所有人锁成只读
const ALLOWED_CONTROL = EXPECT === 'allowed-control'
const SHELL = 'http://192.168.1.151:8015'
const SUBAPP = 'df-web-menzhenysz'
const MARK = 'PROBE'
const wait = (ms) => new Promise(r => setTimeout(r, ms))

function envValue (name) {
  const env = fs.readFileSync(path.join(process.env.HOME, '.dfhis-e2e-env'), 'utf8')
  const line = env.split('\n').find(l => l.trim().startsWith(name + '='))
  if (!line) throw new Error('缺少环境变量 ' + name)
  return line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')
}
const PASSWORD = envValue('DFHIS_PASSWORD')

const report = { label: LABEL, expect: EXPECT, port: PORT, permission: [], lists: [], phases: {} }
let hold = null // 非空时扣住三级权限接口的真实响应，直到 resolve

async function installRoutes (page) {
  await page.route(QX_ROUTE, async route => {
    const req = route.request()
    let body = ''
    try { body = req.postData() || '' } catch (e) {}
    if (!decodeURIComponent(req.url() + ' ' + body).includes(QX_KEY)) { await route.continue(); return }
    const entry = { at: Date.now() }
    report.permission.push(entry)
    if (hold) { entry.held = true; await hold.promise; entry.released = Date.now() }
    let res = null
    let json = null
    if (ALLOWED_CONTROL) {
      json = { returnCode: 1, returnData: '1' }
      entry.injected = true
    } else {
      res = await route.fetch()
      try { json = await res.json() } catch (e) {}
    }
    entry.status = res ? res.status() : 200
    entry.returnCode = json ? json.returnCode : null
    entry.returnData = json ? json.returnData : null
    entry.returnDataType = json ? typeof json.returnData : null
    entry.done = Date.now()
    if (json) await route.fulfill({ status: entry.status, contentType: 'application/json', body: JSON.stringify(json) })
    else await route.fulfill({ response: res })
  })
  await page.route(LIST_ROUTE, async route => {
    const res = await route.fetch()
    let json = null
    try { json = await res.json() } catch (e) {}
    if (json && Array.isArray(json.returnData)) {
      report.lists.push({
        at: Date.now(),
        rows: json.returnData.length,
        authors: [...new Set(json.returnData.map(r => String(r[OWNER_FIELD])))],
        items: json.returnData.map((r, idx) => ({ idx, approved: [1, '1'].includes(r.shenHeBz), signed: Boolean(r.shenQianRen), visit: r.jiuZhenId }))
      })
      if (REWRITE_OWNER) json.returnData = json.returnData.map(row => ({ ...row, [OWNER_FIELD]: OTHER_DOCTOR }))
      await route.fulfill({ status: res.status(), contentType: 'application/json', body: JSON.stringify(json) })
    } else {
      await route.fulfill({ response: res })
    }
  })
}

async function clearToasts (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .df-message').forEach(el => el.remove())
  })
}

// 账号/密码框用原生 setter 写入：直接键入会与登录页的绑定互相覆盖
async function setInput (page, placeholder, value) {
  return page.evaluate(({ ph, value }) => {
    const el = Array.from(document.querySelectorAll('input')).find(i => i.placeholder === ph)
    if (!el) return false
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, value)
    ;['input', 'change', 'blur'].forEach(t => el.dispatchEvent(new Event(t, { bubbles: true })))
    return el.value === value
  }, { ph: placeholder, value })
}

async function pickDepartment (page) {
  for (let i = 0; i < 3; i++) {
    if (!(await page.evaluate(() => (document.body.innerText || '').includes('选择科室')))) break
    const picked = await page.evaluate((names) => {
      const leafOf = (text) => {
        const t = Array.from(document.querySelectorAll('span, div, p, li')).filter(el => (el.innerText || '').trim() === text && el.offsetParent !== null)
        return t[t.length - 1]
      }
      for (const n of names) {
        const el = leafOf(n)
        if (el) { el.click(); return n }
      }
      return null
    }, DEPARTMENTS)
    await wait(800)
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('button')).find(el => (el.innerText || '').trim() === '确定' && el.offsetParent !== null)
      if (b) b.click()
    })
    await wait(6000)
    if (picked) { report.department = picked; return picked }
  }
  return null
}

async function loginToPatientList (page) {
  await page.goto(SHELL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.evaluate(({ SUBAPP, PORT }) => {
    sessionStorage.setItem('devDebug', 'test')
    sessionStorage.setItem(SUBAPP, `//localhost:${PORT}`)
  }, { SUBAPP, PORT })
  await page.goto(SHELL + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input.form-input[placeholder="请输入账户/账号"]', { timeout: 30000 })
  await setInput(page, '请输入账户/账号', ACCOUNT)
  await setInput(page, '请输入您的密码', PASSWORD)
  await wait(1500)
  await clearToasts(page)
  // 选系统：下拉或抽屉两种形态，轮询并重复点开
  let picked = false
  for (let i = 0; i < 45 && !picked; i++) {
    await page.waitForTimeout(700)
    const dd = page.locator('.el-select-dropdown:visible li').filter({ hasText: '门诊医生站' }).first()
    if (await dd.count()) { await dd.click().catch(() => {}); picked = true; break }
    const item = page.locator('.applicationPop .app-item:visible').filter({ hasText: '门诊医生站' }).first()
    if (await item.count()) { await item.click().catch(() => {}); picked = true; break }
    if (i % 3 === 2) {
      await clearToasts(page)
      await page.getByPlaceholder('请选择系统').click({ force: true, timeout: 5000 }).catch(() => {})
    }
  }
  if (!picked) throw new Error('未能选择门诊医生站系统')
  await wait(800)
  await clearToasts(page)
  await page.getByRole('button', { name: /登\s*录/ }).click({ force: true, timeout: 15000 }).catch(async () => {
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('button')).find(el => /登\s*录/.test((el.innerText || '').trim()) && el.offsetParent !== null)
      if (b) b.click()
    })
  })
  await wait(6000)
  await pickDepartment(page)
  if (!page.url().includes('mzBingRenLb')) {
    await page.goto(SHELL + '/apps/04/mzBingRenLb', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {})
    await wait(8000)
  }
  await pickDepartment(page)
  for (let i = 0; i < 30; i++) {
    if (await page.getByRole('button', { name: '诊间挂号' }).isVisible().catch(() => false)) break
    await page.waitForTimeout(1000)
  }
  await page.waitForFunction(() => (document.body.innerText || '').includes('病人姓名'), { timeout: 30000 }).catch(() => {})
  await wait(2000)
  report.source = await page.evaluate((PORT) => {
    const names = performance.getEntriesByType('resource').map(e => e.name)
    return {
      local: names.filter(n => n.includes(':' + PORT)).length,
      shellApp: names.filter(n => /192\.168\.1\.151.*\/apps\/04\//.test(n)).length
    }
  }, PORT)
  console.log('LIST_URL:', page.url(), 'SOURCE:', JSON.stringify(report.source), 'DEPARTMENT:', report.department)
}

// 往子应用（而非壳）的 Vuex 写入共享三级权限缓存
async function commitQx (page, value) {
  return page.evaluate(({ QX, value }) => {
    const vms = Array.from(document.querySelectorAll('*')).map(e => e.__vue__).filter(Boolean)
    const page = vms.find(v => typeof v.initFeiBenRenKaiLiQx === 'function')
    const store = page && page.$store
    if (!store) return { ok: false }
    const cur = (store.state.config.sanJiQxList || []).filter(q => q.key !== QX)
    store.commit('config/SET_SAN_JI_QUAN_XIAN_LIST', cur.concat([{ key: QX, value }]))
    const mine = (store.state.config.sanJiQxList || []).filter(q => q.key === QX).map(q => q.value)
    return { ok: true, mine, others: store.state.config.sanJiQxList.length - mine.length }
  }, { QX: QX_KEY, value })
}

async function setStatus (page, text, want) {
  return page.evaluate(({ text, want }) => {
    const cands = Array.from(document.querySelectorAll('label')).filter(el => (el.innerText || '').trim() === text)
    const el = cands[cands.length - 1]
    if (!el) return { ok: false }
    const input = el.querySelector('input')
    const isChecked = String(el.className).includes('is-checked') || Boolean(input && input.checked)
    if (isChecked === want) return { ok: true, already: true }
    if (input) input.click()
    el.click()
    return { ok: true, clicked: true }
  }, { text, want })
}

// 单选（本人/科室/全院）：返回 是否已选中；该项未渲染时返回 null
async function setRadio (page, text) {
  return page.evaluate((text) => {
    const labels = Array.from(document.querySelectorAll('label')).filter(el => (el.innerText || '').trim() === text && el.offsetParent !== null)
    const el = labels[labels.length - 1]
    if (!el) return null
    if (String(el.className).includes('is-checked')) return true
    const input = el.querySelector('input')
    if (input) input.click()
    el.click()
    return String(el.className).includes('is-checked')
  }, text)
}

async function visibleRows (page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('.dx-data-row')).filter(el => el.offsetParent !== null && !(el.innerText || '').includes('就诊状态')).length)
}

async function clickTab (page, text) {
  return page.evaluate((text) => {
    const all = Array.from(document.querySelectorAll('span, div, li, a'))
    const targets = all.filter(el => (el.innerText || '').trim() === text && el.children.length === 0 && el.offsetParent !== null)
    const target = targets[targets.length - 1]
    if (!target) return { ok: false }
    target.click()
    return { ok: true }
  }, text)
}

async function handleJieZhenDialogs (page) {
  const out = []
  for (let i = 0; i < 8; i++) {
    const acted = await page.evaluate(() => {
      const vis = el => !!(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none')
      const dialogs = Array.from(document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper, .df-message-box__wrapper')).filter(vis)
      for (const d of dialogs) {
        const txt = d.innerText || ''
        if (txt.includes('医保类型')) {
          const b = Array.from(d.querySelectorAll('button')).find(x => (x.innerText || '').trim() === '取消')
          if (b) { b.click(); return 'cancel-medical' }
        }
        if (/是否继续|确定继续|预检|继续接诊/.test(txt)) {
          const b = Array.from(d.querySelectorAll('button')).find(x => (x.innerText || '').trim() === '确定')
          if (b) { b.click(); return 'confirm' }
        }
      }
      return null
    })
    if (!acted) break
    out.push(acted)
    await wait(2000)
  }
  return out
}

// 已完成患者双击行 = 仅查看，不走接诊锚点/业务锁
async function planOpenRow (page, rowIdx, name) {
  return page.evaluate(({ preferIdx, name }) => {
    const rows = Array.from(document.querySelectorAll('.dx-data-row')).filter(el => el.offsetParent !== null && !(el.innerText || '').includes('就诊状态'))
    const texts = rows.map((el, i) => ({ i, text: (el.innerText || '').replace(/\n+/g, ' ').trim() }))
    const matches = name ? texts.filter(r => r.text.includes(name)) : []
    const rowIdx = matches.length ? matches[Math.min(preferIdx, matches.length - 1)].i : Math.max(0, Math.min(preferIdx, rows.length - 1))
    const rowEl = rows[rowIdx]
    if (!rowEl) return { ok: false, rows: rows.length }
    rowEl.scrollIntoView({ block: 'center', inline: 'nearest' })
    let nameX = null
    for (const c of Array.from(document.querySelectorAll('.dx-header-row td, .dx-header-row .dx-cell, th'))) {
      if ((c.innerText || '').includes('病人姓名')) { nameX = c.getBoundingClientRect().x + Math.min(30, c.getBoundingClientRect().width / 2); break }
    }
    const r = rowEl.getBoundingClientRect()
    return { ok: true, rows: rows.length, rowIdx, nameX: nameX || (r.x + 320), y: r.y + r.height / 2 }
  }, { preferIdx: rowIdx, name })
}

async function openRow (page, rowIdx, name) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const plan = await planOpenRow(page, rowIdx, name)
    if (!plan.ok) return { ok: false }
    await clearToasts(page)
    await page.evaluate(({ name, occurrence }) => {
      const rows = Array.from(document.querySelectorAll('.dx-data-row')).filter(el => el.offsetParent !== null && !(el.innerText || '').includes('就诊状态'))
      const matches = rows.filter(el => (el.innerText || '').includes(name))
      const el = matches.length ? matches[Math.min(occurrence, matches.length - 1)] : rows[Math.min(occurrence, rows.length - 1)]
      if (el) el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    }, { name, occurrence: plan.rowIdx })
    await wait(3500)
    await handleJieZhenDialogs(page)
    await wait(3500)
    let opened = await page.evaluate(() => !location.pathname.includes('mzBingRenLb'))
    if (!opened) {
      const plan2 = await planOpenRow(page, plan.rowIdx, name)
      if (plan2.ok) await page.mouse.dblclick(plan2.nameX, plan2.y)
      await wait(3500)
      await handleJieZhenDialogs(page)
      await wait(3500)
      opened = await page.evaluate(() => !location.pathname.includes('mzBingRenLb'))
    }
    if (opened) return { ok: true }
  }
  return { ok: false }
}

const patientVisible = (page, name) => page.evaluate((name) => Array.from(document.querySelectorAll('.dx-data-row')).some(el => el.offsetParent && (el.innerText || '').includes(name)), name)

async function searchPatient (page, name) {
  if (await patientVisible(page, name)) return true
  await page.evaluate((name) => {
    const bar = Array.from(document.querySelectorAll('.df-search-bar-item')).find(el => (el.innerText || '').includes('病人姓名'))
    const input = bar && bar.querySelector('input')
    if (!input) return
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, name)
    ;['input', 'change'].forEach(t => input.dispatchEvent(new Event(t, { bubbles: true })))
  }, name)
  await page.keyboard.press('Enter').catch(() => {})
  await page.waitForFunction((name) => Array.from(document.querySelectorAll('.dx-data-row')).some(el => el.offsetParent && (el.innerText || '').includes(name)), name, { timeout: 8000 }).catch(() => {})
  return patientVisible(page, name)
}

// 病人列表重新挂载后会回到默认筛选（只看未就诊），每次回到列表都重新勾选
async function applyListFilters (page) {
  for (const lb of ['未就诊', '保留中', '检查中', '已完成']) {
    await setStatus(page, lb, true)
    await wait(600)
  }
}

async function backToList (page) {
  await page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('.df-tabs__item, .portal-tab-item, [role="tab"]')).filter(el => (el.innerText || '').includes('病人列表'))
    const t = tabs[tabs.length - 1]
    if (t) t.click()
  })
  await wait(4000)
  if (!(await page.evaluate(() => location.pathname.includes('mzBingRenLb')))) {
    await clickTab(page, '病人列表')
    await wait(4000)
  }
  return page.evaluate(() => location.pathname.includes('mzBingRenLb'))
}

// 进入某患者的 开立证明 页。查询范围依次尝试：当前范围 -> 全院 -> 科室 -> 本人；都不行时重新进入病人列表再试一轮
async function enterCertificatePage (page, name, occurrence) {
  if (!(await backToList(page))) return { ok: false, reason: '未能回到病人列表' }
  await applyListFilters(page)
  // 列表页初始化完成后才会出现查询范围单选
  await page.waitForFunction(() => Array.from(document.querySelectorAll('label')).some(el => (el.innerText || '').trim() === '本人' && el.offsetParent !== null), null, { timeout: 30000 }).catch(() => {})
  await wait(2000)
  let found = false
  const tries = []
  for (let round = 0; round < 2 && !found; round++) {
    if (round) {
      await page.goto(SHELL + '/apps/04/mzBingRenLb', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {})
      await wait(8000)
      await pickDepartment(page)
      await applyListFilters(page)
      await wait(3000)
    }
    for (const scope of [null, '全院', '科室', '本人']) {
      if (scope) {
        const state = await setRadio(page, scope)
        if (!state) { tries.push(scope + ':未渲染'); continue }
        await wait(2000)
      }
      found = await searchPatient(page, name)
      tries.push((scope || '当前') + ':' + (found ? '命中' : '未见'))
      if (found) break
    }
  }
  ;(report.scopeTries = report.scopeTries || []).push(tries)
  console.log('SCOPE_TRIES:', JSON.stringify(tries))
  if (!found) return { ok: false, reason: '患者不在列表', tries }
  const open = await openRow(page, occurrence, name)
  if (!open.ok) return { ok: false, reason: '患者未能打开', tries }
  await clickTab(page, '开立证明')
  await wait(3000)
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.dx-data-row')).some(el => el.offsetParent !== null && !(el.innerText || '').includes('就诊状态')), null, { timeout: 25000 }).catch(() => {})
  return { ok: true, tries }
}

// 关闭患者页签，使该患者的页面实例销毁；再次打开时会重新初始化
async function closePatientTab (page, name) {
  const tab = page.locator('.portal-tab-item:visible, .df-tabs__item:visible').filter({ hasText: name }).first()
  if (!(await tab.count())) return { ok: false, reason: '未找到患者页签' }
  await tab.hover()
  await wait(500)
  const closed = await tab.evaluate((el) => {
    const icon = Array.from(el.querySelectorAll('i, span, a')).find(x => /close|guanbi/i.test(String(x.className)) && x.offsetParent !== null)
    if (!icon) return null
    icon.click()
    return 'icon'
  })
  if (!closed) return { ok: false, reason: '页签上没有关闭按钮' }
  await wait(1500)
  await handleJieZhenDialogs(page)
  await wait(2500)
  return { ok: !(await tab.count().catch(() => false)), closed }
}

// 要验证的那一行：未审核、未审签（否则只读来自审核/审签，与权限无关）
function editableRowIdx () {
  const list = [...report.lists].reverse().find(l => l.items && l.items.length)
  const hit = list && list.items.find(it => it.approved === false && it.signed === false)
  return hit ? hit.idx : 0
}

async function pageState (page) {
  return page.evaluate(({ MARK }) => {
    const vms = Array.from(document.querySelectorAll('*')).map(e => e.__vue__).filter(Boolean)
    const page = vms.find(v => typeof v.initFeiBenRenKaiLiQx === 'function')
    const preview = vms.find(v => v.editor && typeof v.validateRequiredFields === 'function')
    const btns = Array.from(document.querySelectorAll('button'))
      .filter(el => el.offsetParent !== null)
      .map(el => ({ text: (el.innerText || '').replace(/\s+/g, ''), disabled: !!el.disabled || String(el.className).includes('is-disabled') }))
      .filter(b => ['新增', '完成', '审签', '删除', '打印'].includes(b.text))
    const doc = preview ? String(preview.editor.document.getText() || '') : ''
    const row = page && page.currentRow
    const ownerKey = row && Object.keys(row).find(k => k.toUpperCase() === 'KAIDANYS')
    return {
      url: location.pathname,
      instance: page ? page._uid : null,
      inert: !!(page && page.$el && page.$el.hasAttribute && page.$el.hasAttribute('inert')),
      checkingPermission: page ? page.checkingPermission : null,
      pageBusy: page ? page.pageBusy : undefined,
      permissionValue: page ? page.permissionValue : undefined,
      currentAuthorIsOther: !!(row && ownerKey && row[ownerKey] && page && row[ownerKey] !== page.curYongHuId),
      currentApproved: !!(row && [1, '1'].includes(row.shenHeBz)),
      currentSigned: !!(row && row.shenQianRen),
      rows: Array.from(document.querySelectorAll('.dx-data-row')).filter(el => el.offsetParent !== null && !(el.innerText || '').includes('就诊状态')).length,
      editorFound: !!preview,
      readOnly: preview ? preview.editor.readOnly : null,
      docLength: doc.replace(/\s+/g, ' ').trim().length,
      docHasMark: doc.includes(MARK),
      buttons: Object.fromEntries(btns.map(b => [b.text, b.disabled]))
    }
  }, { MARK })
}

// 真实鼠标点行是触发选行装文书的必要条件
async function selectCertRow (page, idx) {
  const pt = await page.evaluate((idx) => {
    const rows = Array.from(document.querySelectorAll('.dx-data-row')).filter(el => el.offsetParent !== null && !(el.innerText || '').includes('就诊状态'))
    const el = rows[Math.min(idx, rows.length - 1)]
    if (!el) return { ok: false, rows: rows.length }
    el.scrollIntoView({ block: 'center', inline: 'nearest' })
    const r = el.getBoundingClientRect()
    return { ok: true, x: r.x + 60, y: r.y + r.height / 2, rows: rows.length }
  }, idx)
  if (pt.ok) await page.mouse.click(pt.x, pt.y)
  return pt
}

// 像医生一样在模板里打字：光标依次放到正文的一批位置（覆盖全文），键盘输入标记，记录哪些位置接受了输入。
// 不能用控件 API 直接写正文：只读时 API 仍能写入，不代表用户能否输入。
const PREVIEW_FINDER = "const vms = Array.from(document.querySelectorAll('*')).map(e => e.__vue__).filter(Boolean); return vms.find(v => v.editor && typeof v.validateRequiredFields === 'function')"
async function typeMark (page) {
  const attempts = []
  const len = await page.evaluate((finder) => {
    const preview = new Function(finder)()
    return preview ? preview.editor.document.length : null
  }, PREVIEW_FINDER)
  if (len === null) return { ok: false, attempts }
  const countMarks = () => page.evaluate(({ finder, MARK }) => {
    const preview = new Function(finder)()
    return preview ? String(preview.editor.document.getText()).split(MARK).length - 1 : 0
  }, { finder: PREVIEW_FINDER, MARK })
  const base = await countMarks()
  for (let pos = 0; pos <= Math.max(0, len - 1); pos += 17) {
    const placed = await page.evaluate(({ finder, pos }) => {
      const preview = new Function(finder)()
      if (!preview) return false
      preview.editor.focus()
      preview.editor.selection.setSelection(pos)
      return true
    }, { finder: PREVIEW_FINDER, pos })
    if (!placed) return { ok: false, attempts }
    await wait(300)
    await page.keyboard.type(MARK, { delay: 60 })
    await wait(700)
    const marks = await countMarks()
    attempts.push({ pos, inserted: marks > base, marks })
    if (attempts.filter(a => a.inserted).length >= 2) break
  }
  return { ok: true, attempts }
}
const inserted = typing => Boolean(typing && typing.ok && typing.attempts.some(a => a.inserted))
// 只读成立：整篇扫描过（至少 20 个位置）且没有任何位置接受输入
const lockedTyping = typing => Boolean(typing && typing.ok && typing.attempts.length >= 20 && !inserted(typing))

// 打印稿：走客户端（Launcher）打印分支的真实取数 getPreviewHtmlAsync(editor)，仅把最终送打印的 html 截留下来
async function capturePrint (page) {
  return page.evaluate(async (MARK) => {
    const vms = Array.from(document.querySelectorAll('*')).map(e => e.__vue__).filter(Boolean)
    const page = vms.find(v => typeof v.initFeiBenRenKaiLiQx === 'function')
    const preview = vms.find(v => v.editor && typeof v.validateRequiredFields === 'function')
    if (!page || !preview) return { ok: false, reason: 'page or preview not found' }
    if (!preview.validateRequiredFields()) return { ok: false, reason: '模板必填项校验未通过' }
    const captured = {}
    const launcherBefore = window.chrome.isDfHisLauncherStart
    window.chrome.isDfHisLauncherStart = true
    Object.defineProperty(preview, '$yewugymk', { configurable: true, writable: true, value: Object.assign({}, preview.$yewugymk, { pdfDfPrint: d => { captured.html = d.htmlContent } }) })
    try {
      page.print()
      for (let i = 0; i < 60 && !captured.html; i++) await new Promise(r => setTimeout(r, 500))
    } finally {
      window.chrome.isDfHisLauncherStart = launcherBefore
      delete preview.$yewugymk
    }
    if (!captured.html) return { ok: false, reason: '未取得打印稿' }
    const text = new DOMParser().parseFromString(captured.html, 'text/html').body.textContent.replace(/\s+/g, ' ').trim()
    const doc = String(preview.editor.document.getText() || '').replace(/\s+/g, ' ').trim()
    let hash = 0
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0
    return { ok: true, hasMark: text.includes(MARK), length: text.length, docLength: doc.length, hash }
  }, MARK)
}

async function reloadIntoCertificatePage (page) {
  const before = report.permission.length
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {})
  for (let i = 0; i < 90 && report.permission.length === before; i++) await wait(1000)
  await pickDepartment(page)
  return report.permission.length > before
}

// 仅标定用：在同一份文书上试几种「像医生一样打字」的方式，看哪一种能进入正文（标记文字不落盘，只看正文里是否出现）
const brief = st => st && ({ url: st.url, rows: st.rows, inert: st.inert, readOnly: st.readOnly, docLength: st.docLength, other: st.currentAuthorIsOther, signed: st.currentSigned, approved: st.currentApproved, buttons: st.buttons })

async function main () {
  const context = await chromium.launchPersistentContext(path.join(SHOTS, '.profile-33201-reopen-' + LABEL + '-' + Date.now()), {
    channel: 'chrome', headless: true, viewport: { width: 1680, height: 980 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-sandbox']
  })
  const page = context.pages()[0] || await context.newPage()
  page.on('dialog', d => d.accept().catch(() => {}))
  await installRoutes(page)
  const pass = []
  const fail = []
  const chk = (cond, msg) => (cond ? pass : fail).push(msg)
  try {
    await loginToPatientList(page)

    // 先在不扣响应的情况下确认：患者一的 开立证明 页有证明数据
    let ready = false
    for (let occ = 0; occ < 6 && !ready; occ++) {
      const entered = await enterCertificatePage(page, PATIENT_A, occ)
      console.log('PATIENT_A_ENTER_' + occ + ':', JSON.stringify(entered))
      if (!entered.ok) break
      ready = (await visibleRows(page)) > 0
    }
    if (!ready) throw new Error('患者一的 开立证明 页没有证明数据')

    // ---- 阳性对照（仅 EXPECT=allowed-control）：有权限时同一份他人证明必须可编辑 ----
    if (ALLOWED_CONTROL) {
      const c = {}
      await selectCertRow(page, editableRowIdx())
      await wait(8000)
      c.opened = await pageState(page)
      c.typing = await typeMark(page)
      c.final = await pageState(page)
      c.print = await capturePrint(page)
      await page.screenshot({ path: path.join(SHOTS, `R-${LABEL}-allowed-control.png`) })
      report.phases.allowedControl = c
      const targetOk = st => st.currentAuthorIsOther === true && st.currentSigned === false && st.currentApproved === false
      chk(report.source && report.source.local > 0, '前置：门诊医生站子应用由本地验证包提供')
      chk(targetOk(c.final), '前置：被验证的证明为他人开立且未审核、未审签')
      chk(c.opened.readOnly === false, '阳性对照（权限改写为有权限）：同一份他人证明可编辑')
      chk(inserted(c.typing), '阳性对照（权限改写为有权限）：键盘输入进入正文')
      chk(c.final.buttons.完成 !== true && c.final.buttons.打印 !== true, '阳性对照（权限改写为有权限）：完成、打印可用')
      chk(c.print.ok && c.print.hasMark === true, '阳性对照（权限改写为有权限）：未保存内容进入打印稿（有权限时的既有行为）')
      report.pass = pass
      report.fail = fail
      console.log('ALLOWED_CONTROL:', JSON.stringify({ opened: brief(c.opened), typed: inserted(c.typing), final: brief(c.final), print: c.print }))
      return
    }


    // ---- 场景一：权限响应被扣住 ----
    const armed = {}
    armed.promise = new Promise(r => { armed.resolve = r })
    hold = armed
    const s1 = { requested: await reloadIntoCertificatePage(page) }
    await wait(8000)
    const last = report.permission.filter(p => p.held).pop() || {}
    s1.held = !!last.held
    s1.during = await pageState(page)
    await page.screenshot({ path: path.join(SHOTS, `R-${LABEL}-1-before-permission.png`) })
    // 权限未明时的操作：点行、在模板里打字
    await selectCertRow(page, editableRowIdx())
    await wait(6000)
    s1.typingBeforePermission = await typeMark(page)
    s1.afterClick = await pageState(page)
    hold.resolve()
    hold = null
    await wait(9000)
    s1.afterPermission = await pageState(page)
    if (s1.afterPermission.docLength === 0 || s1.afterPermission.currentSigned || s1.afterPermission.currentApproved) {
      await selectCertRow(page, editableRowIdx())
      await wait(8000)
      s1.afterPermission = await pageState(page)
    }
    s1.targetRow = ((report.lists[report.lists.length - 1] || {}).items || [])[editableRowIdx()] || null
    s1.printSaved = await capturePrint(page)
    s1.typingAfterPermission = await typeMark(page)
    s1.final = await pageState(page)
    s1.print = await capturePrint(page)
    s1.printUnchanged = Boolean(s1.printSaved.ok && s1.print.ok && s1.printSaved.hash === s1.print.hash)
    await page.screenshot({ path: path.join(SHOTS, `R-${LABEL}-2-after-permission.png`) })
    report.phases.race = s1
    console.log('RACE:', JSON.stringify({ requested: s1.requested, held: s1.held, targetRow: s1.targetRow, during: brief(s1.during), typedBefore: inserted(s1.typingBeforePermission), afterClick: brief(s1.afterClick), typedAfter: inserted(s1.typingAfterPermission), final: brief(s1.final), printUnchanged: s1.printUnchanged, print: s1.print }))

    // ---- 场景二：共享缓存里留着「允许」时重新进入页面 ----
    // 151 现有证明集中在同一位患者身上：关闭其页签得到全新页面实例，再按「旧缓存为允许」重新进入
    const s2 = { seeded: await commitQx(page, true), instanceBefore: s1.final.instance }
    s2.closed = await closePatientTab(page, PATIENT_A)
    if (s2.closed.ok) {
      const before = report.permission.length
      s2.entered = await enterCertificatePage(page, PATIENT_A, 0)
      await wait(9000)
      s2.requestsDuringEntry = report.permission.length - before
      s2.during = await pageState(page)
      s2.sameInstance = s2.during.instance === s2.instanceBefore
      if (s2.during.rows > 0 && (s2.during.docLength === 0 || s2.during.currentSigned || s2.during.currentApproved)) {
        await selectCertRow(page, editableRowIdx())
        await wait(8000)
      }
      s2.during = await pageState(page)
      s2.printSaved = await capturePrint(page)
      s2.typing = await typeMark(page)
      s2.final = await pageState(page)
      if (s2.final.docLength > 0) s2.print = await capturePrint(page)
      s2.printUnchanged = Boolean(s2.printSaved && s2.printSaved.ok && s2.print && s2.print.ok && s2.printSaved.hash === s2.print.hash)
    }
    await page.screenshot({ path: path.join(SHOTS, `R-${LABEL}-3-stale-allow.png`) })
    report.phases.stale = s2
    console.log('STALE:', JSON.stringify({ seeded: s2.seeded, closed: s2.closed, entered: s2.entered, requests: s2.requestsDuringEntry, sameInstance: s2.sameInstance, during: brief(s2.during), typed: inserted(s2.typing), final: brief(s2.final), printUnchanged: s2.printUnchanged, print: s2.print }))

    const denied = ![true, 1, '1'].includes(last.returnData)
    report.permissionSummary = { count: report.permission.length, last: { status: last.status, returnCode: last.returnCode, returnData: last.returnData, type: last.returnDataType, held: !!last.held }, denied }
    const targetOk = st => st.currentAuthorIsOther === true && st.currentSigned === false && st.currentApproved === false
    const sourceOk = report.source && report.source.local > 0 && report.source.shellApp === 0
    const staleValid = s2.closed.ok && s2.entered.ok && !s2.sameInstance && targetOk(s2.final)
    if (EXPECT === 'fixed') {
      chk(sourceOk, '前置：门诊医生站子应用由本地验证包提供')
      chk(denied, '前置：登录账号的三级权限接口真实返回为无权限')
      chk(s1.requested && s1.held, '前置：进入开立证明页时发出了三级权限请求并被扣住')
      chk(targetOk(s1.final), '前置：被验证的证明为他人开立且未审核、未审签')
      chk(s1.during.inert === true, '权限未返回时整页不可操作（inert）')
      chk(s1.during.rows === 0, '权限未返回时证明列表不出现')
      chk(!inserted(s1.typingBeforePermission), '权限未返回时点击行、打字都不产生可编辑文书')
      chk(s1.afterPermission.rows > 0, '权限返回后证明列表出现')
      chk(s1.final.readOnly === true && lockedTyping(s1.typingAfterPermission), '无权限：他人开立的证明只读，在全文各处打字都不改变内容')
      chk(s1.final.buttons.完成 === true && s1.final.buttons.删除 === true, '无权限：完成、删除 禁用')
      chk(s1.final.buttons.打印 !== true, '无权限：打印 仍可用')
      chk(s1.print.ok && s1.print.hasMark === false && s1.printUnchanged === true, '无权限：打印稿只含已保存内容')
      if (!staleValid) {
        report.staleSkipped = '旧缓存场景未成立（页签未能关闭、患者未重新打开、页面实例被复用或目标行不符）'
      } else {
        chk(s2.seeded.ok && s2.seeded.mine.length === 1 && s2.seeded.mine[0] === true, '前置：子应用共享权限缓存已置为允许')
        chk(s2.requestsDuringEntry >= 1 && s2.final.readOnly === true && lockedTyping(s2.typing), '旧缓存为允许：重新进入页面按最新权限判定为只读，全文各处打字都不改变内容')
        chk(s2.print && s2.print.ok && s2.print.hasMark === false && s2.printUnchanged === true, '旧缓存为允许：打印稿只含已保存内容')
      }
    } else {
      chk(sourceOk, '前置：门诊医生站子应用由本地对照包提供')
      chk(denied, '前置：登录账号的三级权限接口真实返回为无权限')
      chk(targetOk(s1.afterClick), '前置：被验证的证明为他人开立且未审核、未审签')
      chk(s1.during.rows > 0, '旧包：权限未返回时证明列表已出现')
      chk(s1.afterClick.readOnly === false && inserted(s1.typingBeforePermission), '旧包：权限未返回时即可打开并修改他人证明')
      chk(s1.final.readOnly === false && s1.final.buttons.完成 === true && inserted(s1.typingAfterPermission), '旧包：权限返回后完成已置灰但编辑器仍可改（重开评论现象）')
      chk(s1.print.ok && s1.print.hasMark === true, '旧包：未保存内容进入打印稿')
      if (staleValid) {
        chk(s2.seeded.ok && s2.seeded.mine.length === 1 && s2.seeded.mine[0] === true, '前置：子应用共享权限缓存已置为允许')
        chk(s2.final.readOnly === false && s2.final.buttons.完成 !== true, '旧包：沿用旧的允许缓存，权限已被拒绝仍可编辑')
      }
    }
    report.pass = pass
    report.fail = fail
  } finally {
    fs.writeFileSync(path.join(OUT, `reopen-shell-${LABEL}.json`), JSON.stringify(report, null, 2))
    console.log('PERMISSION:', JSON.stringify(report.permission.map(p => ({ status: p.status, returnCode: p.returnCode, returnData: p.returnData, type: p.returnDataType, held: !!p.held, waitMs: p.released ? p.released - p.at : 0 }))))
    if (report.staleSkipped) console.log('STALE_SKIPPED:', report.staleSkipped)
    console.log('RESULT[' + LABEL + '] pass=' + pass.length + ' fail=' + fail.length)
    fail.forEach(f => console.log('  FAIL ' + f))
    await context.close()
  }
  if (fail.length) process.exit(1)
}
main().catch(e => { console.log('E2E_FAIL', String(e && e.stack || e).slice(0, 1200)); process.exitCode = 1 })
