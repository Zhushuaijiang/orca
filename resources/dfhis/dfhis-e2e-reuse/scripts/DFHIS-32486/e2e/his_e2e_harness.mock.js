/**
 * HIS qiankun 前端 e2e 通用脚手架（DFHIS-32040 实测沉淀，DFHIS-32098 扩展）
 *
 * 设计目标：让 exec 级（低端）模型只编写一个场景 JSON 即可完成
 * 登录 → 进工作站 → 进病人 → 业务操作 → 断言 → 截图 的全流程，
 * 不需要理解 iframe 嵌套、同源代理、弹窗时机等坑。
 *
 * 用法：
 *   npm install playwright-core   # 在 {需求目录}/e2e 下，不要装进产品仓库
 *   E2E_PASSWORD=*** node his_e2e_harness.js scenario.json
 *
 * 前置条件（本地渲染栈，详见 references/verification-and-evidence.md）：
 *   - df-web-main 门户、df-web-bui、目标子应用（-new 模式 + 门户同源代理）已启动
 *   - 或直接用已部署环境（baseUrl 指向 http://192.168.1.151:8015 等）
 *
 * 场景 JSON 字段见同目录 scenario.example.json（即 DFHIS-32040 的完整验收场景）。
 * 输出：最后一行打印 RESULT=<json>，包含所有 readXxx/captureToast 收集的值，
 * 以及每步截图路径（shots/ 目录，按 scenario 的 shotPrefix 命名）。
 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const scenarioPath = process.argv[2]
if (!scenarioPath) {
  console.error('用法: E2E_PASSWORD=*** node his_e2e_harness.js <scenario.json>')
  process.exit(1)
}
const cfg = JSON.parse(fs.readFileSync(scenarioPath, 'utf8'))
const SHOTS = path.join(path.dirname(scenarioPath), 'shots')
fs.mkdirSync(SHOTS, { recursive: true })
const result = { scenario: cfg.name || path.basename(scenarioPath), baseUrl: cfg.baseUrl, reads: {}, toasts: {}, screenshots: [], failed: null }

async function findWorkFrame (page, marker, urlPart) {
  const matches = []
  for (const f of page.frames()) {
    try {
      const has = await f.evaluate(m => (document.body.innerText || '').includes(m), marker)
      if (has) matches.push(f)
    } catch (e) {}
  }
  if (!matches.length) return null
  // 多个 frame 命中标记时，优先 URL 含 expectUrlPart 的（如 appHome 与 yiZhuKaiLi 都含 F1开嘱）
  if (urlPart) {
    const preferred = matches.find(f => f.url().includes(urlPart))
    if (preferred) return preferred
  }
  return matches[matches.length - 1]
}

async function shot (page, name) {
  const file = path.join(SHOTS, `${cfg.shotPrefix || 'e2e'}-${name}.png`)
  await page.screenshot({ path: file })
  result.screenshots.push(file)
  console.log('截图:', file)
}

async function run () {
  if (!process.env.E2E_PASSWORD) throw new Error('缺少 E2E_PASSWORD 环境变量')
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: cfg.headless !== false,
    // devDebug 灰度挂载本地子应用时跨域加载需要关闭 web 安全
    args: cfg.grayDebug ? ['--disable-web-security', '--disable-site-isolation-trials'] : []
  })
  const context = await browser.newContext({ viewport: cfg.viewport || { width: 1600, height: 1000 } })
  // bui 调试口（本地跨域栈需要；已部署同源环境无害）
  if (cfg.buiDebuggerUrl) {
    await context.addInitScript(url => {
      try { sessionStorage.setItem('buiDebuggerUrl', url) } catch (e) {}
    }, cfg.buiDebuggerUrl)
  }
  // devDebug 灰度：在线壳子 + 只起被改子应用 dev server，壳子按 sessionStorage 从本地加载该子应用
  // cfg.grayDebug = { name: 'df-web-xxx', url: '//localhost:8016' }
  if (cfg.grayDebug && cfg.grayDebug.name && cfg.grayDebug.url) {
    await context.addInitScript(g => {
      try {
        sessionStorage.setItem('devDebug', 'test')
        sessionStorage.setItem(g.name, g.url)
      } catch (e) {}
    }, cfg.grayDebug)
  }
  // 字典/接口响应改写规则（用于复现"字典缺失"类场景；只置空不 abort，避免触发全局网络错误弹窗）
  for (const rule of cfg.blockRules || []) {
    await context.route(`**/*${rule.urlPart}**`, async route => {
      const body = route.request().postData() || ''
      if (!(rule.bodyAll || []).every(s => body.includes(s))) return route.continue()
      try {
        // 与 apiRewrite 联动：route.fetch 不再经过其它路由，需手动改写目标 URL
        const fetchOpt = cfg.apiRewrite && route.request().url().includes(cfg.apiRewrite.from)
          ? { url: route.request().url().replace(cfg.apiRewrite.from, cfg.apiRewrite.to) }
          : undefined
        const resp = await route.fetch(fetchOpt)
        const json = await resp.json()
        const arr = Array.isArray(json) ? json : (json.returnData || json.data || json.result || [])
        let emptied = false
        for (const item of arr) {
          if (item && Array.isArray(item.data) && item.data.length && item.data[0][rule.emptyDataWithKey] !== undefined) {
            item.data = []
            emptied = true
          }
        }
        console.log(`拦截置空[${rule.urlPart}]:`, emptied)
        return route.fulfill({ response: resp, body: JSON.stringify(json) })
      } catch (e) {
        console.log('拦截处理失败，放行:', String(e).slice(0, 100))
        return route.continue()
      }
    })
  }
  // cfg.apiRewrite: {from, to} —— 把 dev server 的 /api 请求改写到壳子同源 API（解决 dev proxy 指向错误后端）
  if (cfg.apiRewrite) {
    await context.route(`**/*${cfg.apiRewrite.from}**`, route => {
      const url = route.request().url().replace(cfg.apiRewrite.from, cfg.apiRewrite.to)
      route.continue({ url })
    })
  }
  if (cfg.paramMapFile) {
    try { cfg.__paramMap = JSON.parse(require('fs').readFileSync(cfg.paramMapFile, 'utf8')) } catch (e) { console.log('paramMap 读取失败:', String(e).slice(0, 100)) }
  }
  // cfg.paramMockRules = [{ urlPart }] —— 参数查询兜底：按请求入参 defaultValue 回填 canShuZhi（152 环境 Redis 参数缓存故障时的 UI 验证用）
  for (const rule of cfg.paramMockRules || []) {
    await context.route(`**/*${rule.urlPart}**`, async route => {
      try {
        const raw = route.request().postData() || '[]'
        let body = JSON.parse(raw)
        if (!Array.isArray(body)) body = [body]
        const paramMap = cfg.__paramMap || {}
        const returnData = body.map(p => {
          const real = paramMap[p.canShuId]
          const fallback = p.defaultValue !== undefined ? p.defaultValue : (p.defalutValue !== undefined ? p.defalutValue : '')
          return {
            canShuId: p.canShuId,
            canShuZhi: real !== undefined && real !== '' ? real : fallback,
            defaultValue: p.defaultValue !== undefined ? p.defaultValue : '',
            dtoState: 'UnChange',
            openTrack: false,
            originalValues: {},
            yingYongId: p.yingYongId
          }
        })
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers: { 'Access-Control-Allow-Origin': '*' },
          body: JSON.stringify({ returnCode: 1, returnMessage: '成功', returnData })
        })
      } catch (e) {
        return route.continue()
      }
    })
  }
  // cfg.mockRules = [{ urlPart, json }] —— 本地需求验证：直接返回伪造响应，不访问后端（仅限需求目录 e2e 使用）
  for (const rule of cfg.mockRules || []) {
    await context.route(`**/*${rule.urlPart}**`, async route => {
      console.log(`拦截伪造[${rule.urlPart}]`)
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: JSON.stringify(rule.json !== undefined ? rule.json : { returnCode: 1, returnData: rule.data })
      })
    })
  }
  // 接口响应字段改写/字典项注入规则（复现"现场新增字典项/配置错误"类场景；只改 JSON 字段不 abort）
  // cfg.rewriteRules = [{ urlPart, bodyAll?, mapKey, matchKey?, matchValue?, setFields?, appendItem? }]
  // - mapKey: returnData 下的类别 key（如字典类别 10333）；缺省时 returnData 本身视为数组
  // - appendItem: 向数组注入一个完整对象（按 matchKey 去重）
  // - matchKey/matchValue + setFields: 改写命中项的指定字段
  for (const rule of cfg.rewriteRules || []) {
    await context.route(`**/*${rule.urlPart}**`, async route => {
      const body = route.request().postData() || ''
      if (!(rule.bodyAll || []).every(s => body.includes(s))) return route.continue()
      try {
        // 与 apiRewrite 联动：route.fetch 不再经过其它路由，需手动改写目标 URL
        const fetchOpt = cfg.apiRewrite && route.request().url().includes(cfg.apiRewrite.from)
          ? { url: route.request().url().replace(cfg.apiRewrite.from, cfg.apiRewrite.to) }
          : undefined
        const resp = await route.fetch(fetchOpt)
        const json = await resp.json()
        const container = json.returnData || json.data || json
        const arr = rule.mapKey ? container[rule.mapKey] : container
        if (!Array.isArray(arr)) return route.fulfill({ response: resp, body: JSON.stringify(json) })
        let changed = false
        if (rule.appendItem) {
          const dup = rule.matchKey && arr.some(it => it && it[rule.matchKey] === rule.appendItem[rule.matchKey])
          if (!dup) { arr.push(rule.appendItem); changed = true }
        }
        if (rule.matchKey && rule.setFields) {
          for (const item of arr) {
            if (item && item[rule.matchKey] === rule.matchValue) { Object.assign(item, rule.setFields); changed = true }
          }
        }
        console.log(`拦截改写[${rule.urlPart}]:`, changed)
        return route.fulfill({ response: resp, body: JSON.stringify(json) })
      } catch (e) {
        console.log('拦截改写失败，放行:', String(e).slice(0, 100))
        return route.continue()
      }
    })
  }
  const page = await context.newPage()
  // 控制台/页面错误记录（调试用）
  if (cfg.captureConsole) {
    result.reads.consoleErrors = []
    page.on('console', msg => { try { if (msg.type() === 'error') result.reads.consoleErrors.push(msg.text().slice(0, 300)) } catch (e) {} })
    page.on('pageerror', err => { try { result.reads.consoleErrors.push('PAGEERROR: ' + String(err.message).slice(0, 300)) } catch (e) {} })
    page.on('requestfailed', req => { try { result.reads.consoleErrors.push('REQFAIL: ' + req.url().slice(0, 160) + ' ' + String(req.failure()?.errorText || '')) } catch (e) {} })
  }

  // 全程请求观察（调试用）：cfg.watchUrlPart 匹配的请求从页面创建起就记录
  if (cfg.watchUrlPart) {
    result.reads.watch = []
    page.on('request', req => {
      try {
        if (req.url().includes(cfg.watchUrlPart)) result.reads.watch.push(req.url().slice(0, 200))
      } catch (e) {}
    })
  }
  // cfg.watchResponseText: 全程嗅探响应体含指定文本的请求，记录 url + 片段（定位报错接口用）
  if (cfg.watchResponseText) {
    result.reads.watchResponse = []
    page.on('response', async resp => {
      try {
        if (!resp.url().includes('/api/')) return
        const txt = await resp.text()
        if (txt && txt.includes(cfg.watchResponseText)) {
          result.reads.watchResponse.push({ url: resp.url().slice(0, 200), status: resp.status(), snippet: txt.slice(0, 400) })
        }
      } catch (e) {}
    })
  }
  // cfg.captureApi = [{ urlPart, as }] —— 记录请求 postData 与响应体全文（侦察用）
  for (const cap of cfg.captureApi || []) {
    const key = cap.as || cap.urlPart
    result.reads[key] = []
    page.on('response', async resp => {
      try {
        if (!resp.url().includes(cap.urlPart)) return
        result.reads[key].push({ url: resp.url().slice(0, 160), postData: (resp.request().postData() || '').slice(0, 600), body: (await resp.text()).slice(0, 1500) })
      } catch (e) {}
    })
  }
  try {
    // ---- 登录 ----
    await page.goto(cfg.baseUrl + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.locator('input').first().waitFor({ timeout: 120000 })
    const loginInputs = page.locator('input')
    await loginInputs.nth(0).fill(cfg.account || 'DBA')
    await loginInputs.nth(1).fill(process.env.E2E_PASSWORD)
    await loginInputs.nth(2).click()
    await page.waitForTimeout(2000)
    // ---- 选系统 / 科室 / 病人 ----
    if (cfg.systemName) {
      await page.getByText(cfg.systemName, { exact: false }).first().click()
      await page.waitForTimeout(1000)
      await page.getByRole('button', { name: /登\s*录/ }).click()
    }
    if (cfg.deptName) {
      await page.getByText(cfg.deptName, { exact: true }).waitFor({ timeout: 30000 })
      await page.getByText(cfg.deptName, { exact: true }).click()
      await page.getByRole('button', { name: '确定' }).click()
    }
    if (cfg.patientCard || cfg.patientRow) {
      // 病人列表页可能弹出危急值/待办等拦截弹窗，先统一关闭
      for (let i = 0; i < 5; i++) {
        const wrapper = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').first()
        if (!await wrapper.count()) break
        const closeBtn = wrapper.locator('.df-dialog__close, .el-dialog__close, [class*=close]').first()
        if (await closeBtn.count()) { await closeBtn.click().catch(() => {}); await page.waitForTimeout(1200) } else break
      }
      // 清除遮罩层（v-modal/消息提示），避免卡片 dblclick 不可交互
      await page.evaluate(() => {
        document.querySelectorAll('.v-modal, .el-message, .df-utils-message-wrapper, .el-message-box__wrapper').forEach(el => el.remove())
      }).catch(() => {})
      if (cfg.patientRow) {
        // 列表模式（DevExtreme grid，可能存在 大人/婴儿 双 grid 实例，隐藏实例的行不可见）：
        // 找可见行（offsetParent 非空 + 有尺寸 + elementFromPoint 命中本行，防虚拟滚动漂移后误点其它病人），
        // 滚动居中后立即按坐标双击；最多重试 60s
        let pt = null
        const rowDeadline = Date.now() + 60000
        while (Date.now() < rowDeadline && !pt) {
          pt = await page.evaluate(name => {
            const rows = Array.from(document.querySelectorAll('.dx-data-row'))
            // 说明：elementFromPoint 校验在该页不可靠（可能存在覆盖层），仅以 offsetParent+高度 判可见
            const visible = rows.filter(r => r.offsetParent !== null && r.getBoundingClientRect().height > 0)
            const row = name === '__first__' ? visible[0] : visible.find(r => (r.innerText || '').includes(name))
            if (!row) return null
            row.scrollIntoView({ block: 'center' })
            const rect = row.getBoundingClientRect()
            return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, text: (row.innerText || '').replace(/\s+/g, ' ').slice(0, 80) }
          }, cfg.patientRow)
          if (!pt) await page.waitForTimeout(1500)
        }
        if (!pt) throw new Error(`病人行未找到或不可见: ${cfg.patientRow}`)
        result.reads.patientEntered = pt.text
        console.log('双击病人行:', pt.text)
        await page.mouse.dblclick(pt.x, pt.y)
      } else {
        const card = page.locator('.card-item-header', { hasText: cfg.patientCard }).first()
        await card.waitFor({ timeout: 60000 })
        await card.dblclick()
      }
    }
    if (cfg.expectUrlPart) await page.waitForURL(`**/*${cfg.expectUrlPart}**`, { timeout: 60000 })
    // ---- 定位工作 frame（qiankun 同源挂载时即主 page；iframe 模式时是嵌套 frame） ----
    let wf = page
    if (cfg.workFrameMarker && !cfg.deferWorkFrame) {
      const deadline = Date.now() + (cfg.frameTimeoutMs || 240000)
      let found = null
      while (Date.now() < deadline) {
        // 指定 expectUrlPart 时只接受 URL 匹配的工作 frame，避免提前命中 appHome 等错误 frame
        found = await findWorkFrame(page, cfg.workFrameMarker, cfg.expectUrlPart)
        if (found && (!cfg.expectUrlPart || found.url().includes(cfg.expectUrlPart))) break
        found = null
        await page.waitForTimeout(2000)
      }
      if (!found) throw new Error(`工作 frame 未找到（标记: ${cfg.workFrameMarker}）`)
      wf = found
      console.log('工作 frame:', wf.url().slice(0, 100))
    }
    // ---- 动作序列 ----
    for (const [i, step] of (cfg.actions || []).entries()) {
      const tag = step.name || `step${i}`
      try {
        if (step.openUrl) {
          // 打开：登录态下直达任意路由（支持相对路径拼接 baseUrl），用于带 query 直开业务页（如三方挂接 DFHIS-32093）
          const target = new URL(step.openUrl, cfg.baseUrl).href
          await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 })
          if (cfg.workFrameMarker) {
            const deadline = Date.now() + (cfg.frameTimeoutMs || 240000)
            let found = null
            while (Date.now() < deadline) {
              found = await findWorkFrame(page, cfg.workFrameMarker, step.expectUrlPart || cfg.expectUrlPart)
              if (found && (!step.expectUrlPart || found.url().includes(step.expectUrlPart))) break
              found = null
              await page.waitForTimeout(2000)
            }
            if (!found) throw new Error(`打开后工作 frame 未找到（标记: ${cfg.workFrameMarker}）`)
            wf = found
            console.log('工作 frame(重新定位):', wf.url().slice(0, 120))
          }
        }
        if (step.waitMs) await page.waitForTimeout(step.waitMs)
        if (step.waitModal) {
          // 等待并处理模态弹窗（如"选择开单科室"），可重复出现
          const deadline = Date.now() + (step.timeoutMs || 30000)
          let closed = 0
          while (Date.now() < deadline) {
            const has = await wf.evaluate(t => (document.body.innerText || '').includes(t), step.waitModal).catch(() => false)
            if (has) {
              await wf.getByRole('button', { name: step.modalButton || '确定' }).first().click({ timeout: 5000 }).catch(() => {})
              closed++
              await page.waitForTimeout(2000)
            } else if (closed > 0) break
            else await page.waitForTimeout(1500)
          }
          console.log(`${tag}: 弹窗[${step.waitModal}]处理 x${closed}`)
        }
        if (step.waitText) {
          const deadline = Date.now() + (step.timeoutMs || 60000)
          let ok = false
          while (Date.now() < deadline) {
            const has = await wf.evaluate(t => (document.body.innerText || '').includes(t), step.waitText).catch(() => false)
            if (has) { ok = true; break }
            await page.waitForTimeout(1500)
          }
          if (!ok) throw new Error(`等待文本超时: ${step.waitText}`)
        }
        if (step.clickTextJs) {
          // DOM 级点击（绕过遮挡层）：按可见文本找元素并触发原生 click
          const ok = await wf.evaluate(t => {
            const els = Array.from(document.querySelectorAll('.footer-button, [class*=button], button, .df-button'))
            const el = els.filter(e => (e.innerText || '').replace(/\s+/g, '').includes(t.replace(/\s+/g, ''))).pop()
            if (el) { el.click(); return (el.className || '').slice(0, 80) }
            return null
          }, step.clickTextJs)
          console.log(`${tag}: clickTextJs[${step.clickTextJs}] => ${ok}`)
          await page.waitForTimeout(step.postWaitMs || 1500)
        }
        if (step.clickText) {
          // 优先工作 frame；找不到时回退到主文档/其它 frame（自定义右键菜单可能渲染到顶层文档）
          let loc = wf.getByText(step.clickText, { exact: !!step.exact })
          loc = step.which === 'last' ? loc.last() : loc.first()
          try {
            await loc.click({ timeout: step.timeoutMs || 10000 })
          } catch (e1) {
            // 弹窗遮罩导致普通点击不可用：退化为 force 点击
            try { await loc.click({ timeout: 5000, force: true }); console.log(`${tag}: force 点击成功`); } catch (e0) {
            let done = false
            for (const f of [page, ...page.frames().filter(f => f !== wf)]) {
              try {
                let alt = f.getByText(step.clickText, { exact: !!step.exact })
                alt = step.which === 'last' ? alt.last() : alt.first()
                await alt.click({ timeout: 5000 })
                done = true
                break
              } catch (e2) {}
            }
            if (!done) throw e1
          }
          }
        }
        if (step.clickButton) {
          const loc = wf.getByRole('button', { name: step.clickButton })
          try {
            await (step.which === 'last' ? loc.last() : loc.first()).click({ timeout: step.timeoutMs || 30000 })
          } catch (e) {
            try {
              await (step.which === 'last' ? loc.last() : loc.first()).click({ timeout: 5000, force: true })
              console.log(`${tag}: 按钮[${step.clickButton}]force 点击成功`)
            } catch (e2) {
              if (step.soft) console.log(`${tag}: 按钮[${step.clickButton}]点击失败(soft放行):`, String(e).slice(0, 120))
              else throw e
            }
          }
        }
        if (step.fillInput) {
          // 按 placeholder 填输入框（如弹窗搜索框：{placeholder: '请输入名称或者拼音', value: '综合外一'}）
          const loc = wf.getByPlaceholder(step.fillInput.placeholder)
          await (step.which === 'last' ? loc.last() : loc.first()).fill(step.fillInput.value, { timeout: step.timeoutMs || 10000 })
          await page.waitForTimeout(800)
        }
        if (step.pressKey) {
          if (step.clickFirst !== false) await page.mouse.click(...(step.clickAt || [700, 500])) // 先聚焦 iframe 区域
          await page.waitForTimeout(500)
          await page.keyboard.press(step.pressKey)
        }
        if (step.rightClickRow) {
          // 右键并重试：新建行刚渲染时可能尚未可交互，菜单未弹出则重试
          const menuText = step.menuText || '编辑'
          let menuOpen = false
          for (let attempt = 0; attempt < 3 && !menuOpen; attempt++) {
            const row = wf.locator('.dx-data-row', { hasText: step.rightClickRow }).last()
            await row.scrollIntoViewIfNeeded()
            await page.waitForTimeout(1000)
            await row.click({ button: 'right' })
            await page.waitForTimeout(2000)
            for (const f of [wf, page, ...page.frames()]) {
              const has = await f.getByText(menuText, { exact: true }).first().isVisible().catch(() => false)
              if (has) { menuOpen = true; break }
            }
            if (!menuOpen) console.log(`${tag}: 右键菜单未弹出，重试 ${attempt + 1}/3`)
          }
          if (!menuOpen) throw new Error(`右键菜单未弹出（期待菜单项: ${menuText}）`)
        }
        if (step.captureToast) {
          const deadline = Date.now() + (step.timeoutMs || 3000)
          let seen = false
          while (Date.now() < deadline) {
            const t = await wf.evaluate(s => (document.body.innerText || '').includes(s), step.captureToast).catch(() => false)
            if (t) { seen = true; break }
            await page.waitForTimeout(200)
          }
          result.toasts[step.captureToast] = seen
          console.log(`${tag}: toast[${step.captureToast}] = ${seen}`)
        }
        if (step.captureRequest) {
          // captureRequest: { urlPart, as } —— 从当前步骤起持续监听匹配请求（含各 frame 发出的），
          // 把 url+postData 累积进 result.reads[as]，用于差分验收（如查询参数/提交报文对比）
          const spec = typeof step.captureRequest === 'string' ? { urlPart: step.captureRequest } : step.captureRequest
          const key = spec.as || spec.urlPart
          if (!result.reads[key]) result.reads[key] = []
          page.on('request', req => {
            try {
              if (req.url().includes(spec.urlPart)) {
                result.reads[key].push({ url: req.url().slice(0, 300), postData: (req.postData() || '').slice(0, 800) })
              }
            } catch (e) {}
          })
          console.log(`${tag}: 开始监听请求[${spec.urlPart}]`)
        }
        if (step.readFieldByLabel) {
          result.reads[step.as || step.readFieldByLabel] = await wf.evaluate(label => {
            const items = Array.from(document.querySelectorAll('.df-form-item, .el-form-item'))
            for (const item of items) {
              const lab = item.querySelector('label, .df-form-item__label, .el-form-item__label')
              if (lab && (lab.textContent || '').includes(label)) {
                const input = item.querySelector('input')
                return input ? input.value : '(无input)'
              }
            }
            return '(未找到字段)'
          }, step.readFieldByLabel)
          console.log(`${tag}: 字段[${step.readFieldByLabel}] = ${result.reads[step.as || step.readFieldByLabel]}`)
        }
        if (step.clickInputByLabel) {
          // 点输入框：按 form-item label 点击其中的 input（用于打开只读下拉等）
          await wf.evaluate(label => {
            const items = Array.from(document.querySelectorAll('.df-form-item, .el-form-item'))
            for (const item of items) {
              const lab = item.querySelector('label, .df-form-item__label, .el-form-item__label')
              if (lab && (lab.textContent || '').includes(label)) {
                const input = item.querySelector('input')
                if (input) { input.scrollIntoView({ block: 'center' }); input.click(); return true }
              }
            }
            return false
          }, step.clickInputByLabel)
          await page.waitForTimeout(step.postWaitMs || 1500)
        }
        if (step.readRow) {
          result.reads[step.as || step.readRow] = await wf.evaluate(kw => {
            const rows = Array.from(document.querySelectorAll('.dx-data-row'))
            const target = rows.filter(r => (r.innerText || '').includes(kw)).pop()
            return target ? (target.innerText || '').replace(/\s+/g, ' ').slice(0, 200) : '(行未找到)'
          }, step.readRow)
          console.log(`${tag}: 行[${step.readRow}] = ${result.reads[step.as || step.readRow]}`)
        }
        if (step.waitGridRow) {
          const deadline = Date.now() + (step.timeoutMs || 60000)
          let ok = false
          while (Date.now() < deadline) {
            if (await wf.locator('.dx-data-row', { hasText: step.waitGridRow }).count() > 0) { ok = true; break }
            await page.waitForTimeout(1500)
          }
          if (!ok) throw new Error(`等待表格行超时: ${step.waitGridRow}`)
        }
        if (step.dumpSelector) {
          // dumpSelector: 抓取匹配元素的 innerText 列表，用于侦察页面结构（如病人卡片类名）
          const spec = typeof step.dumpSelector === 'string' ? { selector: step.dumpSelector } : step.dumpSelector
          const key = spec.as || spec.selector
          result.reads[key] = await wf.evaluate(s => {
            const els = Array.from(document.querySelectorAll(s.selector || s))
            return els.slice(0, s.limit || 30).map(e => (e.innerText || '').replace(/\s+/g, ' ').slice(0, 120))
          }, spec)
          console.log(`${tag}: dump[${spec.selector}] 共 ${result.reads[key].length} 条`)
        }
        if (step.dumpShellText) {
          // 抓主文档（壳子）可见文本，用于定位标签栏/菜单
          const key = step.as || 'shellText'
          result.reads[key] = await page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 3000))
          console.log(`${tag}: shellText 已抓取`)
        }
        if (step.dumpBodyText) {
          // dumpBodyText: 抓取工作 frame 可见文本片段，用于侦察页面内容
          const key = step.as || 'bodyText'
          result.reads[key] = await wf.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 2000))
          console.log(`${tag}: bodyText 已抓取`)
        }
        if (step.fillByLabel) {
          // fillByLabel: {label, value, enter?} —— 用 Playwright fill 按 form-item 文本定位输入框并填写
          // （比 evaluate 版本更可靠：触发完整事件链，支持 el-date-picker 键入+回车确认）
          const spec = step.fillByLabel
          const item = wf.locator('.df-form-item, .el-form-item').filter({ hasText: spec.label }).first()
          // 跳过"请选择"类下拉只读 input（如体温项前置的测量方式下拉），取真正的值输入框
          const inputs = item.locator('input')
          const n = await inputs.count()
          let input = null
          for (let idx = 0; idx < n; idx++) {
            const cand = inputs.nth(idx)
            const ph = await cand.getAttribute('placeholder').catch(() => null)
            if (ph && ph.includes(spec.skipPlaceholder || '请选择')) continue
            if (await cand.getAttribute('type').catch(() => 'text') === 'hidden') continue
            input = cand
            break
          }
          if (!input) input = inputs.last()
          // df-bui 组件多用逐键 input/失焦 change 提交模型：真实键入 + Tab 失焦，不用原子 fill
          await input.click({ timeout: spec.timeoutMs || 10000 })
          await input.press('Meta+a').catch(() => {})
          await input.press('Control+a').catch(() => {})
          await page.keyboard.type(spec.value, { delay: 40 })
          if (spec.enter) await input.press('Enter')
          await input.press('Tab')
          await page.waitForTimeout(spec.waitMs || 800)
          console.log(`${tag}: fillByLabel[${spec.label}] = ${spec.value}`)
        }
        if (step.fillFieldByLabel) {
          // fillFieldByLabel: {label, value} —— 按 form-item 标签填输入框（readFieldByLabel 的写版本）
          const spec = step.fillFieldByLabel
          const ok = await wf.evaluate(({ label, value }) => {
            const items = Array.from(document.querySelectorAll('.df-form-item, .el-form-item'))
            for (const item of items) {
              // df-bui 的 label 可能是 slot div（非 label 元素），退化为按整个 form-item 文本匹配
              const lab = item.querySelector('label, .df-form-item__label, .el-form-item__label')
              const matched = (lab && (lab.textContent || '').includes(label)) || (item.textContent || '').includes(label)
              if (matched) {
                const input = item.querySelector('input:not([type=hidden])')
                if (input && !input.disabled) {
                  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
                  input.focus()
                  setter.call(input, value)
                  input.dispatchEvent(new Event('input', { bubbles: true }))
                  input.dispatchEvent(new Event('change', { bubbles: true }))
                  input.blur()
                  return true
                }
              }
            }
            return false
          }, spec)
          console.log(`${tag}: 填字段[${spec.label}] = ${ok ? spec.value : '(未找到可写输入框)'}`)
          if (!ok) throw new Error(`填字段失败: ${spec.label}`)
        }
        if (step.clickExactTextIn) {
          // clickExactTextIn: {scope, text, selector?} —— 在 scope 内找 trimmed 文本精确相等且可见的元素点击
          // （解决弹窗内"24"等短文案与页面背景重复的问题）
          const spec = step.clickExactTextIn
          const ok = await wf.evaluate(({ scope, text, selector }) => {
            const root = (scope && document.querySelector(scope)) || document
            const els = Array.from(root.querySelectorAll(selector || 'button, .df-radio-button, .el-radio-button, label, span'))
            const el = els.find(e => (e.textContent || '').trim() === text && e.offsetParent !== null)
            if (!el) return false
            el.click()
            return true
          }, spec)
          console.log(`${tag}: 精确点击[${spec.text}] = ${ok}`)
          if (!ok) throw new Error(`精确点击未命中: ${spec.text}`)
        }
        if (step.readUrl) {
          // readUrl: 记录当前主页面 URL（含 hash 路由），用于侦察 qiankun 子应用路由形态
          const key = step.as || 'url'
          result.reads[key] = page.url()
          console.log(`${tag}: URL = ${result.reads[key]}`)
        }
        if (step.gotoUrl) {
          // gotoUrl: 模板支持 {current} 占位（当前 URL），用于同页 hash 路由改写
          const target = step.gotoUrl.replace('{current}', page.url())
          await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 60000 })
        }
        if (step.pushUrl) {
          // pushUrl: 应用内导航（history.pushState + popstate），触发壳子/子应用路由切换而不整页刷新，
          // 保留 vuex/sessionStorage 病人上下文（page.goto 整页刷新会丢上下文）
          const target = step.pushUrl.replace('{current}', page.url())
          await page.evaluate(u => {
            history.pushState({}, '', u)
            window.dispatchEvent(new PopStateEvent('popstate'))
          }, target)
        }
        if (step.evalJs) {
          // evalJs: {js, as} —— 在工作 frame 内执行 JS 表达式/函数体（return 值入 reads），仅侦察用途
          const key = step.as || 'evalJs'
          result.reads[key] = await wf.evaluate(step.evalJs)
          console.log(`${tag}: evalJs[${key}] =`, JSON.stringify(result.reads[key]).slice(0, 300))
        }
        if (step.waitSelector) {
          // waitSelector: {selector, timeoutMs?, soft?} —— 等工作 frame 内元素可见；soft 时仅记录不抛错
          const spec = typeof step.waitSelector === 'string' ? { selector: step.waitSelector } : step.waitSelector
          let ok = false
          try {
            await wf.locator(spec.selector).first().waitFor({ state: 'visible', timeout: spec.timeoutMs || 15000 })
            ok = true
          } catch (e) {}
          console.log(`${tag}: waitSelector[${spec.selector}] = ${ok}`)
          result.reads[`waitSelector:${spec.selector}`] = ok
          if (!ok && !spec.soft) throw new Error(`等待元素超时: ${spec.selector}`)
        }
        if (step.waitEditable) {
          // waitEditable: {selector, timeoutMs?} —— 轮询直到输入框可编辑；期间持续清扫拦截弹窗（点确定），
          // 要求连续两次检查"可编辑且无可见弹窗"才放行（弹窗可能延迟弹出）
          const spec = step.waitEditable
          const deadline = Date.now() + (spec.timeoutMs || 90000)
          let ok = false
          let cleanStreak = 0
          while (Date.now() < deadline) {
            let dialogOpen = false
            for (const f of [page, ...page.frames()]) {
              try {
                const dlgs = f.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible, .df-message-box__wrapper:visible, .el-message-box__wrapper:visible')
                const n = await dlgs.count()
                for (let di = 0; di < n; di++) {
                  const dlg = dlgs.nth(di)
                  const dlgText = ((await dlg.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').slice(0, 60)
                  const btn = dlg.getByRole('button', { name: spec.modalButton || '确定' }).last()
                  if (await btn.count()) {
                    await btn.click({ timeout: 2000 }).catch(() => {})
                    dialogOpen = true
                    console.log(`${tag}: 清扫弹窗[${dlgText}]`)
                  }
                }
              } catch (e) {}
            }
            const editable = await wf.evaluate(sel => { const el = document.querySelector(sel); return !!el && !el.disabled && el.offsetParent !== null }, spec.selector).catch(() => false)
            if (editable && !dialogOpen) { cleanStreak++; if (cleanStreak >= 2) { ok = true; break } } else {
              cleanStreak = 0
              // 恢复尝试：面板未开（选择器不存在）则点击页面后按 F1 重新打开。
              // 注意：恢复分支不要点"取消"按钮——取消会误关 F1 面板；输入框只读/禁用时继续轮询即可
              const exists = await wf.evaluate(sel => !!document.querySelector(sel), spec.selector).catch(() => false)
              if (!exists) {
                await page.mouse.click(700, 500).catch(() => {})
                await page.keyboard.press('F1').catch(() => {})
              }
            }
            await page.waitForTimeout(1500)
          }
          console.log(`${tag}: waitEditable[${spec.selector}] = ${ok}`)
          if (!ok) throw new Error(`输入框不可编辑: ${spec.selector}`)
        }
        if (step.searchAndSelectDrug) {
          // searchAndSelectDrug: {keywords|keyword, namePart, timeoutMs?} —— F1 复合搜索选药（键盘路径，带重试）：
          // 真实点击搜索框聚焦→全选清空→键入拼音码→Enter 选中高亮首行→校验搜索框值含 namePart，失败重试；
          // 每次尝试先确保"包含无库存"开关打开（无库存药品默认搜不到）
          const spec = step.searchAndSelectDrug
          const deadline = Date.now() + (spec.timeoutMs || 90000)
          let ok = false
          let attempt = 0
          while (Date.now() < deadline && !ok) {
            attempt++
            // 打开"包含无库存"
            await wf.evaluate(() => {
              const els = Array.from(document.querySelectorAll('span, label, div'))
              const t = els.find(e => (e.textContent || '').trim() === '包含无库存' && e.offsetParent !== null)
              if (!t) return
              const box = t.closest('div')
              const sw = box ? box.querySelector('.df-switch, .el-switch, [class*=switch]') : null
              if (sw && !sw.className.includes('is-checked')) sw.click()
            }).catch(() => {})
            const loc = wf.locator('input#kai-yi-zhu').first()
            await loc.click({ force: true, timeout: 5000 }).catch(() => {})
            await page.waitForTimeout(500)
            await page.keyboard.press('Meta+a').catch(() => {})
            await page.keyboard.press('Delete').catch(() => {})
            await page.waitForTimeout(300)
            const kw = Array.isArray(spec.keywords) ? spec.keywords[(attempt - 1) % spec.keywords.length] : spec.keyword
            await page.keyboard.type(kw, { delay: 80 })
            await page.waitForTimeout(4000)
            await page.keyboard.press('Enter')
            await page.waitForTimeout(4000)
            const val = await wf.evaluate(() => { const el = document.querySelector('input#kai-yi-zhu'); return el ? el.value : '' }).catch(() => '')
            ok = !!(val && val.length > 4 && val.includes(spec.checkPart || spec.namePart))
            if (!ok) console.log(`${tag}: 选药重试[${spec.namePart}] 第${attempt}次, 关键字=${kw}, 当前值=${(val || '').slice(0, 30)}`)
          }
          if (!ok) throw new Error(`选药失败: ${spec.namePart}`)
          console.log(`${tag}: 选药成功[${spec.namePart}] 第${attempt}次`)
        }
        if (step.ensureOption) {
          // ensureOption: {label, optionText, timeoutMs?} —— 确保 form-item 下拉已展开且 optionText 选项可见；
          // 未展开则重复点击该 label 的输入框（df-select 点击是 toggle，需按可见性判断）
          const spec = step.ensureOption
          const deadline = Date.now() + (spec.timeoutMs || 20000)
          let ok = false
          while (Date.now() < deadline) {
            ok = await wf.locator(`td:text-is("${spec.optionText}")`).first().isVisible().catch(() => false)
            if (ok) break
            await wf.evaluate(label => {
              const items = Array.from(document.querySelectorAll('.df-form-item, .el-form-item'))
              for (const item of items) {
                const lab = item.querySelector('label, .df-form-item__label, .el-form-item__label')
                if (lab && (lab.textContent || '').includes(label)) {
                  const input = item.querySelector('input')
                  if (input) { input.scrollIntoView({ block: 'center' }); input.click(); return true }
                }
              }
              return false
            }, spec.label).catch(() => false)
            await page.waitForTimeout(1500)
          }
          console.log(`${tag}: ensureOption[${spec.label}->${spec.optionText}] = ${ok}`)
          if (!ok) throw new Error(`下拉选项未出现: ${spec.label} -> ${spec.optionText}`)
        }
        if (step.mouseClickText) {
          // mouseClickText: {text, exact?(默认true), maxCells?} —— wf 内找可见文本元素，换算 iframe 偏移后真实鼠标点击
          // 用于 dx 弹层选项（弹层与主列表同在 .yizhu-list 下，DOM 无法区分，只能靠行单元格数/取最后渲染）
          const spec = typeof step.mouseClickText === 'string' ? { text: step.mouseClickText } : step.mouseClickText
          const info = await wf.evaluate(s => {
            const norm = t => (t || '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim()
            const els = Array.from(document.querySelectorAll('td, li, span, div')).filter(e => {
              if (e.offsetParent === null) return false
              const t = norm(e.innerText)
              if (s.exact === false ? !t.includes(s.text) : t !== s.text) return false
              if (s.maxCells) { const tr = e.closest('tr'); if (tr && tr.cells.length > s.maxCells) return false }
              // 只取叶子级（子元素不含同文本），避免点到容器
              if (Array.from(e.children).some(c => norm(c.innerText) === norm(e.innerText) && norm(c.innerText) !== '')) return false
              return true
            })
            const el = els[els.length - 1]
            if (!el) return null
            el.scrollIntoView({ block: 'center' })
            const r = el.getBoundingClientRect()
            return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: norm(el.innerText) }
          }, spec)
          if (!info) throw new Error(`mouseClickText 未命中: ${spec.text}`)
          let ox = 0, oy = 0
          let fr = wf
          while (fr) {
            const fe = await fr.frameElement().then(h => h, () => null)
            if (!fe) break
            const bb = await fe.boundingBox().catch(() => null)
            if (bb) { ox += bb.x; oy += bb.y }
            fr = fr.parentFrame()
          }
          console.log(`${tag}: mouseClickText[${spec.text}] @(${Math.round(ox + info.x)},${Math.round(oy + info.y)})`)
          await page.mouse.click(ox + info.x, oy + info.y)
          await page.waitForTimeout(spec.postWaitMs || 1200)
        }
        if (step.probeAllFrames) {
          // probeAllFrames: {js, as} —— 在主页与所有 frame 分别执行 js，按 frame URL 归集结果（定位跨 frame 弹层）
          const key = step.as || 'probeAllFrames'
          result.reads[key] = {}
          const targets = [['PAGE', page], ...page.frames().map((f, i) => [`frame${i}:${f.url().slice(0, 60)}`, f])]
          for (const [label, f] of targets) {
            try { result.reads[key][label] = await f.evaluate(step.probeAllFrames.js || step.probeAllFrames) } catch (e) { result.reads[key][label] = 'ERR:' + String(e).slice(0, 80) }
          }
          console.log(`${tag}: probeAllFrames[${key}] 完成`)
        }
        if (step.clickXpath) {
          // clickXpath: {xpath, timeoutMs?, which?} —— 工作 frame 内按 xpath 点击（用于弹层选项与主列表同名文本区分）
          const spec = typeof step.clickXpath === 'string' ? { xpath: step.clickXpath } : step.clickXpath
          const loc = wf.locator('xpath=' + spec.xpath)
          await (spec.which === 'last' ? loc.last() : loc.first()).click({ timeout: spec.timeoutMs || 10000, force: true })
        }
        if (step.evalClickText) {
          // evalClickText: 工作 frame 内找可见且含指定文本的最内层元素并派发真实点击（绕过 actionability 检查）
          const ok = await wf.evaluate(t => {
            const all = Array.from(document.querySelectorAll('td, div, span, tr'))
            const els = all.filter(e => e.offsetParent !== null && (e.innerText || '').includes(t))
            // 取最深层（子元素不含该文本的）
            const el = els.find(e => !Array.from(e.children).some(c => (c.innerText || '').includes(t)))
            if (!el) return false
            el.scrollIntoView({ block: 'center' })
            el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
            el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
            el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
            return true
          }, step.evalClickText)
          await page.waitForTimeout(step.postWaitMs || 1500)
          if (!ok) throw new Error(`evalClickText 未命中: ${step.evalClickText}`)
          console.log(`${tag}: evalClickText[${step.evalClickText}]`)
        }
        if (step.clickRowCheck) {
          // clickRowCheck: 勾选含指定文本的 dx-data-row 的选择复选框（DevExtreme selection，真实鼠标点击）
          const row = wf.locator('.dx-data-row', { hasText: step.clickRowCheck }).last()
          await row.scrollIntoViewIfNeeded()
          await page.waitForTimeout(500)
          await row.locator('.dx-select-checkbox').first().click({ force: true, timeout: step.timeoutMs || 10000 })
          await page.waitForTimeout(800)
          console.log(`${tag}: 勾选行[${step.clickRowCheck}]`)
        }
        if (step.clickSelector) {
          // clickSelector: {selector, hasText?, which?} —— 工作 frame 内按 CSS 选择器点击
          const spec = step.clickSelector
          let loc = wf.locator(spec.selector)
          if (spec.hasText) loc = loc.filter({ hasText: spec.hasText })
          await (spec.which === 'last' ? loc.last() : loc.first()).click({ timeout: spec.timeoutMs || 10000, force: !!spec.force })
        }
        if (step.typeText) {
          // typeText: {selector, value, waitMs?} —— 点击工作 frame 内输入框后逐键输入（触发完整事件链）
          // 复合搜索框带防自动填充 readonly，需先 focus 并移除 readonly 才能键入
          const spec = step.typeText
          const loc = wf.locator(spec.selector).first()
          await loc.click({ timeout: spec.timeoutMs || 10000, force: true }).catch(() => {})
          await wf.evaluate(sel => {
            const el = document.querySelector(sel)
            if (el) { el.removeAttribute('readonly'); el.focus() }
          }, spec.selector).catch(() => {})
          await page.waitForTimeout(500)
          await page.keyboard.type(spec.value, { delay: 60 })
          await page.waitForTimeout(spec.waitMs || 1200)
        }
        if (step.screenshot) await shot(page, step.screenshot)
      } catch (e) {
        result.failed = { step: tag, error: String(e).slice(0, 300) }
        await shot(page, `FAILED-${tag}`)
        throw e
      }
    }
  } finally {
    await browser.close()
  }
  console.log('RESULT=' + JSON.stringify(result))
}

run().catch(e => { console.error(String(e).slice(0, 400)); console.log('RESULT=' + JSON.stringify(result)); process.exit(1) })
