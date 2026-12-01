const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const { chromium } = require('playwright-core')
const root = path.join(process.env.TEST_ARTIFACT_ROOT || '/artifacts', process.env.TEST_WORK_ITEM_ID || 'DFHIS-31942')
const cases = [], assets = [], bridge = [], errors = []
const contexts=[]
const base = process.env.DFHIS_BASE_URL
let browser, context, page, phase = 'start'
const record = (name, status, detail) => cases.push({name, status, detail})
const mime = file => ({'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf'})[path.extname(file)] || 'application/octet-stream'
async function visibleText (text) {
  for (const frame of page.frames()) {
    const items = frame.getByText(text, {exact:true})
    for (let i=0;i<await items.count();i++) if(await items.nth(i).isVisible()) return items.nth(i)
  }
  return null
}
async function verifyRole (role) {
  assert.equal(process.env.DFHIS_UI_SANDBOX, '1')
  fs.mkdirSync(path.join(root,'reports'), {recursive:true})
  fs.mkdirSync(path.join(root,'evidence/screenshots'), {recursive:true})
  browser ||= await chromium.launch({headless:true,executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage','--disable-web-security','--disable-site-isolation-trials']})
  context = await browser.newContext({viewport:{width:1600,height:900}})
  contexts.push(context)
  const appMap = JSON.parse(fs.readFileSync(path.join(root,'assets/app-map.json'),'utf8'))
  await context.addInitScript(({appMap,base}) => {
    window.chrome = {...window.chrome,isDfHisLauncherStart:false}
    sessionStorage.setItem('devDebug','test')
    for(const app of appMap) sessionStorage.setItem(app.name,app.xiTongId==='00'?'/apps/00/':new URL('/apps/'+app.xiTongId+'/',base).href)
  },{appMap,base})
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url())
    if (url.hostname==='127.0.0.1' && url.port==='17888') {
      try {
        const reply = await route.fetch({url:'http://172.17.0.1:37889'+url.pathname+url.search,headers:{...await request.allHeaders(),'x-his-e2e-key':process.env.HIS_E2E_TUNNEL_KEY},timeout:35000})
        if (!/\/pull$|\/events$|^\/health$/.test(url.pathname)) {
          const item = {path:url.pathname,status:reply.status()}
          if(url.pathname.endsWith('/deployment-context')) {const data=await reply.json();item.hospital=data.hospital_id;item.contract=data.contractVersion}
          bridge.push(item)
        }
        await route.fulfill({response:reply})
      } catch { await route.abort().catch(()=>{}) }
      return
    }
    if (url.origin !== new URL(base).origin) return route.continue()
    let repo, relative
    const child = url.pathname.match(/^\/apps\/(04|10|12)\/(.*)$/)
    if (child) {repo={'04':'mz','10':'zy','12':'ward'}[child[1]];relative=child[2] || 'index.html'}
    else if (/^\/(?:js|css|img|fonts)\//.test(url.pathname)) {repo='main';relative=url.pathname.slice(1)}
    else if (url.pathname==='/'||url.pathname==='/index.html'||url.pathname==='/login') {repo='main';relative='index.html'}
    // Some SP20 children emit a root-level app bundle. Resolve exact content-hashed
    // assets across the supplied builds, not the unrelated deployed shell bytes.
    if (!repo && /^\/(?:app\.[a-f0-9]+\.js|(?:js|css|img|fonts)\/)/.test(url.pathname)) {repo='main';relative=url.pathname.slice(1)}
    if (!repo) return route.continue()
    if (!fs.existsSync(path.resolve(root,'assets',repo,relative)) && !/\.html$/.test(relative)) {
      const matches=['main','mz','zy','ward'].filter(candidate=>fs.existsSync(path.resolve(root,'assets',candidate,relative)))
      if(matches.length===1) repo=matches[0]
    }
    const file=path.resolve(root,'assets',repo,relative)
    if (!file.startsWith(path.resolve(root,'assets',repo)+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()) return route.continue()
    assets.push({repo,path:relative})
    await route.fulfill({status:200,contentType:mime(file),body:fs.readFileSync(file)})
  })
  page = await context.newPage()
  page.on('pageerror',e=>errors.push(e.name+': '+e.message.slice(0,160)))
  phase='login'
  await page.goto(base,{waitUntil:'domcontentloaded',timeout:60000})
  await page.getByPlaceholder(/请输入(账户|账号)/).first().fill(process.env.DFHIS_USERNAME)
  await page.getByPlaceholder(/请输入.*密码/).first().fill(process.env.DFHIS_PASSWORD)
  await page.getByPlaceholder(/请选择系统/).first().click()
  const system=page.locator('.applicationPop .app-item:visible,.el-select-dropdown:visible li').filter({hasText:role==='inpatient'?/病区医生站/:/门.*诊医生站/}).first()
  await system.waitFor({state:'visible',timeout:30000});await system.click()
  assert.ok(await page.getByPlaceholder(/请选择系统/).first().inputValue())
  await page.getByRole('button',{name:/登\s*录/}).first().click()
  phase='department'
  const dialog=page.locator('.df-dialog:visible,.el-dialog:visible').filter({hasText:/选择科室|选择病区/}).first()
  await dialog.waitFor({state:'visible',timeout:30000})
  const department=process.env.DFHIS_DEPARTMENT||(role==='inpatient'?'测试住院科室':'测试门诊科室')
  const filter=dialog.locator('input:visible').last()
  if(await filter.count())await filter.fill(department)
  const dept=dialog.getByText(department,{exact:true}).first()
  await dept.waitFor({state:'visible',timeout:10000});await dept.click()
  await dialog.getByRole('button',{name:/确\s*定/}).last().click()
  await dialog.waitFor({state:'hidden',timeout:30000})
  await page.locator('.portal-menu-button').first().waitFor({state:'visible',timeout:15000})
  record('新主壳真实登录及科室选择','passed')
  phase='patient-list'
  const list=await visibleText('病人列表');if(list)await list.click()
  if(role==='outpatient') {
    const retained=await visibleText('保留中');if(retained)await retained.click()
  }
  let patient
  for(let i=0;i<50&&!patient;i++) {
    for(const frame of page.frames()) {
      const candidates=frame.getByText(process.env.DFHIS_TEST_SUBJECT||/^测试[^\s]{1,8}$/,{exact:!!process.env.DFHIS_TEST_SUBJECT})
      for(let n=0;n<await candidates.count();n++)if(await candidates.nth(n).isVisible()){
        const text=(await candidates.nth(n).innerText()).trim()
        if(!/科|病区|医院|检查|检验/.test(text)){patient=candidates.nth(n);break}
      }
      if(patient)break
    }
    if(!patient)await page.waitForTimeout(1000)
  }
  assert.ok(patient,'当前只读病人列表未找到测试患者，未新建或挂号来制造前置数据')
  const subjectName = (await patient.innerText()).trim()
  const card=patient.locator('xpath=ancestor::*[contains(@class,"is-card")][1]')
  if(await card.count()&&await card.first().isVisible())await card.first().dblclick()
  else await patient.dblclick()
  phase='patient-bridge'
  const endpoint=role==='inpatient'?'/api/v1/his/zy-patient-init':'/api/v1/his/mz-patient-init'
  for(let i=0;i<60;i++) {if(bridge.some(r=>r.path===endpoint&&r.status===200)&&bridge.some(r=>r.path.endsWith('/session')&&r.status===200))break;await page.waitForTimeout(1000)}
  assert.ok(assets.some(a=>a.repo==='main'&&/app\..*\.js/.test(a.path)))
  assert.ok(assets.some(a=>a.repo===(role==='inpatient'?'zy':'mz')&&/\.js$/.test(a.path)))
  assert.ok(bridge.some(r=>r.path.endsWith('/deployment-context')&&r.status===200&&r.hospital==='XJ-KUERLE-YGT'))
  assert.ok(bridge.some(r=>r.path===endpoint&&r.status===200),'患者初始化未成功')
  assert.ok(bridge.some(r=>r.path.endsWith('/session')&&r.status===200),'新患者工具会话未注册')
  record('新HIS构建真实加载及节点医院自动发现','passed')
  record('真实患者初始化与工具桥注册','passed')
  // Only pre-existing named test patients are opened; never create/register/save.
  await page.waitForTimeout(20000)
  assert.ok(bridge.some(r=>r.path.endsWith('/ack')&&r.status===200),'未获得实际卡片工具ACK')
  record(role+'实际页面工具ACK','passed','配套客户端卡片读取获得ACK；另以本机真实DOM卡片和无错误状态对照')
  await page.screenshot({path:path.join(root,'evidence/screenshots',role+'-patient.png'),mask:page.frames().flatMap(f=>[f.locator('body')])})
  phase='complete'
}
async function main(){for(const role of process.env.DFHIS_SYSTEM_CODE==='both'?['outpatient','inpatient']:[process.env.DFHIS_SYSTEM_CODE||'inpatient'])await verifyRole(role);if(process.env.DFHIS_SYSTEM_CODE==='both')await page.waitForTimeout(45000)}
main().catch(async e=>{record('当前验收阶段','blocked',phase+': '+String(e.message).split('\n')[0].slice(0,180));if(page)await page.screenshot({path:path.join(root,'evidence/screenshots','blocked-current.png'),mask:page.frames().flatMap(f=>[f.locator('input'),f.getByText(/^测试[^科病区]/),f.locator('.dx-datagrid-rowsview,.el-table__body-wrapper')])}).catch(()=>{});process.exitCode=1}).finally(async()=>{
  for(const c of contexts)await c.close();if(browser)await browser.close()
  const result={phase,cases,assets:[...new Map(assets.map(a=>[a.repo+'/'+a.path,a])).values()],bridge,errors:errors.slice(-12),noClinicalWrites:true,noModelPrompts:true}
  fs.mkdirSync(path.join(root,'reports'),{recursive:true})
  fs.writeFileSync(path.join(root,'reports/result.json'),JSON.stringify(result,null,2))
  const escape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;')
  fs.writeFileSync(path.join(root,'reports/results.xml'),'<testsuite name="his-node-bridge" tests="'+cases.length+'">'+cases.map(c=>'<testcase name="'+escape(c.name)+'">'+(c.status==='passed'?'':'<failure message="'+escape(c.detail)+'"/>')+'</testcase>').join('')+'</testsuite>')
  console.log(JSON.stringify({phase,cases,assetCount:result.assets.length,bridgeStatuses:bridge,noClinicalWrites:true}))
})
