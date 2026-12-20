// 探针：登录→选科室→病人列表状态
const pw = require('../_portable_e2e_env.cjs').loadPlaywright()
const fs = require('fs')
const CRED = JSON.parse(fs.readFileSync(require('../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32856/e2e/.cred'), 'utf8'))
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a)
const OUT = require('../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32981/evidence')
const PATIENT = process.env.PATIENT || '4444444'

const HAS_COMP = `(() => {
  let el = document.querySelector('#kai-yi-zhu')
  for (let i = 0; i < 30 && el; i++) {
    if (el.__vue__ && el.__vue__.formData && el.__vue__.onYiZhuXiangMuLx_change) return true
    el = el.parentElement
  }
  return false
})()`

function compProbe (js) {
  return `(async () => {
    const vis = [...document.querySelectorAll('#kai-yi-zhu')].find(e => e.offsetParent)
    if (!vis) return { found: false }
    let el = vis
    for (let i = 0; i < 40 && el; i++) {
      const c = el.__vue__
      if (c && c.formData && c.onYiZhuXiangMuLx_change) {
        const r = await (${js})(c, vis)
        return Object.assign({ found: true }, r)
      }
      el = el.parentElement
    }
    return { found: false }
  })()`
}

const FIELD_DOM = `(() => {
  const labels = [...document.querySelectorAll('.df-form-item__label, label')]
  const lab = labels.find(l => (l.innerText || '').trim() === '给药科室')
  if (!lab) return { dom: 'label-not-found' }
  const item = lab.closest('.df-form-item') || lab.parentElement
  const input = item && item.querySelector('input')
  const wrap = item && item.querySelector('.df-page-select, .df-select, .df-input')
  return {
    dom: 'ok',
    inputDisabled: input ? !!input.disabled : null,
    inputReadonly: input ? !!input.readOnly : null,
    wrapDisabledClass: wrap ? !!(wrap.className || '').match(/is-disabled|disabled/) : null,
    itemText: (item ? item.innerText : '').replace(/\s+/g, ' ').slice(0, 80)
  }
})()`

async function huntFrame (page, probeJs) {
  for (let round = 0; round < 40; round++) {
    for (const f of page.frames()) {
      try { if (await f.evaluate(probeJs)) return f } catch (e) {}
    }
    await page.waitForTimeout(1000)
  }
  return null
}

async function removeOverlays (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal, .el-loading-mask').forEach(e => e.remove())
  }).catch(() => {})
}

async function openPatient (page, name) {
  for (let i = 0; i < 24; i++) {
    await page.waitForTimeout(5000)
    if (await page.locator('.is-card').count()) break
  }
  const cards = page.locator('.is-card')
  const n = await cards.count()
  const texts = n ? await cards.allInnerTexts() : []
  log('卡片总数:', n, '前3张:', JSON.stringify(texts.slice(0, 3).map(t => t.replace(/\s+/g, ' ').slice(0, 50))))
  const card = cards.filter({ hasText: name }).first()
  if (!await card.count()) throw new Error('未找到病人卡片: ' + name + ' | 总数=' + n)
  const box = await card.boundingBox()
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(15000)
}

async function dblClickOrderRow (appFrame, statusText, nameText) {
  let r = { ok: false, total: 0 }
  for (let i = 0; i < 20 && !r.ok; i++) {
    r = await dblClickOrderRowOnce(appFrame, statusText, nameText)
    if (!r.ok) await appFrame.waitForTimeout(3000)
  }
  return r
}

async function dblClickOrderRowOnce (appFrame, statusText, nameText) {
  return await appFrame.evaluate(async ({ statusText, nameText }) => {
    const rows = [...document.querySelectorAll('.dx-data-row')]
    const target = rows.find(r => {
      const t = (r.innerText || '').replace(/\\s+/g, '')
      const hasStatus = statusText ? t.includes(statusText) : !/(执行中|已停止|已撤销|已确认)/.test(t)
      return hasStatus && (!nameText || t.includes(nameText))
    })
    if (!target) return { ok: false, total: rows.length }
    const rect = target.getBoundingClientRect()
    const evt = target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2 }))
    // DevExtreme 网格行双击由组件监听，派发合成事件后辅以真实坐标双击兜底
    return { ok: true, dispatched: evt, text: (target.innerText || '').replace(/\\s+/g, ' ').slice(0, 90) }
  }, { statusText, nameText })
}

