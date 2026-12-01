const fs = require('fs')
const path = require('path')
const { chromium } = require(process.env.PLAYWRIGHT_PATH)

const baseUrl = process.env.SHELL_BASE_URL || 'http://127.0.0.1:9148'
const output = process.env.E2E_OUT || path.join(__dirname, 'artifacts')
const tokensPath = process.env.TOKEN_DUMP_IN
const screenshotDir = path.join(output, 'screenshots')
fs.mkdirSync(screenshotDir, { recursive: true })

function syntheticMessages () {
  return [
    {
      xiaoXiId: 'e2e-long-a',
      xiaoXiBt: '长消息一',
      xiaoXiFlMc: '长消息一',
      xiaoXiNr: '这是用于验证消息提醒展示边界的脱敏长文本，内容不包含任何患者或业务身份信息。'.repeat(18),
      chuLiFs: 1,
      faSongSj: '2026-11-23 01:50:00'
    },
    {
      xiaoXiId: 'e2e-short',
      xiaoXiBt: '短消息',
      xiaoXiFlMc: '短消息',
      xiaoXiNr: '短消息保持完整显示。',
      chuLiFs: 1,
      faSongSj: '2026-11-23 01:51:00'
    },
    {
      xiaoXiId: 'e2e-long-b',
      xiaoXiBt: '长消息二',
      xiaoXiFlMc: '长消息二',
      xiaoXiNr: Array.from({ length: 10 }, (_, index) => `第${index + 1}行脱敏消息内容，用于验证多条消息独立展开。`).join('\n'),
      chuLiFs: 1,
      faSongSj: '2026-11-23 01:52:00'
    }
  ]
}

async function measure (page) {
  return page.evaluate(() => [...document.querySelectorAll('.hint-item')].map((card, index) => {
    const content = card.querySelector('.hint-item-content')
    const style = getComputedStyle(content)
    const action = card.querySelector('.hint-item-content-actions')
    const footer = card.querySelector('.hint-item-footer')
    const cardRect = card.getBoundingClientRect()
    const footerRect = footer.getBoundingClientRect()
    return {
      index,
      title: card.querySelector('.hint-item-header-title').textContent.trim(),
      collapsed: content.classList.contains('hint-item-content--collapsed'),
      lineClamp: style.webkitLineClamp,
      lineHeight: style.lineHeight,
      clientHeight: content.clientHeight,
      scrollHeight: content.scrollHeight,
      action: action ? action.textContent.trim() : '',
      footer: footer.textContent.replace(/\s+/g, ''),
      footerInsideCard: footerRect.bottom <= cardRect.bottom + 1
    }
  }))
}

