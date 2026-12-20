// DFHIS-33022 主路径真实验证：151:8015 门户 + 本地灰度 df-web-menzhenysz devDebug
// 流程: 登录 DBA → 门诊医生站 → 选择科室(高血压病科门诊) → 搜索"测试用" → 接诊
//       → 历史病历抽屉 → 选历次就诊(2026-01-15 肾病科门诊) → 勾处方 → 套用
//       → 记录草药处方行数 N1 → 删除该未保存处方 → 再次套用 → 行数 N2 → 断言 N2==N1
// 脱敏: 截图前把患者姓名文本替换为掩码
const fs = require('fs')
const path = require('path')
const os = require('os')

const PW_DIR = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32769/e2e/node_modules')
const { chromium } = require(path.join(PW_DIR, 'playwright-core'))

const PORTAL = 'http://192.168.1.151:8015/'
const SUBAPP_KEY = 'df-web-menzhenysz'
const SUBAPP_ENTRY = process.env.SUBAPP_ENTRY || '//127.0.0.1:8022'
const DEPT = process.env.DEPT || '高血压病科门诊'
const PATIENT = process.env.PATIENT || '测试用'
const SHOT_DIR = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-33022/evidence/ui')
const RESULT_FILE = path.join(SHOT_DIR, 'main-path-result.json')

const username = process.env.DFHIS_USERNAME
const password = process.env.DFHIS_PASSWORD
if (!username || !password) throw new Error('需要 DFHIS_USERNAME/DFHIS_PASSWORD 环境变量')

const sleep = ms => new Promise(r => setTimeout(r, ms))
const result = { steps: [], assertions: {}, consoleErrors: [], apiCalls: [], dialogs: [] }

const MASKED = (PATIENT[0] || '*') + '**'

async function shot (page, name) {
  try {
    fs.mkdirSync(SHOT_DIR, { recursive: true })
    // 脱敏：截图前替换患者姓名，截图后立即还原，避免影响后续 DOM 匹配
    await page.evaluate(([name, masked]) => {
      const swap = (node, from, to) => {
        if (node.nodeType === 3 && node.textContent.includes(from)) {
          node.textContent = node.textContent.split(from).join(to)
        } else if (node.nodeType === 1 && node.childNodes) {
          node.childNodes.forEach(n => swap(n, from, to))
        }
      }
      swap(document.body, name, masked)
    }, [PATIENT, MASKED]).catch(() => {})
    await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: true })
    await page.evaluate(([name, masked]) => {
      const swap = (node, from, to) => {
        if (node.nodeType === 3 && node.textContent.includes(from)) {
          node.textContent = node.textContent.split(from).join(to)
        } else if (node.nodeType === 1 && node.childNodes) {
          node.childNodes.forEach(n => swap(n, from, to))
        }
      }
      swap(document.body, masked, name)
    }, [PATIENT, MASKED]).catch(() => {})
    console.log('[shot]', name)
    result.steps.push({ shot: name, at: new Date().toISOString() })
  } catch (e) { console.log('[shot-fail]', name, e.message) }
}

const vis = el => !!(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0 && el.getClientRects().length)

