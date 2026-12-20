// DFHIS-32016 住院端 qiankun 集成 E2E - 阶段A：登录→科室→病人→医嘱开立
// 壳: http://192.168.1.151:8015/ (本地开发环境)  子应用: df-web-zhuyuanysz @ //localhost:8028
const fs = require('fs')
const path = require('path')
const { chromium } = require('/tmp/dfhis31915-playwright/node_modules/playwright-core')

const SHOT_DIR = path.resolve(__dirname, '..', 'screenshots')
const STATE_FILE = path.resolve(__dirname, 'zhuyuan-stageA-state.json')
const SUBAPP_HOST = 'localhost:8028'

const environmentFile = require('../../../_portable_e2e_env.cjs').resolveSkillPath('dfhis-company-environment/references/company-environment/本地开发环境信息.md')
const webEntryRow = fs.readFileSync(environmentFile, 'utf8')
  .split('\n')
  .find(line => line.includes('web入口地址'))
if (!webEntryRow) throw new Error('未找到公司环境资料中的 web 入口授权账号')
const columns = webEntryRow.split('|').map(column => column.trim()).filter(Boolean)
const username = columns.at(-2)
const password = columns.at(-1)

function sanitizeUrl (rawUrl) {
  try {
    const url = new URL(rawUrl)
    for (const key of ['password', 'token', 'access_token', 'refresh_token']) {
      if (url.searchParams.has(key)) url.searchParams.set(key, '[REDACTED]')
    }
    return url.toString()
  } catch (_) {
    return rawUrl.replace(/([?&](?:password|token|access_token|refresh_token)=)[^&]*/gi, '$1[REDACTED]')
  }
}

async function shot (page, name) {
  fs.mkdirSync(SHOT_DIR, { recursive: true })
  await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: true })
}