async function main () {
  if (!tokensPath) throw new Error('TOKEN_DUMP_IN is required')
  const tokens = JSON.parse(fs.readFileSync(tokensPath, 'utf8'))
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const errors = []
  const consoleErrors = []
  const failedRequests = []
  const localAssets = []
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    await context.addInitScript((payload) => {
      for (const [key, value] of Object.entries(payload)) {
        if (key.startsWith('s:')) sessionStorage.setItem(key.slice(2), value)
        if (key.startsWith('l:')) localStorage.setItem(key.slice(2), value)
      }
    }, tokens)
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(String(error.message || error).slice(0, 500)))
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(message.text().slice(0, 500))
    })
    page.on('requestfailed', request => failedRequests.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText || '' }))
    page.on('response', response => {
      const url = new URL(response.url())
      if (url.origin === new URL(baseUrl).origin && /\.(js|css)$/.test(url.pathname)) {
        localAssets.push({ path: url.pathname, status: response.status() })
      }
    })
    await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    const bootReady = await page.waitForFunction(() => document.querySelector('#app')?.children.length > 0, undefined, { timeout: 30000 }).then(() => true).catch(() => false)
    const bootProbe = await page.evaluate(() => ({
      url: location.href,
      appChildren: document.querySelector('#app')?.children.length ?? -1,
      bodyLength: document.body?.innerHTML.length ?? 0,
      webBuiLength: document.querySelector('#web-bui')?.innerHTML.length ?? -1,
      portalCount: [...document.querySelectorAll('*')].filter(element => element.__vue__?.$options?.name === 'PortalView').length
    }))
    fs.writeFileSync(path.join(output, 'e2e-boot-probe.json'), JSON.stringify({ bootReady, bootProbe, pageErrors: errors, consoleErrors, failedRequests, localAssets }, null, 2))
    if (!bootReady) throw new Error(`Local shell boot failed: ${JSON.stringify(bootProbe)}`)
    await page.evaluate(() => {
      window.history.pushState({}, '', '/apps/21/home')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await page.waitForFunction(() => {
      return [...document.querySelectorAll('*')].some(element => {
        const instance = element.__vue__
        return instance?.$options?.name === 'PortalView' && Array.isArray(instance.messageList) && element.getClientRects().length
      })
    }, undefined, { timeout: 90000 })

    const injection = await page.evaluate(async (messages) => {
      const portal = [...document.querySelectorAll('*')].map(element => element.__vue__).find(instance => {
        return instance?.$options?.name === 'PortalView' && Array.isArray(instance.messageList) && instance.$el.getClientRects().length
      })
      if (!portal) return { injected: false }
      portal.messageList = messages
      await portal.$nextTick()
      await portal.$nextTick()
      return {
        injected: true,
        cards: document.querySelectorAll('.hint-item').length,
        hintInstances: [...document.querySelectorAll('.hint-view')].filter(element => element.__vue__?. $options?.name === 'HintView').length
      }
    }, syntheticMessages())
    if (!injection.injected || injection.cards !== 3) throw new Error(`Message injection failed: ${JSON.stringify(injection)}`)
    await page.locator('.hint-item-content-actions').first().waitFor({ state: 'visible', timeout: 10000 })

    const collapsed = await measure(page)
    if (collapsed.length !== 3) throw new Error('Expected three cards')
    if (collapsed[0].action !== '显示全部' || collapsed[2].action !== '显示全部') throw new Error('Long messages must show 显示全部')
    if (collapsed[1].action !== '') throw new Error('Short message must not show expansion action')
    for (const index of [0, 1, 2]) {
      if (!collapsed[index].collapsed || collapsed[index].lineClamp !== '3') throw new Error(`Card ${index} is not using the three-line collapsed rule`)
      if (collapsed[index].lineHeight !== '22px') throw new Error(`Card ${index} has unexpected line height`)
      if (!collapsed[index].footer.includes('通知时间:') || !collapsed[index].footer.includes('稍后') || !collapsed[index].footerInsideCard) throw new Error(`Card ${index} footer regressed`)
    }
    for (const index of [0, 2]) {
      if (collapsed[index].clientHeight !== 66) throw new Error(`Long card ${index} is not exactly three lines: ${JSON.stringify(collapsed[index])}`)
    }
    if (collapsed[1].clientHeight !== 22) throw new Error(`Short card must keep its natural one-line height: ${JSON.stringify(collapsed[1])}`)
    if (collapsed[0].scrollHeight <= collapsed[0].clientHeight || collapsed[2].scrollHeight <= collapsed[2].clientHeight) throw new Error('Long messages must have hidden overflow')
    if (collapsed[1].scrollHeight > collapsed[1].clientHeight + 1) throw new Error('Short message must not overflow')
    await page.locator('.hint-view').screenshot({ path: path.join(screenshotDir, 'DFHIS-32483-collapsed.png') })

    await page.locator('.hint-item').nth(0).locator('.hint-item-content-actions button').click()
    await page.waitForFunction(() => document.querySelectorAll('.hint-item')[0].querySelector('.hint-item-content-actions').textContent.trim() === '收起')
    const expanded = await measure(page)
    if (expanded[0].collapsed || expanded[0].clientHeight < expanded[0].scrollHeight - 1) throw new Error('First long message did not fully expand')
    if (!expanded[2].collapsed || expanded[2].clientHeight !== 66 || expanded[2].action !== '显示全部') throw new Error('Second long message changed when first expanded')
    await page.locator('.hint-view').screenshot({ path: path.join(screenshotDir, 'DFHIS-32483-expanded.png') })

    await page.waitForTimeout(700)
    await page.locator('.hint-item').nth(0).locator('.hint-item-content-actions button').click()
    await page.waitForFunction(() => document.querySelectorAll('.hint-item')[0].querySelector('.hint-item-content-actions').textContent.trim() === '显示全部', undefined, { timeout: 5000 })
    const restored = await measure(page)
    if (restored[0].action !== '显示全部') throw new Error('First long message action did not restore')
    if (!restored[0].collapsed || restored[0].clientHeight !== 66) throw new Error('First long message did not restore three lines')
    if (!restored[2].collapsed || restored[2].clientHeight !== 66) throw new Error('Second long message did not remain collapsed')

    const relevantErrors = errors.filter(error => /hint-view|refreshContentOverflow|toggleContent|isContentExpanded/.test(error))
    const result = {
      status: relevantErrors.length ? 'FAIL' : 'PASS',
      executionSurface: 'local production df-web-main shell; real 152 session/application resources; synthetic in-memory messages',
      baseUrl,
      injection,
      collapsed,
      expanded,
      restored,
      localAssetCount: localAssets.length,
      localAssets: localAssets.slice(0, 30),
      pageErrors: errors,
      relevantErrors,
      limitations: [
        '消息为脱敏合成数据，仅用于验证主壳真实组件的展示与交互，不覆盖真实消息生成、推送或稍后处理的服务端结果。',
        '本地集成证据不代表已发布或现场验收。'
      ],
      screenshots: [
        'screenshots/DFHIS-32483-collapsed.png',
        'screenshots/DFHIS-32483-expanded.png'
      ]
    }
    fs.writeFileSync(path.join(output, 'e2e-result.json'), JSON.stringify(result, null, 2))
    if (result.status !== 'PASS') throw new Error('Relevant browser errors detected')
    console.log(JSON.stringify({ status: result.status, collapsed, expanded: expanded[0], restored: restored[0], localAssetCount: localAssets.length, relevantErrors }, null, 2))
    await context.close()
  } finally {
    await browser.close()
  }
}

main().catch(error => {
  console.error(error.stack || error.message)
  process.exit(1)
})
