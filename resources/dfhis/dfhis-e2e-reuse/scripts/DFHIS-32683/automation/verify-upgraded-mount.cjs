/* DFHIS-32683：只读验证151门户登录、妇科门诊页面挂载及实际资源。
 * 登录复用32077/32458选择器；仅导航，不保存建档、不执行挂号/收费。
 * 通过结果只证明导航和包核验执行完成，不表示本需求业务E2E通过。
 * 通过run_container_ui_test.py运行，凭据由DFHIS_PASSWORD注入。
 */
const { chromium } = require('playwright-core')
const fs = require('fs')
const path = require('path')

const SHELL = 'http://192.168.1.151:8015'
const SUBAPP = 'df-web-menzhenysz'
const PORT = 8022
const DEPT = '妇科门诊'
const CASE = process.env.CASE === 'female' ? 'female' : 'male'
const SHOTS = path.join(process.env.TEST_ARTIFACT_ROOT, 'DFHIS-32683', 'evidence', 'screenshots')
fs.mkdirSync(SHOTS, { recursive: true })

function readPortalPassword () {
  const fromEnv = (process.env.DFHIS_PASSWORD || '').trim()
  if (fromEnv) return fromEnv
  const cred = path.join(__dirname, '.cred')
  if (fs.existsSync(cred)) {
    const password = fs.readFileSync(cred, 'utf8').trim()
    if (password) return password
  }
  throw new Error('portal credential missing')
}

const blocked = []
const seen = []
const jiaoYanHits = []

async function clearToast (page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .df-utils-message-overlay, .el-message, .v-modal').forEach(el => el.remove())
  })
}

function idFromBody (body) {
  const weights = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2]
  const codes = '10X98765432'
  const sum = body.split('').reduce((total, digit, index) => total + Number(digit) * weights[index], 0)
  return body + codes[sum % 11]
}

function maleId () {
  return idFromBody('11010119900101001')
}

function femaleId () {
  return idFromBody('11010119900101002')
}

