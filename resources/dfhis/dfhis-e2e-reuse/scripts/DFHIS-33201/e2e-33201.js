/* eslint-disable */
// DFHIS-33201 【洛宁县医院】诊断证明不保存，也可以正常打印
// E2E（151 壳 + devDebug 本地子应用 8020）：
//   A 他人开立且无三级权限 -> 开立证明模板只读，键盘输入不改变文档；完成/删除禁用，打印可用；
//   B 恢复三级权限 -> 同一行模板可编辑。
// 复用 DFHIS-32077 已验收脚本的登录/科室/患者/接口改写配方。
const { chromium } = require('playwright-core')
const path = require('path')
const fs = require('fs')

const OUT = path.join(__dirname, '..', 'e2e')
const SHOTS = path.join(OUT, 'shots')
fs.mkdirSync(SHOTS, { recursive: true })

const KEEPER = require('../_portable_e2e_env.cjs').resolveSkillPath('dfhis-e2e-reuse/scripts/DFHIS-32077/e2e/e2e-v2.js')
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
const PATIENT_NAME = fromKeeper(/setter\.call\(input, '([^']+)'\)/, '验证患者姓名')
const REWRITE_SRC = fromKeeper(/json\.returnData = json\.returnData\.map\((\(row, idx\) => idx === 0[^\n]*? : row)\)/, '他人开立改写')
const rewriteRow = eval('(' + REWRITE_SRC + ')')

function envValue (name) {
  const env = fs.readFileSync(path.join(process.env.HOME, '.dfhis-e2e-env'), 'utf8')
  const line = env.split('\n').find(l => l.trim().startsWith(name + '='))
  if (!line) throw new Error('缺少环境变量 ' + name)
  return line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')
}

const PASSWORD = envValue('DFHIS_PASSWORD')
const SUBAPP = 'df-web-menzhenysz'
const PORT = 8020
const SHELL = 'http://192.168.1.151:8015'
const wait = (ms) => new Promise(r => setTimeout(r, ms))

let qxResult = false // 三级权限接口返回：false=无权限
let rewriteKaiDan = true // 证明列表首行改成他人开立
const report = { phases: {}, patientsTried: [] }

async function installRoutes (page) {
  await page.route(QX_ROUTE, async route => {
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ returnCode: 1, returnData: qxResult }) })
  })
  await page.route(LIST_ROUTE, async route => {
    const res = await route.fetch()
    let json = {}
    try { json = await res.json() } catch (e) {}
    if (rewriteKaiDan && Array.isArray(json.returnData) && json.returnData.length > 0) {
      json.returnData = json.returnData.map(rewriteRow)
      console.log('[route] 证明列表首行已改写为他人开立，rows=', json.returnData.length)
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) })
    } else {
      await route.continue()
    }
  })
}

async function clearToasts (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .df-message').forEach(el => el.remove())
  })
}

async function fillInput (page, placeholder, value) {
  const loc = page.getByPlaceholder(placeholder).first()
  await loc.click()
  await page.keyboard.press('Meta+A')
  await page.keyboard.press('Backspace')
  await loc.type(value, { delay: 30 })
}

async function setInput (page, placeholder, value) {
  const ok = await page.evaluate(({ ph, value }) => {
    const el = Array.from(document.querySelectorAll('input')).find(i => i.placeholder === ph)
    if (!el) return false
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(el, value)
    ;['input', 'change', 'blur'].forEach(t => el.dispatchEvent(new Event(t, { bubbles: true })))
    return el.value === value
  }, { ph: placeholder, value })
  return { ok }
}

