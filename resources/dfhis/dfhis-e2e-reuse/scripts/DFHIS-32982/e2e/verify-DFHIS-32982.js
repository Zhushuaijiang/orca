// DFHIS-32982 E2E：医技划价(门诊划价)/检验执行(门诊执行) 绿色通道"绿"字标识
// 链路：登录152医技管理 -> 医技划价 -> 患者列表/患者信息栏 -> 检验执行 -> 病人列表/病人抬头
// 正例：用真实接口 saveDanBaoList 给列表首位患者插入绿通担保(danBaoLx=11 lvsetdbz=1)，验证标识出现与悬停文案；结束后作废清理
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const baseUrl = process.env.UI_BASE_URL || 'http://localhost:9000'
const evidenceDir = path.resolve(__dirname, 'evidence')
fs.mkdirSync(evidenceDir, { recursive: true })

const env = fs.readFileSync(path.join(process.env.HOME, '.dfhis-e2e-env'), 'utf8')
  .trim().split('\n').reduce((acc, line) => {
    const idx = line.indexOf('=')
    acc[line.slice(0, idx)] = line.slice(idx + 1)
    return acc
  }, {})

const consoleErrors = []
const pageErrors = []
let danBaoApiSeen = 0
let danBaoApiHeaders = null
const shot = (page, name) => page.screenshot({ path: path.join(evidenceDir, `DFHIS-32982-${name}.png`) })

function findVmSource (name) {
  return `(() => {
    const seen = new Set()
    function walk (vm) {
      if (!vm || seen.has(vm)) return null
      seen.add(vm)
      if (vm.$options && vm.$options.name === ${JSON.stringify(name)}) return vm
      for (const child of (vm.$children || [])) { const hit = walk(child); if (hit) return hit }
      return null
    }
    for (const element of document.querySelectorAll('*')) {
      if (element.__vue__) { const hit = walk(element.__vue__); if (hit) return hit }
    }
    return null
  })()`
}

async function removeOverlays (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())
  }).catch(() => {})
}

async function clickText (page, text, scope = '') {
  return page.evaluate(({ text, scope }) => {
    const root = scope ? document.querySelector(scope) : document
    if (!root) return false
    const candidates = [...root.querySelectorAll('*')]
      .filter(el => el.offsetParent !== null && (el.innerText || '').trim() === text)
    const target = candidates.find(el => el.children.length === 0) || candidates[candidates.length - 1]
    if (target) { target.click(); return true }
    return false
  }, { text, scope })
}

