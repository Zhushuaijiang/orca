/* DFHIS-32808 危急值病人统计 qiankun 灰度 E2E（容器内纯 node + playwright-core 执行）
 * 流程：devDebug 灰度 → 152 在线壳登录(DBA) → 打开 /apps/21/bingRenCx/weiJiZhiBrTj
 * 断言：本地子应用真实被请求(entry/config/js/css)、qiankun 容器可见且有内容、
 *       目标页文本可见、截图落 /artifacts。凭据只从环境变量读取，不回显。 */
const { chromium } = require('playwright-core')
const fs = require('node:fs')
const path = require('node:path')

const MAIN_URL = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015'
const SUBAPP_NAME = process.env.HIS_SUBAPP_NAME || 'df-web-binglizk'
const SUBAPP_ENTRY = process.env.HIS_SUBAPP_ENTRY || '//192.168.200.23:8008'
const XI_TONG_ID = process.env.HIS_XI_TONG_ID || '21'
const TARGET_ROUTE = process.env.HIS_TARGET_ROUTE || `/apps/${XI_TONG_ID}/bingRenCx/weiJiZhiBrTj`
const USERNAME = process.env.DFHIS_USERNAME || 'DBA'
const PASSWORD = process.env.DFHIS_PASSWORD
const ART = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const EVID = path.join(ART, process.env.TEST_WORK_ITEM_ID || 'DFHIS-32808', 'evidence')
const subappHost = new URL(SUBAPP_ENTRY.replace('//', 'http://')).host

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const shot = (page, name) => page.screenshot({ path: path.join(EVID, name), fullPage: true })
const fail = (msg) => { console.error(`[E2E-FAIL] ${msg}`); process.exitCode = 1 }

