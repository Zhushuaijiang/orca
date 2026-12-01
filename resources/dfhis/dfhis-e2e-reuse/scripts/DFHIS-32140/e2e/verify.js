/* DFHIS-32140 UI 验证：门诊病人列表祖先滚动残留复位
 * 注意：本环境 playwright-core 的 page.evaluate 不会自动调用字符串形式的
 * '() => {...}'（表达式只创建函数不调用），必须传真实 JS 函数。
 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const SHOTS = path.join(__dirname, 'shots')
fs.mkdirSync(SHOTS, { recursive: true })

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

async function shot (page, name) {
  await page.screenshot({ path: path.join(SHOTS, name), fullPage: false })
  console.log('[shot]', name)
}

async function removeOverlays (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper,.el-message,.v-modal').forEach(el => el.remove())
  }).catch(() => {})
}

async function dumpToast (page) {
  const txt = await page.evaluate(() => {
    const m = document.querySelector('.df-utils-message-wrapper')
    return m ? m.innerText.replace(/\n/g, ' | ').slice(0, 200) : ''
  }).catch(() => '')
  if (txt) console.log('[toast]', txt)
}

async function visibleSysValue (page) {
  // 两个登录变体各有一个"请选择系统"输入，取第一个可见的
  return page.evaluate(() => {
    const inputs = [...document.querySelectorAll('input[placeholder="请选择系统"]')]
    const vis = inputs.filter(i => i.offsetParent !== null)
    return (vis[0] || inputs[0] || {}).value || ''
  }).catch(() => '')
}

async function pickApp (page) {
  const input = await page.$('.applicationPop input[placeholder="请输入系统名称/系统ID/输入码"]')
  if (input) {
    await input.click()
    await input.fill('门诊医生站').catch(() => {})
    await sleep(1000)
  }
  // 点击后校验系统框已写入；过滤会触发列表重渲，必须每次重新查询节点
  for (let attempt = 0; attempt < 5; attempt++) {
    const items = await page.$$('.applicationPop .app-item')
    let clicked = false
    for (const it of items) {
      const t = (await it.innerText().catch(() => '')).replace(/\s/g, '')
      if (t.includes('门诊医生站')) {
        await it.evaluate(el => el.click()).catch(() => {})
        clicked = true
        break
      }
    }
    await sleep(800)
    const sysVal = await visibleSysValue(page)
    if (sysVal) return true
    if (!clicked) await sleep(600)
  }
  const dump = await page.$eval('.applicationPop', el => el.innerText.replace(/\n/g, '|').slice(0, 300)).catch(() => '(no drawer)')
  console.log('[login] pickApp 失败，抽屉内容:', dump)
  return false
}

;(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  page.on('pageerror', err => console.log('[pageerror]', err.message.slice(0, 200)))
  page.on('console', msg => {
    if (msg.type() === 'error') console.log('[console.error]', msg.text().slice(0, 200))
  })

  const cred = fs.readFileSync(path.join(__dirname, '..', '.e2e_cred'), 'utf8').trim()

  // 1. 登录：填工号 → 等 yonghuChange 结束 → 填密码 → 选系统 → 立即登录
  await page.goto('http://localhost:9000', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 60000 })
  await page.fill('input[placeholder="请输入账户/账号"]', process.env.E2E_USER || 'DBA')
  // 等工号解析（yonghuChange 异步）完成，避免后续再动工号框
  await sleep(3000)
  await page.fill('input[type="password"]', cred)
  await shot(page, '01-login-filled.png')
  // 选择系统：抽屉内过滤并点选门诊医生站
  const sysInput = await page.$('input[placeholder="请选择系统"]')
  if (sysInput) {
    await sysInput.click().catch(async () => sysInput.evaluate(el => el.click()))
    for (let i = 0; i < 20; i++) {
      await sleep(500)
      const loading = await page.$('.applicationPop .df-loading-mask:visible')
      if (!loading) break
    }
    await removeOverlays(page)
    const ok1 = await pickApp(page)
    console.log('[login] 选择系统:', ok1)
    await sleep(1200)
    await shot(page, '02-sys-selected.png')
  }
  const sysOk = await visibleSysValue(page)
  console.log('[login] 系统输入框值:', JSON.stringify(sysOk))
  await dumpToast(page)
  await shot(page, '03-before-login.png')
  // 等登录按钮可用后 JS 直发点击（避免 toast 遮挡）
  for (let i = 0; i < 20; i++) {
    const disabled = await page.$eval('button:has-text("登 录")', el => el.disabled).catch(() => true)
    if (!disabled) break
    await sleep(500)
  }
  await removeOverlays(page)
  await page.$eval('button:has-text("登 录")', el => el.click())
  await page.waitForTimeout(6000)
  await shot(page, '04-after-login.png')
  await dumpToast(page)

  // 2. 处理选择科室（如出现）：默认已选中首个科室卡片，对“可见”弹窗的确定按钮 JS 派发点击
  //    （page.$ 按 DOM 序返回第一个 .df-dialog，可能命中隐藏弹窗的按钮，导致点了个寂寞）
  for (let i = 0; i < 3; i++) {
    const ksOpen = await page.evaluate(() => {
      return [...document.querySelectorAll('.df-dialog')].some(d => d.offsetParent !== null && (d.innerText || '').includes('科室'))
    })
    if (!ksOpen) break
    await shot(page, `05-select-keshi-${i}.png`)
    const okRes = await page.evaluate(() => {
      const d = [...document.querySelectorAll('.df-dialog')].filter(x => x.offsetParent !== null).find(x => (x.innerText || '').includes('科室'))
      if (!d) return 'no-dialog'
      const btn = [...d.querySelectorAll('button')].find(b => (b.innerText || '').replace(/\s/g, '') === '确定')
      if (!btn) return 'no-btn'
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
      return 'clicked'
    })
    console.log('[keshi] 确定:', okRes)
    await page.waitForTimeout(3000)
  }
  await page.waitForTimeout(3000)
  await shot(page, '06-portal.png')

  // 3. 进入门诊医生站病人列表：优先找 Tab；没有则通过主应用 createTab 事件打开
  //    （beforeAddTab：无位置时先弹科室窗，选完打开挂起菜单；有位置直接开 Tab）
  let listTab = await page.$('.portal-tab-item:has-text("病人列表")')
  if (!listTab) {
    console.log('[nav] 无病人列表 Tab，派发 createTab /mzBingRenLb')
    await page.evaluate(() => window.globalEvent.emit('createTab', { path: '/mzBingRenLb', name: '门诊病人列表' }))
    await page.waitForTimeout(2000)
    // createTab 可能触发选择科室弹窗（无位置记忆时）
    for (let i = 0; i < 3; i++) {
      const ksOpen = await page.evaluate(() => {
        return [...document.querySelectorAll('.df-dialog')].some(d => d.offsetParent !== null && (d.innerText || '').includes('科室'))
      })
      if (!ksOpen) break
      await shot(page, `05b-select-keshi-${i}.png`)
      const okRes = await page.evaluate(() => {
        const d = [...document.querySelectorAll('.df-dialog')].filter(x => x.offsetParent !== null).find(x => (x.innerText || '').includes('科室'))
        if (!d) return 'no-dialog'
        const btn = [...d.querySelectorAll('button')].find(b => (b.innerText || '').replace(/\s/g, '') === '确定')
        if (!btn) return 'no-btn'
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
        return 'clicked'
      })
      console.log('[nav] 科室确定:', okRes)
      await page.waitForTimeout(3000)
    }
    await page.waitForTimeout(2000)
    listTab = await page.$('.portal-tab-item:has-text("病人列表")')
  }
  if (listTab) { await listTab.click().catch(() => listTab.evaluate(el => el.click())); await page.waitForTimeout(3000) }
  await shot(page, '07-list-initial.png')

  // 4. 确认列表页已渲染（搜索栏 + 表格）
  const searchBarVisible = await page.evaluate(() => {
    const bar = document.querySelector('#micro-app .df-search-bar')
    if (!bar) return false
    const r = bar.getBoundingClientRect()
    return r.height > 10 && r.top >= 0
  })
  console.log('[check] 搜索栏可见:', searchBarVisible)
  if (!searchBarVisible) {
    console.log('[fail] 病人列表页未按预期渲染，终止')
    await browser.close()
    process.exit(2)
  }

  // 5. 构造祖先滚动残留：给页面底部加临时填充，使祖先可滚动，再滚到 120px
  // 5.0 先诊断祖先链（overflow/scroll 尺寸），定位真实滚动容器
  const chain = await page.evaluate(() => {
    const micro = document.querySelector('#micro-app')
    if (!micro) return ['no #micro-app']
    const pad0 = document.createElement('div')
    pad0.style.height = '500px'
    micro.appendChild(pad0)
    let node = micro
    const out = []
    while (node && node !== document.documentElement) {
      const cs = getComputedStyle(node)
      out.push(`${node.tagName}.${node.className.toString().slice(0, 40)} ov=${cs.overflow}/${cs.overflowY} sh=${node.scrollHeight} ch=${node.clientHeight}`)
      node = node.parentElement
    }
    pad0.remove()
    return out
  })
  console.log('[chain] 祖先链:\n  ' + chain.join('\n  '))
  // 通用：找第一个 overflow:auto 祖先（.main-view-item），并触发一次子应用内路由往返
  const findScroller = () => page.evaluate(() => {
    const micro = document.querySelector('#micro-app')
    if (!micro) return null
    let node = micro
    while (node && node !== document.documentElement) {
      const cs = getComputedStyle(node)
      if (cs.overflow.includes('auto') || cs.overflowY === 'auto' || cs.overflowY === 'scroll') return node
      node = node.parentElement
    }
    return null
  })
  async function routeRoundTrip (tag) {
    const sample = () => page.evaluate(() => {
      const bar = document.querySelector('#micro-app .df-search-bar')
      let node = bar
      while (node && node !== document.documentElement) {
        const cs = getComputedStyle(node)
        if (cs.overflow.includes('auto') || cs.overflowY === 'auto' || cs.overflowY === 'scroll') {
          return { scrollTop: node.scrollTop, sh: node.scrollHeight, ch: node.clientHeight, barVisible: bar ? bar.offsetParent !== null : false }
        }
        node = node.parentElement
      }
      return null
    })
    const row = await page.$('.dx-datagrid-rowsview .dx-data-row')
    if (row) {
      await row.dblclick()
      await page.waitForTimeout(4000)
      await shot(page, `${tag}-away.png`)
      console.log(`[${tag}] 切走后采样:`, JSON.stringify(await sample()))
      const backTab = await page.$('.portal-tab-item:has-text("病人列表")')
      if (backTab) await backTab.click().catch(() => backTab.evaluate(el => el.click()))
    } else {
      await page.evaluate(() => window.globalEvent.emit('createTab', { path: '/menZhenBlCx', name: '门诊病历检索' }))
      await page.waitForTimeout(3500)
      await shot(page, `${tag}-away.png`)
      console.log(`[${tag}] 切走后采样:`, JSON.stringify(await sample()))
      const backTab = await page.$('.portal-tab-item:has-text("病人列表")')
      if (backTab) await backTab.click().catch(() => backTab.evaluate(el => el.click()))
      else await page.evaluate(() => window.globalEvent.emit('createTab', { path: '/mzBingRenLb', name: '门诊病人列表' }))
    }
    await page.waitForTimeout(4000)
  }
  const readState = () => page.evaluate(() => {
    const bar = document.querySelector('#micro-app .df-search-bar')
    const lay = document.querySelector('#micro-app .layaa')
    let node = bar
    let scrollers = []
    while (node && node !== document.documentElement) {
      const cs = getComputedStyle(node)
      if ((cs.overflow.includes('auto') || cs.overflowY === 'auto' || cs.overflowY === 'scroll') && node.scrollHeight > node.clientHeight) {
        scrollers.push({ cls: node.className.toString().slice(0, 60), scrollTop: node.scrollTop, sh: node.scrollHeight, ch: node.clientHeight })
      }
      node = node.parentElement
    }
    return { barTop: bar ? Math.round(bar.getBoundingClientRect().top) : null, pageH: lay ? lay.scrollHeight : null, scrollers }
  })

  // ===== 场景A（客户缺陷）：页面装得下 + 祖先残留 → 激活后必须复位 =====
  const stuckA = await page.evaluate(() => {
    const micro = document.querySelector('#micro-app')
    let node = micro
    while (node && node !== document.documentElement) {
      const cs = getComputedStyle(node)
      if (cs.overflow.includes('auto') || cs.overflowY === 'auto' || cs.overflowY === 'scroll') break
      node = node.parentElement
    }
    if (!node || node === document.documentElement) return null
    const pad = document.createElement('div')
    pad.id = '__dfhis32140_pad_a'
    pad.style.height = '500px'
    node.appendChild(pad) // 填充加在祖先内、页面根之外 → 祖先溢出但页面本身不溢出（=残留场景）
    node.scrollTop = 120
    return { cls: node.className.toString().slice(0, 60), scrollTop: node.scrollTop }
  })
  console.log('[A-构造] 残留滚动:', JSON.stringify(stuckA))
  await page.waitForTimeout(400)
  await shot(page, '08-A-stuck.png')
  const stuckAGeom = await readState()
  console.log('[A-卡住] 搜索栏 top =', stuckAGeom.barTop, '(负值=被裁掉，复现客户症状)')

  await routeRoundTrip('09-A')
  const afterA = await readState()
  await shot(page, '10-A-restored.png')
  console.log('[A-复位后] 搜索栏 top =', afterA.barTop, '祖先:', JSON.stringify(afterA.scrollers))
  const passA = stuckA && stuckA.scrollTop > 0 &&
    afterA.barTop !== null && afterA.barTop >= 40 && afterA.barTop < 200 &&
    afterA.scrollers.length > 0 && afterA.scrollers.every(s => s.scrollTop === 0)
  console.log(passA ? '[PASS-A] 残留复位' : '[FAIL-A] 残留未复位')
  await page.evaluate(() => { const p = document.getElementById('__dfhis32140_pad_a'); if (p) p.remove() })

  // ===== 场景B'（重开反馈·隔离验证）：页面自身溢出时，我们的代码不得重置位置 =====
  // 平台事实：keep-alive 切走时页面脱流，浏览器会把塌缩容器的 scrollTop 钳到 0（与本修复无关）。
  // 为隔离"我们的代码是否保留位置"：外层再放一个保高填充（挂容器上、随切走不脱流），
  // 防止容器塌缩触发浏览器钳制；页面内部同时放大填充制造合法溢出。
  const stuckB = await page.evaluate(() => {
    const micro = document.querySelector('#micro-app')
    let node = micro
    while (node && node !== document.documentElement) {
      const cs = getComputedStyle(node)
      if (cs.overflow.includes('auto') || cs.overflowY === 'auto' || cs.overflowY === 'scroll') break
      node = node.parentElement
    }
    if (!node || node === document.documentElement) return null
    const lay = document.querySelector('#micro-app .layaa')
    if (!lay) return { error: 'no .layaa page root' }
    micro.style.overflow = 'visible'
    micro.style.height = 'auto'
    const padExt = document.createElement('div')
    padExt.id = '__dfhis32140_pad_ext'
    padExt.style.height = '900px'
    node.appendChild(padExt) // 保高：切走时容器不塌缩，规避浏览器钳制
    const pad = document.createElement('div')
    pad.id = '__dfhis32140_pad_b'
    pad.style.height = '800px'
    lay.appendChild(pad) // 页面自身溢出（=用户合法滚动场景）
    node.scrollTop = 200
    return { cls: node.className.toString().slice(0, 60), scrollTop: node.scrollTop, pageH: lay.scrollHeight, viewH: node.clientHeight, scrollerSh: node.scrollHeight }
  })
  console.log('[B-构造] 合法滚动位置:', JSON.stringify(stuckB))
  await page.waitForTimeout(400)
  await shot(page, '11-B-scrolled.png')
  const stuckBGeom = await readState()
  console.log('[B-滚动后] 搜索栏 top =', stuckBGeom.barTop, '(应已被滚上去，位置有意义)')

  await routeRoundTrip('12-B')
  const afterB = await readState()
  await shot(page, '13-B-preserved.png')
  console.log('[B-返回后] 搜索栏 top =', afterB.barTop, '祖先:', JSON.stringify(afterB.scrollers))
  const mainScrollerB = (afterB.scrollers.find(s => s.cls.includes('main-view-item')) || afterB.scrollers[0])
  const passB = stuckB && stuckB.scrollTop >= 190 && mainScrollerB && mainScrollerB.scrollTop >= 190 &&
    afterB.barTop !== null && afterB.barTop < 40
  console.log(passB ? '[PASS-B] 滚动位置保留（本修复未重置）' : '[FAIL-B] 滚动位置被重置')
  await page.evaluate(() => {
    for (const id of ['__dfhis32140_pad_b', '__dfhis32140_pad_ext']) {
      const p = document.getElementById(id)
      if (p) p.remove()
    }
    const micro = document.querySelector('#micro-app')
    if (micro) { micro.style.overflow = ''; micro.style.height = '' }
  })

  const ok = passA && passB
  console.log(ok ? '[PASS] 双场景通过：残留复位 + 位置保留' : '[FAIL] 验证未通过')
  await browser.close()
  process.exit(ok ? 0 : 1)
})().catch(e => { console.error('[fatal]', e.message); process.exit(3) })