async function domClick (page, selector) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return false
    el.click()
    return true
  }, selector)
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
  console.log('CREDS_SET:', JSON.stringify(await page.evaluate(() => Array.from(document.querySelectorAll('input.form-input')).map(i => ({ ph: i.placeholder, len: i.value.length })))))
  await wait(1500)
  await clearToasts(page)
  // 选系统：两种形态（el-select 下拉 / applicationPop 抽屉），轮询并重复点开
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
  console.log('SYSTEM_PICKED:', picked)
  await wait(800)
  console.log('SYSTEM_VALUE:', JSON.stringify(await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('input.form-input')).find(i => i.placeholder === '请选择系统')
    return el ? el.value : null
  })))
  await clearToasts(page)
  await page.getByRole('button', { name: /登\s*录/ }).click({ force: true, timeout: 15000 }).catch(async () => {
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('button')).find(el => /登\s*录/.test((el.innerText || '').trim()) && el.offsetParent !== null)
      if (b) b.click()
    })
  })
  await wait(6000)
  // 科室弹窗（可能出现在登录后或进入子应用后）
  const closeDeptDialog = async (tag) => {
    const dialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '选择科室' }).first()
    if (!(await dialog.isVisible().catch(() => false))) return false
    await page.evaluate(() => {
      const all = Array.from(document.querySelectorAll('span, div, p'))
      const targets = all.filter(el => (el.innerText || '').trim() === '康复科门诊')
      const leaf = targets[targets.length - 1]
      if (leaf) leaf.click()
    })
    await wait(800)
    await dialog.getByRole('button', { name: /确\s*定/ }).last().click({ force: true }).catch(() => {})
    console.log('DEPT_CONFIRM ' + tag)
    await wait(6000)
    return true
  }
  await closeDeptDialog('after-login')
  if (!page.url().includes('mzBingRenLb')) {
    await page.goto(SHELL + '/apps/04/mzBingRenLb', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {})
    await wait(8000)
  }
  for (let i = 0; i < 3; i++) {
    if (!(await closeDeptDialog('loop-' + i))) break
  }
  // 诊间挂号可见 = 子应用挂载完成
  for (let i = 0; i < 30; i++) {
    if (await page.getByRole('button', { name: '诊间挂号' }).isVisible().catch(() => false)) break
    await page.waitForTimeout(1000)
  }
  await page.waitForFunction(() => (document.body.innerText || '').includes('病人姓名'), { timeout: 30000 }).catch(() => {})
  await wait(2000)
  console.log('LIST_URL:', page.url())
  await page.screenshot({ path: path.join(SHOTS, '01-patient-list.png') })
}

async function commitQx (page, value) {
  return page.evaluate(({ QX, value }) => {
    const root = document.querySelector('#app') || document.querySelector('[data-app]')
    const vue = root && root.__vue__
    if (!vue || !vue.$store) return { ok: false }
    const cur = (vue.$store.state.config.sanJiQxList || []).filter(q => q.key !== QX)
    vue.$store.commit('config/SET_SAN_JI_QUAN_XIAN_LIST', cur.concat([{ key: QX, value }]))
    return { ok: true }
  }, { QX: QX_KEY, value })
}

// df-radio / df-checkbox 需要点击 label 本体（内部 input 同步），直接点文本 span 不生效
async function checkLabel (page, text, radio) {
  return page.evaluate(({ text, radio }) => {
    const labels = Array.from(document.querySelectorAll('label')).filter(el => (el.innerText || '').trim() === text)
    const el = labels[labels.length - 1]
    if (!el) return { ok: false, reason: 'label not found' }
    const checked = String(el.className).includes('is-checked')
    if (!radio && checked) return { ok: true, already: true }
    const input = el.querySelector('input')
    if (input) input.click()
    el.click()
    return { ok: true, already: checked, clicked: true }
  }, { text, radio })
}

