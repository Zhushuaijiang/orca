/**
 * DFHIS-33151 UI 验收：在 152 真实门户打开病区护士站「新体温单」(/apps/12/Chart)。
 * 两轮差分：A=152 生产子应用（修复前，1px）；B=devDebug 挂本地 8017 修复构建（2px）。
 * 152 无本周疼痛评分数据，仅在浏览器侧对 getHuLiSjByTime 响应注入合成 VS1008 序列，
 * 不写数据库、不修改真实业务数据；注射标记写入 result.json（synthetic=true）。
 * 断言：疼痛评分折线 stroke-width、其他折线不回归；输出截图与 SVG 直方图。
 */
const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')

const BASE = process.env.BASE_URL || 'http://192.168.1.152:8015'
const LOCAL_SUBAPP = process.env.LOCAL_SUBAPP || '//localhost:8017'
const OUT = path.join(__dirname, 'shots')
fs.mkdirSync(OUT, { recursive: true })

// 口令来源顺序：E2E_PASSWORD 环境变量 -> 脚本同目录 .cred / .credential -> ~/.dfhis-e2e-env
function readPassword () {
  if (process.env.E2E_PASSWORD) return process.env.E2E_PASSWORD.trim()
  for (const name of ['.cred', '.credential']) {
    const p = path.resolve(__dirname, name)
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8').trim()
  }
  const envFile = path.join(process.env.HOME || '', '.dfhis-e2e-env')
  if (fs.existsSync(envFile)) {
    const map = {}
    fs.readFileSync(envFile, 'utf8').split('\n').forEach(line => {
      const i = line.indexOf('=')
      if (i > 0) map[line.slice(0, i).trim()] = line.slice(i + 1).trim()
    })
    if (map.DFHIS_PASSWORD) return map.DFHIS_PASSWORD
  }
  throw new Error('no password source: set E2E_PASSWORD or put .cred next to this script')
}
let ACCOUNT = 'DBA'
try {
  const envFile = path.join(process.env.HOME || '', '.dfhis-e2e-env')
  if (fs.existsSync(envFile)) {
    const line = fs.readFileSync(envFile, 'utf8').split('\n').find(l => l.startsWith('DFHIS_USERNAME='))
    if (line) ACCOUNT = line.slice('DFHIS_USERNAME='.length).trim()
  }
} catch (e) { /* 默认 DBA */ }
const PASSWORD = readPassword()
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args)

const BING_REN_ZY_ID = process.env.BING_REN_ZY_ID || '152773' // 01床 胡测试（呼吸一病区）
const CHART_QUERY = `jiuZhenLx=2&menZhenZyBz=2&bingRenZyId=${BING_REN_ZY_ID}&huLiLxId=8&huLiDjId=922&bingQuId=6637&uneditable=1`
const CHART_URL = `${BASE}/apps/12/Chart?${CHART_QUERY}`

// 覆盖最近两周、同值为主（构造与网格线重合的水平段）+ 少量波动斜段
function syntheticPainRecords () {
  const out = []
  const values = [8, 8, 8, 8, 4, 4, 8, 8, 8, 6, 6, 8, 8, 8, 8, 8, 8, 8, 4, 4, 8, 8, 8, 8, 8, 8, 8, 8]
  for (let i = 0; i < values.length; i++) {
    const day = new Date(Date.UTC(2026, 10, 4 + i))
    const date = day.toISOString().slice(0, 10)
    for (const hour of ['08:00:00', '16:00:00']) {
      out.push({
        huLiSjId: `SYN-${date}-${hour}`,
        bingRenZyId: BING_REN_ZY_ID,
        ceLiangSj: `${date} ${hour}`,
        shuJuXmId: '1008',
        shuJuXmMc: '疼痛评分',
        shuZhi1: String(values[i]),
        shuJuXmDw: '分',
        tiWenDanXmLx: 1,
        huLiLxId: '1',
        huLiDjId: '922',
        ceLiangFs: 'NRS',
        shuJuLy: 'SYNTHETIC_E2E_DFHIS_33151'
      })
    }
  }
  return out
}

const PAIN = syntheticPainRecords()

