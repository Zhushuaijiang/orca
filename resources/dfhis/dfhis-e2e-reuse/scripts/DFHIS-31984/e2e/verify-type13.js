const { chromium } = require('playwright-core')

const screenshotPath = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-31984/evidence/screenshots/DFHIS-31984-type13-dialog.png')

async function run () {
  if (!process.env.E2E_PASSWORD) throw new Error('缺少 E2E_PASSWORD')
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  const targetErrors = []
  const targetResponses = []

  page.on('console', message => {
    if (message.type() === 'error' && /8033|zhushujugl|addBsDialog|医保人员/.test(message.text())) {
      targetErrors.push(message.text())
    }
  })
  page.on('pageerror', error => {
    if (/8033|zhushujugl|addBsDialog|医保人员/.test(error.message)) targetErrors.push(error.message)
  })
  page.on('response', response => {
    if (/localhost:8033/.test(response.url())) {
      targetResponses.push({ url: response.url(), status: response.status() })
    }
  })

  try {
    await page.goto('http://127.0.0.1:9000/', { waitUntil: 'domcontentloaded', timeout: 30000 })
    await page.waitForTimeout(800)
    const loginInputs = page.locator('input')
    await loginInputs.nth(0).fill('DBA')
    await loginInputs.nth(1).fill(process.env.E2E_PASSWORD)
    await loginInputs.nth(2).click()
    await page.getByText('【190101】基础配置管理系统', { exact: true }).click()
    await page.getByRole('button', { name: /登\s*录/ }).click()
    await page.getByText('菜单', { exact: true }).waitFor({ timeout: 15000 })
    await page.getByText('菜单', { exact: true }).click()
    await page.getByText('床位牌标识配置', { exact: true }).click()
    await page.getByText('共 49 条', { exact: false }).waitFor({ timeout: 20000 })

    await page.locator('.df-utils-message-wrapper,.el-message').evaluateAll(elements => elements.forEach(element => element.remove()))
    await page.getByText('新增', { exact: true }).click()
    const dialog = page.locator('.el-dialog:visible,[role=dialog]:visible').last()
    await dialog.waitFor({ timeout: 10000 })
    const typeInput = dialog.getByPlaceholder('请选择标识类型')
    await typeInput.waitFor({ timeout: 10000 })
    await typeInput.click()
    const typeOption = page.getByText('医保人员身份类别', { exact: true }).last()
    await typeOption.waitFor({ timeout: 10000 })
    await typeOption.click()
    await dialog.getByText('人员身份类别', { exact: true }).waitFor({ timeout: 15000 })
    await dialog.getByPlaceholder('请选择费用类别').waitFor({ timeout: 15000 })
    await dialog.getByPlaceholder('请选择医保人员身份类别').waitFor({ timeout: 15000 })

    const feeInput = dialog.getByPlaceholder('请选择费用类别').first()
    await feeInput.click()
    const feeOptions = page.locator('[role=option]:visible,.el-select-dropdown__item:visible,.df-select-dropdown__item:visible')
    await feeOptions.first().waitFor({ timeout: 15000 })
    const feeOptionCount = await feeOptions.count()
    const selectedFeeLabel = (await feeOptions.first().innerText()).trim()
    await feeOptions.first().click()

    const identityInput = dialog.getByPlaceholder('请选择医保人员身份类别').first()
    const identitySelect = identityInput.locator('xpath=ancestor::*[contains(@class,"df-select")][1]')
    await identitySelect.locator('input.df-select__input').click({ force: true })
    const identityOptions = page.locator('[role=option]:visible,.el-select-dropdown__item:visible,.df-select-dropdown__item:visible')
    await identityOptions.first().waitFor({ timeout: 15000 })
    const identityOptionCount = await identityOptions.count()
    const selectedIdentityLabel = (await identityOptions.first().innerText()).trim()
    await identityOptions.first().click()

    await dialog.getByText('新增一组', { exact: true }).click()
    if (await dialog.getByPlaceholder('请选择费用类别').count() !== 2) throw new Error('新增映射组失败')
    await dialog.getByText('删除', { exact: true }).last().click()
    if (await dialog.getByPlaceholder('请选择费用类别').count() !== 1) throw new Error('删除映射组失败')

    const text = (await dialog.innerText()).replace(/\s+/g, ' ')
    const geometry = await dialog.evaluate(element => {
      const rect = element.getBoundingClientRect()
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom }
    })
    await page.screenshot({ path: screenshotPath, fullPage: true })

    console.log(JSON.stringify({
      status: 'passed',
      url: page.url(),
      dialogText: text,
      geometry,
      targetErrors,
      feeOptionCount,
      selectedFeeLabel,
      identityOptionCount,
      selectedIdentityLabel,
      targetResponseCount: targetResponses.length,
      targetResponses: targetResponses.slice(-12),
      screenshotPath
    }, null, 2))
  } finally {
    await browser.close()
  }
}

run().catch(error => {
  console.error(JSON.stringify({ status: 'failed', error: error.message }, null, 2))
  process.exitCode = 1
})
