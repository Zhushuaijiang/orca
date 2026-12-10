const fs = require('node:fs')
const path = require('node:path')
const { chromium } = require('playwright-core')

const workItem = 'DFHIS-33073'
const artifactRoot = process.env.TEST_ARTIFACT_ROOT || '/artifacts'
const workRoot = path.join(artifactRoot, workItem)
const screenshotDir = path.join(workRoot, 'evidence', 'screenshots')
const networkDir = path.join(workRoot, 'evidence', 'network')
const reportDir = path.join(workRoot, 'reports')
const baseUrl = process.env.DFHIS_BASE_URL || 'http://192.168.1.151:8015/'
const appEntry = process.env.DFHIS_APP_ENTRY || '//host.docker.internal:8022'
const targetPath = '/winbff-linchuanggy/moBanGl/getShuJuBdSjs'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function xml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function safeUrl(value) {
  try {
    const url = new URL(value)
    return `${url.origin}${url.pathname}`
  } catch {
    return '<invalid-url>'
  }
}

function redact(value) {
  let result = String(value)
  for (const name of ['DFHIS_USERNAME', 'DFHIS_PASSWORD']) {
    const secret = process.env[name]
    if (secret) result = result.replaceAll(secret, `<${name.toLowerCase()}-redacted>`)
  }
  return result.slice(0, 1000)
}

async function frameWith(page, predicate, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    for (const frame of page.frames()) {
      if (frame.url().startsWith('chrome-error://')) continue
      try {
        const matched = await Promise.race([
          predicate(frame),
          sleep(5000).then(() => false)
        ])
        if (matched) return frame
      } catch {}
    }
    await sleep(1000)
  }
  return null
}