;(async () => {
  const context = await chromium.launchPersistentContext('/tmp/chrome-cors-32016', {
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    ignoreHTTPSErrors: true,
    viewport: { width: 1600, height: 1000 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  const page = context.pages()[0] || await context.newPage()
  const grayRequests = []
  const grayResponses = []
  const consoleErrors = []
  const pageErrors = []
  page.on('request', request => {
    try {
      if (new URL(request.url()).host === SUBAPP_HOST) grayRequests.push(sanitizeUrl(request.url()))
    } catch (_) {}
  })
  page.on('requestfinished', async request => {
    try {
      if (new URL(request.url()).host === SUBAPP_HOST) {
        const response = await request.response()
        grayResponses.push({ url: sanitizeUrl(request.url()), status: response?.status() })
      }
    } catch (_) {}
  })
  page.on('console', message => { if (message.type() === 'error') consoleErrors.push(message.text()) })
  page.on('pageerror', error => pageErrors.push(error.message))

  const navigationStages = []
  try {
    await page.addInitScript(() => {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem('df-web-zhuyuanysz', '//localhost:8028')
    })
    await page.goto('http://192.168.1.151:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    const accountInput = page.getByPlaceholder('请输入账户/账号')
    await accountInput.waitFor({ state: 'visible', timeout: 15000 })
    await accountInput.fill(username)
    await page.getByPlaceholder('请输入您的密码').fill(password)
    await page.waitForTimeout(1200)
    await page.evaluate(() => {
      const confirm = [...document.querySelectorAll('button')]
        .find(button => button.innerText.trim() === '确定' && button.getBoundingClientRect().width > 0)
      confirm?.click()
    })
    await page.waitForTimeout(500)
    await page.getByPlaceholder('请选择系统').click({ force: true })
    await page.getByText('【100101】病区医生站', { exact: true }).click()
    await page.waitForTimeout(500)
    const preLoginState = await page.evaluate(() => {
      const inputs = [...document.querySelectorAll('input')]
      return {
        systemText: inputs.find(input => input.placeholder === '请选择系统')?.value || ''
      }
    })
    await shot(page, 'DFHIS-32016-zy-01-login-system.png')
    await page.getByRole('button', { name: '登 录' }).click()
    await page.waitForTimeout(12000)
    navigationStages.push({ stage: '登录后', url: sanitizeUrl(page.url()) })
    await shot(page, 'DFHIS-32016-zy-02-after-login.png')

    // 科室选择：优先“测试科室”
    const deptState = await page.evaluate(() => {
      const cells = [...document.querySelectorAll('div.cell')]
        .map(element => element.textContent.trim())
        .filter(text => text.includes('科室') || text.includes('测试'))
      return cells.slice(0, 50)
    })
    navigationStages.push({ stage: '科室候选', cells: deptState })
    const pickedDept = await page.evaluate(() => {
      const cells = [...document.querySelectorAll('div.cell')]
      const target = cells.find(element => element.textContent.trim() === '测试科室') ||
        cells.find(element => element.textContent.trim().includes('测试'))
      if (!target) return ''
      const table = target.closest('.df-table')?.__vue__
      const row = table?.data?.find(item => Object.values(item).includes(target.textContent.trim()))
      if (table && row) {
        table.setCurrentRow(row)
        const selector = table.$parent
        selector.handleCurrentChange(row)
        selector.$parent.$parent.handleConfirm()
        return target.textContent.trim()
      }
      target.click()
      return target.textContent.trim() + '(click-only)'
    })
    navigationStages.push({ stage: `选择科室 ${pickedDept}`, url: sanitizeUrl(page.url()) })
    await page.waitForTimeout(3000)
    // 兜底：点可见的“确定”按钮
    await page.evaluate(() => {
      const confirm = [...document.querySelectorAll('button')]
        .find(button => button.innerText.trim() === '确定' && button.getBoundingClientRect().width > 0)
      confirm?.click()
    })
    await page.waitForTimeout(10000)
    await shot(page, 'DFHIS-32016-zy-03-patient-list.png')
    navigationStages.push({ stage: '病人列表', url: sanitizeUrl(page.url()) })

    // 病人卡片：优先“测试测试”，否则第一张
    const patientState = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.is-card')]
        .map(card => ({ title: card.getAttribute('title') || card.innerText.slice(0, 60), visible: card.getBoundingClientRect().width > 0 }))
        .slice(0, 30)
      return cards
    })
    navigationStages.push({ stage: '病人卡片', cards: patientState })
    const pickedPatient = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.is-card')].filter(card => card.getBoundingClientRect().width > 0)
      if (!cards.length) return ''
      const target = cards.find(card => (card.getAttribute('title') || '').includes('测试测试')) || cards[0]
      const vm = target.__vue__
      if (vm?.handleDbClick) {
        vm.handleDbClick()
      } else {
        target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      }
      return target.getAttribute('title') || target.innerText.slice(0, 60)
    })
    navigationStages.push({ stage: `双击病人 ${pickedPatient}`, url: sanitizeUrl(page.url()) })
    await page.waitForTimeout(12000)
    await shot(page, 'DFHIS-32016-zy-04-patient-open.png')

    // 病人 iframe + 开单科室确认
    const frameStates = page.frames().map(frame => ({ name: frame.name(), url: sanitizeUrl(frame.url()) }))
    const patientFrame = page.frame({ name: 'patient-iframe' })
    if (!patientFrame) throw new Error('未找到病人详情 iframe: ' + JSON.stringify(frameStates))
    await patientFrame.waitForFunction(() => [...document.querySelectorAll('button')]
      .some(button => button.innerText.trim() === '确定' && button.getBoundingClientRect().width > 0), null, { timeout: 30000 }).catch(() => {})
    await patientFrame.evaluate(() => {
      const confirm = [...document.querySelectorAll('button')]
        .find(button => button.innerText.trim() === '确定' && button.getBoundingClientRect().width > 0)
      confirm?.click()
    })
    await page.waitForTimeout(12000)
    await shot(page, 'DFHIS-32016-zy-05-patient-home.png')
    navigationStages.push({ stage: '确认开单科室后', url: sanitizeUrl(page.url()) })

    // 医嘱开立页探测
    const explore = await patientFrame.evaluate(() => {
      const text = document.body.innerText
      return {
        url: location.href,
        hasYiZhuKaiLi: text.includes('医嘱开立'),
        buttons: [...document.querySelectorAll('button')].map(b => b.innerText.trim()).filter(Boolean).slice(0, 80),
        tabs: [...document.querySelectorAll('[role=tab], .df-tabs__item, .el-tabs__item')].map(t => t.innerText.trim()).filter(Boolean).slice(0, 40),
        bodySnippet: text.slice(0, 3000)
      }
    })
    navigationStages.push({ stage: '病人页探测', explore })

    // 若不在医嘱开立页，点“医嘱开立”tab
    if (!explore.hasYiZhuKaiLi || !explore.buttons.some(b => b.includes('草药'))) {
      await patientFrame.evaluate(() => {
        const tab = [...document.querySelectorAll('[role=tab], .df-tabs__item, .el-tabs__item, li, span, div')]
          .find(element => element.children.length === 0 && element.textContent.trim() === '医嘱开立' && element.getBoundingClientRect().width > 0)
        tab?.click()
      })
      await page.waitForTimeout(8000)
    }
    await shot(page, 'DFHIS-32016-zy-06-yizhu-kaili.png')

    // qiankun 容器断言
    const containerState = await page.evaluate(() => {
      const container = document.querySelector('#apps-10')
      if (!container) return { exists: false }
      const style = getComputedStyle(container)
      return {
        exists: true,
        display: style.display,
        visibility: style.visibility,
        childCount: container.childElementCount,
        hasMicroApp: Boolean(container.querySelector('#micro-app')),
        textLength: container.textContent.trim().length
      }
    })

    fs.writeFileSync(STATE_FILE, JSON.stringify({
      preLoginState,
      navigationStages,
      frameStates,
      containerState,
      grayRequestCount: grayRequests.length,
      grayRequests: grayRequests.slice(0, 40),
      grayResponses: grayResponses.filter(r => /config\.json|\.js|\.css/.test(r.url)).slice(0, 40),
      consoleErrors: consoleErrors.slice(0, 30),
      pageErrors: pageErrors.slice(0, 30)
    }, null, 2))

    if (!containerState.exists || containerState.display === 'none' || !containerState.childCount) {
      throw new Error('qiankun 容器 #apps-10 未挂载或不可见: ' + JSON.stringify(containerState))
    }
    const okAssets = grayResponses.filter(r => r.status >= 200 && r.status < 400 && /config\.json|\.js|\.css/.test(r.url))
    if (!okAssets.length) throw new Error('无本地子应用(config.json/js/css)成功响应，灰度未生效')
    console.log('STAGE_A_OK', JSON.stringify({ pickedDept, pickedPatient, grayAssets: okAssets.length, containerState }))
  } finally {
    await context.close()
  }
})().catch(error => {
  console.error(error.stack || error.message)
  process.exitCode = 1
})