async function login (page) {
  await page.goto(`${baseUrl}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 120000 })
  await page.fill('input[placeholder="请输入账户/账号"]', env.DFHIS_USERNAME)
  await page.keyboard.press('Tab')
  await page.waitForTimeout(2500)
  await page.click('input[placeholder="请选择系统"]')
  await page.waitForSelector('.applicationPop', { timeout: 15000 })
  const selected = await page.evaluate(() => {
    const target = [...document.querySelectorAll('.applicationPop li.app-item')]
      .find(el => (el.innerText || '').includes('医技管理'))
    if (target) { target.click(); return true }
    return false
  })
  if (!selected) throw new Error('登录应用列表中未找到医技管理')
  await page.fill('input[type="password"]', env.DFHIS_PASSWORD)
  await page.evaluate(() => {
    const button = [...document.querySelectorAll('button')]
      .find(el => (el.innerText || '').replace(/\s/g, '') === '登录')
    if (button) button.click()
  })
  await page.waitForTimeout(12000)
  if ((await page.locator('body').innerText()).includes('选择科室')) {
    await page.evaluate(() => {
      const card = [...document.querySelectorAll('.df-dialog__wrapper .df-card')]
        .find(el => el.offsetParent !== null)
      if (card) card.click()
    })
    await page.waitForTimeout(800)
    await page.evaluate(() => {
      const button = [...document.querySelectorAll('.df-dialog__wrapper button')]
        .find(el => el.offsetParent !== null && (el.innerText || '').trim() === '确定')
      if (button) button.click()
    })
    await page.waitForTimeout(8000)
  }
  await shot(page, '01-after-login')
}

const findSelectKeshiVmSource = `(() => {
  const seen = new Set()
  function walk (vm) {
    if (!vm || seen.has(vm)) return null
    seen.add(vm)
    if (vm.zhuGuanKsBzChange && vm.keShiSelectOptions !== undefined && vm.tableData !== undefined) return vm
    for (const child of (vm.$children || [])) { const hit = walk(child); if (hit) return hit }
    return null
  }
  for (const element of document.querySelectorAll('*')) {
    if (element.__vue__) { const hit = walk(element.__vue__); if (hit) return hit }
  }
  return null
})()`

async function handleDeptDialog (page) {
  const vmReady = await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && vm.keShiSelectOptions && vm.keShiSelectOptions.length > 0 && vm.tableData.length > 0
  }, findSelectKeshiVmSource, { timeout: 20000 }).then(() => true).catch(() => false)
  if (!vmReady) return false
  await page.evaluate(source => {
    const vm = eval(source)
    const ks = vm.keShiSelectOptions.find(k => (k.keShiMc || '').trim() === '检验科') ||
      vm.keShiSelectOptions.find(k => /检验|放射|超声|影像|心电|病理|皮肤科/i.test(k.keShiMc || '')) ||
      vm.keShiSelectOptions[0]
    const row = vm.tableData[0]
    row.keShiId = ks.keShiId
    row.keShiMc = ks.keShiMc
    row.keShiObj = { keShiId: ks.keShiId, keShiMc: ks.keShiMc }
    row.isZhuGuanKs = 1
  }, findSelectKeshiVmSource)
  await page.waitForTimeout(800)
  await page.evaluate(source => { const vm = eval(source); if (vm) vm.btnOkClick() }, findSelectKeshiVmSource)
  await page.waitForTimeout(6000)
  return true
}

async function openMenuPage (page, menuName, waitVmName) {
  await removeOverlays(page)
  // 登录后/切换系统可能弹出"选择科室"弹窗（门户壳 SelectKeshi 组件），先处理再开菜单
  await handleDeptDialog(page)
  await removeOverlays(page)
  // 目标页可能已随会话恢复直接打开（#apps-37 内已有目标组件），先等 12s，未命中再走菜单抽屉
  const already = await page.waitForFunction(source => Boolean(eval(source)), findVmSource(waitVmName), { timeout: 12000 }).then(() => true).catch(() => false)
  if (already) {
    await page.waitForTimeout(3000)
    await handleDeptDialog(page)
    return
  }
  const menuOpened = await clickText(page, '菜单')
  if (!menuOpened) throw new Error('未找到门户"菜单"入口')
  await page.waitForTimeout(2500)
  const clicked = await clickText(page, menuName)
  if (!clicked) throw new Error(`菜单中未找到"${menuName}"`)
  await page.waitForSelector('#apps-37', { timeout: 60000 })
  await page.waitForFunction(source => Boolean(eval(source)), findVmSource(waitVmName), { timeout: 60000 })
  await page.waitForTimeout(3000)
  await handleDeptDialog(page)
}

// 子应用内部路由直推（qiankun 子应用挂载后，用其根 vm 的 router 切换页面）
async function childRoutePush (page, routePath) {
  await page.evaluate(routePath => {
    let root = null
    for (const element of document.querySelectorAll('#apps-37 *')) {
      if (element.__vue__) {
        let vm = element.__vue__
        while (vm.$parent) vm = vm.$parent
        root = vm
        break
      }
    }
    if (!root || !root.$router) throw new Error('未找到子应用根 router')
    root.$router.push(routePath)
  }, routePath)
}

async function pageEval (page, source, fn, withArg) {
  return page.evaluate(({ source, fnSource, withArg }) => {
    const vm = eval(source)
    if (!vm) return null
    // eslint-disable-next-line no-new-func
    return Function('vm', 'withArg', 'return (' + fnSource + ')(vm, withArg)')(vm, withArg)
  }, { source, fnSource: fn.toString(), withArg })
}

async function main () {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1920, height: 1017 } })
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })
  page.on('pageerror', err => pageErrors.push(err.message))
  page.on('request', req => {
    if (req.url().includes('/jj-guahao/shouFei/getListDanBaoByBingRenIds')) {
      danBaoApiSeen += 1
      danBaoApiHeaders = req.headers()
    }
  })
  page.on('response', async resp => {
    if (resp.url().includes('/winbff-linchuanggy/yiJiHj/getMenZhenBingRenXxList')) {
      try {
        const j = await resp.json()
        console.log('HUAJIA LIST RESP code=', j.returnCode, 'rows=', j.returnData && j.returnData.list ? j.returnData.list.length : 'n/a', 'msg=', (j.returnMessage || '').slice(0, 80))
      } catch (e) { console.log('HUAJIA LIST RESP status=', resp.status()) }
    }
  })

  await login(page)
  console.log('STEP: login done')
  await openMenuPage(page, '医技划价', 'MzHuaJiaBinRenLb')
  console.log('STEP: yijihuaJia open done')
  await page.waitForFunction(() => (document.querySelector('#apps-37')?.innerText || '').includes('门诊划价'), { timeout: 30000 })
  console.log('STEP: menzhen huajia text visible')

  // 等首次查询 + 担保批量接口（本需求新增调用）；默认时间范围无数据时拉大到 90 天重查（复用 DFHIS-32814 经验，152 偶发慢需重试）
  const listVm = findVmSource('MzHuaJiaBinRenLb')
  let listReady = false
  for (let attempt = 0; attempt < 3 && !listReady; attempt++) {
    listReady = await page.waitForFunction(source => {
      const vm = eval(source)
      return vm && Array.isArray(vm.mzBrTableData) && vm.mzBrTableData.length > 0
    }, listVm, { timeout: 45000 }).then(() => true).catch(() => false)
    if (!listReady) {
      console.log(`HUAJIA LIST EMPTY (attempt ${attempt}), widen date range to 90 days and re-query`)
      await pageEval(page, listVm, vm => {
        const end = new Date(); end.setHours(23, 59, 59, 999)
        const start = new Date(Date.now() - 89 * 86400000); start.setHours(0, 0, 0, 0)
        vm.queryDatePickerValue = [start, end]
        if (typeof vm.handleQueryDateChange === 'function') vm.handleQueryDateChange()
        else if (typeof vm.handlChaXunClick === 'function') vm.handlChaXunClick()
      })
    }
  }
  if (!listReady) throw new Error('病人列表为空（已尝试 90 天范围 x3）')
  await page.waitForTimeout(2500)
  let listInfo = await pageEval(page, listVm, vm => ({
    len: vm.mzBrTableData.length,
    first: vm.mzBrTableData[0] ? { bingRenId: vm.mzBrTableData[0].bingRenId, bingRenXm: vm.mzBrTableData[0].bingRenXm, lvSeTdBz: vm.mzBrTableData[0].lvSeTdBz, danBaoMc: vm.mzBrTableData[0].danBaoMc } : null,
    anyGreen: vm.mzBrTableData.some(r => Number(r.lvSeTdBz) === 1)
  }))
  console.log('HUAJIA LIST BEFORE:', JSON.stringify(listInfo))
  console.log('DANBAO REQ HEADER KEYS:', danBaoApiHeaders ? Object.keys(danBaoApiHeaders).join(',') : 'none')
  await shot(page, '02-huajia-list-before')

  // 用页面同源请求头直调真实接口，为首位患者插入绿通担保（danBaoLx=11 lvsetdbz=1 jiancheng=绿色通道）
  const target = listInfo.first
  const userInfo = await page.evaluate(() => {
    const raw = sessionStorage.getItem('userInfo')
    return raw ? JSON.parse(raw) : {}
  })
  const tokenValue = await page.evaluate(() => sessionStorage.getItem('token') || '')
  const curlPost = (url, body) => {
    const hdr = []
    Object.keys(danBaoApiHeaders || {}).forEach(k => {
      if (!k.startsWith('sec-') && !['accept', 'content-type', 'referer', 'user-agent', 'host', 'connection', 'content-length'].includes(k)) hdr.push(`-H`, `${k}: ${danBaoApiHeaders[k]}`)
    })
    hdr.push('-H', 'Content-Type: application/json')
    hdr.push('-H', `Authorization: ${tokenValue}`)
    const raw = JSON.stringify(body).replace(/'/g, "'\\''")
    const out = require('child_process').execSync(`curl -s -m 30 -X POST 'http://localhost:9000/api/${url}' ${hdr.map(x => JSON.stringify(x)).join(' ')} --data-raw '${raw}'`, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })
    try { return JSON.parse(out) } catch (e) { return { returnCode: -1, returnMessage: out.slice(0, 200) } }
  }
  const saveDanBao = async (row) => {
    // 经门户代理 + 页面会话头直调真实接口（in-page fetch 对该 POST 拿到网关空体 500，curl 通道已验证可行）
    const hdr = []
    Object.keys(danBaoApiHeaders || {}).forEach(k => {
      if (!k.startsWith('sec-') && !['accept', 'content-type', 'referer', 'user-agent', 'host', 'connection', 'content-length'].includes(k)) hdr.push(`-H`, `${k}: ${danBaoApiHeaders[k]}`)
    })
    hdr.push('-H', 'Content-Type: application/json')
    hdr.push('-H', `Authorization: ${tokenValue}`)
    const body = JSON.stringify([row]).replace(/'/g, "'\\''")
    const cmd = `curl -s -m 30 -X POST 'http://localhost:9000/api/jj-guahao/shouFei/saveDanBaoList' ${hdr.map(x => JSON.stringify(x)).join(' ')} --data-raw '${body}'`
    const out = require('child_process').execSync(cmd, { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 })
    let json = {}
    try { json = JSON.parse(out) } catch (e) { json = { returnCode: -1, returnMessage: out.slice(0, 200) } }
    return { code: json.returnCode, msg: json.returnMessage || '' }
  }
  const pad2 = n => String(n).padStart(2, '0')
  const nowStr = () => {
    const d = new Date()
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
  }
  // 日期型担保(danBaoFw=1)：截止=今天+(有效天数-1) 23:59:59，与服务端 insertDanBao 校验一致
  const YOUXIAO_TS = 90
  const jzRq = () => {
    const d = new Date(Date.now() + (YOUXIAO_TS - 1) * 86400000)
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} 23:59:59`
  }
  // 幂等：目标患者已有有效绿通担保则复用，否则插入（避免重复用例残留多行）
  const existingRows = (curlPost('jj-guahao/shouFei/getListDanBaoByBingRenIds', [target.bingRenId]).returnData || [])
    .filter(r => r.danBaoLx === '11' && Number(r.zuoFeiBz) !== 1)
  let insertResult = { code: 1, msg: 'reused existing' }
  if (!existingRows.length) {
    insertResult = await saveDanBao({
      bingRenId: target.bingRenId,
      danBaoLx: '11',
      danBaoLxMc: '担保天数',
      jianCheng: '绿色通道',
      danBaoJzRq: jzRq(),
      danBaoJe: 0,
      danBaoFw: '1',
      danBaoRen: userInfo.yongHuId || '',
      danBaoRxM: userInfo.zhiGongXm || 'DBA',
      caoZuoYuan: userInfo.yongHuId || '',
      xiTongSj: nowStr(),
      dtoState: 0
    })
  }
  console.log('DANBAO INSERT:', JSON.stringify(insertResult), 'existing:', existingRows.length)
  if (insertResult.code !== 1) throw new Error('担保插入失败: ' + JSON.stringify(insertResult))

  // 重新查询病人列表，等待首位患者出现绿字
  await pageEval(page, listVm, vm => { vm.handlChaXunClick() })
  await page.waitForFunction((source) => {
    const vm = eval(source)
    return vm && Array.isArray(vm.mzBrTableData) && vm.mzBrTableData.length > 0 && Number(vm.mzBrTableData[0].lvSeTdBz) === 1
  }, listVm, { timeout: 30000 })
  listInfo = await pageEval(page, listVm, vm => ({
    first: { bingRenId: vm.mzBrTableData[0].bingRenId, bingRenXm: vm.mzBrTableData[0].bingRenXm, lvSeTdBz: vm.mzBrTableData[0].lvSeTdBz, danBaoMc: vm.mzBrTableData[0].danBaoMc },
    greenCount: vm.mzBrTableData.filter(r => Number(r.lvSeTdBz) === 1).length
  }))
  console.log('HUAJIA LIST AFTER:', JSON.stringify(listInfo))
  await shot(page, '03-huajia-list-green')

  // DOM 断言：列表姓名前有绿徽标
  const listBadge = await page.evaluate(() => {
    const container = document.querySelector('#apps-37')
    const badge = container && container.querySelector('.lv-se-td-badge')
    return badge ? { text: badge.innerText, visible: badge.offsetParent !== null } : null
  })
  console.log('LIST BADGE:', JSON.stringify(listBadge))
  if (!listBadge || listBadge.text !== '绿') throw new Error('病人列表未出现绿字徽标')

  // 悬停徽标 -> tooltip 显示担保类型（先移除遮挡指针事件的可见弹窗）
  await page.evaluate(() => {
    document.querySelectorAll('.df-dialog__wrapper, .v-modal, .df-utils-message-wrapper, .el-message').forEach(el => {
      if (el.offsetParent !== null || getComputedStyle(el).display !== 'none') el.remove()
    })
  })
  await page.hover('.lv-se-td-badge')
  await page.waitForTimeout(1200)
  const tooltipText = await page.evaluate(() => {
    const pop = [...document.querySelectorAll('.df-popper, [role="tooltip"], .df-tooltip__popper')]
      .find(el => el.offsetParent !== null && (el.innerText || '').includes('担保类型'))
    return pop ? pop.innerText.trim() : null
  })
  console.log('LIST TOOLTIP:', JSON.stringify(tooltipText))
  await shot(page, '04-huajia-list-tooltip')
  if (!tooltipText || !tooltipText.includes('绿色通道')) throw new Error('列表徽标悬停未显示担保类型')

  // 选中该患者 -> 右上患者信息栏徽标
  await pageEval(page, listVm, vm => { vm.handleBingRenLbRowClick(vm.mzBrTableData[0]) })
  await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && vm.readCardPatientInfo && vm.readCardPatientInfo.dtoZjJiuZhenXx && vm.readCardPatientInfo.dtoZjJiuZhenXx.xingMing
  }, findVmSource('MzHuaJiaMingXi'), { timeout: 30000 })
  await page.waitForTimeout(2500)
  const barInfo = await pageEval(page, findVmSource('MzHuaJiaMingXi'), vm => ({
    bingRenId: vm.readCardPatientInfo.bingRenId,
    xingMing: vm.readCardPatientInfo.dtoZjJiuZhenXx.xingMing,
    mapInfo: vm.lvSeTdDanBaoMap ? vm.lvSeTdDanBaoMap[vm.readCardPatientInfo.bingRenId] : null
  }))
  console.log('PATIENT BAR:', JSON.stringify(barInfo))
  await shot(page, '05-huajia-patient-bar')
  const barBadge = await page.evaluate(() => {
    const bars = [...document.querySelectorAll('#apps-37 .patient-info-bar, #apps-37 .df-patient-info')]
    for (const bar of bars) {
      const badge = bar.querySelector('.lv-se-td-badge')
      if (badge) return { text: badge.innerText, visible: badge.offsetParent !== null }
    }
    return null
  })
  console.log('BAR BADGE:', JSON.stringify(barBadge))
  if (!barBadge || barBadge.text !== '绿') throw new Error('患者信息栏未出现绿字徽标')

  // 检验执行（门诊执行）：菜单库 rukoudz=/jianYanZhiXing?diaoYongCs=yiJiKs，直接推子应用同路径
  await childRoutePush(page, '/jianYanZhiXing?diaoYongCs=yiJiKs')
  await page.waitForFunction(source => Boolean(eval(source)), findVmSource('MenZhenZhiXing'), { timeout: 60000 })
  await page.waitForTimeout(3000)
  await handleDeptDialog(page)
  const zxTextOk = await page.waitForFunction(() => {
    const text = document.querySelector('#apps-37')?.innerText || ''
    return text.includes('病人姓名')
  }, { timeout: 30000 }).then(() => true).catch(() => false)
  if (!zxTextOk) {
    const dump = await page.evaluate(() => (document.querySelector('#apps-37')?.innerText || '').slice(0, 300))
    console.log('ZHIXING PAGE TEXT DUMP:', JSON.stringify(dump))
    await shot(page, '06a-zhixing-stuck')
    throw new Error('检验执行页面未出现病人姓名列')
  }
  const zhiXingVm = findVmSource('MenZhenZhiXing')
  // 检验执行页不自动查询：把申请时间拉宽到 90 天后手动查询（先试未执行再试已执行）
  await pageEval(page, zhiXingVm, vm => {
    const end = new Date(); end.setHours(23, 59, 59, 999)
    const start = new Date(Date.now() - 89 * 86400000); start.setHours(0, 0, 0, 0)
    vm.dateValue = [start, end]
    vm.getListJianYanSqd()
  })
  let zxReady = await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && Array.isArray(vm.bingRenList) && vm.bingRenList.length > 0
  }, zhiXingVm, { timeout: 30000 }).then(() => true).catch(() => false)
  if (!zxReady) {
    await pageEval(page, zhiXingVm, vm => {
      vm.zhiXingBz = 1
      vm.getListJianYanSqd()
    })
    zxReady = await page.waitForFunction(source => {
      const vm = eval(source)
      return vm && Array.isArray(vm.bingRenList) && vm.bingRenList.length > 0
    }, zhiXingVm, { timeout: 30000 }).then(() => true).catch(() => false)
  }
  if (!zxReady) throw new Error('检验执行病人列表为空（已尝试 90 天范围 未执行/已执行）')
  await page.waitForTimeout(1500)
  const zxInfo = await pageEval(page, zhiXingVm, (vm, id) => {
    const hit = vm.bingRenList.find(r => r.bingRenId === id)
    return {
      len: vm.bingRenList.length,
      hit: hit ? { bingRenId: hit.bingRenId, bingRenXm: hit.bingRenXm, lvSeTdBz: hit.lvSeTdBz, danBaoMc: hit.danBaoMc } : null,
      mapInfo: vm.lvSeTdDanBaoMap ? vm.lvSeTdDanBaoMap[id] : null
    }
  }, target.bingRenId)
  console.log('ZHIXING LIST:', JSON.stringify(zxInfo))
  await shot(page, '06-zhixing-list')
  if (!zxInfo.hit || Number(zxInfo.hit.lvSeTdBz) !== 1) throw new Error('检验执行病人列表未见绿通标识数据')

  // 病人抬头
  await pageEval(page, zhiXingVm, (vm, id) => {
    const hit = vm.bingRenList.find(r => r.bingRenId === id)
    vm.handleBingRenSelectionChange(hit)
  }, target.bingRenId)
  await page.waitForFunction((source) => {
    const vm = eval(source)
    return vm && vm.bingRenInfo && vm.bingRenInfo.dtoZjJiuZhenXx && vm.bingRenInfo.dtoZjJiuZhenXx.xingMing
  }, zhiXingVm, { timeout: 30000 })
  await page.waitForTimeout(2500)
  await shot(page, '07-zhixing-patient-header')
  const zxBarBadge = await page.evaluate(() => {
    const badge = document.querySelector('#apps-37 .df-patient-info .lv-se-td-badge')
    return badge ? { text: badge.innerText, visible: badge.offsetParent !== null } : null
  })
  console.log('ZHIXING HEADER BADGE:', JSON.stringify(zxBarBadge))

  // 清理：作废本用例插入的所有绿通担保（lx=11）
  const danBaoRows = (curlPost('jj-guahao/shouFei/getListDanBaoByBingRenIds', [target.bingRenId]).returnData || [])
    .map(r => ({ danBaoId: r.danBaoId, danBaoLx: r.danBaoLx, lvSeTdBz: r.lvSeTdBz, jianCheng: r.jianCheng, danBaoLxMc: r.danBaoLxMc, danBaoJzRq: r.danBaoJzRq, zuoFeiBz: r.zuoFeiBz }))
  console.log('DANBAO ROWS:', JSON.stringify(danBaoRows))
  for (const mine of (danBaoRows || []).filter(r => r.danBaoLx === '11' && Number(r.zuoFeiBz) !== 1)) {
    const delResult = await saveDanBao({ danBaoId: mine.danBaoId, bingRenId: target.bingRenId, danBaoLx: '11', dtoState: 2 })
    console.log('DANBAO VOID:', JSON.stringify(delResult))
  }

  // 清理后复测：回到医技划价，列表绿字消失
  await childRoutePush(page, '/yiJiHuaJia?guaZaiXt=yijigl&&chaXunTs=6')
  await page.waitForFunction(source => Boolean(eval(source)), findVmSource('MzHuaJiaBinRenLb'), { timeout: 60000 })
  await page.waitForTimeout(3000)
  await handleDeptDialog(page)
  await page.waitForFunction(source => {
    const vm = eval(source)
    return vm && Array.isArray(vm.mzBrTableData) && vm.mzBrTableData.length > 0
  }, findVmSource('MzHuaJiaBinRenLb'), { timeout: 30000 })
  await pageEval(page, findVmSource('MzHuaJiaBinRenLb'), vm => { vm.handlChaXunClick() })
  await page.waitForTimeout(4000)
  const afterVoid = await pageEval(page, findVmSource('MzHuaJiaBinRenLb'), vm => ({
    greenCount: vm.mzBrTableData.filter(r => Number(r.lvSeTdBz) === 1).length,
    badgeDom: document.querySelectorAll('#apps-37 .lv-se-td-badge').length
  }))
  console.log('AFTER VOID:', JSON.stringify(afterVoid))
  await shot(page, '08-after-void')

  const yijiglErrors = consoleErrors.filter(t => /8020|yijigl|MenZhenZhiXing|MzHuaJia|danBao|lvSeTd/i.test(t))
  console.log('CONSOLE ERRORS (yijigl):', JSON.stringify(yijiglErrors.slice(0, 10)))
  console.log('PAGE ERRORS:', JSON.stringify(pageErrors.slice(0, 10)))
  console.log('DANBAO API CALLS SEEN:', danBaoApiSeen)

  const ok = listBadge && barBadge && zxInfo.hit && Number(zxInfo.hit.lvSeTdBz) === 1 && afterVoid.greenCount === 0
  console.log(ok ? 'RESULT: PASS' : 'RESULT: FAIL')
  await browser.close()
  process.exit(ok ? 0 : 1)
}

main().catch(err => {
  console.error('E2E ERROR:', err && err.message)
  process.exit(2)
})