// 152 现有 4 个体温单模板均无 <ChartPoint dataSource="VS1008">（疼痛在 922 模板仅是文本行），
// 陕健医客户模板才有疼痛折线。为在 152 复现同一代码路径，这里在浏览器侧对
// getHuLiDjXgXx 响应注入合成疼痛曲线节点（克隆脉搏曲线 + 0~10 合成轴），不改数据库。
const PAIN_AXIS_XML = '<Axis id="painAxisSynthetic" name="疼痛" orientation="vertical" direction="backward" visible="false" x="0" y="0" width="45" dock="right" showName="false" unit="分" showLabel="false" labelPosition="on" originalValue="0" minValue="0" maxValue="10" stepLength="240" step="2" showStepLine="false" stepLineWidth="1" stepLineLength="0" stepLineColor="red" showMinorLabel="false" showMinorLine="false" minorStep="1" minorLineWidth="1" minorLineColor="#c0c0c0"/>'
const PAIN_POINT_XML = '<ChartPoint name="疼痛评分曲线-合成验证" verticalAxis="painAxisSynthetic" horizontalAxis="timeAxis" horizontalStep="4" displayStyle="Point" pointStyle="Cross" foreColor="#FF0000" linked="true" fontSize="8" dataSource="VS1008"/>'

function injectPainCurveIntoBody (body) {
  const rows = body && body.returnData && Array.isArray(body.returnData) ? body.returnData : (body && body.returnData && body.returnData.data) || []
  let touched = 0
  rows.forEach(row => {
    ;(row.huLiDjPzList || []).forEach(cfg => {
      if (typeof cfg.huLiDjPzXx !== 'string') return
      try {
        const pz = JSON.parse(cfg.huLiDjPzXx)
        if (typeof pz.template !== 'string' || !pz.template.includes('VS1002')) return
        if (!pz.template.includes('painAxisSynthetic')) {
          pz.template = pz.template
            .replace('<Axis id="temperatureAxis"', PAIN_AXIS_XML + '<Axis id="temperatureAxis"')
            .replace('<ChartPoint name="脉搏曲线"', PAIN_POINT_XML + '<ChartPoint name="脉搏曲线"')
        }
        cfg.huLiDjPzXx = JSON.stringify(pz)
        touched++
      } catch (e) { /* 保持原样 */ }
    })
  })
  return touched
}

function attachTemplateInjection (page, tag, notes) {
  return page.route('**/getHuLiDjXgXx*', async route => {
    const response = await route.fetch()
    let body
    try { body = await response.json() } catch (e) {
      notes.push({ tag, event: 'tpl_json_parse_error', message: e.message.slice(0, 120) })
      return route.fulfill({ response })
    }
    const touched = injectPainCurveIntoBody(body)
    notes.push({ tag, event: 'template_injected', touched, syntheticAxis: 'painAxisSynthetic', syntheticPointDataSource: 'VS1008' })
    await route.fulfill({ response, body: JSON.stringify(body) })
  })
}

function attachInjection (page, tag, notes) {
  return page.route('**/getHuLiSjByTime*', async route => {
    const req = route.request()
    const post = (req.postData() || '').slice(0, 300)
    const response = await route.fetch()
    let body
    try { body = await response.json() } catch (e) {
      notes.push({ tag, event: 'json_parse_error', message: e.message.slice(0, 120) })
      return route.fulfill({ response })
    }
    const roots = [body, body && body.returnData, body && body.returnData && body.returnData.data, body && body.data, body && body.result]
    const root = roots.find(r => r && ('signHuLiSjList' in r))
    notes.push({ tag, event: 'getHuLiSjByTime', url: req.url(), post, topKeys: Object.keys(body || {}), returnDataKeys: Object.keys((body && body.returnData) || {}), injected: !!root, existing: Array.isArray(root && root.signHuLiSjList) ? root.signHuLiSjList.length : null })
    if (!root) return route.fulfill({ response, body: JSON.stringify(body) })
    root.signHuLiSjList = [...(Array.isArray(root.signHuLiSjList) ? root.signHuLiSjList : []), ...PAIN]
    await route.fulfill({ response, body: JSON.stringify(body) })
  })
}

async function removeMasks (page) {
  await page.evaluate(`document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())`).catch(() => {})
}