async function setStatus (page, text, want) {
  return page.evaluate(({ text, want }) => {
    const cands = Array.from(document.querySelectorAll('label')).filter(el => (el.innerText || '').trim() === text)
    const el = cands[cands.length - 1]
    if (!el) return { ok: false, count: cands.length }
    const input = el.querySelector('input')
    const isChecked = String(el.className).includes('is-checked') || Boolean(input && input.checked)
    if (isChecked === want) return { ok: true, already: true, checked: isChecked }
    if (input) input.click()
    el.click()
    return { ok: true, clicked: true, from: isChecked }
  }, { text, want })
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

async function clickReceive (page, idx) {
  const info = await page.evaluate((idx) => {
    const rows = Array.from(document.querySelectorAll('.dx-data-row')).filter(el => el.offsetParent !== null && !(el.innerText || '').includes('就诊状态'))
    const target = rows[idx]
    if (!target) return { ok: false, rows: rows.length }
    const text = (target.innerText || '').replace(/\n+/g, ' ').trim()
    const leaves = Array.from(target.querySelectorAll('span, a, div')).filter(el => el.children.length === 0 && ['接诊', '已接诊', '查看'].includes((el.innerText || '').trim()))
    const btn = leaves[0]
    const r = (btn || target).getBoundingClientRect()
    return { ok: true, rows: rows.length, text: text.slice(0, 90), label: btn ? btn.innerText.trim() : '(row)', x: r.x, y: r.y, w: r.width, h: r.height }
  }, idx)
  if (!info.ok) return info
  await clearToasts(page)
  if (info.label === '(row)') await page.mouse.dblclick(info.x + 320, info.y + info.h / 2)
  else await page.mouse.click(info.x + info.w / 2, info.y + info.h / 2)
  return info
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
          if (b) { b.click(); return 'confirm-' + txt.replace(/\s+/g, ' ').slice(0, 16) }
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

// DOM 事件未触发 row-dbl-click 时，按行数据调用组件真实的 doubleClick（绕过合成事件）
async function openPatientViaHandler (page, idx, expectRows) {
  return page.evaluate(({ idx, expectRows }) => {
    const vms = Array.from(document.querySelectorAll('*')).map(e => e.__vue__).filter(Boolean)
    const pageVm = vms.find(v => typeof v.doubleClick === 'function')
    if (!pageVm) return { ok: false, reason: 'pageVm not found' }
    const candidates = []
    const scan = (obj, label) => {
      if (!obj) return
      Object.keys(obj).forEach(k => {
        const val = obj[k]
        if (Array.isArray(val) && val.length && typeof val[0] === 'object' && val[0] !== null) {
          candidates.push({ label: label + '.' + k, len: val.length, keys: Object.keys(val[0]).length })
        }
      })
    }
    scan(pageVm.$data, '$data')
    const list = candidates.filter(c => c.len >= Math.min(expectRows, 20)).sort((a, b) => b.len - a.len)
    if (!list.length) return { ok: false, reason: 'no list candidate', candidates: candidates.slice(0, 12) }
    const chosen = list[0]
    const arr = chosen.label.split('.').slice(1).reduce((o, k) => o[k], pageVm.$data)
    const row = arr[idx]
    if (!row) return { ok: false, reason: 'row missing', chosen, len: arr.length }
    pageVm.doubleClick({ data: row })
    return { ok: true, chosen, len: arr.length }
  }, { idx, expectRows })
}

async function editorState (page) {
  return page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'))
      .filter(el => el.offsetParent !== null)
      .map(el => ({ text: (el.innerText || '').replace(/\s+/g, ''), disabled: !!el.disabled || (el.className || '').toString().includes('is-disabled') }))
      .filter(b => ['新增', '完成', '审签', '删除', '打印'].includes(b.text))
    const root = Array.from(document.querySelectorAll('.dxreControl')).find(el => {
      const r = el.getBoundingClientRect()
      return r.width > 200 && r.height > 100 && el.getClientRects().length > 0
    })
    if (!root) return { found: false, buttons: btns }
    const area = root.querySelector('.dxrePageArea')
    const cs = area ? getComputedStyle(area) : null
    const frame = root.querySelector('iframe.dxreInputTarget')
    const doc = frame && frame.contentDocument
    const vms = Array.from(document.querySelectorAll('*')).map(e => e.__vue__).filter(Boolean)
    const evm = vms.find(v => v.editor && typeof v.editor.readOnly !== 'undefined')
    return {
      found: true,
      rootClass: String(root.className),
      cursor: cs ? cs.cursor : null,
      text: (root.innerText || '').replace(/\s+/g, ' ').slice(0, 220),
      iframeCE: doc && doc.body ? doc.body.getAttribute('contenteditable') : null,
      iframeText: doc && doc.body ? (doc.body.innerText || '').replace(/\s+/g, ' ').slice(0, 120) : null,
      editorReadOnly: evm ? evm.editor.readOnly : null,
      buttons: btns
    }
  })
}

