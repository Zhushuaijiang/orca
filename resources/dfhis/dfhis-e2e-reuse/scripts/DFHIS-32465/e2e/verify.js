const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const shotDir = path.join(__dirname, 'shots')
fs.mkdirSync(shotDir, { recursive: true })
const logFile = path.join(__dirname, 'verify.log')
const log = (...args) => {
  const line = args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')
  fs.appendFileSync(logFile, line + '\n')
  console.log(line)
}
const password = fs.readFileSync(path.join(__dirname, '.creds'), 'utf8').trim()

setTimeout(() => { log('HARD TIMEOUT'); process.exit(2) }, 4 * 60 * 1000)

async function clearOverlays (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .df-utils-message-overlay, .el-message, .v-modal, .df-message, .df-message-box__wrapper').forEach(el => el.remove())
  }).catch(() => {})
}

function topRightLabel (page) {
  return page.evaluate(() => {
    const els = [...document.querySelectorAll('body *')].filter(e => e.offsetParent !== null)
    const candidates = els.filter(e => {
      const r = e.getBoundingClientRect()
      const t = e.textContent.trim()
      return r.top < 60 && r.left > 900 && r.width > 0 && (t === '请选择' || /^[\u4e00-\u9fa5A-Za-z0-9/]*病区$/.test(t))
    })
    // 取最深（最具体）的节点
    const el = candidates[candidates.length - 1]
    return el ? el.textContent.trim() : 'unknown'
  })
}

async function realClickTopRight (page) {
  // 优先直接点击 P 文本元素（实测可靠），退化为父元素点击与坐标点击
  const clicked = await page.evaluate(() => {
    const p = [...document.querySelectorAll('p')].find(e => e.offsetParent !== null && (e.textContent.trim() === '请选择' || /病区$/.test(e.textContent.trim())) && e.getBoundingClientRect().top < 60 && e.getBoundingClientRect().left > 900)
    if (p) { p.click(); return true }
    return false
  })
  if (!clicked) {
    const box = await page.evaluate(() => {
      const els = [...document.querySelectorAll('body *')].filter(e => e.offsetParent !== null)
      const candidates = els.filter(e => {
        const r = e.getBoundingClientRect()
        const t = e.textContent.trim()
        return r.top < 60 && r.left > 900 && r.width > 0 && (t === '请选择' || /^[\u4e00-\u9fa5A-Za-z0-9/]*病区$/.test(t))
      })
      const el = candidates[candidates.length - 1]
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    if (box) await page.mouse.click(box.x, box.y)
  }
}

async function login (page) {
  for (let loginAttempt = 0; loginAttempt < 2; loginAttempt++) {
    await page.goto('http://localhost:9000/login', { waitUntil: 'domcontentloaded', timeout: 60000 })
    await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 60000 })
    await page.fill('input[placeholder="请输入账户/账号"]', 'DBA')
    await page.fill('input[placeholder="请输入您的密码"]', password)
    await page.click('input[placeholder="请选择系统"]')
    await page.waitForTimeout(1500)
    await clearOverlays(page)
    await page.click('text=病区护士站', { force: true })
    await page.waitForTimeout(300)
    await page.click('button:has-text("登 录")')
    // 等右上角科室/病区入口渲染完成（说明已进站）
    const entered = await page.waitForFunction(() => {
      return [...document.querySelectorAll('body *')].some(e => {
        const r = e.getBoundingClientRect()
        const t = e.textContent.trim()
        return e.offsetParent !== null && r.top < 60 && r.left > 900 && r.width > 0 && (t === '请选择' || /^[\u4e00-\u9fa5A-Za-z0-9/]*病区$/.test(t))
      })
    }, undefined, { timeout: 60000 }).then(() => true).catch(() => false)
    log(`login attempt ${loginAttempt}: entered =`, entered, 'url =', page.url())
    // 已进入子应用但右上角探测偶发失败时，以 URL 为准
    if (entered || page.url().includes('/apps/')) {
      await clearOverlays(page)
      await page.evaluate(() => {
        document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper').forEach(w => {
          const btn = [...w.querySelectorAll('button')].find(b => b.textContent.trim() === '确定')
          if (btn && w.style.display !== 'none') btn.click()
        })
      })
      await page.waitForTimeout(800)
      await clearOverlays(page)
      log('login done')
      return
    }
    await page.screenshot({ path: path.join(shotDir, `v-login-attempt-${loginAttempt}.png`) }).catch(() => {})
  }
  throw new Error('login failed after retries')
}

