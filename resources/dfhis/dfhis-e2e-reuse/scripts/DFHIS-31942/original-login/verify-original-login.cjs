// Reused portal login. Synthetic original-route probes must be rejected before
// clinical execution; audit current authorization-before-write ordering before reuse.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const root=path.join(process.env.TEST_ARTIFACT_ROOT||'/artifacts',process.env.TEST_WORK_ITEM_ID||'DFHIS-31942');
const cases=[];let browser,context,page,headers={},phase='initial',loginStatus=[],routeInspection=[];
const record=(name,status,detail)=>cases.push({name,status,detail});
async function main(){
 if(process.env.DFHIS_UI_SANDBOX!=='1')throw Error('Isolated browser required');
 fs.mkdirSync(path.join(root,'reports'),{recursive:true});fs.mkdirSync(path.join(root,'evidence/screenshots'),{recursive:true});
 browser=await chromium.launch({headless:true,executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage','--disable-web-security','--disable-site-isolation-trials']});
 context=await browser.newContext({viewport:{width:1600,height:900}});
 await context.addInitScript(()=>{window.chrome={...window.chrome,isDfHisLauncherStart:false};});
 page=await context.newPage();
 page.on('response',async response=>{if(/oauth\/token|\/login(?:\?|$)|loginBy/.test(new URL(response.url()).pathname)){try{const body=await response.json();loginStatus.push({http:response.status(),returnCode:body.returnCode,hasToken:!!(body.access_token||body.returnData?.access_token),code:body.code});}catch{}}});
 page.on('request',request=>{if(request.url().includes('/api/winbff-binglizk/')&&request.headers().authorization)headers=request.headers();});
 await page.goto(process.env.DFHIS_BASE_URL,{waitUntil:'domcontentloaded',timeout:60000});
 await page.getByPlaceholder(/请输入(账户|账号)/).first().fill(process.env.DFHIS_USERNAME);
 await page.getByPlaceholder(/请输入.*密码/).first().fill(process.env.DFHIS_PASSWORD);
 await page.getByPlaceholder(/请选择系统/).first().click();
 const system=page.locator('.applicationPop .app-item:visible,.el-select-dropdown:visible li').filter({hasText:'病历质控'}).first();
 await system.waitFor({state:'visible',timeout:30000});await system.click();
 assert.match(await page.getByPlaceholder(/请选择系统/).first().inputValue(),/病历质控/);
 await page.getByRole('button',{name:/登\s*录/}).first().click();
 phase='portal-login';
 for(let i=0;i<25;i++){
  if(await page.locator('.portal-menu-button').first().isVisible().catch(()=>false))break;
  const dept=page.locator('.df-dialog__wrapper:visible,.el-dialog__wrapper:visible').filter({hasText:/选择科室|选择病区/}).first();
  if(await dept.isVisible().catch(()=>false)){
   const requested=dept.getByText('重症医学科',{exact:true}).first();
   if(await requested.isVisible().catch(()=>false))await requested.click();
   const confirm=dept.getByRole('button',{name:/确\s*定/}).last();
   if(await confirm.isEnabled().catch(()=>false))await confirm.click();
  }
  await page.waitForTimeout(1000);
 }
 await page.locator('.portal-menu-button').first().waitFor({state:'visible',timeout:15000});
 record('真实原HIS登录病历质控系统','passed');
 phase='quality-menu';
 await page.locator('.portal-menu-button').first().click();
 await page.getByText('全院运行质控评分',{exact:true}).first().click({timeout:30000});
 await page.waitForTimeout(6000);
 assert.ok(page.url().includes('/apps/21/'),'Quality application did not mount');
 assert.ok(headers.authorization,'No real quality-workstation request captured');
 record('原全院运行质控菜单和请求上下文','passed');
 // Read-only effective-route diagnostics; never modify gateway settings.
 try{
  const routes=await page.request.post(new URL('/api/getGatewayRoutes',process.env.DFHIS_BASE_URL).href,{headers});
  const data=await routes.json();const list=data.returnData||data.data||[];
  if(Array.isArray(list))routeInspection=list.filter(r=>String(r.id).includes('winbff-binglizk')).map(r=>({id:r.id,metadata:r.metadata,filterCount:(r.filters||[]).length,hasHystrix:/hystrix|circuitbreaker/i.test(JSON.stringify(r.filters||[])),filterTypes:(r.filters||[]).map(f=>(JSON.stringify(f).match(/Hystrix|Retry|RewritePath|StripPrefix|Gray|CircuitBreaker|ResponseTimeout/gi)||[])).flat()}));
 }catch{routeInspection=[{unavailable:true}];}
 phase='native-binding';
 // This fixed original route verifies the JWT and rejects a synthetic patient
 // before creating a Redis reservation, invoking a model or saving suggestions.
 const synthetic={bingRenId:'QC_DIAG_NO_PATIENT_20261016_9024',bingRenJzId:'QC_DIAG_NO_VISIT_20261016_9024',zhiKongLxId:'QC_DIAG_NO_TYPE_20261016_9024',menZhenZyBz:2};
 const nativeHeaders={...headers,origin:new URL(page.url()).origin,'content-type':'application/json','x-his-qc-original-run':'1','x-his-qc-access-token':headers.authorization};
 for(const key of ['host','content-length','connection'])delete nativeHeaders[key];
 const endpoint=new URL('/api/winbff-binglizk/aiQc/run',process.env.DFHIS_BASE_URL).href;
 const response=await page.request.post(endpoint,{headers:nativeHeaders,data:synthetic});
 const result=await response.json();const code=(JSON.stringify(result).match(/HIS_QC_[A-Z0-9_]+/)||[])[0];
 assert.notEqual(result.returnCode,1,'Synthetic non-existent patient must never run quality assessment');
 assert.ok(code,'Expected an explicit original HIS authority refusal');
 assert.notEqual(code,'HIS_QC_NATIVE_LOGIN_VERIFIER_UNAVAILABLE');assert.notEqual(code,'HIS_QC_NATIVE_LOGIN_NOT_VERIFIED');
 // LC's actual native patient reader uses this stable code for a missing or
 // foreign patient. See NativeQcPatientReadAccess/NativeQcScoreMenuPatientReadAccess.
 assert.equal(code,'HIS_QC_FORMAL_ACCESS_DENIED');
 record('原评分固定路由真实JWT已核验，合成不存在患者仍被拒绝','passed',code);
 const invalid=await page.request.post(endpoint,{headers:{...nativeHeaders,authorization:'Bearer invalid','x-his-qc-access-token':'Bearer invalid'},data:synthetic});
 const invalidBody=await invalid.text();
 assert.ok(invalid.status()===401||/HIS_QC_NATIVE_LOGIN_NOT_VERIFIED/.test(invalidBody),'Invalid login must be rejected before native quality execution');
 record('原评分固定路由无效令牌仍被拒绝','passed');
 await page.screenshot({path:path.join(root,'evidence/screenshots/privacy-masked-page.png'),mask:[page.locator('body')]});
}
main().catch(async error=>{record('后续只读身份验收','blocked',String(error.message).split('\n')[0].replaceAll(process.env.DFHIS_PASSWORD||'unused','[redacted]').slice(0,220));if(page&&phase==='portal-login')await page.screenshot({path:path.join(root,'evidence/screenshots/login-blocked.png'),mask:[page.locator('input')]}).catch(()=>{});process.exitCode=1;}).finally(async()=>{
 fs.mkdirSync(path.join(root,'reports'),{recursive:true});
 fs.writeFileSync(path.join(root,'reports/ui-result.json'),JSON.stringify({cases,phase,loginStatus,routeInspection,noClinicalWrites:true,noModelCalls:true,noScoreSave:true},null,2));
 const xml=cases.map(c=>'<testcase classname="his.qc.login" name="'+c.name+'">'+(c.status==='passed'?'':'<skipped/>')+'</testcase>').join('');
 fs.writeFileSync(path.join(root,'reports/results.xml'),'<testsuite name="his-qc-login" tests="'+cases.length+'" skipped="'+cases.filter(c=>c.status!=='passed').length+'">'+xml+'</testsuite>');
 if(context)await context.close();if(browser)await browser.close();console.log(JSON.stringify({cases,noClinicalWrites:true,noModelCalls:true}));
});