async function typeIntoEditor (page, content) {
  const before = await editorState(page)
  const pt = await page.evaluate(() => {
    const root = Array.from(document.querySelectorAll('.dxreControl')).find(el => {
      const r = el.getBoundingClientRect()
      return r.width > 200 && r.height > 100 && el.getClientRects().length
    })
    const area = root && root.querySelector('.dxrePageArea')
    if (!area) return null
    const r = area.getBoundingClientRect()
    return { x: r.x + r.width / 2, y: r.y + Math.min(120, r.height / 2) }
  })
  if (!pt) return { ok: false, reason: 'no dxrePageArea' }
  await page.mouse.click(pt.x, pt.y)
  await wait(500)
  await page.keyboard.type(content)
  await wait(1000)
  const afterKeyboard = await editorState(page)
  // Playwright 的按键事件无法穿透 DevExpress 的隐藏输入 iframe，补发等价 keydown/keypress
  const synth = await page.evaluate((content) => {
    const root = Array.from(document.querySelectorAll('.dxreControl')).find(el => {
      const r = el.getBoundingClientRect()
      return r.width > 200 && r.height > 100 && el.getClientRects().length
    })
    const frame = root && root.querySelector('iframe.dxreInputTarget')
    const doc = frame && frame.contentDocument
    if (!doc || !doc.body) return { ok: false, reason: 'no input iframe' }
    doc.body.focus()
    for (const ch of content) {
      const code = ch.toUpperCase().charCodeAt(0)
      const init = { key: ch, code: 'Key' + ch.toUpperCase(), keyCode: code, which: code, charCode: ch.charCodeAt(0), bubbles: true, cancelable: true, composed: true }
      doc.body.dispatchEvent(new KeyboardEvent('keydown', init))
      doc.body.dispatchEvent(new KeyboardEvent('keypress', init))
      doc.body.dispatchEvent(new KeyboardEvent('keyup', init))
    }
    return { ok: true, active: doc.activeElement && doc.activeElement.tagName }
  }, content)
  await wait(1200)
  const afterSynthetic = await editorState(page)
  return {
    ok: true,
    synth,
    keyboardChanged: before.text !== afterKeyboard.text,
    syntheticChanged: afterKeyboard.text !== afterSynthetic.text,
    textChanged: before.text !== afterSynthetic.text,
    textUnchanged: before.text === afterSynthetic.text,
    textBefore: before.text,
    textAfter: afterSynthetic.text,
    editorReadOnlyBefore: before.editorReadOnly,
    editorReadOnlyAfter: afterSynthetic.editorReadOnly
  }
}

// 已完成患者双击行 = 仅查看，直接 openPatientTab，不走接诊锚点/业务锁
async function planOpenRow (page, rowIdx, name) {
  return page.evaluate(({ preferIdx, name }) => {
    const rows = Array.from(document.querySelectorAll('.dx-data-row')).filter(el => el.offsetParent !== null && !(el.innerText || '').includes('就诊状态'))
    const texts = rows.map((el, i) => ({ i, text: (el.innerText || '').replace(/\n+/g, ' ').trim().slice(0, 120) }))
    const matches = name ? texts.filter(r => r.text.includes(name)) : []
    let rowIdx = matches.length ? matches[Math.min(preferIdx, matches.length - 1)].i : Math.max(0, Math.min(preferIdx, rows.length - 1))
    const rowEl = rows[rowIdx]
    if (!rowEl) return { ok: false, rows: rows.length }
    rowEl.scrollIntoView({ block: 'center', inline: 'nearest' })
    let nameX = null
    const headerCells = Array.from(document.querySelectorAll('.dx-header-row td, .dx-header-row .dx-cell, th'))
    for (const c of headerCells) {
      if ((c.innerText || '').includes('病人姓名')) {
        const hr = c.getBoundingClientRect()
        nameX = hr.x + Math.min(30, hr.width / 2)
        break
      }
    }
    const r = rowEl.getBoundingClientRect()
    const px = nameX || (r.x + 320)
    const py = r.y + r.height / 2
    const hit = document.elementFromPoint(px, py)
    return {
      ok: true, rows: rows.length, rowIdx, text: texts[rowIdx].text,
      nameX: px, y: py, rowH: r.height,
      rowCls: String(rowEl.className),
      hit: hit ? { tag: hit.tagName, cls: String(hit.className).slice(0, 40), txt: (hit.innerText || '').trim().slice(0, 20) } : null
    }
  }, { preferIdx: rowIdx, name })
}

