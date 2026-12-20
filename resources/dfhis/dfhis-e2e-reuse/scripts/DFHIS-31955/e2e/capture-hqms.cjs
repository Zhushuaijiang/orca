const { spawnSync } = require('node:child_process')
const { mkdirSync } = require('node:fs')
const { chromium } = require('../../_portable_e2e_env.cjs').loadPlaywright()
const { resolveCompanyEnvDoc, resolveYunxiaoPath } = require('../../_portable_e2e_env.cjs')

function readUniversalPassword () {
  const envDoc = resolveCompanyEnvDoc('本地152开发环境.md')
  const source = String.raw`
import os
from pathlib import Path
import psycopg2
p=Path(os.environ['DFHIS_ENV_DOC'])
line=next(x for x in p.read_text().splitlines() if '| postgresql地址' in x)
cols=[x.strip().replace('\\_','_') for x in line.strip().strip('|').split('|')]
host,port=cols[1].split(':')
conn=psycopg2.connect(host=host,port=int(port),dbname='df_his',user=cols[2],password=cols[3],connect_timeout=8)
conn.set_session(readonly=True,autocommit=True)
cur=conn.cursor()
cur.execute("select canshuzhi from df_zhushuju.gy_canshu where canshuid='公用_万能密码' limit 1")
row=cur.fetchone()
cur.close(); conn.close()
if not row or not row[0]: raise SystemExit(2)
print(row[0], end='')
`
  const result = spawnSync('python3', ['-c', source], { encoding: 'utf8', env: { ...process.env, DFHIS_ENV_DOC: envDoc } })
  if (result.status !== 0 || !result.stdout) throw new Error('无法读取 152 万能口令')
  return result.stdout
}

;(async () => {
  const password = readUniversalPassword()
  const screenshotDir = resolveYunxiaoPath('DFHIS-31955', 'evidence', 'screenshots')
  const screenshotPath = `${screenshotDir}/DFHIS-31955-HQMS导出医嘱-本地需求分支.jpg`
  mkdirSync(screenshotDir, { recursive: true })

  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } })
  const localChildRequests = []
  const errors = []

  await page.route(/^http:\/\/192\.168\.1\.152:8015\/apps\/20\/.*/, async route => {
    const original = new URL(route.request().url())
    original.hostname = '127.0.0.1'
    original.port = '8005'
    localChildRequests.push(original.pathname)
    await route.continue({ url: original.toString() })
  })
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', error => errors.push(error.message))

  await page.goto('http://192.168.1.152:8015/', { waitUntil: 'domcontentloaded', timeout: 60000 })
  const username = page.locator('input[placeholder="请输入账户/账号"]')
  await username.fill('DBA')
  await username.press('Tab')
  await page.waitForTimeout(2500)
  await page.locator('input[placeholder="请输入您的密码"]').fill(password)
  await page.locator('.df-utils-message-wrapper').waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {})
  await page.locator('input[placeholder="请选择系统"]').click({ force: true })
  const option = page.getByText('【200101】医院综合查询系统', { exact: true })
  await option.waitFor({ state: 'visible', timeout: 15000 })
  await option.click()
  await page.getByRole('button', { name: /登\s*录/ }).click()
  await page.waitForURL(/\/apps\/20\/home/, { timeout: 60000 })
  await page.waitForTimeout(5000)

  await page.getByText('菜单', { exact: true }).first().click()
  const hqmsMenu = page.getByText('HQMS上报', { exact: true })
  await hqmsMenu.waitFor({ state: 'visible', timeout: 15000 })
  await hqmsMenu.click()
  await page.waitForURL(/\/apps\/20\/hqms/, { timeout: 60000 })
  const exportButton = page.getByText('导出中医医嘱', { exact: true })
  await exportButton.waitFor({ state: 'visible', timeout: 60000 })
  await page.waitForTimeout(3000)

  await page.screenshot({ path: screenshotPath, type: 'jpeg', quality: 70, fullPage: true })
  const observation = await page.evaluate(() => ({
    url: location.href,
    title: document.title,
    pageTextPresent: document.body.innerText.includes('HQMS上报'),
    exportYiZhuPresent: document.body.innerText.includes('导出中医医嘱'),
    otherExportsPresent: ['导出Excel', '导出DRGS', '导出HQMS', '导出病案首页'].every(text => document.body.innerText.includes(text)),
    childRoots: Array.from(document.querySelectorAll('[data-name="df-web-bingangl"], #df-web-bingangl, [id*="bingan"]')).length
  }))
  const childErrors = errors.filter(message => message.includes('127.0.0.1:8005') || message.includes('df-web-bingangl'))
  console.log(JSON.stringify({
    status: observation.exportYiZhuPresent && localChildRequests.length > 0 ? 'pass' : 'fail',
    screenshotPath,
    observation,
    localChildRequestCount: localChildRequests.length,
    localChildRequestSamples: [...new Set(localChildRequests)].slice(0, 20),
    localChildErrors: childErrors.slice(0, 20),
    unrelatedShellErrorCount: errors.length - childErrors.length
  }, null, 2))
  await browser.close()
})().catch(error => {
  console.error(error.stack || error.message)
  process.exit(1)
})