async function main () {
  const password = readPortalPassword()
  const context = await chromium.launchPersistentContext('/tmp/profile-32683', {
    executablePath: '/usr/bin/google-chrome',
    headless: true,
    viewport: { width: 1680, height: 980 },
    args: ['--disable-web-security', '--disable-site-isolation-trials', '--no-sandbox']
  })
  await context.route('http://192.168.1.151:8015/apps/04/**', async route => {
    const pathname = new URL(route.request().url()).pathname
    const relative = pathname.replace(/^\/apps\/04\//, '').replace(/^\//, '')
    const asset = path.join(process.env.TEST_ARTIFACT_ROOT, 'DFHIS-32683', 'dist', relative || 'index.html')
    if (fs.existsSync(asset) && fs.statSync(asset).isFile()) {
      const ext=path.extname(asset); const mime={'.js':'application/javascript','.css':'text/css','.json':'application/json','.html':'text/html','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.svg':'image/svg+xml','.png':'image/png'}[ext]
      return route.fulfill({path:asset,contentType:mime})
    }
    if (!path.extname(relative)) return route.fulfill({path:path.join(process.env.TEST_ARTIFACT_ROOT,'DFHIS-32683/dist/index.html'),contentType:'text/html'})
    return route.abort()
  })
  await context.addInitScript(() => { window.chrome = {...window.chrome,isDfHisLauncherStart:false} })
  const page = context.pages()[0] || await context.newPage()
  page.on('pageerror',e=>console.log('PAGEERROR',e.message))
  page.on('requestfailed',r=>console.log('REQUESTFAILED',r.url().split('?')[0],r.failure()?.errorText))
  page.on('console',m=>{if(m.type()==='error')console.log('CONSOLEERROR',m.text().slice(0,350))})
  page.on('dialog', dialog => dialog.accept().catch(() => {}))
  page.on('console', msg => {
    const text = msg.text()
    if (/jiaoYan|快速建档|挂号校验/.test(text)) console.log('[console]', text.slice(0, 300))
  })
  page.on('response', async response => {
    const url = response.url()
    if (!/GuiZeYqGz\/jiaoYan/i.test(url)) return
    const text = await response.text().catch(() => '')
    jiaoYanHits.push({ status: response.status(), hasBlock: text.includes('男性不能挂女性专科'), len: text.length })
    console.log('[jiaoYan]', response.status(), 'hasBlock', text.includes('男性不能挂女性专科'), text.slice(0, 360))
  })

  await page.goto(SHELL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  
  await page.goto(SHELL + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(8000)
  console.log('LOGINSTATE',JSON.stringify(await page.evaluate(()=>({url:location.href,title:document.title,inputs:[...document.querySelectorAll('input')].map(x=>({placeholder:x.placeholder,type:x.type})),body:document.body.innerText.slice(0,350)}))))
  await page.screenshot({path:path.join(SHOTS,'32683-login-current.png'),fullPage:true})
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 10000 })
  await page.fill('input[placeholder="请输入账户/账号"]', 'DBA')
  await page.keyboard.press('Tab')
  await page.waitForTimeout(2500)
  await clearToast(page)
  await page.click('input[placeholder="请选择系统"]', { force: true })
  await page.waitForSelector('.applicationPop li.app-item', { timeout: 15000 })
  await page.waitForTimeout(800)
  const systemItem = page.locator('.applicationPop li.app-item').filter({ hasText: '门诊医生站' }).filter({ hasNotText: '村医' }).first()
  await systemItem.click()
  await page.waitForTimeout(800)
  const picked = await page.evaluate(() => {
    const input = document.querySelector('input[placeholder="请选择系统"]')
    return { clicked: true, value: input ? input.value : '' }
  })
  console.log('[login] system', JSON.stringify(picked))
  if (!String(picked.value).includes('门诊医生站')) {
    await page.screenshot({ path: path.join(SHOTS, '32683-login.png'), fullPage: true })
    await context.close()
    console.log('RESULT', JSON.stringify({ ok: false, reason: 'system-not-selected', picked, blocked }))
    return
  }
  await page.fill('input[type="password"]', password)
  await clearToast(page)
  await page.click('button:has-text("登 录")', { force: true }).catch(() => page.click('button:has-text("登录")', { force: true }))
  await page.waitForFunction(() => {
    const text = document.body.innerText || ''
    return text.includes('选择科室') || text.includes('密码错误') || text.includes('重试机会')
  }, { timeout: 25000 }).catch(() => {})
  const loginHint = await page.evaluate(() => {
    const text = document.body.innerText || ''
    if (text.includes('选择科室')) return 'dept-dialog'
    if (text.includes('密码错误')) return 'bad-password'
    if (text.includes('重试机会')) return 'retry-limit'
    return 'other'
  })
  console.log('[login] url', page.url(), loginHint)
  let deptHit = false
  if (loginHint === 'bad-password' || loginHint === 'retry-limit') {
    await page.screenshot({ path: path.join(SHOTS, '32683-login.png'), fullPage: true })
    await context.close()
    console.log('RESULT', JSON.stringify({ ok: false, reason: loginHint, blocked, seen: seen.slice(0, 5) }))
    return
  }
  if (loginHint !== 'dept-dialog') {
    const ready = await page.evaluate(name => {
      const text = document.body.innerText || ''
      return text.includes(name) && text.includes('快速建档')
    }, DEPT)
    console.log('[already-in]', ready)
    if (!ready) {
      await page.screenshot({ path: path.join(SHOTS, '32683-login.png'), fullPage: true })
      await context.close()
      console.log('RESULT', JSON.stringify({ ok: false, reason: loginHint, blocked, seen: seen.slice(0, 5) }))
      return
    }
    deptHit = true
  }

  if (!deptHit) {
  await page.waitForFunction(() => (document.body.innerText || '').includes('选择科室'), { timeout: 30000 }).catch(() => {})
  deptHit = await page.evaluate(name => {
    const nodes = Array.from(document.querySelectorAll('span, div, p, li'))
    const hit = nodes.filter(el => (el.innerText || '').trim() === name).pop()
    if (hit) hit.click()
    return Boolean(hit)
  }, DEPT)
  console.log('[dept]', deptHit)
  if (!deptHit) {
    const names = await page.evaluate(() => Array.from(document.querySelectorAll('span'))
      .map(el => (el.innerText || '').trim())
      .filter(text => text.includes('门诊') || text.includes('妇'))
      .slice(0, 40))
    console.log('[dept-candidates]', JSON.stringify(names))
    await page.screenshot({ path: path.join(SHOTS, '32683-dept.png'), fullPage: true })
    await context.close()
    console.log('RESULT', JSON.stringify({ ok: false, reason: 'dept-not-found', blocked, seen }))
    return
  }
  await page.evaluate(() => {
    const button = Array.from(document.querySelectorAll('button'))
      .find(el => (el.innerText || '').replace(/\s/g, '') === '确定' && el.offsetParent !== null)
    if (button) button.click()
  })
  await page.waitForTimeout(8000)
  console.log('[after-dept]', page.url())
  const localHit = seen.some(url => url.includes('127.0.0.1:8022') || url.includes('localhost:8022'))
  console.log('[gray-seen-during-login]', localHit)
  }

  const summary = await page.evaluate(() => ({url: location.href, hasQuickArchive: document.body.innerText.includes('快速建档'), hasDept:document.body.innerText.includes('妇科门诊'), buttons:[...document.querySelectorAll('button')].map(x=>x.innerText.replace(/\s/g,'')).filter(Boolean).slice(0,35), mounts:[...document.querySelectorAll('[id*=qiankun]')].map(x=>({id:x.id,children:x.childElementCount,visible:!!x.getBoundingClientRect().height}))}))
  console.log('MOUNT',JSON.stringify(summary))
  if (!summary.hasQuickArchive || !summary.hasDept || !summary.mounts.some(x=>x.id.includes('df_web_menzhenysz')&&x.visible)) throw new Error('upgraded child not mounted')
  await page.screenshot({path:path.join(SHOTS,'32683-upgraded-local-patient-list.png'),fullPage:true})
  const resources=await page.evaluate(()=>performance.getEntriesByType('resource').map(x=>x.name).filter(x=>/apps\/04.*\.js/.test(x)))
  let markers=[]
  for(const url of resources){const file=path.join(process.env.TEST_ARTIFACT_ROOT,'DFHIS-32683/dist',new URL(url).pathname.replace(/^\/apps\/04\//,''));const s=fs.existsSync(file)?fs.readFileSync(file,'utf8'):'';markers.push({url:url.split('?')[0],size:s.length,cdss:s.includes('挂号校验失败，不能挂号')||s.includes('jiaoYanKuaiSuJdGuaHao')});}
  console.log('ASSETS',JSON.stringify(markers))
  if(!markers.some(x=>x.cdss)) throw new Error('loaded child lacks new registration guard')
  fs.writeFileSync(path.join(SHOTS,'32683-upgraded-local-assets.json'),JSON.stringify({summary,markers},null,2))
  await context.close()
}
main().catch(e=>{console.error(e.message);process.exit(1)})