async function login (browser, tag, gray) {
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, ignoreHTTPSErrors: true })
  const page = await context.newPage()
  const notes = []
  page.on('pageerror', e => notes.push({ tag, event: 'pageerror', message: e.message.slice(0, 200) }))
  page.on('request', req => {
    if (/getHuLiDjXgXx|getHuLiDjByConditions/.test(req.url())) notes.push({ tag, event: 'config_request', url: req.url(), post: (req.postData() || '').slice(0, 400) })
    if (LOCAL_SUBAPP.includes('localhost') && req.url().includes('localhost:8017')) notes.push({ tag, event: 'local_chunk', url: req.url().slice(0, 180) })
  })
  page.on('response', async res => {
    if (!/getHuLiDjXgXx|getHuLiSjByTime/.test(res.url())) return
    if (/getHuLiSjByTime/.test(res.url())) {
      try {
        const b = await res.json()
        const d = b.returnData || {}
        notes.push({ tag, event: 'api_response', url: res.url().split('?')[0].split('/').pop(), returnCode: b.returnCode, signCount: Array.isArray(d.signHuLiSjList) ? d.signHuLiSjList.length : null, painCount: Array.isArray(d.signHuLiSjList) ? d.signHuLiSjList.filter(x => String(x.shuJuXmId) === '1008').length : null })
      } catch (e) { notes.push({ tag, event: 'api_response_error', message: e.message.slice(0, 100) }) }
      return
    }
    try {
      const body = await res.json()
      const rows = (body.returnData && (Array.isArray(body.returnData) ? body.returnData : body.returnData.data)) || []
      const cfg = rows[0] && rows[0].huLiDjPzList && rows[0].huLiDjPzList[0]
      const tpl = cfg ? String(cfg.huLiDjPzXx || '') : ''
      const json = tpl.trim().startsWith('{') ? JSON.parse(tpl) : {}
      const xml = String(json.template || tpl)
      fs.writeFileSync(path.join(__dirname, 'template-922.xml'), xml)
      const painNode = (xml.match(/<[^>]*dataSource="VS1008"[^>]*>/g) || []).slice(0, 4)
      notes.push({ tag, event: 'template', rows: rows.length, huLiDjPzListCount: rows[0] ? (rows[0].huLiDjPzList || []).length : 0, templateLength: xml.length, painNode, dataSources: [...new Set((xml.match(/dataSource="[^"]+"/g) || []).map(s => s.slice(12, -1)))].slice(0, 40), hasPain: xml.includes('VS1008') })
    } catch (e) { notes.push({ tag, event: 'template_error', message: e.message.slice(0, 120) }) }
  })
  await attachInjection(page, tag, notes)
  await attachTemplateInjection(page, tag, notes)

  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(4000)
  await page.evaluate(gray
    ? `sessionStorage.setItem('devDebug','test'); sessionStorage.setItem('df-web-zhuyuanhsz','${LOCAL_SUBAPP}')`
    : `sessionStorage.removeItem('devDebug'); sessionStorage.removeItem('df-web-zhuyuanhsz')`)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(4000)
  await page.getByPlaceholder('请输入账户/账号').fill(ACCOUNT).catch(async () => page.locator('input').first().fill(ACCOUNT))
  await page.getByPlaceholder('请输入您的密码').fill(PASSWORD).catch(async () => page.locator('input[type="password"]').fill(PASSWORD))
  await page.waitForTimeout(800)
  await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  await page.waitForTimeout(2500)
  for (let i = 0; i < 20; i++) {
    const item = page.locator('.applicationPop .app-item:visible, .el-select-dropdown:visible li').filter({ hasText: '病区护士站' }).first()
    if (await item.count()) { await item.click().catch(() => {}); break }
    await page.waitForTimeout(500)
  }
  await page.getByRole('button', { name: /登\s*录/ }).click().catch(() => page.click('button:has-text("登")'))
  await page.waitForTimeout(6000)
  const deptDialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '选择病区' }).first()
  if (await deptDialog.isVisible().catch(() => false)) {
    await deptDialog.getByText('呼吸与危重症医学科一病区', { exact: false }).first().click().catch(() => {})
    await page.waitForTimeout(800)
    await deptDialog.getByRole('button', { name: /确\s*定/ }).last().click().catch(() => {})
  }
  await page.waitForTimeout(8000)
  await removeMasks(page)
  log(tag, 'login done', page.url())
  return { context, page, notes }
}

async function openChart (page, tag, notes) {
  await page.goto(CHART_URL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(12000)
  await removeMasks(page)
  await page.screenshot({ path: path.join(OUT, `${tag}-chart.png`), fullPage: false })
  const chartEl = page.locator('.vital-sign-chart').first()
  if (await chartEl.count()) await chartEl.screenshot({ path: path.join(OUT, `${tag}-chart-element.png`) }).catch(() => {})
  const info = await page.evaluate(`(() => {
    const svgs = [...document.querySelectorAll('svg')]
    const withPaths = svgs.map(s => ({ paths: s.querySelectorAll('path').length, svg: s }))
    withPaths.sort((a,b) => b.paths - a.paths)
    const target = withPaths[0]?.svg
    const hist = {}
    if (target) {
      for (const p of target.querySelectorAll('path')) {
        const stroke = (p.getAttribute('stroke') || p.style.stroke || '').toLowerCase()
        const width = p.getAttribute('stroke-width') || p.style.strokeWidth || ''
        const key = stroke + ' | ' + width
        hist[key] = (hist[key] || 0) + 1
      }
    }
    const chartVue = document.querySelector('.vital-sign-chart')
    const vm = chartVue && chartVue.__vue__
    const parent = vm && vm.$parent
    const signList = (parent && parent.signList) || []
    const chain = []
    let cur = vm
    for (let i = 0; i < 8 && cur; i++) {
      chain.push({ i, name: (cur.$options && cur.$options.name) || '', signListLen: Array.isArray(cur.signList) ? cur.signList.length : null, selectedWeek: cur.selectedWeek, weeksCount: Array.isArray(cur.weeks) ? cur.weeks.length : null })
      cur = cur.$parent
    }
    const vueInfo = {
      hasVue: !!vm,
      chain,
      signListLen: signList.length,
      painCount: signList.filter(s => String(s.shuJuXmId) === '1008').length,
      selectedWeek: parent && parent.selectedWeek,
      weeksCount: parent && parent.weeks && parent.weeks.length,
      currentRow: parent && parent.currentRow ? { start: String(parent.currentRow.start), end: String(parent.currentRow.end) } : null,
      showSvg: parent && parent.showSvg
    }
    return {
      title: document.title,
      url: location.href,
      text: document.body.innerText.slice(0, 1200),
      vueInfo,
      svgCount: svgs.length,
      chartPaths: withPaths[0]?.paths || 0,
      hist,
      svgOuter: target ? target.outerHTML.slice(0, 1500000) : '',
      frames: [...document.querySelectorAll('iframe')].map(f => f.src)
    }
  })()`)
  if (info.svgOuter) fs.writeFileSync(path.join(OUT, `${tag}-chart.svg`), info.svgOuter)
  delete info.svgOuter
  // 打印路径取证：buildTiWenDanPrintData 仅做 DOM→HTML 组装（打印真正的发送在 printCurrent 中，
  // 会写打印记录，E2E 不触发），这里只读构建结果并统计疼痛折线线宽。
  info.printCheck = await page.evaluate(async () => {
    let vm = document.querySelector('.vital-sign-chart') && document.querySelector('.vital-sign-chart').__vue__
    while (vm && !(vm.$options && vm.$options.name === 'Chart' && vm.$refs && vm.$refs.vitalSignChart)) vm = vm.$parent
    if (!vm) return { error: 'chart vm not found' }
    const dom = vm.$refs.vitalSignChart.$el.querySelector('.charts')
    const pc = await vm.buildTiWenDanPrintData([dom])
    const html = String((pc && pc.htmlContent) || '')
    const c = re => (html.match(re) || []).length
    const i = html.toLowerCase().indexOf('#ff0000')
    return {
      length: html.length,
      styleWidth1: c(/stroke-width:\s*1(?![0-9])/gi),
      styleWidth2: c(/stroke-width:\s*2(?![0-9])/gi),
      attrWidth1: c(/stroke-width="1(?![0-9])"/gi),
      attrWidth2: c(/stroke-width="2(?![0-9])"/gi),
      hasRed: i >= 0,
      redSnippet: i >= 0 ? html.slice(Math.max(0, i - 220), i + 80) : ''
    }
  }).catch(e => ({ error: e.message.slice(0, 120) }))
  log(tag, 'printCheck', JSON.stringify(info.printCheck).slice(0, 400))
  notes.push({ tag, event: 'chart_dom', ...info })
  log(tag, 'chart url', info.url, 'svg', info.svgCount, 'paths', info.chartPaths)
  log(tag, 'hist', JSON.stringify(info.hist))
  return info
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const result = { base: BASE, chartUrl: CHART_URL, synthetic: true, injectedRecords: PAIN.length, passes: {} }
  try {
    for (const pass of [{ tag: 'A-baseline-152', gray: false }, { tag: 'B-fixed-8017', gray: true }].filter(p => !process.env.ONLY || p.tag.startsWith(process.env.ONLY))) {
      const { context, page, notes } = await login(browser, pass.tag, pass.gray)
      const info = await openChart(page, pass.tag, notes)
      const hist = info.hist || {}
      const pain1 = hist['#ff0000 | 1'] || 0
      const pain2 = hist['#ff0000 | 2'] || 0
      const expectedWidth = pass.gray ? 2 : 1
      const verdict = pass.gray ? (pain2 >= 13 && pain1 === 0) : (pain1 >= 13)
      result.passes[pass.tag] = { gray: pass.gray, info, notes, assertion: { expectedWidth, pain1px: pain1, pain2px: pain2, verdict } }
      log(pass.tag, 'ASSERT', JSON.stringify({ expectedWidth, pain1px: pain1, pain2px: pain2, verdict }))
      await context.close()
    }
  } finally {
    fs.writeFileSync(path.join(__dirname, 'chart-verify.json'), JSON.stringify(result, null, 2))
    await browser.close()
  }
  log('result written')
})().catch(err => { console.error('FATAL', err.message); process.exit(1) })