async function countHerbalGridRows (page) {
  return page.evaluate(() => {
    const vis = el => !!(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
    // 处方页签内的表格行（草药处方网格），取当前可见的 df-table/el-table body 行
    const tables = [...document.querySelectorAll('.df-table__body, .el-table__body')]
      .filter(t => vis(t))
    let best = null
    for (const t of tables) {
      const rows = [...t.querySelectorAll('tbody tr')].filter(r => vis(r))
      if (rows.length && (!best || rows.length > best.count)) best = { count: rows.length }
    }
    // 处方页签条
    const tabs = [...document.querySelectorAll('.df-tabs__item, .el-tabs__item')].filter(vis)
      .map(t => t.textContent.trim().replace(/\s+/g, ' ')).slice(0, 20)
    return { maxVisibleGridRows: best ? best.count : 0, tabs, allTables: tables.length }
  })
}

async function clickTextIn (page, rootText, text) {
  return page.evaluate(({ rootText, text }) => {
    const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
    const roots = rootText
      ? [...document.querySelectorAll('.df-drawer, .el-drawer, .df-dialog, .el-dialog')].filter(d => vis(d) && (d.innerText || '').includes(rootText))
      : [document.body]
    for (const root of roots) {
      const els = [...root.querySelectorAll('button, .df-button, a, span, td, li, div')]
        .filter(el => vis(el) && el.textContent.trim() === text)
      const leaf = els.find(el => ![...el.children].some(c => c.textContent.trim() === text && c !== el))
      if (leaf) { leaf.click(); return true }
    }
    return false
  }, { rootText, text })
}

;(async () => {
  const profileDir = path.join(os.tmpdir(), 'dfhis-caoyao-profile')
  fs.rmSync(profileDir, { recursive: true, force: true })
  const context = await chromium.launchPersistentContext(profileDir, {
    channel: 'chrome',
    headless: true,
    ignoreHTTPSErrors: true,
    viewport: { width: 1680, height: 1050 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  const page = context.pages()[0] || await context.newPage()
  page.on('console', m => { if (m.type() === 'error') result.consoleErrors.push(m.text().slice(0, 180)) })
  page.on('pageerror', e => result.consoleErrors.push('pageerror:' + e.message.slice(0, 180)))
  page.on('request', req => {
    try {
      const url = req.url()
      if ((req.resourceType() === 'xhr' || req.resourceType() === 'fetch') &&
          /bingLi|liShi|taoYong|chuFang|yiZhu/i.test(url)) {
        result.apiCalls.push({ m: req.method(), u: url.slice(0, 160) })
      }
      if (/localhost:80(2|3)\d/.test(url) && req.resourceType() === 'document') {
        result.grayMountDocs = result.grayMountDocs || []
        result.grayMountDocs.push(url.slice(0, 120))
      }
    } catch (_) {}
  })
  page.on('dialog', d => {
    const msg = (d.message() || '').slice(0, 120)
    if (msg.includes('专用浏览器')) { d.dismiss().catch(() => {}); return }
    console.log('[native-dialog]', msg)
    d.accept().catch(() => {})
  })

  try {
    // 1) 灰度挂载 + 登录
    await page.addInitScript(([key, entry]) => {
      sessionStorage.setItem('devDebug', 'test')
      sessionStorage.setItem(key, entry)
    }, [SUBAPP_KEY, SUBAPP_ENTRY])
    await page.goto(PORTAL, { waitUntil: 'domcontentloaded', timeout: 60000 })
    await sleep(3000)
    await page.locator('input[placeholder*="账号"], input[placeholder*="账户"], input[placeholder*="工号"]').first().fill(username)
    await page.locator('input[type="password"]').first().fill(password)
    await page.locator('input[placeholder*="请选择系统"], input[placeholder*="系统"]').first().click()
    await sleep(1500)
    await page.locator('text=【040101】门诊医生站').first().click()
    await sleep(1200)
    await page.locator('button:has-text("登 录"), button:has-text("登录")').first().click()
    await sleep(6000)
    await shot(page, 'step1-after-login.png')

    // 2) 选择科室：循环到「选择科室」对话框关闭且顶栏不再是"请选择"为止
    const deptSelected = () => page.evaluate(dept => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const dlgOpen = [...document.querySelectorAll('.df-dialog, .el-dialog')]
        .some(d => vis(d) && (d.innerText || '').includes('选择科室'))
      if (dlgOpen) return false
      return !(document.body.innerText || '').includes('请选择') && (document.body.innerText || '').includes(dept)
    }, DEPT)
    for (let attempt = 0; attempt < 4 && !(await deptSelected()); attempt++) {
      await clickTextIn(page, '选择科室', DEPT)
      if (!(await page.evaluate(dept => {
        const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
        const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(d => vis(d) && (d.innerText || '').includes('选择科室'))
        if (!dlg) return true
        const cards = [...dlg.querySelectorAll('*')].filter(el => vis(el) && el.textContent.trim() === dept &&
          ![...el.children].some(c => c.textContent.trim() === dept && c !== el))
        if (cards.length) { cards[cards.length - 1].click(); return false }
        return false
      }, DEPT))) { /* 卡片已点或对话框已关 */ }
      await sleep(1500)
      await page.evaluate(() => {
        const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
        const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(d => vis(d) && (d.innerText || '').includes('选择科室'))
        const ok = dlg && [...dlg.querySelectorAll('button')].filter(vis).find(b => b.textContent.replace(/\s/g, '') === '确定')
        ok?.click()
      })
      await sleep(8000)
      // 兜底：对话框若仍在再点一次确定
      await page.evaluate(() => {
        const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
        const dlg = [...document.querySelectorAll('.df-dialog, .el-dialog')].find(d => vis(d) && (d.innerText || '').includes('选择科室'))
        const ok = dlg && [...dlg.querySelectorAll('button')].filter(vis).find(b => b.textContent.replace(/\s/g, '') === '确定')
        ok?.click()
      })
      await sleep(5000)
    }
    result.deptSelected = await deptSelected()
    console.log('[dept-selected]', result.deptSelected)
    await shot(page, 'step2-patient-list.png')

    // 2b) 勾选全部就诊状态过滤器（未就诊/已接诊/保留中/检查中/已完成）
    await page.evaluate(() => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const labels = [...document.querySelectorAll('label, .df-checkbox, .el-checkbox')].filter(vis)
      for (const l of labels) {
        const t = l.textContent.trim()
        if (['未就诊', '已接诊', '保留中', '检查中', '已完成'].includes(t)) {
          const input = l.querySelector('input[type=checkbox]')
          if (input && !input.checked) l.click()
        }
      }
    })
    await sleep(2500)

    // 3) 列表范围切到"科室"（默认"本人"看不到患者），再搜索患者并接诊
    await page.evaluate(() => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const labels = [...document.querySelectorAll('label, .df-radio, .el-radio')].filter(vis)
      const deptRadio = labels.find(l => l.textContent.trim() === '科室')
      if (deptRadio) {
        const input = deptRadio.querySelector('input[type=radio]')
        if (input && !input.checked) deptRadio.click()
        else if (!input) deptRadio.click()
      }
    })
    await sleep(2500)
    const search = page.getByPlaceholder('请输入就诊卡号或姓名').first()
    await search.click().catch(() => {})
    await search.fill(PATIENT).catch(() => {})
    await page.keyboard.press('Enter').catch(() => {})
    await sleep(5000)
    await shot(page, 'step3-search-result.png')
    const jiezhenClicked = await page.evaluate(() => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const want = ['接诊', '进入', '看诊', '继续', '进入病历']
      const rows = [...document.querySelectorAll('tr')].filter(tr => vis(tr) && tr.querySelector('td'))
      for (const label of want) {
        const row = rows.find(tr => [...tr.querySelectorAll('button, span, a')].some(b => b.textContent.trim() === label && vis(b)))
        if (row) {
          const btn = [...row.querySelectorAll('button, span, a')].find(b => b.textContent.trim() === label && vis(b))
          btn.click()
          return { label, row: row.innerText.replace(/\s+/g, ' ').slice(0, 120) }
        }
      }
      return null
    })
    console.log('[jiezhen]', jiezhenClicked)
    result.jiezhenRow = jiezhenClicked

    // 等病历页就绪（完成按钮可见 或 URL 进入门诊病历路由）
    let inBingLi = false
    for (let i = 0; i < 30; i++) {
      await sleep(2000)
      inBingLi = await page.evaluate(() =>
        [...document.querySelectorAll('button')].some(el => el.getBoundingClientRect().width > 0 && /^完\s*成$/.test(el.textContent.trim())))
      if (inBingLi) break
      if (page.url().includes('menZhenBingLi') || page.url().includes('menZhen')) { inBingLi = true; break }
    }
    console.log('[bingli-ready]', inBingLi, page.url().slice(0, 120))
    await sleep(4000)
    // 预览模式（历次进入的保留中就诊）→ 点底部绿色“接诊”进入编辑
    const editEntered = await page.evaluate(() => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      if (!(document.body.innerText || '').includes('预览模式')) return 'already-edit'
      const jz = [...document.querySelectorAll('button')].filter(vis).find(b => b.textContent.replace(/\s/g, '') === '接诊')
      if (jz) { jz.click(); return 'clicked' }
      return 'no-btn'
    })
    console.log('[edit-mode]', editEntered)
    result.editMode = editEntered
    if (editEntered === 'clicked') {
      for (let i = 0; i < 15; i++) {
        await sleep(2000)
        const stillPreview = await page.evaluate(() => (document.body.innerText || '').includes('预览模式'))
        if (!stillPreview) break
      }
    }
    await sleep(3000)
    await shot(page, 'step4-bingli-page.png')

    // 4) 打开历史病历抽屉（工具条按钮）
    const drawerOpened = await page.evaluate(() => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const cands = [...document.querySelectorAll('button, .df-button, span, div, i, [class*=side], [class*=toolbar] *')]
        .filter(el => vis(el) && el.textContent.trim() === '历史病历')
      const leaf = cands.find(el => ![...el.children].some(c => c.textContent.trim() === '历史病历'))
      if (leaf) { leaf.click(); return 'text-btn' }
      return null
    })
    console.log('[drawer-btn]', drawerOpened)
    if (!drawerOpened) {
      // 兜底：浮动态按钮
      await page.evaluate(() => {
        const b = document.querySelector('.float-drag-button-bingli')
        if (b) { b.style.display = 'block'; b.click() }
      })
    }
    await sleep(6000)
    const drawerVisible = await page.evaluate(() => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      return [...document.querySelectorAll('.df-drawer, .el-drawer')].some(d => vis(d) && (d.innerText || '').includes('历史病历'))
    })
    console.log('[drawer-visible]', drawerVisible)
    await shot(page, 'step5-history-drawer.png')

    // 5) 右表选择目标历次就诊（含草药处方的 2026-01-15 或含"肾病科门诊"行）
    const rowPicked = await page.evaluate(() => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const drawers = [...document.querySelectorAll('.df-drawer, .el-drawer')].filter(d => vis(d) && (d.innerText || '').includes('历史病历'))
      for (const d of drawers) {
        const rows = [...d.querySelectorAll('tr')].filter(tr => vis(tr) && tr.querySelector('td'))
        const target = rows.find(tr => /2026-01-15/.test(tr.innerText))
        if (target) { target.click(); return target.innerText.replace(/\s+/g, ' ').slice(0, 140) }
        const first = rows.find(tr => tr.innerText.length > 5)
        if (first) { first.click(); return 'first:' + first.innerText.replace(/\s+/g, ' ').slice(0, 120) }
      }
      return null
    })
    console.log('[history-row]', rowPicked)
    result.historyRow = rowPicked
    await sleep(6000)
    await shot(page, 'step6-history-detail.png')

    // 6) 勾选"处方"复选框（未勾时）
    await page.evaluate(() => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const drawers = [...document.querySelectorAll('.df-drawer, .el-drawer')].filter(d => vis(d) && (d.innerText || '').includes('历史病历'))
      for (const d of drawers) {
        const labels = [...d.querySelectorAll('label, .df-checkbox, .el-checkbox')].filter(vis)
        const cb = labels.find(l => l.textContent.includes('处方') && !l.textContent.includes('全选'))
        if (cb && !(cb.innerText || '').match && cb.querySelector('input')) {
          const input = cb.querySelector('input')
          if (input && !input.checked) cb.click()
        }
      }
    })
    await sleep(1000)

    // 7) 套用 + 弹窗收敛 + 页签稳定等待
    //    弹窗两类：项目适用范围使用确认(自费使用/撤销使用) → 自费使用；普通确认(确定/确认) → 确定
    async function resolveImportDialogs (label) {
      for (let i = 0; i < 12; i++) {
        const acted = await page.evaluate(() => {
          const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
          const dlgs = [...document.querySelectorAll('.df-dialog, .el-dialog, .df-message-box, .el-message-box')].filter(vis)
          // 重复项目/重复药品提醒 → 取消（不添加重复，与真实防重操作一致）
          for (const d of dlgs) {
            if (/重复/.test(d.textContent || '')) {
              const cancel = [...d.querySelectorAll('button')].filter(vis).find(b => b.textContent.replace(/\s/g, '') === '取消')
              if (cancel) { cancel.click(); return 'dup-cancel' }
            }
          }
          // 项目适用范围使用确认 → 自费使用
          for (const d of dlgs) {
            if ((d.textContent || '').includes('项目适用范围')) {
              const use = [...d.querySelectorAll('button')].filter(vis).find(b => b.textContent.replace(/\s/g, '') === '自费使用')
              if (use) { use.click(); return 'scope-ziFei' }
            }
          }
          for (const d of dlgs) {
            const ok = [...d.querySelectorAll('button')].filter(vis).find(b => ['确定', '确认'].includes(b.textContent.replace(/\s/g, '')))
            if (ok) { ok.click(); return 'ok:' + (d.textContent || '').replace(/\s+/g, ' ').slice(0, 60) }
          }
          return null
        })
        if (!acted) break
        console.log(`[dialog:${label}]`, acted)
        result.dialogs.push({ at: label, acted })
        await sleep(2000)
      }
    }
    async function waitTabsStable () {
      let prev = null
      for (let i = 0; i < 20; i++) {
        const cur = await page.evaluate(() => {
          const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
          const hasDlg = [...document.querySelectorAll('.df-dialog, .el-dialog, .df-message-box, .el-message-box')]
            .some(d => vis(d) && ((d.textContent || '').includes('项目适用范围') || ['确定', '确认', '自费使用'].some(t => [...d.querySelectorAll('button')].filter(vis).some(b => b.textContent.replace(/\s/g, '') === t))))
          const tabs = [...document.querySelectorAll('.df-tabs__item, .el-tabs__item')].filter(vis)
            .map(t => t.textContent.trim().replace(/\s+/g, ' '))
          return JSON.stringify({ hasDlg, tabs })
        })
        const state = JSON.parse(cur)
        if (state.hasDlg) { await resolveImportDialogs('settle'); continue }
        if (cur === prev) return state
        prev = cur
        await sleep(2000)
      }
      return JSON.parse(prev || '{}')
    }

    const taoYongClicked = await clickTextIn(page, '历史病历', '套用')
    console.log('[taoyong-click]', taoYongClicked)
    result.taoyongClicked = taoYongClicked
    await sleep(3000)
    await resolveImportDialogs('first')
    const stable1 = await waitTabsStable()
    await shot(page, 'step7-after-first-taoyong.png')
    result.afterFirstTabs = stable1.tabs

    // 8) 关闭抽屉（返回按钮）
    async function closeDrawer () {
      for (let i = 0; i < 4; i++) {
        const left = await page.evaluate(() => {
          const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
          const drawers = [...document.querySelectorAll('.df-drawer, .el-drawer')].filter(d => vis(d) && (d.innerText || '').includes('历史病历'))
          if (!drawers.length) return 'gone'
          const btn = [...drawers[0].querySelectorAll('button')].filter(vis).find(b => b.textContent.trim() === '返回')
          if (btn) { btn.click(); return 'clicked' }
          return 'no-btn'
        })
        if (left === 'gone') return true
        await sleep(2500)
      }
      return false
    }
    result.drawerClosed = await closeDrawer()
    console.log('[drawer-closed]', result.drawerClosed)
    await sleep(2000)
    await shot(page, 'step8-drawer-closed.png')

    // 计数辅助：点开草药处方页签，读取其可见表格的行文本
    async function openHerbalTabAndCount (tag) {
      const clicked = await page.evaluate(() => {
        const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
        const tab = [...document.querySelectorAll('.df-tabs__item, .el-tabs__item')].filter(vis).find(t => /草药/.test(t.textContent))
        if (!tab) return false
        tab.click()
        return true
      })
      console.log(`[herbal-tab-click:${tag}]`, clicked)
      await sleep(2500)
      const data = await page.evaluate(() => {
        const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
        const panes = [...document.querySelectorAll('.df-tab-pane, .el-tab-pane')].filter(p => vis(p))
        let rows = []
        for (const p of panes) {
          // 每个表格容器单独计数（该表格是左右两栏面板渲染，整 pane 直数会翻倍）
          const bodies = [...p.querySelectorAll('.df-table__body, .el-table__body')].filter(vis)
          for (const tb of bodies) {
            const trs = [...tb.querySelectorAll('tbody tr')].filter(r => vis(r) && r.querySelector('td'))
            const texts = trs.map(tr => [...tr.querySelectorAll('td')].slice(0, 8).map(td => td.textContent.trim()).join('|'))
            if (trs.length > rows.length) rows = texts
          }
          if (!bodies.length) {
            const trs = [...p.querySelectorAll('tbody tr')].filter(r => vis(r) && r.querySelector('td'))
            if (trs.length > rows.length) rows = trs.map(tr => [...tr.querySelectorAll('td')].slice(0, 8).map(td => td.textContent.trim()).join('|'))
          }
        }
        const tabs = [...document.querySelectorAll('.df-tabs__item, .el-tabs__item')].filter(vis)
          .map(t => t.textContent.trim().replace(/\s+/g, ' '))
        // 处方统计头（如"共 4 克，共 2 种药"）
        let summary = null
        const panes2 = [...document.querySelectorAll('.df-tab-pane, .el-tab-pane')].filter(p => vis(p))
        for (const p of panes2) {
          const m = (p.textContent || '').match(/共\s*\d+\s*克[，,]\s*共\s*(\d+)\s*种药/)
          if (m) { summary = { totalHerbKinds: Number(m[1]), raw: m[0].replace(/\s+/g, '') }; break }
        }
        return {
          herbalTabCount: tabs.filter(t => /草药/.test(t)).length,
          rows: [...new Set(rows)],
          rowCount: [...new Set(rows)].length,
          summary,
          tabs
        }
      })
      console.log(`[count:${tag}]`, JSON.stringify(data))
      return data
    }

    const afterFirst = await openHerbalTabAndCount('first')
    result.afterFirst = { rowCount: afterFirst.rowCount, herbalTabCount: afterFirst.herbalTabCount, rows: afterFirst.rows, tabs: afterFirst.tabs }
    await shot(page, 'step8b-herbal-grid-first.png')

    // 9) 删除刚套用的未保存草药处方（页签 X）→ 确认
    const delResult = await page.evaluate(() => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const tab = [...document.querySelectorAll('.df-tabs__item, .el-tabs__item')].filter(vis).find(t => /草药/.test(t.textContent))
      if (!tab) return { found: false }
      const icon = tab.querySelector('.df-icon-close, .el-icon-close, i[class*=close]')
      if (!icon) return { found: true, closed: false, tab: tab.textContent.trim().slice(0, 40) }
      icon.click()
      return { found: true, closed: true, tab: tab.textContent.trim().slice(0, 40) }
    })
    console.log('[delete-tab]', JSON.stringify(delResult))
    result.deleteTab = delResult
    await sleep(2500)
    const delConfirm = await page.evaluate(() => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const boxes = [...document.querySelectorAll('.df-message-box, .el-message-box, .df-dialog, .el-dialog')].filter(vis)
      for (const box of boxes) {
        const ok = [...box.querySelectorAll('button')].filter(vis).find(b => ['确定', '确认', '是'].includes(b.textContent.replace(/\s/g, '')))
        if (ok) { ok.click(); return box.textContent.replace(/\s+/g, ' ').slice(0, 100) }
      }
      return null
    })
    console.log('[delete-confirm]', delConfirm)
    result.deleteConfirm = delConfirm
    await sleep(3500)
    await shot(page, 'step9-after-delete.png')
    const afterDelete = await openHerbalTabAndCount('after-delete')
    result.afterDelete = { rowCount: afterDelete.rowCount, herbalTabCount: afterDelete.herbalTabCount }

    // 10) 再次打开历史病历 → 选同一就诊 → 再套用
    await page.evaluate(() => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const cands = [...document.querySelectorAll('button, .df-button, span, div, i')]
        .filter(el => vis(el) && el.textContent.trim() === '历史病历')
      const leaf = cands.find(el => ![...el.children].some(c => c.textContent.trim() === '历史病历'))
      leaf?.click()
    })
    await sleep(6000)
    const rowPicked2 = await page.evaluate(() => {
      const vis = el => !!(el && el.getBoundingClientRect().width > 0 && el.getClientRects().length)
      const drawers = [...document.querySelectorAll('.df-drawer, .el-drawer')].filter(d => vis(d) && (d.innerText || '').includes('历史病历'))
      for (const d of drawers) {
        const rows = [...d.querySelectorAll('tr')].filter(tr => vis(tr) && tr.querySelector('td'))
        const target = rows.find(tr => /2026-01-15/.test(tr.innerText))
        if (target) { target.click(); return target.innerText.replace(/\s+/g, ' ').slice(0, 140) }
      }
      return null
    })
    console.log('[history-row2]', rowPicked2)
    result.historyRow2 = rowPicked2
    await sleep(6000)
    const taoYongClicked2 = await clickTextIn(page, '历史病历', '套用')
    console.log('[taoyong-click2]', taoYongClicked2)
    result.taoyongClicked2 = taoYongClicked2
    await sleep(3000)
    await resolveImportDialogs('second')
    const stable2 = await waitTabsStable()
    await shot(page, 'step10-after-second-taoyong.png')
    result.afterSecondTabs = stable2.tabs
    const afterSecond = await openHerbalTabAndCount('second')
    result.afterSecond = { rowCount: afterSecond.rowCount, herbalTabCount: afterSecond.herbalTabCount, rows: afterSecond.rows, tabs: afterSecond.tabs }
    await shot(page, 'step10b-herbal-grid-second.png')

    // 11) 断言：重套后行数与行内容、处方统计头（共X种药）== 首次套用（无重复累积），草药页签唯一
    const rowsSame = JSON.stringify(afterFirst.rows) === JSON.stringify(afterSecond.rows)
    const summarySame = afterFirst.summary?.totalHerbKinds === afterSecond.summary?.totalHerbKinds
    result.assertions = {
      firstApplyRows: afterFirst.rowCount,
      reApplyRows: afterSecond.rowCount,
      firstHerbKinds: afterFirst.summary?.totalHerbKinds ?? null,
      reApplyHerbKinds: afterSecond.summary?.totalHerbKinds ?? null,
      rowsIdentical: rowsSame,
      summaryConsistent: summarySame,
      noDuplication: afterFirst.rowCount > 0 && rowsSame && summarySame &&
        afterFirst.herbalTabCount === 1 && afterSecond.herbalTabCount === 1,
      firstRows: afterFirst.rows,
      reApplyRowsDetail: afterSecond.rows,
      tabsAfterFirst: afterFirst.tabs,
      tabsAfterSecond: afterSecond.tabs
    }
    console.log('[ASSERTION]', JSON.stringify(result.assertions))
    await shot(page, 'step11-final.png')
  } catch (e) {
    result.fatal = e.message
    console.error('[FATAL]', e.message)
    await shot(page, 'error-state.png').catch(() => {})
  } finally {
    fs.mkdirSync(SHOT_DIR, { recursive: true })
    fs.writeFileSync(RESULT_FILE, JSON.stringify(result, null, 2))
    console.log('[result-written]', RESULT_FILE)
    await context.close().catch(() => {})
  }
})()