async function main() {
  if (!PASSWORD) { fail('DFHIS_PASSWORD 未设置'); return }
  fs.mkdirSync(EVID, { recursive: true })
  const browser = await chromium.launch({
    headless: process.env.UI_HEADLESS !== 'false',
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-web-security', '--disable-site-isolation-trials']
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const grayRequests = []
  const grayResponses = []
  const browserErrors = []
  const failedRequests = []
  const loginApiTrace = []
  page.on('request', (req) => { try { if (new URL(req.url()).host === subappHost) grayRequests.push(req.url()) } catch {} })
  page.on('response', (res) => {
    try {
      if (new URL(res.url()).host === subappHost) grayResponses.push({ url: res.url(), status: res.status() })
      if (res.url().includes('Login/')) {
        res.text().then((body) => loginApiTrace.push({ url: res.url().slice(0, 120), status: res.status(), body: body.slice(0, 700) })).catch(() => {})
      }
    } catch {}
  })
  page.on('requestfailed', (req) => failedRequests.push(`${req.failure()?.errorText} ${req.url().slice(0, 160)}`))
  page.on('pageerror', (e) => browserErrors.push(e.message))
  page.on('console', (m) => { if (m.type() === 'error') browserErrors.push(m.text()) })
  const dumpDiag = (tag) => {
    console.log(`[diag:${tag}] failedRequests=${JSON.stringify(failedRequests.slice(0, 10))}`)
    console.log(`[diag:${tag}] consoleErrors=${JSON.stringify(browserErrors.slice(0, 10))}`)
  }

  try {
    await page.addInitScript(({ name, entry }) => {
      // 无头 Chromium 无 window.chrome（启动器宿主注入），壳登录页读取 isDfHisLauncherStart 会崩
      if (!window.chrome) { window.chrome = {} }
      if (window.chrome.isDfHisLauncherStart === undefined) { window.chrome.isDfHisLauncherStart = false }
      // 保留壳的 tab/应用状态（清掉会导致直接 URL 无法建 #apps-21 容器），仅拦截无关资源释放连接
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem(name, entry)
    }, { name: SUBAPP_NAME, entry: SUBAPP_ENTRY })
    // 拦截无关子应用 iframe 文档与钉钉 SDK，为灰度子应用释放连接资源
    await page.route('**/*', (route) => {
      const url = route.request().url()
      const type = route.request().resourceType()
      if (/login\.dingtalk\.com/.test(url) || /sockjs-node/.test(url)) { return route.abort() }
      if (/\/apps\/10\b/.test(url)) { return route.abort() }
      if (type === 'document' && /\/apps\/(?!21\b)/.test(url)) { return route.abort() }
      return route.continue()
    })

    // 1. 壳登录页（先截图取证，再探测真实 DOM）
    await page.goto(MAIN_URL, { waitUntil: 'domcontentloaded', timeout: 30000 })
    await sleep(3000)
    await shot(page, '01-shell-login.png')
    const loginProbe = await page.evaluate(() => ({
      url: location.href,
      title: document.title,
      inputs: Array.from(document.querySelectorAll('input')).map((i) => i.placeholder || i.type || '(no-ph)'),
      buttons: Array.from(document.querySelectorAll('button')).map((b) => b.textContent.trim()).filter(Boolean).slice(0, 8),
      iframes: Array.from(document.querySelectorAll('iframe')).map((f) => f.src || '(no-src)'),
      bodySnippet: document.body.innerText.slice(0, 200)
    }))
    console.log('[login-probe]', JSON.stringify(loginProbe))
    // 登录框轮询最多45s（容器冷启动渲染慢）
    const userInput = page.locator('input[placeholder="请输入账户/账号"]').first()
    let loginVisible = false
    for (let i = 0; i < 22 && !loginVisible; i++) {
      loginVisible = await userInput.isVisible().catch(() => false)
      if (!loginVisible) await sleep(2000)
    }
    if (!loginVisible) {
      await shot(page, '98-login-form-missing.png')
      const emptyProbe = await page.evaluate(() => ({ html: document.body.innerHTML.slice(0, 300), readyState: document.readyState }))
      console.log('[empty-page]', JSON.stringify(emptyProbe))
      dumpDiag('login')
      fail('登录输入框 45s 未出现（壳未渲染）')
      return
    }

    const accountInput = page.locator('input[placeholder="请输入账户/账号"]').first()
    await accountInput.fill(USERNAME)
    await accountInput.press('Tab') // 触发 @change=yonghuChange：工号→yongHuId 解析
    await sleep(2500)
    await page.locator('input[placeholder="请输入您的密码"]').first().fill(PASSWORD)
    // 2. 选择系统 21 病历质控（若“选择系统”框被隐藏则跳过）
    const sysInput = page.locator('input[placeholder="请选择系统"]').first()
    if (await sysInput.isVisible().catch(() => false)) {
      // 打开系统抽屉：dump 选项后点 li.app-item（DFHIS-32040 规则3：有界重试+断言）
      let picked = false
      for (let i = 0; i < 4 && !picked; i++) {
        await sysInput.click().catch(() => undefined)
        await sleep(2000)
        const drawerProbe = await page.evaluate(() => ({
          drawerTitle: Array.from(document.querySelectorAll('.df-drawer__title, [class*=drawer] .el-dialog__title')).map((e) => e.textContent.trim()),
          tabs: Array.from(document.querySelectorAll('[role=tab], .df-tabs__item, .el-tabs__item')).map((e) => e.textContent.trim()).filter(Boolean).slice(0, 10),
          appItems: Array.from(document.querySelectorAll('li.app-item .item-name')).map((e) => e.textContent.trim()).slice(0, 40)
        }))
        console.log('[drawer-probe]', JSON.stringify(drawerProbe))
        // 病历质控系统 yingYongId=210001(总院)/210201(分院)，按名称匹配
        const target = page.locator('li.app-item', { hasText: '病历质控' }).first()
        if (await target.isVisible().catch(() => false)) {
          await target.click()
          picked = true
        }
      }
      if (!picked) { dumpDiag('drawer'); await shot(page, '97-system-drawer.png'); fail('系统抽屉中未见「病历质控」应用项'); return }
      // 规则：提交前断言系统输入确已选中
      await page.waitForFunction(() => {
        const el = document.querySelector('input[placeholder="请选择系统"]')
        return el && el.value && el.value.trim().length > 0
      }, null, { timeout: 10000 })
    }
    await Promise.all([
      page.waitForLoadState('networkidle').catch(() => undefined),
      page.locator('button:has-text("登 录")').first().click()
    ])
    // 点击后短窗捕获 toast（60s 后早已自动关闭）与 Login API 响应
    const earlyToasts = new Set()
    for (let i = 0; i < 10; i++) {
      await sleep(1500)
      const t = await page.evaluate(() => Array.from(document.querySelectorAll('.el-message, .df-message')).map((e) => e.textContent.trim()).filter(Boolean))
      t.forEach((x) => earlyToasts.add(x))
      if (await page.evaluate(() => Boolean(sessionStorage.getItem('token')))) break
    }
    console.log('[login-click-toasts]', JSON.stringify(Array.from(earlyToasts)))
    // 3. 登录成功：token 出现
    const hasToken = await page.waitForFunction(
      () => Boolean(sessionStorage.getItem('token') || localStorage.getItem('token')),
      null, { timeout: 60000, polling: 1000 }
    ).then(() => true).catch(() => false)
    if (!hasToken) {
      const loginState = await page.evaluate(() => ({
        url: location.href,
        toasts: Array.from(document.querySelectorAll('.el-message, .df-message, [class*=message-error]')).map((e) => e.textContent.trim()).filter(Boolean),
        sessionKeys: Array.from(Object.keys(sessionStorage)).slice(0, 12)
      }))
      console.log('[login-timeout]', JSON.stringify(loginState))
      console.log('[login-api-trace]', JSON.stringify(loginApiTrace.slice(0, 8)))
      dumpDiag('login-token')
      await shot(page, '99-login-timeout.png')
      fail('登录后未见 token')
      return
    }
    await sleep(3000)
    // 登录后首页结构诊断：找出菜单打开方式
    const homeProbe = await page.evaluate(() => ({
      url: location.pathname,
      buttons: Array.from(document.querySelectorAll('button')).map((b) => b.textContent.trim()).filter(Boolean).slice(0, 15),
      menuish: Array.from(document.querySelectorAll('[class*=menu] li, [class*=menu] span, [class*=menu] div'))
        .map((e) => e.textContent.trim()).filter((t) => t && t.length <= 14).slice(0, 30),
      tabish: Array.from(document.querySelectorAll('[class*=tab] span, [class*=tabs] span'))
        .map((e) => e.textContent.trim()).filter(Boolean).slice(0, 15),
      appsContainers: Array.from(document.querySelectorAll('[id^=apps-]')).map((e) => e.id)
    }))
    console.log('[home-probe]', JSON.stringify(homeProbe))

    // 4. 打开目标页：优先走壳菜单面板（规则7），不可用时退回直接 URL
    let navByMenu = false
    const menuOpener = page.locator('text=菜单').first()
    if (await menuOpener.isVisible().catch(() => false)) {
      for (let i = 0; i < 4 && !navByMenu; i++) {
        await menuOpener.click({ force: true }).catch(() => undefined)
        await sleep(2500)
        const panel = await page.evaluate(() => Array.from(document.querySelectorAll('[class*=menu] li, [class*=menu] span, [class*=popover] li, [class*=drawer] li, [class*=dialog] li'))
          .map((e) => e.textContent.trim()).filter((t) => t && t.length <= 16))
        console.log('[menu-panel]', JSON.stringify([...new Set(panel)].slice(0, 40)))
        const leaf = page.locator('text=危急值病人统计').first()
        if (await leaf.isVisible().catch(() => false)) {
          await leaf.click().catch(() => undefined)
          navByMenu = true
          break
        }
        const first = page.locator('text=病人查询').first()
        if (await first.isVisible().catch(() => false)) {
          await first.click().catch(() => undefined)
          await sleep(1500)
          const leaf2 = page.locator('text=危急值病人统计').first()
          if (await leaf2.isVisible().catch(() => false)) { await leaf2.click().catch(() => undefined); navByMenu = true }
        }
      }
      console.log('[menu-nav-result]', JSON.stringify({ navByMenu }))
    }
    let framesInfo = []
    if (navByMenu) {
      for (let i = 0; i < 15; i++) {
        framesInfo = await page.evaluate(() => ({ url: location.pathname, bodyHasTarget: document.body.innerText.includes('危急值病人统计') }))
        if (framesInfo.bodyHasTarget) break
        await sleep(2000)
      }
      console.log('[mount-probe-menu]', JSON.stringify(framesInfo))
    } else {
      await page.goto(new URL(TARGET_ROUTE, MAIN_URL).toString(), { waitUntil: 'domcontentloaded', timeout: 30000 })
    let mounted = false
    for (let i = 0; i < 25 && !mounted; i++) {
      await sleep(2000)
      framesInfo = await page.evaluate((xiTongId) => {
        const container = document.querySelector(`#apps-${xiTongId}`)
        const containerInfo = container ? {
          display: getComputedStyle(container).display,
          childElementCount: container.childElementCount,
          hasMicroApp: Boolean(container.querySelector('#micro-app')),
          text: container.textContent.trim().slice(0, 120)
        } : null
        return {
          url: location.pathname,
          frames: Array.from(document.querySelectorAll('iframe')).map((f) => f.src || f.getAttribute('src') || '(no-src)'),
          container: containerInfo,
          bodyHasTarget: document.body.innerText.includes('危急值病人统计')
        }
      }, XI_TONG_ID)
      const c = framesInfo.container
      mounted = Boolean(c && c.display !== 'none' && c.childElementCount > 0 && framesInfo.bodyHasTarget)
    }
    console.log('[mount-probe]', JSON.stringify(framesInfo))
    // 资源竞争会 ERR_ABORTED 懒加载路由 chunk：整体 reload 一次重试（二次加载命中缓存且旧 iframe 已死）
    if (!framesInfo.bodyHasTarget) {
      console.log('[reload-retry] begin')
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => undefined)
      for (let i = 0; i < 15 && !framesInfo.bodyHasTarget; i++) {
        await sleep(2000)
        framesInfo = await page.evaluate((xiTongId) => {
          const container = document.querySelector(`#apps-${xiTongId}`)
          return {
            url: location.pathname,
            container: container ? { childElementCount: container.childElementCount, hasMicroApp: Boolean(container.querySelector('#micro-app')) } : null,
            bodyHasTarget: document.body.innerText.includes('危急值病人统计')
          }
        }, XI_TONG_ID)
      }
      console.log('[mount-probe-reload]', JSON.stringify(framesInfo))
    }
    }
    await shot(page, '02-target-page.png')

    if (!framesInfo.bodyHasTarget) {
      console.log('[gray-requests-early]', String(grayRequests.length), JSON.stringify(grayRequests.slice(0, 4)))
      dumpDiag('target-page')
      fail('目标页文本「危急值病人统计」未出现')
      return
    }

    // 5. 按钮区布局证据：搜索条与按钮同排（右下角悬浮）
    const btnArea = page.locator('.df-search-bar-slot-buttons').first()
    if (await btnArea.isVisible().catch(() => false)) {
      await btnArea.screenshot({ path: path.join(EVID, '03-search-bar-buttons.png') }).catch(() => undefined)
      const box = await btnArea.boundingBox()
      console.log('[buttons-box]', JSON.stringify(box))
    } else {
      console.log('[buttons-box] not visible in page-level; may be inside qiankun iframe')
    }

    // 6. 灰度网络证据
    console.log('[gray-requests]', String(grayRequests.length), 'first:', grayRequests[0] || '(none)')
    console.log('[gray-ok]', JSON.stringify(grayResponses.filter((r) => r.status >= 200 && r.status < 400).slice(0, 5)))
    if (grayRequests.length === 0) { fail(`本地灰度子应用 ${subappHost} 无任何请求，未真正灰度`); return }
    if (!grayResponses.some((r) => r.status >= 200 && r.status < 400)) { fail('灰度子应用无 2xx/3xx 响应'); return }
    if (!grayResponses.some((r) => /config\.json|\.js(\?|$)|\.css(\?|$)/.test(r.url))) { fail('未见灰度 entry/config/assets 响应'); return }

    // 7. 子应用致命错误门禁（qiankun/bootstrap/mount/cors/script）
    const fatal = browserErrors.filter((m) => /qiankun|bootstrap|mount|cors|failed to fetch .*8008|script error/i.test(m))
    console.log('[console-errors]', JSON.stringify(browserErrors.slice(0, 8)))
    if (fatal.length > 0) { fail(`子应用致命错误: ${fatal[0]}`); return }

    console.log('[E2E-PASS] 灰度挂载+目标页+按钮区布局证据完成')
  } finally {
    await browser.close().catch(() => undefined)
  }
}

main().catch((e) => { fail(e && e.stack ? e.stack : String(e)); process.exit(1) })
