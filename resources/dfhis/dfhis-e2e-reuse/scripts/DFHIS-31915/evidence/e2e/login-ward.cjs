const fs = require('fs')
const path = require('path')
const { chromium } = require('/tmp/dfhis31915-playwright/node_modules/playwright-core')
const scanValue = process.env.DFHIS_UDI_VALUE || ''
const forceLibrary = process.env.DFHIS_UDI_FORCE_LIBRARY || ''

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

;(async () => {
  const context = await chromium.launchPersistentContext(`/tmp/dfhis31915-ward-profile-${process.pid}`, {
    executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true,
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 1000 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-proxy-server']
  })
  const page = context.pages()[0] || await context.newPage()
  const localBuiRequests = []
  const failedRequests = []
  const apiResponses = []
  const udiResponses = []
  const consoleErrors = []
  const pageErrors = []
  let preLoginState = null
  const departmentSelection = { candidates: [], confirmCandidates: [] }
  const navigationStages = []
  page.on('response', response => {
    if (response.url().includes('localhost:8034')) {
      localBuiRequests.push({ url: sanitizeUrl(response.url()), status: response.status() })
    }
    if (['xhr', 'fetch'].includes(response.request().resourceType())) {
      apiResponses.push({ url: sanitizeUrl(response.url()), status: response.status() })
    }
    if (response.url().includes('getListYiBandUdiByUdiBm')) {
      response.text()
        .then(body => udiResponses.push({ url: sanitizeUrl(response.url()), status: response.status(), body: body.slice(0, 12000) }))
        .catch(error => udiResponses.push({ url: sanitizeUrl(response.url()), status: response.status(), error: error.message }))
    }
  })
  page.on('requestfailed', request => failedRequests.push({
    url: sanitizeUrl(request.url()),
    error: request.failure()?.errorText || '未知错误'
  }))
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', error => pageErrors.push(error.message))
  try {
    await page.addInitScript(() => sessionStorage.setItem('buiDebuggerUrl', '//localhost:8034/'))
    await page.goto('http://192.168.1.151:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
    const accountInput = page.getByPlaceholder('请输入账户/账号')
    await accountInput.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {})
    if (await accountInput.isVisible()) {
      await page.getByPlaceholder('请输入账户/账号').fill(username)
      await page.getByPlaceholder('请输入您的密码').fill(password)
      await page.waitForTimeout(1200)
      await page.evaluate(() => {
        const confirm = [...document.querySelectorAll('button')]
          .find(button => button.innerText.trim() === '确定' && button.getBoundingClientRect().width > 0)
        confirm?.click()
      })
      await page.waitForTimeout(300)
      await page.getByPlaceholder('请选择系统').click({ force: true })
      await page.getByText('【100101】病区医生站', { exact: true }).click()
      await page.waitForTimeout(500)
      preLoginState = await page.evaluate(() => {
        const inputs = [...document.querySelectorAll('input')]
        const loginButton = [...document.querySelectorAll('button')]
          .find(button => button.innerText.replace(/\s/g, '') === '登录')
        return {
          inputLengths: inputs.map(input => input.value.length),
          placeholders: inputs.map(input => input.placeholder),
          systemText: inputs.find(input => input.placeholder === '请选择系统')?.value || '',
          loginDisabled: loginButton?.disabled ?? null,
          loginClass: loginButton?.className || ''
        }
      })
      await page.getByRole('button', { name: '登 录' }).click()
      await page.waitForTimeout(2500)
    }
    await page.waitForTimeout(10000)
    await page.waitForFunction(() => [...document.querySelectorAll('div.cell')]
      .some(element => element.textContent.trim() === '测试住院科室'), null, { timeout: 30000 })
    const departmentCandidates = page.locator('div.cell').filter({ hasText: /^测试住院科室$/ })
    for (let index = 0; index < await departmentCandidates.count(); index += 1) {
      const box = await departmentCandidates.nth(index).boundingBox()
      departmentSelection.candidates.push({ index, box })
      if (box && box.width > 0 && box.height > 0) {
        await departmentCandidates.nth(index).click()
        break
      }
    }
    await page.evaluate(async () => {
      const cell = [...document.querySelectorAll('div.cell')]
        .find(element => element.textContent.trim() === '测试住院科室')
      const table = cell?.closest('.df-table')?.__vue__
      const row = table?.data?.find(item => Object.values(item).includes('测试住院科室'))
      if (!table || !row) throw new Error('未能定位测试住院科室对应的数据行')
      table.setCurrentRow(row)
      const selector = table.$parent
      selector.handleCurrentChange(row)
      await selector.$parent.$parent.handleConfirm()
    })
    await page.waitForTimeout(500)
    departmentSelection.rows = await page.locator('tr').evaluateAll(rows => rows
      .filter(row => row.innerText.includes('测试住院科室'))
      .map(row => ({ className: row.className, text: row.innerText.trim() })))
    const confirmCandidates = page.locator('button').filter({ hasText: /^确定$/ })
    for (let index = 0; index < await confirmCandidates.count(); index += 1) {
      const box = await confirmCandidates.nth(index).boundingBox()
      departmentSelection.confirmCandidates.push({ index, box })
      if (box && box.width > 0 && box.height > 0) {
        await confirmCandidates.nth(index).click()
        break
      }
    }
    await page.waitForTimeout(10000)
    navigationStages.push({ stage: '病人列表', url: sanitizeUrl(page.url()) })
    const patient = page.getByTitle('测试测试', { exact: true })
    await patient.waitFor({ state: 'visible', timeout: 30000 })
    await patient.evaluate(element => {
      const card = element.closest('.is-card')
      if (!card?.__vue__) throw new Error('未能定位测试病人卡片实例')
      card.__vue__.handleDbClick()
    })
    await page.waitForTimeout(12000)
    navigationStages.push({ stage: '测试病人', url: sanitizeUrl(page.url()) })
    const patientFrame = page.frame({ name: 'patient-iframe' })
    if (!patientFrame) throw new Error('未找到病人详情 iframe')
    await patientFrame.waitForFunction(() => [...document.querySelectorAll('button')]
      .some(button => button.innerText.trim() === '确定' && button.getBoundingClientRect().width > 0), null, { timeout: 30000 })
    await patientFrame.evaluate(() => {
      const confirm = [...document.querySelectorAll('button')]
        .find(button => button.innerText.trim() === '确定' && button.getBoundingClientRect().width > 0)
      if (!confirm) throw new Error('未找到可见的开单科室确认按钮')
      confirm.click()
    })
    await page.waitForTimeout(10000)
    navigationStages.push({ stage: '确认开单科室', url: sanitizeUrl(page.url()) })
    await patientFrame.waitForFunction(() => {
      const trigger = document.querySelector('.udi-scancode')
      return trigger && trigger.getBoundingClientRect().width > 0
    }, null, { timeout: 30000 })
    await patientFrame.evaluate(() => document.querySelector('.udi-scancode').click())
    await patientFrame.waitForFunction(() => document.body.innerText.includes('开立数量'), null, { timeout: 30000 })
    await page.waitForTimeout(3000)
    navigationStages.push({ stage: '打开UDI扫码', url: sanitizeUrl(page.url()) })
    let scanVerification = null
    const quantitySequence = []
    if (scanValue) {
      if (forceLibrary) {
        await patientFrame.evaluate(libraryId => {
          const input = document.querySelector('input[placeholder="请扫码或输入条码号"]')
          let vm = input?.closest('.scan-input')?.__vue__ || input?.__vue__
          while (vm && vm.$options?.name !== 'DfUdiScanCode') vm = vm.$parent
          if (!vm) throw new Error('未找到已挂载的 DfUdiScanCode 实例')
          vm.kaiDanKsBq = Object.assign({}, vm.kaiDanKsBq, {
            KaiZhuKeShiId: libraryId,
            KaiZhuKeShiMc: '多序列号运行时验收科室'
          })
        }, forceLibrary)
      }
      const scanInput = patientFrame.getByPlaceholder('请扫码或输入条码号')
      await scanInput.fill(scanValue)
      await scanInput.press('Enter')
      await page.waitForTimeout(800)
      let scanTrigger = '原生Enter'
      const udiRequestStarted = apiResponses.some(item => item.url.includes('getListYiBandUdiByUdiBm'))
      if (!udiRequestStarted) {
        scanTrigger = '已挂载组件enterKeyDown'
        await patientFrame.evaluate(value => {
          const input = document.querySelector('input[placeholder="请扫码或输入条码号"]')
          let vm = input?.closest('.scan-input')?.__vue__ || input?.__vue__
          while (vm && vm.$options?.name !== 'DfUdiScanCode') vm = vm.$parent
          if (!vm) throw new Error('未找到已挂载的 DfUdiScanCode 实例')
          vm.inputValue = value
          vm.enterKeyDown()
        }, scanValue)
      }
      let waitError = ''
      await patientFrame.waitForFunction(() => {
        const summary = [...document.querySelectorAll('*')]
          .find(element => /共扫描\s*[1-9]\d*\s*条记录/.test(element.textContent || ''))
        const loadingVisible = [...document.querySelectorAll('.el-loading-mask, .df-loading-mask')]
          .some(element => {
            const rect = element.getBoundingClientRect()
            const style = getComputedStyle(element)
            return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
          })
        const scanInput = document.querySelector('input[placeholder="请扫码或输入条码号"]')
        return (!loadingVisible && Boolean(summary)) || (!loadingVisible && scanInput?.value === '')
      }, null, { timeout: 60000 }).catch(error => { waitError = error.message })
      scanVerification = await patientFrame.evaluate(value => {
        const summary = [...document.querySelectorAll('*')]
          .map(element => element.textContent?.trim() || '')
          .find(text => /^共扫描 \d+ 条记录，已勾选 \d+ 条，本次将生成 \d+ 条医嘱$/.test(text)) || ''
        const loadingVisible = [...document.querySelectorAll('.el-loading-mask, .df-loading-mask')]
          .some(element => {
            const rect = element.getBoundingClientRect()
            const style = getComputedStyle(element)
            return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden'
          })
        return {
          scanValue: value,
          summary,
          loadingVisible,
          inputValue: document.querySelector('input[placeholder="请扫码或输入条码号"]')?.value || '',
          selectedRows: document.querySelectorAll('.dx-row.dx-selection').length,
          quantityHtml: document.querySelector('.quantity-input')?.outerHTML || '',
          quantityState: (() => {
            const input = document.querySelector('input[placeholder="请扫码或输入条码号"]')
            let vm = input?.closest('.scan-input')?.__vue__ || input?.__vue__
            while (vm && vm.$options?.name !== 'DfUdiScanCode') vm = vm.$parent
            const quantityInput = document.querySelector('.quantity-input input')
            return {
              orderQuantity: vm?.orderQuantity,
              lastAppliedQuantity: vm?.lastAppliedQuantity,
              currentBatchLength: vm?.currentBatchKeys?.length || 0,
              selectedCount: vm?.selectedList?.length || 0,
              disabled: Boolean(quantityInput?.disabled),
              value: quantityInput?.value || '',
              focused: document.activeElement === quantityInput,
              selectionStart: quantityInput?.selectionStart,
              selectionEnd: quantityInput?.selectionEnd,
              scanSelectionStart: input?.selectionStart,
              scanSelectionEnd: input?.selectionEnd
            }
          })(),
          dialogText: [
            document.querySelector('.quantity-tip')?.innerText || '',
            document.querySelector('.operation-tip')?.innerText || ''
          ].join(' ')
        }
      }, scanValue)
      scanVerification.scanTrigger = scanTrigger
      scanVerification.waitError = waitError
      navigationStages.push({ stage: `扫码UDI ${scanValue}`, url: sanitizeUrl(page.url()) })
      if (scanVerification.quantityState.currentBatchLength >= 6) {
        const captureQuantityState = label => patientFrame.evaluate(stateLabel => {
          const scanInput = document.querySelector('input[placeholder="请扫码或输入条码号"]')
          let vm = scanInput?.closest('.scan-input')?.__vue__ || scanInput?.__vue__
          while (vm && vm.$options?.name !== 'DfUdiScanCode') vm = vm.$parent
          const quantityInput = document.querySelector('.quantity-input input')
          const quantityComponent = document.querySelector('.quantity-input')?.__vue__
          return {
            label: stateLabel,
            orderQuantity: vm?.orderQuantity,
            lastAppliedQuantity: vm?.lastAppliedQuantity,
            currentBatchLength: vm?.currentBatchKeys?.length || 0,
            selectedCount: vm?.selectedList?.length || 0,
            disabled: Boolean(quantityInput?.disabled || quantityInput?.getAttribute('aria-disabled') === 'true' && quantityInput?.closest('.quantity-input')?.classList.contains('is-disabled')),
            value: quantityInput?.value || '',
            focused: document.activeElement === quantityInput,
            scanFocused: document.activeElement === scanInput,
            quantitySelectionStart: quantityInput?.selectionStart,
            quantitySelectionEnd: quantityInput?.selectionEnd,
            scanValue: scanInput?.value || '',
            scanSelectionStart: scanInput?.selectionStart,
            scanSelectionEnd: scanInput?.selectionEnd,
            componentDisabled: quantityComponent?.disabled,
            componentInputNumberDisabled: quantityComponent?.inputNumberDisabled,
            componentMax: quantityComponent?.max,
            componentMin: quantityComponent?.min,
            componentCurrentValue: quantityComponent?.currentValue,
            componentValue: quantityComponent?.value,
            decreaseClass: document.querySelector('.quantity-input .df-input-number__decrease')?.className || '',
            increaseClass: document.querySelector('.quantity-input .df-input-number__increase')?.className || ''
          }
        }, label)
        const waitForQuantity = (expected, expectedFocus = 'quantity') => patientFrame.waitForFunction(({value, focus}) => {
          const scanInput = document.querySelector('input[placeholder="请扫码或输入条码号"]')
          let vm = scanInput?.closest('.scan-input')?.__vue__ || scanInput?.__vue__
          while (vm && vm.$options?.name !== 'DfUdiScanCode') vm = vm.$parent
          const quantityInput = document.querySelector('.quantity-input input')
          return vm?.orderQuantity === value && vm?.lastAppliedQuantity === value &&
            vm?.selectedList?.length === value && quantityInput?.value === String(value) &&
            document.activeElement === (focus === 'scan' ? scanInput : quantityInput)
        }, {value: expected, focus: expectedFocus}, { timeout: 15000 })

        if (scanVerification.inputValue !== scanValue || !scanVerification.quantityState.focused ||
          scanVerification.quantityState.selectionStart !== 0 ||
          scanVerification.quantityState.selectionEnd !== scanVerification.quantityState.value.length) {
          throw new Error('扫码成功后未保留UDI，或数量输入框未聚焦并全选')
        }
        const normalizedDialogText = scanVerification.dialogText.replace(/\s+/g, ' ')
        if (!/该UDI含 \d+ 个序列号，输入数量回车快速勾选/.test(normalizedDialogText) ||
          !normalizedDialogText.includes('操作提示：扫码UDI仅1个序列号时开立数量固定为1；UDI含多个序列号时，输入数量后按回车快速勾选，光标自动回到扫码框继续扫描。')) {
          throw new Error(`页面说明文案未使用最新评论图二文本：${normalizedDialogText.slice(0, 500)}`)
        }

        const quantityInput = patientFrame.locator('.quantity-input input')
        await quantityInput.evaluate(input => {
          input.focus()
          const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
          valueSetter.call(input, '5')
          input.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true
          }))
        })
        await waitForQuantity(5, 'scan').catch(async error => {
          console.error(JSON.stringify(await captureQuantityState('Enter 5 失败现场'), null, 2))
          throw error
        })
        quantitySequence.push(await captureQuantityState('Enter 5'))

        const enterFive = quantitySequence.at(-1)
        if (enterFive.scanValue !== scanValue || enterFive.scanSelectionStart !== 0 ||
          enterFive.scanSelectionEnd !== scanValue.length) {
          throw new Error('数量回车后未回到扫码框并全选保留的UDI')
        }
        await page.screenshot({
          path: path.resolve(__dirname, '..', 'screenshots', 'DFHIS-31915-revision4-enter-return-scan.png'),
          fullPage: true
        })
        const nextScanFixture = 'next-scan-fixture'
        const nextScanOverwriteValue = await patientFrame.evaluate(value => {
          const input = document.querySelector('input[placeholder="请扫码或输入条码号"]')
          if (document.activeElement !== input || input.selectionStart !== 0 || input.selectionEnd !== input.value.length) {
            throw new Error('扫码字符注入前，扫码框焦点或全文选区已丢失')
          }
          document.execCommand('insertText', false, value)
          return input.value
        }, nextScanFixture)
        if (nextScanOverwriteValue !== nextScanFixture) {
          throw new Error(`下一次扫码未直接覆盖原UDI：${nextScanOverwriteValue}`)
        }
        await scanInput.fill(scanValue)
        await scanInput.evaluate(input => input.select())
        quantitySequence.push({label: '下一次扫码直接覆盖', nextScanOverwriteValue, inputMethod: '浏览器原生选区 insertText 夹具'})

        const decrease = patientFrame.locator('.quantity-input .df-input-number__decrease')
        await decrease.dispatchEvent('mousedown', { button: 0 })
        await decrease.dispatchEvent('mouseup', { button: 0 })
        await waitForQuantity(4).catch(async error => {
          console.error(JSON.stringify(await captureQuantityState('步进器 5→4 失败现场'), null, 2))
          throw error
        })
        await decrease.dispatchEvent('mousedown', { button: 0 })
        await decrease.dispatchEvent('mouseup', { button: 0 })
        await waitForQuantity(3)
        quantitySequence.push(await captureQuantityState('步进器 5→3'))

        const increase = patientFrame.locator('.quantity-input .df-input-number__increase')
        await increase.dispatchEvent('mousedown', { button: 0 })
        await increase.dispatchEvent('mouseup', { button: 0 })
        await waitForQuantity(4)
        await increase.dispatchEvent('mousedown', { button: 0 })
        await increase.dispatchEvent('mouseup', { button: 0 })
        await waitForQuantity(5)
        await increase.dispatchEvent('mousedown', { button: 0 })
        await increase.dispatchEvent('mouseup', { button: 0 })
        await waitForQuantity(6)
        quantitySequence.push(await captureQuantityState('步进器 3→6'))
        await page.screenshot({
          path: path.resolve(__dirname, '..', 'screenshots', 'DFHIS-31915-revision4-focus-flow.png'),
          fullPage: true
        })

        await patientFrame.evaluate(async () => {
          const scanInput = document.querySelector('input[placeholder="请扫码或输入条码号"]')
          let vm = scanInput?.closest('.scan-input')?.__vue__ || scanInput?.__vue__
          while (vm && vm.$options?.name !== 'DfUdiScanCode') vm = vm.$parent
          if (!vm?.tableData?.length) throw new Error('删除验收时未找到表格行')
          await vm.handlerDelete(vm.tableData[0])
        })
        await patientFrame.waitForFunction(() => {
          const scanInput = document.querySelector('input[placeholder="请扫码或输入条码号"]')
          let vm = scanInput?.closest('.scan-input')?.__vue__ || scanInput?.__vue__
          while (vm && vm.$options?.name !== 'DfUdiScanCode') vm = vm.$parent
          return vm?.currentBatchKeys?.length === 0 && vm?.orderQuantity === 1 && document.activeElement === scanInput
        }, null, { timeout: 15000 })
        quantitySequence.push(await captureQuantityState('任意删除结束调整态'))
      }
    }
    const patientFrameState = await patientFrame.evaluate(() => ({
      url: location.href,
      bodyText: document.body.innerText.slice(0, 20000),
      buttons: [...document.querySelectorAll('button')].map(button => button.innerText.trim()).filter(Boolean).slice(0, 500)
    }))
    const frameStates = page.frames().map(frame => ({ name: frame.name(), url: sanitizeUrl(frame.url()) }))
    const state = await page.evaluate(() => ({
      url: location.href,
      title: document.title,
      bodyText: document.body.innerText.slice(0, 12000),
      links: [...document.querySelectorAll('a')].map(link => link.innerText.trim()).filter(Boolean).slice(0, 300),
      buttons: [...document.querySelectorAll('button')].map(button => button.innerText.trim()).filter(Boolean).slice(0, 300),
      departmentMatches: [...document.querySelectorAll('*')]
        .filter(element => element.children.length === 0 && ['选择科室', '测试住院科室', '确定'].includes(element.textContent.trim()))
        .map(element => ({ tag: element.tagName, className: element.className, html: element.outerHTML.slice(0, 1200) }))
        .slice(0, 100),
      departmentVueChain: (() => {
        const cell = [...document.querySelectorAll('div.cell')]
          .find(element => element.textContent.trim() === '测试住院科室')
        const chain = []
        let current = cell
        while (current && chain.length < 12) {
          const vm = current.__vue__
          chain.push({
            tag: current.tagName,
            className: current.className,
            vueName: vm?.$options?.name || '',
            dataKeys: vm ? Object.keys(vm.$data || {}).slice(0, 100) : [],
            methodKeys: vm ? Object.keys(vm.$options?.methods || {}).slice(0, 100) : []
          })
          current = current.parentElement
        }
        return chain
      })(),
      departmentVmChain: (() => {
        const cell = [...document.querySelectorAll('div.cell')]
          .find(element => element.textContent.trim() === '测试住院科室')
        let vm = cell?.closest('.df-table')?.__vue__
        const chain = []
        while (vm && chain.length < 15) {
          chain.push({
            name: vm.$options?.name || '',
            dataKeys: Object.keys(vm.$data || {}).slice(0, 120),
            methodKeys: Object.keys(vm.$options?.methods || {}).slice(0, 120)
          })
          vm = vm.$parent
        }
        return chain
      })(),
      sessionBuiDebuggerUrl: sessionStorage.getItem('buiDebuggerUrl')
    }))
    const relevantRuntimeErrors = [...pageErrors, ...consoleErrors]
      .filter(message => message.includes("reading 'message'") || message.includes('Uncaught (in promise)'))
    const stateFile = scanValue ? 'ward-revision4-state.json' : 'ward-home-state.json'
    fs.writeFileSync(path.join(__dirname, stateFile), JSON.stringify({
      state,
      preLoginState,
      departmentSelection,
      navigationStages,
      frameStates,
      patientFrameState,
      scanVerification,
      quantitySequence,
      localBuiRequests,
      messages: await page.locator('.df-utils-message-wrapper:visible').allTextContents(),
      apiResponses,
      udiResponses,
      failedRequests: failedRequests.filter(item => item.url.includes('localhost:8034')),
      consoleErrors,
      pageErrors,
      relevantRuntimeErrors
    }, null, 2))
    await page.screenshot({
      path: path.resolve(
        __dirname,
        '..',
        'screenshots',
        scanValue ? 'DFHIS-31915-revision4-final.png' : 'DFHIS-31915-ward-home.png'
      ),
      fullPage: true
    })
    if (scanValue) {
      if (scanVerification.loadingVisible) throw new Error('扫码完成后 loading 仍可见')
      if (!/^共扫描 [1-9]\d* 条记录，已勾选 [1-9]\d* 条，本次将生成 [1-9]\d* 条医嘱$/.test(scanVerification.summary)) {
        throw new Error(`扫码后统计未达到已入表且已勾选状态：${scanVerification.summary || scanVerification.waitError}`)
      }
      if (relevantRuntimeErrors.length) throw new Error(`仍存在目标运行时错误：${relevantRuntimeErrors.join('；')}`)
      if (scanVerification.quantityState.currentBatchLength >= 6) {
        const expected = [
          ['Enter 5', 5, 5, false, false, true],
          ['步进器 5→3', 3, 3, false, true, false],
          ['步进器 3→6', 6, 6, false, true, false]
        ]
        for (const [label, quantity, selectedCount, disabled, focused, scanFocused] of expected) {
          const actual = quantitySequence.find(item => item.label === label)
          if (!actual || actual.orderQuantity !== quantity || actual.lastAppliedQuantity !== quantity ||
            actual.selectedCount !== selectedCount || actual.disabled !== disabled || actual.focused !== focused ||
            actual.scanFocused !== scanFocused) {
            throw new Error(`数量调整运行时验证失败：${label}`)
          }
        }
        const overwrite = quantitySequence.find(item => item.label === '下一次扫码直接覆盖')
        if (overwrite?.nextScanOverwriteValue !== 'next-scan-fixture') {
          throw new Error('下一次扫码直接覆盖验收失败')
        }
        const deleted = quantitySequence.find(item => item.label === '任意删除结束调整态')
        if (!deleted || deleted.orderQuantity !== 1 || deleted.currentBatchLength !== 0 || !deleted.disabled || !deleted.scanFocused) {
          throw new Error('任意删除未正确结束当前批次调整')
        }
      }
    }
  } finally {
    await context.close()
  }
})().catch(error => {
  console.error(error.stack || error.message)
  process.exitCode = 1
})