async function openRow (page, rowIdx, name) {
  const synth = () => page.evaluate(({ name, occurrence }) => {
    const rows = Array.from(document.querySelectorAll('.dx-data-row')).filter(el => el.offsetParent !== null && !(el.innerText || '').includes('就诊状态'))
    const matches = rows.filter(el => (el.innerText || '').includes(name))
    const el = matches.length ? matches[Math.min(occurrence, matches.length - 1)] : rows[Math.min(occurrence, rows.length - 1)]
    if (!el) return { ok: false, rows: rows.length }
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    return { ok: true, rows: rows.length }
  }, { name, occurrence: rowIdx })
  for (let attempt = 1; attempt <= 3; attempt++) {
    const plan = await planOpenRow(page, rowIdx, name)
    if (!plan.ok) return { ok: false, plan }
    await clearToasts(page)
    console.log('PLAN_' + attempt + ':', JSON.stringify(plan))
    const dbl = await synth()
    console.log('SYNTH_' + attempt + ':', JSON.stringify(dbl))
    await wait(3500)
    const d1 = await handleJieZhenDialogs(page)
    if (d1.length) console.log('OPEN_DIALOGS_' + attempt + ':', JSON.stringify(d1))
    await wait(3500)
    let opened = await page.evaluate(() => !location.pathname.includes('mzBingRenLb'))
    if (!opened) {
      const plan2 = await planOpenRow(page, rowIdx, name)
      if (plan2.ok) await page.mouse.dblclick(plan2.nameX, plan2.y)
      await wait(3500)
      const d2 = await handleJieZhenDialogs(page)
      if (d2.length) console.log('OPEN_DIALOGS2_' + attempt + ':', JSON.stringify(d2))
      await wait(3500)
      opened = await page.evaluate(() => !location.pathname.includes('mzBingRenLb'))
    }
    console.log('OPEN_ATTEMPT_' + attempt + ':', JSON.stringify({ opened, plan: plan.rowIdx }))
    if (opened) return { ok: true, plan }
  }
  return { ok: false }
}

async function backToList (page) {
  const r1 = await page.evaluate(() => {
    const tabs = Array.from(document.querySelectorAll('.df-tabs__item')).filter(el => (el.innerText || '').includes('病人列表'))
    const t = tabs[tabs.length - 1]
    if (t) { t.click(); return { ok: true, cls: String(t.className).slice(0, 40) } }
    return { ok: false }
  })
  await wait(4000)
  let onList = await page.evaluate(() => location.pathname.includes('mzBingRenLb'))
  if (!onList) {
    const r2 = await clickTab(page, '病人列表')
    await wait(4000)
    onList = await page.evaluate(() => location.pathname.includes('mzBingRenLb'))
    console.log('BACK_TAB_FALLBACK:', JSON.stringify({ r1, r2, onList }))
  }
  if (!onList) {
    await page.goto(SHELL + '/apps/04/mzBingRenLb', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {})
    await wait(8000)
    onList = await page.evaluate(() => location.pathname.includes('mzBingRenLb'))
  }
  return { ok: onList }
}

async function ensureNameVisible (page, name) {
  const visible = () => page.evaluate((name) => Array.from(document.querySelectorAll('.dx-data-row')).some(el => el.offsetParent && (el.innerText || '').includes(name)), name)
  if (await visible()) return true
  for (let k = 0; k < 2; k++) {
    console.log('SCOPE_RECHECK:', JSON.stringify(await checkLabel(page, '全院', true)))
    const set = await page.evaluate((name) => {
      const bar = Array.from(document.querySelectorAll('.df-search-bar-item')).find(el => (el.innerText || '').includes('病人姓名'))
      const input = bar && bar.querySelector('input')
      if (!input) return { ok: false }
      input.focus()
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, name)
      ;['input', 'change'].forEach(t => input.dispatchEvent(new Event(t, { bubbles: true })))
      return { ok: true }
    }, name)
    await page.keyboard.press('Enter').catch(() => {})
    await page.waitForFunction((name) => Array.from(document.querySelectorAll('.dx-data-row')).some(el => el.offsetParent && (el.innerText || '').includes(name)), name, { timeout: 20000 }).catch(() => {})
    const ok = await visible()
    console.log('ENSURE_NAME_' + k + ':', JSON.stringify({ set, ok, state: await page.evaluate(() => ({ url: location.pathname, rows: document.querySelectorAll('.dx-data-row').length, checked: Array.from(document.querySelectorAll('label')).filter(el => String(el.className).includes('is-checked')).map(el => (el.innerText || '').trim()) })) }))
    if (ok) return true
  }
  return false
}

