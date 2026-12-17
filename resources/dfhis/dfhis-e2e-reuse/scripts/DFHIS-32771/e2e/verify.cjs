const fs = require('fs'); const path = require('path');
const {chromium} = require('D:/MacRestore/workspace/yunxiao/DFHIS-32723/e2e/node_modules/playwright-core');
const out = path.resolve(__dirname, '../evidence'); fs.mkdirSync(out, {recursive:true});
const childEntry=process.env.CHILD_ENTRY||'//localhost:8041';
const envFile = 'D:/MacRestore/.agents/skills/dfhis-company-environment/references/company-environment/本地开发环境信息.md';
const cols = fs.readFileSync(envFile,'utf8').split('\n').find(l=>l.includes('web入口地址')).split('|').map(x=>x.trim()).filter(Boolean);
(async()=>{const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-web-security','--disable-site-isolation-trials','--no-proxy-server']});
const page=await browser.newPage({viewport:{width:1600,height:1000}}); const errors=[]; const result={errors};
page.setDefaultTimeout(20000);
page.on('request',req=>{if(req.url().includes(childEntry.replace('//',''))){result.localAssets=result.localAssets||[];if(result.localAssets.length<30)result.localAssets.push(req.url())}});
page.on('pageerror',e=>errors.push(e.stack||e.message)); page.on('console',m=>{if(m.type()==='error') errors.push(m.text().slice(0,400))});
try {
if(process.env.GRAY) await page.addInitScript(entry=>{sessionStorage.setItem('devDebug','test');sessionStorage.setItem('df-web-menzhenysz',entry)},childEntry);
await page.goto('http://192.168.1.151:8015/',{waitUntil:'domcontentloaded',timeout:30000});
await page.waitForTimeout(3000);
await page.locator('input[placeholder*="账号"], input[placeholder*="账户"], input[placeholder*="工号"]').first().fill(cols.at(-2));
await page.locator('input[type="password"]').first().fill(cols.at(-1));
await page.locator('input[placeholder*="请选择系统"], input[placeholder*="系统"]').first().click();
await page.getByText('【040101】门诊医生站',{exact:true}).first().click();
await page.locator('button:has-text("登 录"), button:has-text("登录")').first().click(); await page.waitForTimeout(6000);
await page.evaluate(()=>{const dlg=[...document.querySelectorAll('.df-dialog,.el-dialog')].find(d=>d.getBoundingClientRect().width>0&&d.innerText.includes('选择科室')); if(!dlg)return; const cell=[...dlg.querySelectorAll('*')].find(e=>!e.children.length&&e.textContent.trim()==='皮肤科门诊'); cell?.click()});
await page.waitForTimeout(1000);
await page.evaluate(()=>{const dlg=[...document.querySelectorAll('.df-dialog,.el-dialog')].find(d=>d.getBoundingClientRect().width>0&&d.innerText.includes('选择科室')); [...(dlg?.querySelectorAll('button')||[])].find(b=>b.innerText.replace(/\s/g,'')==='确定')?.click()});
await page.waitForTimeout(7000);
if(await page.getByText('请选择',{exact:true}).first().isVisible().catch(()=>false)) {
await page.getByText('请选择',{exact:true}).first().click(); await page.waitForTimeout(1500);
await page.evaluate(()=>{const dlg=[...document.querySelectorAll('.df-dialog,.el-dialog')].find(d=>d.getBoundingClientRect().width>0&&d.innerText.includes('选择科室'));const cell=dlg&&[...dlg.querySelectorAll('*')].find(e=>!e.children.length&&e.textContent.trim()==='皮肤科门诊');cell?.click()});
await page.waitForTimeout(800);
await page.evaluate(()=>{const dlg=[...document.querySelectorAll('.df-dialog,.el-dialog')].find(d=>d.getBoundingClientRect().width>0&&d.innerText.includes('选择科室'));[...(dlg?.querySelectorAll('button')||[])].find(b=>b.innerText.replace(/\s/g,'')==='确定')?.click()});
await page.waitForTimeout(4000);
}
if(!await page.locator('tr').filter({hasText:'腊景'}).first().isVisible().catch(()=>false)) {
await page.getByText('保留中',{exact:true}).first().click(); await page.waitForTimeout(5000);
}
console.log('阶段：准备打开病历');
await page.locator('tr').filter({hasText:'腊景'}).first().dblclick();
await page.waitForFunction(()=>[...document.querySelectorAll('*')].some(e=>e.__vue__?.getQiangZhiBz&&e.__vue__?.tableData?.some(r=>(r.yiZhuMc||'').includes('腹针'))),{},{timeout:60000});
await page.waitForTimeout(2500);
result.component=await page.evaluate(()=>{const roots=[...document.querySelectorAll('*')].map(e=>e.__vue__).filter(Boolean);const seen=new Set();const stack=[...roots];while(stack.length){const vm=stack.pop();if(seen.has(vm))continue;seen.add(vm); if(vm.$options.name==='cmpJianChaCz'||(vm.getQiangZhiBz&&vm.tableData)){window.__target=vm;return {name:vm.$options.name,rows:vm.tableData?.length,dict:vm.qiangZhiBzList,methods:Object.keys(vm.$options.methods||{}).slice(0,10)}}stack.push(...(vm.$children||[]))}return null});
console.log('阶段：检查治疗组件',result.component?.name,result.component?.rows);
if(process.env.FINAL && !result.component) throw new Error('未定位到检查治疗组件');
if(result.component) {
result.before=(await page.locator('body').innerText()).slice(-5000);
result.missingItem=await page.evaluate(async()=>{const vm=window.__target; vm.qiangZhiBzList=(vm.qiangZhiBzList||[]).filter(x=>String(x.daiMaId)!=='2');vm.tableData=vm.tableData.map(r=>({...r,qiangZhiBz:2}));vm.$forceUpdate(); await vm.$nextTick(); const col=vm.gridDataColumns?.find(c=>c.dataField==='qiangZhiBz'); let display;try{display=col?.customizeText?.({value:2})}catch(e){return {error:e.message}} return {rows:vm.tableData.length,display,type:typeof display,refs:Object.keys(vm.$refs)}});
await page.waitForTimeout(2000); await page.screenshot({path:path.join(out,'missing-item.png')});
result.after=(await page.locator('body').innerText()).slice(-5000);
if(process.env.FINAL) {
const assert=require('assert'); assert.equal(result.missingItem.type,'string'); assert.equal(result.missingItem.display,'2');
result.scenarios=[];
for(const scenario of ['missing-item','empty','undefined','valid']) {
const check=await page.evaluate(async scenario=>{const vm=window.__target;
vm.qiangZhiBzList=scenario==='undefined'?undefined:scenario==='empty'?[]:scenario==='valid'?[{daiMaId:'2',daiMaMc:'保内自费'}]:[{daiMaId:0,daiMaMc:'普通'}];
const before=JSON.stringify(vm.tableData.map(r=>({id:r.yiZhuId,bz:r.qiangZhiBz,zf:r.ziFeiBz,je:r.jieSuanJe})));
vm.tableData=vm.tableData.map(r=>({...r}));vm.$forceUpdate();await vm.$nextTick();
const grid=vm.$refs.dxTable.getInstance();await grid.repaint();
const display=vm.gridDataColumns.find(c=>c.dataField==='qiangZhiBz').customizeText({value:2});
vm.$el.scrollIntoView({block:'center'});
return {scenario,display,rows:vm.tableData.length,gridRows:grid.getVisibleRows().filter(r=>r.rowType==='data').length,before,after:JSON.stringify(vm.tableData.map(r=>({id:r.yiZhuId,bz:r.qiangZhiBz,zf:r.ziFeiBz,je:r.jieSuanJe})))}},scenario);
await page.waitForTimeout(1800);
check.dom=await page.evaluate(()=>{const el=window.__target.$el;return {text:el.innerText,rows:el.querySelectorAll('.dx-datagrid-rowsview .dx-data-row').length,box:{width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height}}});
assert.equal(check.display,scenario==='valid'?'保内自费':'2');assert.equal(check.before,check.after);assert.equal(check.rows,result.component.rows);assert.equal(check.gridRows,check.rows);assert(check.dom.rows>0);assert(check.dom.text.includes('腹针'));if(scenario==='valid')assert(check.dom.text.includes('保内自费'));
await page.screenshot({path:path.join(out,`DFHIS-32771-${scenario}.png`)});result.scenarios.push(check);
}
assert(!errors.some(e=>/replace is not a function|Cannot read properties.*find/.test(e)));result.passed=true;
}
}
result.url=page.url(); result.frames=page.frames().map(f=>f.url());
result.body=(await page.locator('body').innerText()).slice(0,3000);
result.runtime=await page.evaluate(()=>{let vm=document.querySelector('#app')?.__vue__; const u=vm?.$utils; const f=u?.filterValueByKey; const results=[]; for(const dict of [[{daiMaId:0,daiMaMc:'普通'}],[],undefined]){try {results.push({value:f?.(2,dict,'daiMaId','daiMaMc')})}catch(e){results.push({error:e.message})}} return {filter:f?.toString(),results}});
await page.screenshot({path:path.join(out,'probe.png')});
}catch(e){result.failure=e.message;process.exitCode=1; await page.screenshot({path:path.join(out,'probe-failed.png')}).catch(()=>{})}finally{fs.writeFileSync(path.join(out,process.env.FINAL?'final-runtime.json':'probe.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({passed:result.passed,failure:result.failure,scenarios:result.scenarios?.map(s=>({scenario:s.scenario,rows:s.rows,domRows:s.dom.rows,display:s.display})),errors:errors.filter(e=>/replace|find|TypeError/.test(e))}));await browser.close()}})();