async function pickBingQu (page) {
  for (let attempt = 0; attempt < 4; attempt++) {
    // 每轮先清异步弹出的错误提示与遮罩
    await page.evaluate(() => {
      document.querySelectorAll('.df-dialog__wrapper, .el-dialog__wrapper').forEach(w => {
        const btn = [...w.querySelectorAll('button')].find(b => b.textContent.trim() === '确定')
        if (btn && w.style.display !== 'none' && w.innerText.includes('提示')) btn.click()
      })
    })
    await page.waitForTimeout(600)
    await clearOverlays(page)
    await realClickTopRight(page)
    const ready = await page.waitForFunction(() => {
      return [...document.querySelectorAll('body *')]
        .some(el => el.offsetParent !== null && el.children.length === 0 && el.textContent.trim() === '测试病区')
    }, undefined, { timeout: 10000 }).then(() => true).catch(() => false)
    log(`attempt ${attempt}: rows visible =`, ready)
    if (!ready) continue
    await page.waitForTimeout(1000)
    await page.evaluate(() => {
      const leaf = [...document.querySelectorAll('body *')]
        .find(el => el.offsetParent !== null && el.children.length === 0 && el.textContent.trim() === '测试病区')
      const tr = leaf && leaf.closest('tr')
      if (tr) tr.click()
      else if (leaf) leaf.click()
    })
    await page.waitForTimeout(800)
    const okBox = await page.evaluate(() => {
      const btns = [...document.querySelectorAll('button')].filter(b => b.offsetParent !== null && b.textContent.trim() === '确定')
      if (!btns.length) return null
      const b = btns.sort((a, c) => c.getBoundingClientRect().top - a.getBoundingClientRect().top)[0]
      const r = b.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })
    if (okBox) await page.mouse.click(okBox.x, okBox.y)
    await page.waitForTimeout(4000)
    await clearOverlays(page)
    const label = await topRightLabel(page)
    log(`attempt ${attempt}: top-right =`, label)
    if (label.includes('测试')) return true
  }
  return false
}

function scanDialogText (page, includes) {
  return page.evaluate((inc) => {
    const d = [...document.querySelectorAll('.df-dialog, .el-dialog, [class*=dialog]')]
      .filter(el => el.offsetParent !== null && el.innerText.includes(inc))
    return d.length ? d[0].innerText : null
  }, includes)
}

