const fs = require('fs')
const path = require('path')
const { chromium } = require('playwright-core')
const BASE = 'http://192.168.1.151:8015'
const TAG = 'DFHIS32329-E2E-20261103'
const UPLOAD_ONLY = true
const OUT = process.env.TEST_ARTIFACT_ROOT + '/' + process.env.TEST_WORK_ITEM_ID + '/evidence/screenshots'
const h = ms => new Promise(r => setTimeout(r, ms))
const cred = { DFHIS_USERNAME: process.env.DFHIS_USERNAME, DFHIS_PASSWORD: process.env.DFHIS_PASSWORD }
async function shot (p, n) { await p.screenshot({ path: path.join(OUT, n + '.png'), fullPage: true }) }
async function visibleWorkFrame (p) {
  for (const f of p.frames()) {
    if (!f.url().includes('/apps/10')) continue
    const el = await f.frameElement().catch(() => null)
    if (!el) continue
    const box = await el.boundingBox().catch(() => null)
    if (box && box.width > 500 && box.height > 300) return f
  }
  return p.mainFrame()
}
async function clickText (f, text) {
  return f.evaluate(text => {
    const els = [...document.querySelectorAll('body *')].filter(e => e.getClientRects().length && e.children.length === 0 && (e.innerText || '').trim() === text)
    if (!els.length) return false
    els[els.length - 1].click(); return true
  }, text)
}
;(async () => {
  const b = await chromium.launch({ headless: true, executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-dev-shm-usage'] })
  const c = await b.newContext({ viewport: { width: 1680, height: 950 } })
  const p = await c.newPage()
  const network = []
  await p.addInitScript(() => { if (!window.chrome) window.chrome = {}; window.chrome.isDfHisLauncherStart = false })
  p.on('pageerror', e => console.log('[pageerror]', e.message))
  p.on('request', req => {
    if (!/ybDianZiCfSc|ybDianZiCfCx/.test(req.url())) return
    try {
      const j = JSON.parse(req.postData() || '{}'); const found = []
      const walk = x => {
        if (!x || typeof x !== 'object') return
        if ('drug_cnt' in x || 'medc_days' in x || 'prsc_dr_cert_type' in x) found.push({ drug_cnt: x.drug_cnt, medc_days: x.medc_days, prsc_dr_cert_type: x.prsc_dr_cert_type })
        Object.values(x).forEach(walk)
      }
      walk(j)
      network.push({ request: req.url(), fields: found, postData: j })
      if (found.length) console.log('[uploadFields]', JSON.stringify(found))
    } catch (e) {}
  })
  p.on('response', async res => {
    if (!/saveBingRenYzXx|ybDianZiCfSc|ybDianZiCfCx/.test(res.url())) return
    const row = { url: res.url(), status: res.status() }
    try { const j = await res.json(); row.success = j.success; row.message = j.message || j.msg; row.returnData = j.returnData; row.body = j } catch (e) {}
    network.push(row); console.log('[net]', JSON.stringify(row))
  })
  await p.goto(BASE + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 }); await h(3500)
  await p.fill('input[placeholder="请输入账户/账号"]', cred.DFHIS_USERNAME)
  await p.press('input[placeholder="请输入账户/账号"]', 'Tab'); await h(2200)
  await p.click('input[type="password"]'); await h(1000)
  await p.click('input[placeholder="请选择系统"]'); await h(2200)
  await p.evaluate(() => { const li = [...document.querySelectorAll('.applicationPop ul li.app-item')].find(li => li.innerText.includes('病区医生站')); if (li) li.click() })
  await h(1500); await p.fill('input[type="password"]', cred.DFHIS_PASSWORD)
  await p.click('button:has-text("登")'); await h(10000)
  for (let i = 0; i < 6; i++) {
    await p.evaluate(() => { const d = [...document.querySelectorAll('.el-dialog,.df-dialog,[class*="dialog"]')].find(d => d.offsetParent && d.innerText && d.innerText.includes('选择科室')); if (!d) return; const row = [...d.querySelectorAll('*')].find(e => e.offsetParent && e.children.length === 0 && (e.innerText || '').trim() === '测试住院科室'); if (row) row.click() })
    await h(700)
    await p.evaluate(() => { const d = [...document.querySelectorAll('.el-dialog,.df-dialog,[class*="dialog"]')].find(d => d.offsetParent && d.innerText && d.innerText.includes('选择科室')); if (!d) return; const btn = [...d.querySelectorAll('button')].find(b => b.offsetParent && b.innerText.trim() === '确定'); if (btn) btn.click() })
    await h(4000)
    if (await p.locator('.is-card').count()) break
  }
  await p.getByText('科室', { exact: true }).first().click()
  await p.locator('input[placeholder="姓名/床位号/住院号/病案号"]:visible').fill('00001122')
  await p.locator('button:visible').filter({ hasText: '查询' }).last().click(); await h(5000)
  console.log('[searchCards]', await p.locator('.is-card').allInnerTexts())
  const card = p.locator('.is-card').filter({ hasText: '卢洪河' }).filter({ hasText: '00001122' }).first()
  if (!await card.count()) throw new Error('指定在院医保测试患者不在当前列表')
  const bb = await card.boundingBox(); await p.mouse.dblclick(bb.x + 40, bb.y + 45); await h(15000)
  if (!p.url().includes('zy_159003')) throw new Error('打开住院记录与授权对象不一致: ' + p.url())
  const f = await visibleWorkFrame(p)
  console.log('[frame]', f.url())
  console.log('[openYuanWai]', await clickText(f, '院外处方')); await h(6000)
  if (!UPLOAD_ONLY) {
    await f.getByRole('button', { name: '新增药品' }).click()
    await f.getByPlaceholder('药品名称').fill('阿莫西林')
    await f.getByRole('button', { name: '查询', exact: true }).click(); await h(5000)
    const select = f.locator('.yw-catalog').getByRole('button', { name: '选择', exact: true }).last()
    if (!await select.count()) throw new Error('医保目录没有可选择药品')
    await select.click()
    await f.locator('.yw-form-item').filter({ hasText: '单次用量' }).locator('input').fill('1')
    await f.locator('.yw-form-item').filter({ hasText: '天数' }).locator('input').fill('7')
    await f.locator('.yw-form-item').filter({ hasText: '数量' }).locator('input').fill('14')
    await f.locator('.yw-form-item').filter({ hasText: '嘱托' }).locator('input').fill(TAG)
    await f.getByRole('button', { name: '加入列表' }).click(); await h(1000)
    await shot(p, '20261103-01-new-row-7-days')
    await f.locator('.yuan-wai-cf-dialog').getByRole('button', { name: '确定', exact: true }).click(); await h(3000)
    await clickText(f, '保存(Ctrl+S)'); await h(12000)
    await shot(p, '20261103-02-after-save')
    await clickText(f, '院外处方'); await h(5000)
  }
  const reopened = await f.locator('.yuan-wai-cf-dialog').innerText(); console.log('[reopened]', reopened)
  if (!reopened.includes(TAG) || !/\n7\n/.test('\n' + reopened.replace(/\r/g, '') + '\n')) throw new Error('重开后未找到7天院外处方')
  await shot(p, '20261103-03-reopened-7-days')
  const targetRow = f.locator('.yuan-wai-cf-dialog .yw-tabs tr:visible').filter({ hasText: TAG }).first()
  console.log('[targetRowHtml]', (await targetRow.evaluate(el => el.outerHTML)).slice(0, 2500))
  await targetRow.locator('.df-checkbox:visible, .el-checkbox:visible').first().click(); await h(800)
  await f.getByRole('button', { name: '上传核验' }).click(); await h(4000)
  const nameInput = f.locator('.df-form-item, .el-form-item').filter({ hasText: '姓名' }).locator('input').last()
  await nameInput.fill('卢洪河')
  await f.locator('input[placeholder="请选择"]').last().click(); await h(1200)
  await f.evaluate(() => { const els = [...document.querySelectorAll('body *')].filter(e => e.getClientRects().length && e.children.length === 0 && /431102|零陵/.test(e.innerText || '')); if (els.length) els[els.length - 1].click() })
  await h(800)
  await f.getByRole('button', { name: '确定', exact: true }).last().click(); await h(45000)
  await shot(p, '20261103-04-upload-result')
  console.log('[uploadText]', await f.locator('.yuan-wai-cf-dialog').innerText())
  fs.writeFileSync(process.env.TEST_ARTIFACT_ROOT + '/' + process.env.TEST_WORK_ITEM_ID + '/evidence/network/upload-20261103.json', JSON.stringify(network, null, 2))
  const upload = network.find(x => x.url && x.url.includes('/dianZiCf/ybDianZiCfSc') && x.body)
  if (!upload || upload.body.returnCode !== 1) throw new Error('上传失败: ' + (upload && upload.body.returnMessage || '未捕获上传响应'))
  const receipt = JSON.stringify(upload.body.returnData || {})
  for (const step of ['7101#', '7102#', '7103#']) {
    if (!receipt.includes(step)) throw new Error('上传回执缺少步骤' + step)
  }
  await b.close()
})().catch(e => { console.error('FATAL', e.stack || e); process.exit(1) })