async function preparePatientList (page) {
  for (const lb of ['未就诊', '保留中', '检查中', '已完成']) {
    console.log('STATUS_ON_' + lb + ':', JSON.stringify(await setStatus(page, lb, true)))
    await wait(600)
  }
  console.log('SCOPE_ALL:', JSON.stringify(await checkLabel(page, '全院', true)))
  await wait(5000)
  await ensureNameVisible(page, PATIENT_NAME)
}

// 找到有证明数据的患者，并停留在其 开立证明 页面
async function findPatientWithCert (page) {
  const total = await visibleRows(page)
  console.log('PATIENT_ROWS:', total)
  for (let i = 0; i < Math.min(total, 6); i++) {
    if (i > 0) {
      await clickTab(page, '病人列表')
      await wait(4000)
      await page.waitForFunction(() => Array.from(document.querySelectorAll('.dx-data-row')).some(el => el.offsetParent !== null), { timeout: 15000 }).catch(() => {})
      await wait(2000)
    }
    const open = await openRow(page, i, PATIENT_NAME)
    console.log('OPEN_RESULT_' + i + ':', JSON.stringify(open.ok))
    if (!open.ok) return null
    const tab = await clickTab(page, '开立证明')
    await wait(9000)
    const cert = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.dx-data-row')).filter(el => el.offsetParent !== null && !(el.innerText || '').includes('就诊状态'))
      return { rows: rows.map(el => (el.innerText || '').replace(/\n+/g, ' ').slice(0, 90)).slice(0, 5), text: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 160) }
    })
    const state = await editorState(page)
    const entry = { i, patient: open.plan.text, tab, certRows: cert.rows.length, certFirst: cert.rows[0] || null, editor: state }
    report.patientsTried.push(entry)
    console.log('CERT_CHECK_' + i + ':', JSON.stringify(entry))
    if (cert.rows.length > 0) return { index: i, patient: open.plan.text, state }
  }
  return null
}

