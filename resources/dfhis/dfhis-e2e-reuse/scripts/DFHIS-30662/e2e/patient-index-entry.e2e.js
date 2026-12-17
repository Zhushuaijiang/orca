const assert = require('assert')
const path = require('path')
const { chromium } = require('playwright-core')

const baseUrl = process.env.UI_BASE_URL || 'http://127.0.0.1:8088'
const evidenceDir = path.resolve(__dirname, '../evidence/screenshots')

const seedAuthorizedSession = async page => {
  await page.addInitScript(() => {
    window.DFhelper = window.DFhelper || { getTime: () => Date.now() }
    sessionStorage.setItem('tokenInfo', JSON.stringify({
      authorization: 'Bearer local-e2e',
      requestHeaders: { authorization: 'Bearer local-e2e' }
    }))
    sessionStorage.setItem('token', 'Bearer local-e2e')
  })
}

const mockBackgroundRequests = async page => {
  await page.route('**/winbff-jichufw/DongTaiCx/getShuJuList**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ returnCode: 1, returnData: [{ data: [] }] })
  }))
}

const run = async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true
  })

  try {
    const invalidPage = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    await seedAuthorizedSession(invalidPage)
    await mockBackgroundRequests(invalidPage)
    await invalidPage.goto(`${baseUrl}/?shenFenZH=654001199001011234#/app`)
    const requiredMessage = invalidPage.getByText('通过身份证查询时，身份证号和患者姓名都必须传入')
    await requiredMessage.waitFor({ state: 'visible' })
    await invalidPage.screenshot({
      path: path.join(evidenceDir, 'DFHIS-30662-name-id-required.png'),
      fullPage: true
    })
    await invalidPage.close()

    const validPage = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    await seedAuthorizedSession(validPage)
    await mockBackgroundRequests(validPage)
    let primaryIndexRequestUrl = null
    const requestUrls = []
    validPage.on('request', request => requestUrls.push(request.url()))
    validPage.on('pageerror', error => console.error('valid-page-error:', error.message))
    await validPage.route('**/hisbff-cdr/index/getBingRenSuoYin**', async route => {
      primaryIndexRequestUrl = route.request().url()
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          returnCode: 1,
          returnData: {
            bingRenIdList: [],
            bingRenZyIdList: [],
            jiuZhenIdList: [],
            bingRenXx: {}
          }
        })
      })
    })
    await validPage.goto(`${baseUrl}/?shenFenZH=654001199001011234&bingRenXm=${encodeURIComponent('张三')}#/app`)
    await validPage.waitForTimeout(3000)
    assert(primaryIndexRequestUrl, `未捕获患者索引请求，实际请求：${requestUrls.join(', ')}`)
    const requestUrl = new URL(primaryIndexRequestUrl)
    assert.strictEqual(requestUrl.searchParams.get('shenFenZH'), '654001199001011234')
    assert.strictEqual(requestUrl.searchParams.get('bingRenXm'), '张三')
    await validPage.close()

    console.log('patient-index-entry E2E: 2 scenarios passed')
  } finally {
    await browser.close()
  }
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})
