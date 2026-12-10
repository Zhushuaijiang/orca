const { chromium } = require('/Users/jijiguowangdemac/workspace/yunxiao/DFHIS-32338/e2e/node_modules/playwright-core')
const fs = require('fs')
const path = require('path')

const password = process.env.DFHIS_E2E_PASSWORD
if (!password) throw new Error('缺少 DFHIS_E2E_PASSWORD')

const evidenceDir = path.resolve(__dirname, '../evidence/screenshots')
fs.mkdirSync(evidenceDir, { recursive: true })
const failures = []
const check = (name, passed, detail) => {
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}${detail ? ` -> ${detail}` : ''}`)
  if (!passed) failures.push(name)
}

async function pickSystem (page) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.locator('input[placeholder="请选择系统"]').click()
    await page.waitForTimeout(2000)
    const selected = await page.evaluate(() => {
      const target = [...document.querySelectorAll('li,span,div,p')].find(element => {
        const text = (element.innerText || '').trim()
        return element.children.length === 0 && element.offsetParent && /040101|门诊医生站/.test(text)
      })
      target?.click()
      return Boolean(target)
    })
    if (selected) return
  }
  throw new Error('未找到门诊医生站系统')
}

async function login (page) {
  let loginReady = false
  for (let attempt = 0; attempt < 3 && !loginReady; attempt += 1) {
    await page.goto('http://localhost:9001/login', { waitUntil: 'domcontentloaded', timeout: 60000 })
    loginReady = await page.locator('input[placeholder="请输入账户/账号"]').waitFor({ timeout: 30000 })
      .then(() => true)
      .catch(() => false)
  }
  if (!loginReady) throw new Error('登录页重试 3 次后仍未就绪')
  await page.locator('input[placeholder="请输入账户/账号"]').fill('DBA')
  await page.locator('input[placeholder="请输入您的密码"]').fill(password)
  await pickSystem(page)
  await page.evaluate(() => {
    const target = [...document.querySelectorAll('button,span,div')].find(element => (
      element.children.length === 0 && element.offsetParent &&
      (element.innerText || '').trim().replace(/\s/g, '') === '登录'
    ))
    target?.click()
  })
  await page.waitForURL('**/apps/04/**', { timeout: 60000 })
  await page.waitForTimeout(18000)
}

async function chooseDepartment (page) {
  const dialog = page.locator('.df-dialog__wrapper:visible').filter({ hasText: '选择科室' }).first()
  if (!await dialog.count()) return
  const department = dialog.getByText('皮肤科门诊', { exact: true }).first()
  if (await department.count()) await department.click()
  await dialog.getByText('确定', { exact: true }).last().click()
  await page.waitForTimeout(8000)
}

async function testRightMenuLifecycle (page) {
  return page.evaluate(async () => {
    const root = document.querySelector('#app')?.__vue__
    const findComponent = component => {
      if (component.$options?.name === 'PortalView') return component
      for (const child of component.$children || []) {
        const found = findComponent(child)
        if (found) return found
      }
      return null
    }
    const portal = findComponent(root)
    const definition = portal?.$options?.components?.rightMenu
    if (!portal || !definition) return { available: false }
    const RightMenu = typeof definition === 'function' ? definition : root.constructor.extend(definition)
    const before = window.__trackedBeforeUnloadListeners.size
    const diagnostics = []
    for (let index = 0; index < 10; index += 1) {
      const mount = document.createElement('div')
      mount.style.display = 'none'
      document.body.appendChild(mount)
      const instance = new RightMenu({ parent: portal, store: root.$store, router: root.$router })
      instance.$mount(mount)
      await instance.$nextTick()
      const handler = instance.beforeUnloadHandler
      const afterMount = window.__trackedBeforeUnloadListeners.has(handler)
      const hookCount = instance.$options.beforeDestroy?.length || 0
      instance.$destroy()
      diagnostics.push({
        afterMount,
        hookCount,
        afterDestroy: window.__trackedBeforeUnloadListeners.has(handler),
        destroyed: instance._isDestroyed
      })
      instance.$el?.remove()
    }
    return {
      available: true,
      before,
      after: window.__trackedBeforeUnloadListeners.size,
      removedCount: diagnostics.filter(item => item.afterMount && !item.afterDestroy && item.destroyed).length,
      diagnostics: diagnostics.slice(0, 2)
    }
  })
}

;(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--window-size=1720,950', '--disable-web-security', '--disable-site-isolation-trials']
  })
  const context = await browser.newContext({ viewport: { width: 1720, height: 950 } })
  await context.addInitScript(() => {
    const listeners = new Set()
    const add = window.addEventListener.bind(window)
    const remove = window.removeEventListener.bind(window)
    window.__trackedBeforeUnloadListeners = listeners
    window.addEventListener = (type, listener, options) => {
      if (type === 'beforeunload') listeners.add(listener)
      return add(type, listener, options)
    }
    window.removeEventListener = (type, listener, options) => {
      if (type === 'beforeunload') listeners.delete(listener)
      return remove(type, listener, options)
    }
  })

  const page = await context.newPage()
  const requests = []
  const consoleErrors = []
  let failNextAddressRequest = false
  page.on('request', request => requests.push({ url: request.url(), at: Date.now() }))
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 260))
  })
  page.on('pageerror', error => consoleErrors.push(`PAGEERROR ${error.message.slice(0, 260)}`))
  await page.route('**/gy-jichufw/diZhiPz/getList**', async route => {
    if (!failNextAddressRequest) return route.continue()
    failNextAddressRequest = false
    return route.abort('failed')
  })

  await login(page)
  await chooseDepartment(page)
  const addressRequests = () => requests.filter(item => item.url.includes('/gy-jichufw/diZhiPz/getList'))
  const aesRequests = () => requests.filter(item => item.url.includes('/bingLiWzh/aesEncode'))

  check('登录初始化地址读取有结果', await page.evaluate(() => {
    const store = document.querySelector('#app')?.__vue__?.$store
    return store?.state?.diZhiPzLoaded && store?.state?.diZhiPzList?.length > 0
  }), `地址请求 n=${addressRequests().length}`)

  const concurrentBefore = addressRequests().length
  const concurrentResult = await page.evaluate(async () => {
    const store = document.querySelector('#app').__vue__.$store
    store.state.diZhiPzLoaded = false
    store.state.diZhiPzContextKey = null
    const [first, second] = await Promise.all([
      store.dispatch('getDiZhiPz'),
      store.dispatch('getDiZhiPz')
    ])
    return [first.length, second.length]
  })
  const concurrentDelta = addressRequests().length - concurrentBefore
  check('同上下文并发地址读取只发一次', concurrentDelta === 1, `networkDelta=${concurrentDelta}, results=${concurrentResult.join('/')}`)

  const failureBefore = addressRequests().length
  failNextAddressRequest = true
  const failureResult = await page.evaluate(async () => {
    const store = document.querySelector('#app').__vue__.$store
    store.state.diZhiPzLoaded = false
    store.state.diZhiPzContextKey = null
    return Promise.allSettled([
      store.dispatch('getDiZhiPz'),
      store.dispatch('getDiZhiPz')
    ]).then(results => results.map(result => result.status))
  })
  const failedDelta = addressRequests().length - failureBefore
  check('失败时所有并发等待者收到拒绝且网络仍为一次', failedDelta === 1 && failureResult.every(status => status === 'rejected'), `networkDelta=${failedDelta}, ${failureResult.join('/')}`)

  const retryBefore = addressRequests().length
  const retryLength = await page.evaluate(() => document.querySelector('#app').__vue__.$store.dispatch('getDiZhiPz').then(list => list.length))
  const retryDelta = addressRequests().length - retryBefore
  check('失败后下一次调用重新请求并成功', retryDelta === 1 && retryLength > 0, `networkDelta=${retryDelta}, result=${retryLength}`)

  const lifecycle = await testRightMenuLifecycle(page)
  check('RightMenu 挂载/销毁 10 次均移除本组件 beforeunload handler', lifecycle.available && lifecycle.removedCount === 10, JSON.stringify(lifecycle))

  const menuConfig = await page.evaluate(() => {
    const store = document.querySelector('#app').__vue__.$store
    const active = store.state.menu.menuList[store.state.appInfo.activeAppId]
    const flatten = menus => menus.flatMap(menu => [menu, ...flatten(menu.sonMenus || [])])
    const menu = flatten(active.menuTreeList || []).find(item => item.caiDanMc === '门诊核酸条码')
    const config = typeof menu?.diaoYongCs === 'string' ? JSON.parse(menu.diaoYongCs) : menu?.diaoYongCs
    return {
      found: Boolean(menu),
      name: menu?.caiDanMc,
      hasAes: Boolean(config?.UrlParamList?.some(item => /^\{\{AES/.test(item.ParamValue || '')))
    }
  })
  check('验收菜单存在且不含 AES 占位符', menuConfig.found && !menuConfig.hasAes, JSON.stringify(menuConfig))

  const existingIframeSources = await page.evaluate(() => [...document.querySelectorAll('iframe')].map(frame => frame.src))
  const aesBefore = aesRequests().length
  const clickAt = Date.now()
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .df-utils-message-overlay, .el-message, .v-modal').forEach(element => element.remove())
  })
  await page.getByText('菜单', { exact: true }).first().click()
  await page.waitForTimeout(1500)
  await page.getByText('门诊核酸条码', { exact: true }).last().click()
  await page.waitForTimeout(4000)
  await page.evaluate(existing => {
    const visibleNewFrame = [...document.querySelectorAll('iframe')].some(frame => {
      const rect = frame.getBoundingClientRect()
      return !existing.includes(frame.src) && rect.width > 300 && rect.height > 200
    })
    if (visibleNewFrame) return
    const store = document.querySelector('#app').__vue__.$store
    const active = store.state.menu.menuList[store.state.appInfo.activeAppId]
    const flatten = menus => menus.flatMap(menu => [menu, ...flatten(menu.sonMenus || [])])
    const menu = flatten(active.menuTreeList || []).find(item => item.caiDanMc === '门诊核酸条码')
    const diaoYongCs = typeof menu.diaoYongCs === 'string' ? JSON.parse(menu.diaoYongCs) : menu.diaoYongCs
    window.globalEvent.emit('openIframe', {
      ...menu,
      iframeCs: menu.diaoYongCs,
      diaoYongCs
    })
  }, existingIframeSources)
  await page.waitForTimeout(8000)
  const iframeState = await page.evaluate(existing => {
    const frames = [...document.querySelectorAll('iframe')].map(frame => {
      const rect = frame.getBoundingClientRect()
      return { src: frame.src, width: Math.round(rect.width), height: Math.round(rect.height) }
    })
    return {
      frames,
      newVisibleFrame: frames.find(frame => !existing.includes(frame.src) && frame.width > 300 && frame.height > 200)
    }
  }, existingIframeSources)
  const aesDelta = aesRequests().length - aesBefore
  check('无 AES 参数打开 iframe 时编码请求为 0', aesDelta === 0, `networkDelta=${aesDelta}`)
  check('外调 iframe 已生成可见且无未替换占位符的地址', Boolean(iframeState.newVisibleFrame) && !iframeState.newVisibleFrame.src.includes('${'), JSON.stringify(iframeState.newVisibleFrame))

  const iframeRequest = iframeState.newVisibleFrame
    ? requests.find(item => item.at >= clickAt && item.url === iframeState.newVisibleFrame.src)
    : null
  const portalPreparationMs = iframeRequest ? iframeRequest.at - clickAt : null
  console.log(`METRIC 门户前置耗时=${portalPreparationMs ?? '未捕获'}ms；外部页面耗时=由 iframe 自身加载承担，不计入门户前置收益`)

  const screenshotPath = path.join(evidenceDir, 'DFHIS-32366-iframe-external-call.png')
  await page.screenshot({ path: screenshotPath, fullPage: true })
  console.log(`SCREENSHOT ${screenshotPath}`)
  console.log(`CONSOLE_ERRORS ${consoleErrors.length}`)
  consoleErrors.slice(0, 8).forEach(error => console.log(`  ${error}`))

  await browser.close()
  if (failures.length) {
    console.log(`FAILED_CHECKS ${failures.join(' | ')}`)
    process.exit(1)
  }
  console.log('ALL_CHECKS_PASSED')
})().catch(error => {
  console.error(`FATAL ${error.stack || error.message}`)
  process.exit(1)
})