async function main () {
  const context = await chromium.launchPersistentContext(path.join(SHOTS, '.profile-33201'), {
    channel: 'chrome', headless: true, viewport: { width: 1680, height: 980 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-sandbox']
  })
  const page = context.pages()[0] || await context.newPage()
  page.on('dialog', d => d.accept().catch(() => {}))

  qxResult = false
  rewriteKaiDan = true
  await installRoutes(page)
  await loginToPatientList(page)

  const devInfo = await page.evaluate(() => ({
    from8020: performance.getEntriesByType('resource').map(e => e.name).filter(n => n.includes(':8020')).slice(0, 8),
    foreignScripts: Array.from(document.querySelectorAll('script[src]')).map(el => el.src).filter(src => !src.includes('192.168.1.151')).slice(0, 10),
    vueCount: Array.from(document.querySelectorAll('*')).filter(el => el.__vue__).length,
    ssKeys: Object.keys(sessionStorage).filter(k => /debug|df-web/i.test(k))
  }))
  console.log('DEV_SOURCE:', JSON.stringify(devInfo, null, 1))
  const vmInfo = await page.evaluate(() => {
    const vms = []
    document.querySelectorAll('*').forEach(el => { if (el.__vue__ && vms.indexOf(el.__vue__) === -1) vms.push(el.__vue__) })
    return vms.map(v => ({
      name: (v.$options && (v.$options.name || v.$options._componentTag)) || 'anon',
      hasDC: typeof v.doubleClick === 'function',
      clicky: Object.keys(v).filter(k => /click|dbl/i.test(k)).slice(0, 6),
      rootCls: (v.$el && v.$el.className && String(v.$el.className).slice(0, 40)) || ''
    })).filter(x => x.hasDC || x.clicky.length).slice(0, 30)
  })
  console.log('VM_INFO:', JSON.stringify(vmInfo, null, 1))
  if (process.env.DEBUG_VM) { await context.close(); return }

  await preparePatientList(page)
  console.log('LIST_STATE:', JSON.stringify(await page.evaluate(() => ({
    rows: document.querySelectorAll('.dx-data-row').length,
    checked: Array.from(document.querySelectorAll('label')).filter(el => String(el.className).includes('is-checked')).map(el => (el.innerText || '').trim()),
    search: Array.from(document.querySelectorAll('.df-search-bar-item input')).map(i => i.value),
    toasts: Array.from(document.querySelectorAll('.df-utils-message')).map(e => (e.innerText || '').trim()).slice(0, 3),
    head: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 200)
  }))))
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.dx-data-row')).some(el => el.offsetParent !== null), { timeout: 20000 }).catch(() => {})
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.dx-data-row')).some(el => el.offsetParent !== null), { timeout: 20000 }).catch(() => {})
  await page.screenshot({ path: path.join(SHOTS, '01b-all-scope.png') })

  // 严格无权限先落库，保证打开页面即为锁定态
  console.log('QX_STRICT:', JSON.stringify(await commitQx(page, false)))

  const instr = await page.evaluate(() => {
    const vms = Array.from(document.querySelectorAll('*')).map(e => e.__vue__).filter(Boolean)
    const vm = vms.find(v => typeof v.doubleClick === 'function')
    if (!vm) return { vm: false }
    window.__dbl = { hits: 0, data: false, check: null }
    const orig = vm.doubleClick
    vm.doubleClick = function (e) {
      window.__dbl.hits += 1
      window.__dbl.data = !!(e && e.data)
      if (typeof vm.checkQuanYuanJieZhen === 'function') {
        try { window.__dbl.check = vm.checkQuanYuanJieZhen(e.data) } catch (err) { window.__dbl.check = 'err:' + err.message }
      }
      return orig.apply(this, arguments)
    }
    window.__vm = vm
    return { vm: true, hasCheck: typeof vm.checkQuanYuanJieZhen === 'function', dataKeys: Object.keys(vm.$data).length }
  })
  console.log('INSTR:', JSON.stringify(instr))

  const found = await findPatientWithCert(page)
  if (!found) throw new Error('未找到带诊断证明数据的患者，无法验证模板只读')
  report.patient = found.patient
  await page.screenshot({ path: path.join(SHOTS, '02-cert-page.png') })

  // ---- A：他人开立 + 无权限 ----
  async function selectCertRow (idx) {
    const pt = await page.evaluate((idx) => {
      const rows = Array.from(document.querySelectorAll('.dx-data-row')).filter(el => el.offsetParent !== null && !(el.innerText || '').includes('就诊状态'))
      const el = rows[Math.min(idx, rows.length - 1)]
      if (!el) return { ok: false, rows: rows.length }
      const r = el.getBoundingClientRect()
      return { ok: true, x: r.x + 60, y: r.y + r.height / 2, rows: rows.length }
    }, idx)
    if (pt.ok) await page.mouse.click(pt.x, pt.y)
    await wait(8000)
    return pt
  }
  console.log('PHASE_A_ROW:', JSON.stringify(await selectCertRow(0)))
  let stateA = await editorState(page)
  console.log('PHASE_A_INIT:', JSON.stringify(stateA))
  if (stateA.found) {
    const typed = await typeIntoEditor(page, 'DH')
    stateA.typed = typed
    stateA.textUnchanged = typed.textUnchanged
    stateA.textAfter = typed.textAfter
    console.log('PHASE_A_TYPING:', JSON.stringify({ unchanged: typed.textUnchanged, kb: typed.keyboardChanged, synth: typed.syntheticChanged, readOnly: typed.editorReadOnlyBefore, ce: stateA.iframeCE, cursor: stateA.cursor }))
  }
  await page.screenshot({ path: path.join(SHOTS, '03-phaseA-locked.png') })
  report.phases.locked = stateA

  // ---- B：恢复三级权限 -> 重新打开患者，可编辑 ----
  qxResult = true // 重新打开患者时页面会重新拉取三级权限，接口必须返回 true
  console.log('QX_LOOSE:', JSON.stringify(await commitQx(page, true)))
  await wait(1000)
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {})
  await wait(9000)
  for (let i = 0; i < 3; i++) {
    if (!(await page.evaluate(() => (document.body.innerText || '').includes('选择科室')))) break
    await page.evaluate(() => {
      const t = Array.from(document.querySelectorAll('span, div, p')).filter(el => (el.innerText || '').trim() === '康复科门诊')
      if (t.length) t[t.length - 1].click()
    })
    await wait(800)
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('button')).find(el => (el.innerText || '').trim() === '确定' && el.offsetParent !== null)
      if (b) b.click()
    })
    await wait(6000)
  }
  const tabsNow = () => page.evaluate(() => ({
    url: location.pathname,
    tabs: Array.from(document.querySelectorAll('.portal-tab-item')).filter(e => e.getClientRects().length).map(e => (e.innerText || '').trim().slice(0, 12)),
    onPatient: location.pathname.includes('menZhenBl')
  }))
  console.log('PHASE_B_AFTER_RELOAD:', JSON.stringify(await tabsNow()))
  if (!(await page.evaluate(() => location.pathname.includes('menZhenBl')))) {
    const sw = await page.evaluate((name) => {
      const tabs = Array.from(document.querySelectorAll('.portal-tab-item')).filter(e => e.getClientRects().length)
      const t = tabs.find(el => (el.innerText || '').includes(name))
      if (t) { t.click(); return { ok: true, tabs: tabs.map(x => (x.innerText || '').trim().slice(0, 12)) } }
      return { ok: false, tabs: tabs.map(x => (x.innerText || '').trim().slice(0, 12)) }
    }, PATIENT_NAME)
    console.log('PHASE_B_TAB_SWITCH:', JSON.stringify(sw))
    await wait(6000)
  }
  console.log('PHASE_B_REOPEN:', JSON.stringify(await tabsNow()))
  await clickTab(page, '开立证明')
  await wait(9000)
  console.log('PHASE_B_ROW:', JSON.stringify(await selectCertRow(0)))
  const stateB = await editorState(page)
  stateB.onPatientPage = await page.evaluate(() => location.pathname.includes('/mz_'))
  console.log('PHASE_B_STATE:', JSON.stringify(stateB))
  if (stateB.found) {
    const typedB = await typeIntoEditor(page, 'AB')
    stateB.typed = typedB
    stateB.textChanged = typedB.textChanged
    stateB.textAfter = typedB.textAfter
    console.log('PHASE_B_TYPING:', JSON.stringify({ changed: typedB.textChanged, kb: typedB.keyboardChanged, synth: typedB.syntheticChanged, readOnly: typedB.editorReadOnlyBefore, ce: stateB.iframeCE }))
  }
  await page.screenshot({ path: path.join(SHOTS, '04-phaseB-editable.png') })
  report.phases.editable = stateB

  const pass = []
  const fail = []
  const chk = (cond, msg) => (cond ? pass : fail).push(msg)
  chk(stateA.found, '开立证明编辑器渲染（DevExpress RichEdit）')
  chk(stateA.textUnchanged === true, '他人开立+无权限：键盘输入不改变证明内容')
  const btnA = (t) => (stateA.buttons || []).find(b => b.text === t) || {}
  chk(btnA('完成').disabled === true, '锁定态 完成 按钮禁用')
  chk(btnA('删除').disabled === true, '锁定态 删除 按钮禁用')
  chk(btnA('打印').disabled !== true, '锁定态 打印 按钮仍可用')
  chk(stateB.found && stateB.onPatientPage && stateB.textChanged === true, '有权限：同一证明可编辑（输入改变内容）')
  const btnB = (t) => (stateB.buttons || []).find(b => b.text === t) || {}
  chk(btnB('完成').disabled !== true, '有权限：完成 按钮可用')

  report.pass = pass
  report.fail = fail
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(report, null, 2))
  console.log('RESULT pass=' + pass.length + ' fail=' + fail.length)
  fail.forEach(f => console.log('  FAIL ' + f))
  await context.close()
  if (fail.length) process.exit(1)
}
main().catch(e => { console.log('E2E_FAIL', String(e).slice(0, 900)); process.exit(1) })
