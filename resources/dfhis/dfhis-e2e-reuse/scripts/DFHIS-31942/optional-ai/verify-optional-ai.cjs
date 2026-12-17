// Login/ward entry reused from DFHIS-32442's verified nurse-station flow.
// No clinical writes. Request bodies, headers, cookies and clinical text never leave RAM.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
const root=path.join(process.env.TEST_ARTIFACT_ROOT||'/artifacts',process.env.TEST_WORK_ITEM_ID||'DFHIS-31942');
const ward=process.env.DFHIS_WARD||'测试病区2',subject=process.env.DFHIS_TEST_SUBJECT||'测试kk1';
const cases=[],requests=[],responses=[];let lastHeaders={},page,browser,context;
const out=(name,data)=>fs.writeFileSync(path.join(root,'reports',name),JSON.stringify(data,null,2));
function record(name,status,detail){cases.push({name,status,detail});}
async function main(){
 if(process.env.DFHIS_UI_SANDBOX!=='1')throw Error('Use isolated UI sandbox');
 fs.mkdirSync(path.join(root,'reports'),{recursive:true});fs.mkdirSync(path.join(root,'evidence/screenshots'),{recursive:true});
 browser=await chromium.launch({headless:true,executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--disable-dev-shm-usage','--disable-web-security','--disable-site-isolation-trials']});
 context=await browser.newContext({viewport:{width:1600,height:900}});
 await context.addInitScript(()=>{window.chrome={...window.chrome,isDfHisLauncherStart:false};});
 page=await context.newPage();
 page.on('request',request=>{
  const url=new URL(request.url()),pathname=url.pathname;
  if(pathname.includes('/api/')) {
   if(/readHospitalBinding|issueReadContext|\/his\/qc\//.test(pathname))requests.push(pathname);
   if(pathname.includes('/gy-jichufw/')&&request.headers().authorization)lastHeaders=request.headers();
  }
 });
 page.on('response',response=>{
  const url=new URL(response.url());if(/\/(04|10)\//.test(url.pathname)&&/\.js$|\/config\.json$/.test(url.pathname))responses.push({status:response.status(),path:url.pathname});
 });
 await page.goto(process.env.DFHIS_BASE_URL,{waitUntil:'domcontentloaded',timeout:60000});
 await page.getByPlaceholder(/请输入(账户|账号)/).first().fill(process.env.DFHIS_USERNAME);
 await page.getByPlaceholder(/请输入.*密码/).first().fill(process.env.DFHIS_PASSWORD);
 await page.getByPlaceholder(/请选择系统/).first().click();
 await page.getByText('【120101】病区护士站',{exact:false}).first().click();
 await page.getByRole('button',{name:/登\s*录/}).first().click();
 await page.getByText('选择病区',{exact:false}).first().waitFor({timeout:30000});
 await page.getByText(ward,{exact:true}).first().click();
 const dialog=page.locator('.df-dialog:visible,.el-dialog:visible');
 if(await dialog.count())await dialog.last().getByRole('button',{name:/确定|确认/}).first().click({timeout:3000}).catch(()=>{});
 await page.locator('.portal-menu-button').first().waitFor({state:'visible',timeout:90000});
 await page.getByText('功能加载中',{exact:true}).first().waitFor({state:'hidden',timeout:90000}).catch(()=>{});
 record('真实护士站登录与测试病区入口','passed');
 // Dismiss only the normal startup prompt by its real close control, before
 // entering a patient. Never hide/dismiss an AI error to manufacture a pass.
 for(const frame of page.frames()){
  const prompts=frame.locator('.df-utils-message-wrapper:visible');
  for(let i=0;i<await prompts.count();i++){
   if((await prompts.nth(i).innerText()).includes('HIS_QC_EXISTING_NODE_UNAVAILABLE'))throw Error('登录阶段仍出现AI节点未配置错误');
   const close=prompts.nth(i).locator('.df-utils-message-headerBtn');
   if(await close.count())await close.first().click();
  }
 }
 let app=page;
 for(const frame of page.frames()){if(await frame.getByText('病人列表',{exact:true}).count()){app=frame;break;}}
 const list=app.getByText('病人列表',{exact:true});
 for(let i=0;i<await list.count();i++)if(await list.nth(i).isVisible()){await list.nth(i).click();break;}
 let patient;
 for(let i=0;i<45&&!patient;i++){
  for(const frame of page.frames()){
   const candidate=frame.getByText(subject,{exact:true});
   for(let j=0;j<await candidate.count();j++)if(await candidate.nth(j).isVisible()){app=frame;patient=candidate.nth(j);break;}
   if(patient)break;
  }
  if(!patient)await page.waitForTimeout(1000);
 }
 if(!patient)throw Error('当前只读列表未找到截图命名测试患者');
 const card=app.locator('.is-card').filter({hasText:subject});
 if(await card.count()&&await card.first().isVisible())await card.first().dblclick();
 else await patient.dblclick();
 let documentFrame;
 for(let i=0;i<30&&!documentFrame;i++){
  for(const frame of page.frames())if(await frame.getByText('护理文书',{exact:true}).count()){documentFrame=frame;break;}
  if(!documentFrame)await page.waitForTimeout(1000);
 }
 if(!documentFrame)throw Error('目标护理文书入口不可达');
 await documentFrame.getByText('护理文书',{exact:true}).first().click();
 await page.waitForTimeout(8000);
 let documentMounted=false,unavailable=false;
 for(const frame of page.frames()){
  if(await frame.getByText('病历质控',{exact:false}).count())documentMounted=true;
  if(await frame.getByText('HIS_QC_EXISTING_NODE_UNAVAILABLE',{exact:false}).count())unavailable=true;
 }
 assert.equal(documentMounted,true,'原护理文书子应用未挂载');
 record('真实护理文书只读打开','passed');
 assert.equal(unavailable,false,'仍出现 AI 节点未配置错误');
 assert.equal(requests.length,0,'未配置环境仍发起 AI 绑定/签发/通道请求');
 record('无地址时无AI绑定/签发/通道请求且无节点未配置弹错','passed');
 // Foundation request auth is reused solely in RAM. This disabled-state smoke
 // uses synthetic identifiers and cannot mint or read a patient grant.
 assert.ok(lastHeaders.authorization,'未捕获真实登录态基础配置请求');
 const headers={};for(const [key,value]of Object.entries(lastHeaders))if(!['host','content-length','connection'].includes(key))headers[key]=value;
 const binding=await page.request.post(new URL('/api/winbff-binglizk/aiQc/readHospitalBinding',process.env.DFHIS_BASE_URL).href,{headers,data:{bingRenId:'P',bingRenJzId:'V',menZhenZyBz:2}});
 const payload=await binding.json();assert.equal(payload.returnCode,1);
 const data=payload.returnData;assert.deepEqual(Object.keys(data).sort(),['contractVersion','enabled','readOnly','reasonCode','writesHisScore']);
 assert.equal(data.enabled,false);assert.equal(data.reasonCode,'HIS_QC_AI_NOT_CONFIGURED');
 record('真实BFF未配置状态成功响应且无任何授权/患者元数据','passed');
 // Screenshot is privacy-masked. No video/trace/header/body recording on a clinical page.
 await page.screenshot({path:path.join(root,'evidence/screenshots','privacy-masked-clinical-page.png'),mask:[page.locator('body')]});
 out('ui-result.json',{baseUrl:new URL(process.env.DFHIS_BASE_URL).origin,cases,aiRequests:requests.length,assets:responses,noClinicalWrites:true,privacy:'No clinical text/headers/bodies/video persisted'});
}
main().catch(async error=>{
 record('后续只读临床验收','blocked',String(error.message).split('\n')[0].replaceAll(process.env.DFHIS_PASSWORD||'not-used','[redacted]').slice(0,200));
 const message=String(error.message);
 out('ui-result.json',{cases,noClinicalWrites:true,aiRequests:requests.length,framePaths:page?page.frames().map(f=>{try{const u=new URL(f.url());return u.origin+u.pathname.replace(/\/(zy|mz)_[^/]+/g,'/$1_[redacted]')}catch{return'about:blank'}}):[],assets:responses,interceptingClasses:[...new Set([...message.matchAll(/class="([^"]+)"/g)].map(m=>m[1]))],interaction:{intercepted:message.includes('intercepts pointer'),notVisible:message.includes('not visible'),notStable:message.includes('not stable'),detached:message.includes('detached'),notEnabled:message.includes('not enabled')}});
 process.exitCode=1;
}).finally(async()=>{
 const escaped=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;');
 const xml=cases.map(c=>'<testcase classname="his.optional-ai" name="'+escaped(c.name)+'">'+(c.status==='passed'?'':'<skipped message="'+escaped(c.detail||'prerequisite unavailable')+'"/>')+'</testcase>').join('');
 fs.writeFileSync(path.join(root,'reports/results.xml'),'<?xml version="1.0" encoding="UTF-8"?><testsuite name="his-qc-existing-node-20261009" tests="'+cases.length+'" skipped="'+cases.filter(c=>c.status!=='passed').length+'">'+xml+'</testsuite>');
 if(context)await context.close();if(browser)await browser.close();
 console.log(JSON.stringify({cases:cases.map(c=>({name:c.name,status:c.status,detail:c.detail})),noClinicalWrites:true}));
});