async function readFormState (appFrame) {
  return await appFrame.evaluate(compProbe(`async (c, vis) => ({
    openType: c.openType,
    yiZhuZt: c.currentYaoPinEditing ? c.currentYaoPinEditing.yiZhuZt : null,
    yiZhuMc: c.currentYaoPinEditing ? (c.currentYaoPinEditing.yaoPinMc || c.currentYaoPinEditing.yiZhuMc || '') : '',
    geiYaoKs: c.formData.geiYaoFsZhiXingKs && (c.formData.geiYaoFsZhiXingKs.KESHIMC || c.formData.geiYaoFsZhiXingKs.KESHIID),
    lockFlag: c.formItemDisable ? c.formItemDisable.geiYaoFsZhiXingKs : null,
    paramUsed: c.canShuList ? c.canShuList['医嘱开立_用药科室使用方式'] : null,
    dom: (${FIELD_DOM})()
  })`))
}

async function closeForm (appFrame) {
  await appFrame.evaluate(() => {
    const vis = [...document.querySelectorAll('#kai-yi-zhu')].find(e => e.offsetParent)
    let el = vis
    for (let i = 0; i < 40 && el; i++) {
      const c = el.__vue__
      if (c && c.formData && c.clearFormData) { c.clearFormData(); return true }
      el = el.parentElement
    }
    return false
  })
  await appFrame.waitForTimeout(2500)
}
;(async () => {
  const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--no-proxy-server', '--proxy-server=direct://'] })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  await page.goto('http://localhost:9000/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 120000 })
  await page.waitForTimeout(4000)
  const acc = page.getByPlaceholder('请输入账户/账号')
  await acc.click(); await acc.fill(''); await acc.type(CRED.username, { delay: 60 }); await acc.press('Tab')
  await page.waitForTimeout(2500)
  const pwd = page.getByPlaceholder('请输入您的密码')
  await pwd.click(); await pwd.fill(''); await pwd.type(CRED.password, { delay: 60 })
  await page.getByPlaceholder('请选择系统').click({ force: true })
  let picked = false
  for (let i = 0; i < 25 && !picked; i++) {
    await page.waitForTimeout(700)
    for (const sel of ['.applicationPop .app-item:visible', '.el-select-dropdown:visible li']) {
      const it = page.locator(sel).filter({ hasText: '病区医生站' }).first()
      if (await it.count()) { await it.click(); picked = true; break }
    }
    if (i % 5 === 4) await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  }
  log('系统已选:', picked)
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(e => e.innerText && e.innerText.replace(/\s/g, '') === '登录' && e.offsetParent)
    if (b) b.click()
  })
  await page.waitForTimeout(20000)
  await page.screenshot({ path: require('../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32981/evidence/probe-after-login.png') })
  // 任意对话框状态
  const dlgs = await page.evaluate(() => [...document.querySelectorAll('.df-dialog')].filter(d => d.offsetParent).map(d => (d.innerText || '').replace(/\s+/g, ' ').slice(0, 120)))
  log('可见对话框:', JSON.stringify(dlgs))
  // 科室弹窗处理
  for (let i = 0; i < 20; i++) {
    const closed = await page.evaluate(() => {
      const dlg = [...document.querySelectorAll('.df-dialog')].find(d => d.offsetParent && d.innerText && d.innerText.includes('选择科室'))
      if (!dlg) return true
      const row = [...dlg.querySelectorAll('tr, li, div, span')].find(e => e.children.length === 0 && (e.innerText || '').trim() === '测试住院科室')
      if (row) row.click()
      const ok = [...dlg.querySelectorAll('button')].find(b => b.innerText.trim().replace(/\s/g, '') === '确定')
      if (ok) ok.click()
      return false
    })
    if (closed) break
    await page.waitForTimeout(2500)
  }
  await page.waitForTimeout(12000)
  await page.screenshot({ path: require('../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32981/evidence/probe-after-dept.png') })
  const state = await page.evaluate(() => ({
    cards: document.querySelectorAll('.is-card').length,
    cardTexts: [...document.querySelectorAll('.is-card')].slice(0, 12).map(c => (c.innerText || '').replace(/\s+/g, ' ').slice(0, 60)),
    bodySnippet: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 300)
  }))
  log('卡片数:', state.cards); log('卡片样例:', JSON.stringify(state.cardTexts, null, 1))
  if (!state.cards) { await page.screenshot({ path: OUT + '/e2e-fail-nocards.png' }); throw new Error('无病人卡片: ' + state.bodySnippet.slice(0, 200)) }
  const target = state.cardTexts.find(t => t.includes(PATIENT))
  if (!target) throw new Error('未找到病人卡片: ' + PATIENT)
  const card = page.locator('.is-card', { hasText: PATIENT }).first()
  const box = await card.boundingBox()
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
  log('病人已双击')
  await page.waitForTimeout(18000)

  // 8028 修复构建帧：组件级运行时断言（真实 bundle + 真实方法）
  const appFrame = await huntFrame(page, HAS_COMP)
  if (!appFrame) throw new Error('未找到 8028 医生站表单 frame')
  log('app frame ok:', appFrame.url().slice(0, 70))

  await page.waitForTimeout(5000)
  await removeOverlays(page)

  const probe = await appFrame.evaluate(`(async () => {
    const vis = [...document.querySelectorAll('#kai-yi-zhu')].find(e => e.offsetParent) || document.querySelector('#kai-yi-zhu')
    let el = vis
    for (let i = 0; i < 40 && el; i++) {
      const c = el.__vue__
      if (c && c.formData && c.onYiZhuXiangMuLx_change) {
        const out = { found: true, frameUrl: location.href, param: c.canShuList ? c.canShuList['医嘱开立_用药科室使用方式'] : null }
        // 1) bundle 守卫存在性：方法源码包含新守卫
        out.yaoPinGuardInBundle = (c.setFormItemDisable_yaoPin_inEdit || function(){}).toString().includes('WeiQueRen')
        out.caiLiaoGuardInBundle = (c.setFormItemDisable_caiLiao_inEdit || function(){}).toString().includes('WeiQueRen')
        out.caiLiaoParamFallbackInBundle = (c.setFormItemDisable_caiLiao_inEdit || function(){}).toString().includes('用药科室使用方式')
        // 2) 行为断言：真实方法在真实组件上执行
        const cases = []
        for (const {tag, zt} of [{tag:'zt3', zt:3},{tag:'zt2', zt:2},{tag:'zt4', zt:4},{tag:'zt1num', zt:1},{tag:'zt1str', zt:'1'},{tag:'zt0', zt:0},{tag:'undefined', zt:undefined}]) {
          c.currentYaoPinEditing = Object.assign({}, c.currentYaoPinEditing || {}, {yiZhuZt: zt, yiZhuFl: 11})
          c.formItemDisable.geiYaoFsZhiXingKs = false
          c.setFormItemDisable_yaoPin_inEdit()
          const yaoPinLocked = c.formItemDisable.geiYaoFsZhiXingKs === true
          c.formItemDisable.geiYaoFsZhiXingKs = false
          c.setFormItemDisable_caiLiao_inEdit()
          const caiLiaoLocked = c.formItemDisable.geiYaoFsZhiXingKs === true
          cases.push({tag, zt, yaoPinLocked, caiLiaoLocked})
        }
        out.cases = cases
        // 3) 复位
        c.currentYaoPinEditing = null
        c.formItemDisable.geiYaoFsZhiXingKs = false
        return out
      }
      el = el.parentElement
    }
    return { found: false }
  })()`)
  log('组件运行时断言:', JSON.stringify(probe))
  await page.screenshot({ path: OUT + '/e2e-runtime-component-assert.png' })
  fs.writeFileSync(OUT + '/e2e-result.json', JSON.stringify(probe, null, 2))

  // 判定依据=行为差异：参数=2 时旧构建任何状态都不锁；观测到 zt>=2/0/undefined 锁定即证明服务的是修复构建
  const pass =
    probe.found &&
    probe.param === '2' &&
    probe.cases.every(k => ['zt3','zt2','zt4','zt0','undefined'].includes(k.tag) ? (k.yaoPinLocked === true && k.caiLiaoLocked === true) : (k.yaoPinLocked === false && k.caiLiaoLocked === false))
  log('结论(修复构建差异判定: 执行中/已确认/已停止/已删除/undefined 锁定, 未确认1数字/字符串可编辑):', pass ? 'PASS' : 'FAIL')
  await browser.close()
  process.exit(pass ? 0 : 2)
})().catch(e => { console.error('E2E ERROR', e); process.exit(1) })