async function main () {
  fs.writeFileSync(logFile, '')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  page.setDefaultTimeout(15000)
  page.on('pageerror', err => log('[pageerror]', String(err).slice(0, 150)))
  page.on('request', req => {
    if (req.url().includes('getListEjkKsDz')) log('EjkKsDz REQ:', req.postData() && req.postData().slice(0, 300))
  })
  page.on('response', async res => {
    if (res.url().includes('getListEjkKsDz')) {
      try { log('EjkKsDz RESP:', JSON.stringify(await res.json()).slice(0, 500)) } catch (e) {}
    }
  })

  await login(page)
  const ok = await pickBingQu(page)
  log('bingqu selected:', ok)
  if (!ok) { await page.screenshot({ path: path.join(shotDir, 'v-fail-bingqu.png') }); await browser.close(); return }

  // 等医嘱表格加载（按钮 enabled）后打开耗材扫码绑定
  await page.waitForFunction(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.offsetParent !== null && b.textContent.trim() === '耗材扫码')
    return btn && !btn.disabled
  }, undefined, { timeout: 30000 }).catch(() => {})
  let opened = false
  for (let i = 0; i < 3 && !opened; i++) {
    await page.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.offsetParent !== null && b.textContent.trim() === '耗材扫码' && !b.disabled)
      if (btn) btn.click()
    })
    await page.waitForTimeout(5000)
    opened = await page.evaluate(() => {
      return [...document.querySelectorAll('.df-dialog, .el-dialog, [class*=dialog]')]
        .some(el => el.offsetParent !== null && el.innerText.includes('耗材扫码绑定'))
    })
    log(`open 耗材扫码 attempt ${i}:`, opened)
  }
  await clearOverlays(page)
  const hcText = await scanDialogText(page, '耗材扫码绑定')
  log('耗材扫码绑定 dialog:', hcText ? 'FOUND' : 'NOT FOUND')
  if (!hcText) { await page.screenshot({ path: path.join(shotDir, 'v-fail-hc.png') }); await browser.close(); return }
  log('dialog rows text:', hcText.replace(/\n+/g, ' | '))

  // 王小明行已被 SQL 置为未绑定且 xiangMuId=4776740（泡沫敷料项目），扫码 df1234g 应命中 4 条库存
  await page.screenshot({ path: path.join(shotDir, 'v-0-before-scan.png') })
  const udiInput = await page.evaluateHandle(() => {
    const d = [...document.querySelectorAll('.df-dialog, .el-dialog, [class*=dialog]')]
      .find(el => el.offsetParent !== null && el.innerText.includes('耗材扫码绑定'))
    if (!d) return null
    return [...d.querySelectorAll('input')].find(i => !i.disabled && i.offsetParent !== null) || null
  })
  if (!udiInput) { log('udi input not found'); await browser.close(); return }
  await udiInput.click()
  await udiInput.type('df1234g', { delay: 30 })
  await page.keyboard.press('Tab')
  log('udi typed, waiting for 选择udi条码 dialog...')
  const selectReady = await page.waitForFunction(() => {
    return [...document.querySelectorAll('.df-dialog, .el-dialog, [class*=dialog]')]
      .some(el => el.offsetParent !== null && el.innerText.includes('选择udi条码'))
  }, undefined, { timeout: 20000 }).then(() => true).catch(() => false)
  log('选择udi条码 visible:', selectReady)
  await page.waitForTimeout(1500)
  if (!selectReady) {
    await page.screenshot({ path: path.join(shotDir, 'v-fail-select.png') })
    await browser.close(); return
  }

  // 状态A：默认勾选
  const stateA = await scanDialogText(page, '选择udi条码')
  log('STATE A (default checked):', stateA.replace(/\n+/g, ' | '))
  await page.screenshot({ path: path.join(shotDir, 'v-A-default-filtered.png') })

  // 取消勾选
  await page.evaluate(() => {
    const d = [...document.querySelectorAll('.df-dialog, .el-dialog, [class*=dialog]')]
      .find(el => el.offsetParent !== null && el.innerText.includes('选择udi条码'))
    const label = d && [...d.querySelectorAll('*')].find(el => el.children.length === 0 && el.textContent.trim() === '默认显示当前科室病区对应二级库库存')
    if (label) label.click()
  })
  await page.waitForTimeout(1500)
  const stateB = await scanDialogText(page, '选择udi条码')
  log('STATE B (unchecked):', stateB.replace(/\n+/g, ' | '))
  await page.screenshot({ path: path.join(shotDir, 'v-B-unchecked-all.png') })

  // 重新勾选
  await page.evaluate(() => {
    const d = [...document.querySelectorAll('.df-dialog, .el-dialog, [class*=dialog]')]
      .find(el => el.offsetParent !== null && el.innerText.includes('选择udi条码'))
    const label = d && [...d.querySelectorAll('*')].find(el => el.children.length === 0 && el.textContent.trim() === '默认显示当前科室病区对应二级库库存')
    if (label) label.click()
  })
  await page.waitForTimeout(1500)
  const stateC = await scanDialogText(page, '选择udi条码')
  log('STATE C (re-checked):', stateC.replace(/\n+/g, ' | '))
  await page.screenshot({ path: path.join(shotDir, 'v-C-rechecked.png') })

  // 关闭弹窗，不做保存（保持现场数据不变）
  await page.evaluate(() => {
    const d = [...document.querySelectorAll('.df-dialog, .el-dialog, [class*=dialog]')]
      .find(el => el.offsetParent !== null && el.innerText.includes('选择udi条码'))
    const btn = d && [...d.querySelectorAll('button')].find(b => b.textContent.trim().includes('取'))
    if (btn) btn.click()
  })
  await page.waitForTimeout(1000)
  await page.evaluate(() => {
    const d = [...document.querySelectorAll('.df-dialog, .el-dialog, [class*=dialog]')]
      .find(el => el.offsetParent !== null && el.innerText.includes('耗材扫码绑定'))
    const btn = d && [...d.querySelectorAll('button')].find(b => b.textContent.trim() === '返回')
    if (btn) btn.click()
  })
  log('done, dialogs closed without saving')
  await browser.close()
}

main().catch(e => { log('ERROR', String(e)); process.exitCode = 1 })
