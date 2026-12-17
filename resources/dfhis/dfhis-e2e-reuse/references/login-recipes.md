# 登录与页面操作配方

可直接抄的 Playwright 函数。改门户 URL、系统名、断言即可，不要从空模板重写。
口令从 `E2E_PASSWORD` 或脚本旁 `.cred` / `.credential` 读取，来源见 `dfhis-company-environment`。

所有门户共用同一套登录控件：

| 控件 | 定位 |
| --- | --- |
| 账号 | `getByPlaceholder('请输入账户/账号')` |
| 密码 | `getByPlaceholder('请输入您的密码')`（老表单用 `input[type="password"]`） |
| 选系统 | `getByPlaceholder('请选择系统')`，点开后有**两种形态**：`.el-select-dropdown li` 下拉或 `.applicationPop .app-item` 抽屉，按系统名匹配 |
| 登录按钮 | `getByRole('button', { name: /登\s*录/ })` |
| 科室弹窗 | `.df-dialog__wrapper:visible, .el-dialog__wrapper:visible` 里带「选择科室」的弹窗，点最后一个「确定」 |

## 门诊医生站（登录 → 病人列表 → 诊间挂号进病历）

「诊间挂号」按钮出现即子应用挂载完成，是万能的就绪标志。

```js
const fs = require('fs')
const BASE = 'http://localhost:9000' // 或 http://192.168.1.151:8015

async function login (page) {
  const pwd = process.env.E2E_PASSWORD || fs.readFileSync('.cred', 'utf8').trim()
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  await page.getByPlaceholder('请输入账户/账号').fill('DBA')
  await page.getByPlaceholder('请输入您的密码').fill(pwd)
  await page.waitForTimeout(1200)
  await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  // 两种形态：el-select 下拉 或 applicationPop 抽屉，轮询等“门诊医生站”出现
  let picked = false
  for (let i = 0; i < 25 && !picked; i++) {
    await page.waitForTimeout(700)
    const dd = page.locator('.el-select-dropdown:visible li').filter({ hasText: '门诊医生站' }).first()
    if (await dd.count()) { await dd.click(); picked = true; break }
    const item = page.locator('.applicationPop .app-item:visible').filter({ hasText: '门诊医生站' }).first()
    if (await item.count()) { await item.click(); picked = true; break }
    if (i % 5 === 4) await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {})
  }
  if (!picked) await page.getByText('门诊医生站', { exact: false }).last().click() // 文本兜底
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  await page.waitForTimeout(3000)
  const deptDialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '选择科室' }).first()
  if (await deptDialog.isVisible().catch(() => false)) {
    await deptDialog.getByRole('button', { name: /确\s*定/ }).last().click()
  }
  await page.waitForTimeout(8000)
  if (!page.url().includes('mzBingRenLb')) {
    await page.goto(BASE + '/apps/04/mzBingRenLb', { waitUntil: 'domcontentloaded' }).catch(() => {})
    await page.waitForTimeout(8000)
  }
  for (let i = 0; i < 30; i++) { // 等“诊间挂号”按钮 = 子应用挂载完成
    if (await page.getByRole('button', { name: '诊间挂号' }).isVisible().catch(() => false)) break
    await page.waitForTimeout(1000)
  }
}
```

在可见弹层里点按钮（对 fixed 弹窗也有效，绕开遮挡）：

