/**
 * DFHIS-32353 实测脚本：本地 qiankun 栈（门户:9001 + 门诊医生站:8023 + bui:8034，代理 152 网关）
 * 验证：参数【医嘱_草药超量用药剂数】>0 时保存校验弹出“草药超量提醒”弹窗并要求填写超量理由；
 *       参数=0 时不弹窗。通过直取 menZhenBl 页面 vm 调用新增校验步骤 StepOfValiDateCaoYaoJiShuLimitV1。
 * 用法: NODE_PATH=${YUNXIAO_WORKSPACE:-$HOME/workspace/yunxiao}/DFHIS-32046/e2e/node_modules node run.js
 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const BASE = 'http://localhost:9001'
const SHOTS = path.join(__dirname, '..', 'evidence', 'screenshots')
fs.mkdirSync(SHOTS, { recursive: true })
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `DFHIS-32353-${name}.png`), fullPage: false })
  .then(() => console.log('截图:', name))

const log = (...a) => console.log('[e2e]', ...a)

async function main () {
  const pwd = fs.readFileSync(path.join(__dirname, '.e2e_pwd'), 'utf8').trim()
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } })
  const page = await context.newPage()
  page.setDefaultTimeout(30000)
  page.on('pageerror', err => log('PAGEERROR:', err.message))

  // ---- 登录 ----
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.locator('input').first().waitFor({ timeout: 120000 })
  await page.getByPlaceholder('请输入账户/账号').fill('DBA')
  await page.getByPlaceholder('请输入您的密码').fill(pwd)
  await page.waitForTimeout(1500)
  await shot(page, '00-登录页')
  // 系统下拉：选择门诊医生站
  await page.getByPlaceholder('请选择系统').click()
  await page.waitForTimeout(800)
  const opt = page.locator('.el-select-dropdown:visible li, .el-dropdown-menu:visible li, .popper:visible li').filter({ hasText: '门诊医生站' }).first()
  if (await opt.count()) {
    await opt.click()
    log('已选择系统：门诊医生站')
  } else {
    await page.getByText('门诊医生站', { exact: false }).last().click()
    log('已按文本选择门诊医生站')
  }
  await page.waitForTimeout(600)
  await page.getByRole('button', { name: /登\s*录/ }).click()
  log('已点击登录')

  // ---- 选择科室（登录后弹“选择科室”，默认已选皮肤科门诊，直接确定） ----
  await page.waitForTimeout(3000)
  const deptDialog = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({ hasText: '选择科室' }).first()
  if (await deptDialog.isVisible().catch(() => false)) {
    await deptDialog.getByRole('button', { name: /确\s*定/ }).last().click()
    log('已确认科室选择')
  }
  await page.waitForTimeout(5000)
  await shot(page, '01-进入系统')
  log('当前URL:', page.url())

  // ---- 病人列表 → 双击第一行打开门诊病历 ----
  await page.waitForTimeout(3000)
  // 关闭可能存在的遮挡弹窗
  for (const name of ['知道了', '确 定', '确定', '关 闭', '关闭']) {
    const btn = page.getByRole('button', { name: new RegExp(name.replace(/\s/g, '\\s*')) }).first()
    if (await btn.isVisible().catch(() => false)) {
      await btn.click().catch(() => {})
      await page.waitForTimeout(800)
    }
  }
  let row = page.locator('.el-table__body-wrapper tbody tr').first()
  if (!(await row.count())) {
    // 按姓名检索
    const search = page.getByPlaceholder('请输入就诊卡号或姓名')
    if (await search.isVisible().catch(() => false)) {
      await search.fill('杨某')
      await page.keyboard.press('Enter')
      await page.waitForTimeout(3000)
    }
    row = page.locator('.el-table__body-wrapper tbody tr').first()
  }
  let opened = false
  for (let i = 0; i < 3 && !opened; i++) {
    if (await row.count()) {
      await row.dblclick().catch(async () => { await row.click() })
      await page.waitForTimeout(4000)
      opened = await page.evaluate(() => {
        const els = document.querySelectorAll('*')
        for (const el of els) {
          if (el.__vue__ && typeof el.__vue__.StepOfValiDateCaoYaoJiShuLimitV1 === 'function') return true
        }
        return false
      })
      if (!opened) await shot(page, `02-尝试打开病历-${i}`)
    } else {
      log('病人列表暂无行')
      break
    }
  }
  await shot(page, '02-门诊病历页')
  if (!opened) {
    log('未找到 menZhenBl 页面 vm，终止')
    await browser.close()
    process.exit(2)
  }
  log('menZhenBl 页面 vm 已就绪')

  const findVmAndInvoke = async (paramVal, chuFangTs) => page.evaluate(`
    (() => {
      const els = document.querySelectorAll('*')
      let vm = null
      for (const el of els) {
        const v = el.__vue__
        if (v && typeof v.StepOfValiDateCaoYaoJiShuLimitV1 === 'function') { vm = v; break }
      }
      if (!vm) return { found: false }
      vm.canShuList = vm.canShuList || {}
      vm.canShuList['医嘱_草药超量用药剂数'] = '${paramVal}'
      const ctx = {
        isSuccess: true,
        ResponseEntity: {
          dtoMzCaoYaoCf: [{
            chuFangTs: ${chuFangTs},
            dtoMzYiZhuKlList: [
              { yiZhuId: 'e2e-yz-1', yiZhuMc: 'E2E测试黄芪', dtoState: 0, yiZhuDqZt: '1' },
              { yiZhuId: 'e2e-yz-2', yiZhuMc: 'E2E测试当归', dtoState: 2, yiZhuDqZt: '1' }
            ]
          }, {
            chuFangTs: 5,
            dtoMzYiZhuKlList: [
              { yiZhuId: 'e2e-yz-3', yiZhuMc: 'E2E测试甘草', dtoState: 0, yiZhuDqZt: '1' }
            ]
          }]
        }
      }
      window.__e2eCtx = ctx
      window.__e2eSettled = null
      vm.StepOfValiDateCaoYaoJiShuLimitV1(ctx)
        .then(r => { window.__e2eSettled = { ok: true, isSuccess: r.isSuccess } })
        .catch(r => { window.__e2eSettled = { ok: false, isSuccess: r && r.isSuccess } })
      return { found: true, dialogShown: vm.isShowYaoPinChaoLiang, title: vm.chaoLiangDialogTitle, wenAn: vm.chaoLiangWenAn, orderCount: vm.chaoLiangYzList && vm.chaoLiangYzList.length }
    })()
  `)

  // ---- 场景A：参数=7，剂数=8 → 弹窗 ----
  const resA = await findVmAndInvoke('7', 8)
  log('场景A(参数7/剂数8):', JSON.stringify(resA))
  await page.waitForTimeout(1500)
  const dlg = page.locator('.df-dialog:visible, .el-dialog:visible').first()
  const dlgVisible = await dlg.isVisible().catch(() => false)
  const textA = await page.evaluate(() => document.body.innerText)
  const hasMsg = textA.includes('草药剂数超出了 最大剂数7剂，请填写超量理由')
  const hasTitle = textA.includes('草药超量提醒')
  log('弹窗可见:', dlgVisible, '提示文案:', hasMsg, '标题:', hasTitle)
  await shot(page, '03-草药剂数超量弹窗')

  // ---- 填写理由并确定 ----
  if (dlgVisible) {
    const reason = dlg.locator('input').first()
    await reason.fill('E2E测试超量理由：慢性病需长期调理')
    await page.waitForTimeout(300)
    await shot(page, '04-填写超量理由')
    await dlg.getByRole('button', { name: /确\s*定/ }).click()
    await page.waitForTimeout(1500)
    const settled = await page.evaluate(() => window.__e2eSettled)
    const chaoLiangSm = await page.evaluate(`
      window.__e2eCtx.ResponseEntity.dtoMzCaoYaoCf[0].dtoMzYiZhuKlList.map(y => ({ id: y.yiZhuId, sm: y.chaoLiangSm }))
    `)
    log('场景A确认后 promise:', JSON.stringify(settled), '超量说明:', JSON.stringify(chaoLiangSm))
    await shot(page, '05-确认后弹窗关闭')
  }

  // ---- 场景B：参数=0 → 不弹窗直接通过 ----
  const resB = await findVmAndInvoke('0', 30)
  await page.waitForTimeout(1200)
  const settledB = await page.evaluate(() => window.__e2eSettled)
  const dlgVisibleB = await page.locator('.df-dialog:visible, .el-dialog:visible').first().isVisible().catch(() => false)
  log('场景B(参数0/剂数30):', JSON.stringify(resB), 'settled:', JSON.stringify(settledB), '弹窗可见:', dlgVisibleB)

  // ---- 场景C：参数=7，剂数=7 → 不弹窗 ----
  const resC = await findVmAndInvoke('7', 7)
  await page.waitForTimeout(1200)
  const settledC = await page.evaluate(() => window.__e2eSettled)
  const dlgVisibleC = await page.locator('.df-dialog:visible, .el-dialog:visible').first().isVisible().catch(() => false)
  log('场景C(参数7/剂数7等于上限):', JSON.stringify(resC), 'settled:', JSON.stringify(settledC), '弹窗可见:', dlgVisibleC)

  await shot(page, '06-参数关闭无弹窗')
  await browser.close()
  log('DONE')
}

main().catch(e => { console.error('[e2e] FATAL', e); process.exit(1) })