async function main() {
  if (process.env.DFHIS_UI_SANDBOX !== '1') throw new Error('Run through run_container_ui_test.py')
  for (const directory of [screenshotDir, networkDir, reportDir]) fs.mkdirSync(directory, { recursive: true })
  const account = process.env.DFHIS_USERNAME || 'DBA'
  const password = process.env.DFHIS_PASSWORD
  if (!password) throw new Error('missing DFHIS_PASSWORD')
  const report = {
    workItem,
    baseUrl: safeUrl(baseUrl),
    appEntry,
    businessMutation: false,
    bindingRequests: [],
    bindingResponses: [],
    localAssets: [],
    technicalConsoleErrors: [],
    steps: []
  }
  const pendingResponses = []
  const started = Date.now()
  let browser
  let context
  let failure
  let page
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.HIS_CHROME_PATH || '/usr/bin/google-chrome',
      args: ['--no-sandbox', '--disable-dev-shm-usage']
    })
    context = await browser.newContext({ viewport: { width: 1600, height: 900 } })
    await context.addInitScript(entry => {
      try {
        sessionStorage.setItem('devDebug', 'test')
        sessionStorage.setItem('df-web-menzhenysz', entry)
      } catch {}
    }, appEntry)
    page = await context.newPage()
    page.setDefaultTimeout(20000)
    page.on('request', request => {
      if (!request.url().includes(targetPath)) return
      let keys = { hasMoBanDm: false, hasMoBanLx: false }
      try {
        const body = JSON.parse(request.postData() || '{}')
        keys = {
          hasMoBanDm: typeof body.moBanDm === 'string' && body.moBanDm.length > 0,
          hasMoBanLx: typeof body.moBanLx === 'string' && body.moBanLx.length > 0
        }
      } catch {}
      report.bindingRequests.push(keys)
    })
    page.on('response', response => {
      const url = safeUrl(response.url())
      if (url.startsWith(new URL('http:' + appEntry).origin) && response.status() < 400) {
        report.localAssets.push({ status: response.status(), url })
      }
      if (!response.url().includes(targetPath)) return
      const pending = response.text().then(text => {
        report.bindingResponses.push({
          status: response.status(),
          hasEqNullError: text.includes('eq(null)'),
          hasDatabaseError: text.includes('数据库异常')
        })
      }).catch(() => {
        report.bindingResponses.push({ status: response.status(), bodyReadFailed: true })
      })
      pendingResponses.push(pending)
    })
    const isShellNoise = text => /WebSocket connection|AppActivated|请用专用浏览器打开/.test(text)
    page.on('console', message => {
      if (message.type() !== 'error') return
      const text = redact(message.text())
      if (!isShellNoise(text) && /eq\(null\)|数据库异常|qiankun|bootstrap|CORS|Failed to fetch/i.test(text)) {
        report.technicalConsoleErrors.push(text)
      }
    })
    page.on('pageerror', error => {
      const text = redact(error.message)
      if (!isShellNoise(text)) report.technicalConsoleErrors.push(text)
    })

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 })
    const inputs = page.locator('input')
    await inputs.first().waitFor({ timeout: 120000 })
    await inputs.nth(0).fill(account)
    await inputs.nth(1).fill(password)
    await inputs.nth(2).click()
    await sleep(4000)
    await page.getByText('门诊医生站', { exact: false }).first().click()
    await sleep(1000)
    await page.getByRole('button', { name: /登\s*录/ }).click()
    await sleep(5000)
    report.steps.push('login-and-system')

    const pickDepartment = async () => {
      const department = page.getByText((process.env.DFHIS_DEPARTMENT || '皮肤科门诊'), { exact: true }).first()
      if (!await department.isVisible().catch(() => false)) return false
      await department.click()
      await page.getByRole('button', { name: '确定' }).first().click().catch(() => {})
      await sleep(6000)
      return true
    }
    if (!await pickDepartment()) {
      const chooser = page.getByText('请选择', { exact: true }).first()
      if (await chooser.isVisible().catch(() => false)) {
        await chooser.click()
        await sleep(2500)
      }
      if (!await pickDepartment()) throw new Error('皮肤科门诊选择未完成')
    }
    report.steps.push('department-selected')

    const listFrame = await frameWith(page, async frame => frame.evaluate(() =>
      Array.from(document.querySelectorAll('label, span, div')).some(element =>
        element.offsetParent !== null && (element.textContent || '').trim() === '全院'
      )
    ))
    if (!listFrame) throw new Error('门诊病人列表查询范围未出现')
    const scopeClicked = await listFrame.evaluate(() => {
      const element = Array.from(document.querySelectorAll('label, span, div')).find(item =>
        item.offsetParent !== null && (item.textContent || '').trim() === '全院'
      )
      if (!element) return false
      element.click()
      return true
    })
    if (!scopeClicked) throw new Error('全院查询范围点击失败')
    await sleep(5000)
    report.steps.push('all-campus-scope')
    const patientFrame = await frameWith(page, async frame =>
      await frame.locator('.dx-data-row').count() > 0, 45000
    )
    if (!patientFrame) throw new Error('全院范围门诊病人列表无数据')
    const candidates = await patientFrame.evaluate(() =>
      Array.from(document.querySelectorAll('.dx-data-row'))
        .filter(row => row.offsetParent !== null && row.getBoundingClientRect().height > 0)
        .map((row, index) => {
          const text = (row.innerText || '').replace(/\s+/g, ' ')
          const grid = row.closest('.dx-datagrid')
          const headers = grid ? Array.from(grid.querySelectorAll('.dx-header-row td')).map(cell => (cell.innerText || '').trim()) : []
          const departmentIndex = headers.findIndex(header => header.includes('就诊科室'))
          const cells = Array.from(row.querySelectorAll('td'))
          const departmentMatches = text.match(/[\u4e00-\u9fa5]{2,30}科门诊/g) || []
          return {
            index,
            synthetic: text.includes('测试'),
            unopened: /未看诊|未就诊/.test(text),
            department: (departmentIndex >= 0 && cells[departmentIndex]
              ? cells[departmentIndex].innerText.trim()
              : '') || departmentMatches[departmentMatches.length - 1] || ''
          }
        })
        .filter(row => row.synthetic)
    )
    report.syntheticCandidateCount = candidates.length
    report.unopenedSyntheticCandidateCount = candidates.filter(row => row.unopened).length
    report.unopenedSyntheticDepartments = [...new Set(candidates.filter(row => row.unopened).map(row => row.department).filter(Boolean))]
    const requestedDepartment = process.env.DFHIS_DEPARTMENT || '皮肤科门诊'
    const chosen = candidates.find(row => row.unopened && row.department === requestedDepartment)
    if (!chosen) throw new Error('全院范围无与当前科室匹配的未接诊合成患者')
    report.chosenDepartment = chosen.department
    const point = await patientFrame.evaluate(index => {
      const rows = Array.from(document.querySelectorAll('.dx-data-row'))
        .filter(row => row.offsetParent !== null && row.getBoundingClientRect().height > 0)
      const row = rows[index]
      row.scrollIntoView({ block: 'center' })
      const rect = row.getBoundingClientRect()
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    }, chosen.index)
    await page.mouse.dblclick(point.x, point.y)
    await sleep(14000)
    if (await page.getByText(/病人挂号院区或挂号科室与当前院区和科室不一致/).isVisible().catch(() => false)) {
      throw new Error('患者科室与当前科室仍不一致，未执行继续就诊确认')
    }
    report.steps.push('synthetic-patient-opened')

    const recordFrame = await frameWith(page, async frame => frame.evaluate(() => {
      const text = document.body ? document.body.innerText : ''
      return /病历预览模式|门诊病历|接诊/.test(text)
    }), 30000)
    if (!recordFrame) throw new Error('门诊病历页未打开')
    report.mounted = await page.evaluate(() => {
      const container = document.querySelector('#apps-04')
      const root = container && container.querySelector('#micro-app')
      return {
        containerExists: Boolean(container),
        containerVisible: Boolean(container && getComputedStyle(container).display !== 'none'),
        childRootExists: Boolean(root),
        childContentLength: root ? root.textContent.length : 0
      }
    })
    await Promise.all(pendingResponses)
    report.pageDatabaseError = false
    for (const frame of page.frames()) {
      if (frame.url().startsWith('chrome-error://')) continue
      try {
        const found = await frame.evaluate(() => document.body && /eq\(null\)|数据库异常/.test(document.body.innerText))
        report.pageDatabaseError = report.pageDatabaseError || Boolean(found)
      } catch {}
    }
    await page.screenshot({ path: path.join(screenshotDir, 'scenario_final.png'), fullPage: true })
    report.verdict = {
      localAssetCount: report.localAssets.length,
      bindingRequestCount: report.bindingRequests.length,
      allBindingRequestsHaveTemplateKeys: report.bindingRequests.length > 0 && report.bindingRequests.every(row => row.hasMoBanDm && row.hasMoBanLx),
      bindingErrorCount: report.bindingResponses.filter(row => row.hasEqNullError || row.hasDatabaseError || row.bodyReadFailed || row.status >= 400).length,
      pageDatabaseError: report.pageDatabaseError,
      technicalConsoleErrorCount: report.technicalConsoleErrors.length
    }
    const passed = report.mounted.containerExists && report.mounted.containerVisible &&
      report.mounted.childRootExists && report.mounted.childContentLength > 0 &&
      report.verdict.localAssetCount > 0 && report.verdict.allBindingRequestsHaveTemplateKeys &&
      report.verdict.bindingErrorCount === 0 && !report.pageDatabaseError &&
      report.verdict.technicalConsoleErrorCount === 0
    if (!passed) throw new Error('UI acceptance failed: ' + JSON.stringify(report.verdict))
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error))
    if (page) await page.screenshot({ path: path.join(screenshotDir, 'scenario_failed.png'), fullPage: true }).catch(() => {})
  } finally {
    fs.writeFileSync(path.join(networkDir, 'ui-result.json'), JSON.stringify(report, null, 2) + '\n')
    if (context) await context.close().catch(() => {})
    if (browser) await browser.close().catch(() => {})
    const duration = (Date.now() - started) / 1000
    const failureXml = failure ? `<failure message="${xml(failure.message)}">${xml(failure.stack || failure.message)}</failure>` : ''
    fs.writeFileSync(path.join(reportDir, 'results.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${workItem}" tests="1" failures="${failure ? 1 : 0}" errors="0" skipped="0" time="${duration.toFixed(3)}"><testcase classname="dfhis.ui" name="readonly_reception_template_binding" time="${duration.toFixed(3)}">${failureXml}</testcase></testsuite>\n`)
  }
  if (failure) throw failure
}

main().catch(error => {
  console.error(redact(error.stack || error.message || String(error)))
  process.exitCode = 1
})