```js
const clickBtnInLayer = (page, layerText, btnText) => page.evaluate(`(() => {
  const vis = el => !!(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none')
  const btns = [...document.querySelectorAll('button')].filter(vis)
  for (const btn of btns) {
    if (btn.textContent.replace(/\\s/g, '') !== '${btnText}' || btn.disabled) continue
    let p = btn
    for (let i = 0; i < 12 && p; i++) {
      if (vis(p) && p.textContent && p.textContent.includes('${layerText}')) { btn.click(); return true }
      p = p.parentElement
    }
  }
  return false
})()`).catch(() => false)
```

诊间挂号测试病人（慢接口，全程轮询处理「是否继续」确认与医保读卡弹窗）：

```js
async function registerPatient (page, cardNo, log = () => {}) {
  if (!await page.getByRole('button', { name: '诊间挂号' }).isVisible().catch(() => false)) {
    await page.getByText('病人列表', { exact: true }).first().click().catch(() => {})
    await page.waitForTimeout(4000)
  }
  await page.getByRole('button', { name: '诊间挂号' }).click()
  await page.waitForTimeout(3000)
  const card = page.getByPlaceholder('请输入就诊卡号或姓名').last()
  await card.click(); await card.fill(cardNo); await page.keyboard.press('Enter')
  const t0 = Date.now(); let ghClicked = false
  while (Date.now() - t0 < 90000) {
    if (await page.getByRole('button', { name: /^完\s*成$/ }).last().isVisible().catch(() => false)) return true // 已进病历页
    if (await clickBtnInLayer(page, '是否继续', '确定')) log('已确认继续提示')
    if (await clickBtnInLayer(page, '医保类型', '取消')) log('已关闭读卡弹窗')
    if (!ghClicked) {
      ghClicked = await page.evaluate(`(() => {
        const btn = [...document.querySelectorAll('button')].filter(b => b.getClientRects().length)
          .find(b => b.textContent.replace(/\\s/g, '') === '挂号' && !b.disabled)
        if (btn) { btn.click(); return true } return false
      })()`)
    }
    await page.waitForTimeout(1500)
  }
  return false
}
```

## 病区医生站（登录 → 选科室 → 点可见文本）

登录前后清一次遮罩，否则弹层挡点击：

```js
const PORTAL = 'http://localhost:9002' // 本地病区栈端口以启动日志 App running at 为准；151:8015 同法
const cleanMask = `document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove())`

async function login (page) {
  const pwd = process.env.E2E_PASSWORD || fs.readFileSync('.credential', 'utf8').trim()
  await page.goto(PORTAL + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(3500)
  await page.fill('input[placeholder="请输入账户/账号"]', 'DBA')
  await page.click('input[type="password"]')
  await page.waitForTimeout(5000)
  await page.click('input[placeholder="请选择系统"]')
  await page.waitForTimeout(5000)
  await page.evaluate(`(() => {
    const li = [...document.querySelectorAll('.applicationPop ul li.app-item')].find(li => li.innerText.includes('病区医生站'))
    if (li) li.click()
  })()`)
  await page.waitForTimeout(1500)
  await page.fill('input[type="password"]', pwd)
  await page.waitForTimeout(500)
  await page.evaluate(cleanMask)
  await page.click('button:has-text("登")')
  await page.waitForTimeout(10000)
  await page.evaluate(cleanMask)
}

async function selectDept (page, deptName) {
  await page.evaluate(`(() => {
    const items = [...document.querySelectorAll('*')].filter(e => e.children.length === 0 && e.innerText && e.innerText.trim() === '${deptName}')
    if (items.length) items[items.length - 1].click()
  })()`)
  await page.waitForTimeout(800)
  await page.evaluate(`(() => {
    const btns = [...document.querySelectorAll('button')].filter(b => b.offsetParent && b.innerText.trim().replace(/\\s+/g,'') === '确定')
    if (btns.length) btns[btns.length - 1].click()
  })()`)
  await page.waitForTimeout(6000)
  await page.evaluate(cleanMask)
}

// 点击可见的文本叶子元素（右键菜单、树节点、表格单元通用）
async function clickText (page, text, exact = true) {
  return page.evaluate(`(() => {
    const els = [...document.querySelectorAll('body *')].filter(e => e.offsetParent && e.children.length === 0 && e.innerText && (${exact} ? e.innerText.trim() === '${text}' : e.innerText.includes('${text}')))
    if (!els.length) return 0
    els[els.length - 1].click()
    return els.length
  })()`)
}
```

Windows 本机 Chrome 用 `chromium.launch({ channel: 'chrome', headless: true })`。

## 入院准备中心

占位符与上表一致（「请输入账户/账号」「请输入您的密码」「请选择系统」），选系统直接点 `.app-item`，登录后落预入院列表。

## 已部署环境挂本地 BUI（151:8015）

账号口令从 `dfhis-company-environment` 读。登录前把本地 BUI 地址写进 `sessionStorage.buiDebuggerUrl`，再走正常登录进病区医生站。

## 本地多端口栈的路由重映射

本地起多个子应用时端口常对不上（webpack dev server 被占会静默加 1），用 `context.route` 把旧端口转发到实际端口：

```js
async function setupRoutes (context) {
  const remap = async (route, from, to) => {
    const url = route.request().url().replace(from, to)
    try {
      const resp = await route.fetch({ url })
      const headers = { ...resp.headers() }
      delete headers['content-encoding']; delete headers['content-length']
      await route.fulfill({ status: resp.status(), headers, body: await resp.body() })
    } catch (e) { await route.abort() }
  }
  await context.route('http://localhost:8028/**', route => remap(route, 'localhost:8028', 'localhost:8030'))
  await context.route('http://localhost:8034/**', route => remap(route, 'localhost:8034', 'localhost:8036'))
}
```
