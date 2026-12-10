// Codex reference 2. Declarative dictionary mapping; real guarded UI actions only.
const {chromium}=require('playwright'),fs=require('fs'),path=require('path');
const {BASE,login,operationPage}=require('./demo_common.cjs');
const ui=require('./dictionary_ui.cjs'),cfg=require('./dictionary-config.cjs');
const RUN=path.resolve(__dirname,'../..'),OUT=path.join(RUN,'artifact/output');const steps=[],checks=[];let page,guide;
const check=(name,ok,evidence)=>ui.strictCheck(checks,name,ok,evidence);
const pause=ms=>page.waitForTimeout(ms);
async function shot(note){const image=String(steps.length+1).padStart(2,'0')+'.png';await page.screenshot({path:path.join(OUT,image)});steps.push({image,note});}
(async()=>{fs.mkdirSync(path.join(OUT,'video'),{recursive:true});const b=await chromium.launch({channel:'chromium',headless:true,args:['--no-sandbox']});try{
 const c=await b.newContext({viewport:{width:1600,height:1000},recordVideo:{dir:path.join(OUT,'video'),size:{width:1600,height:1000}}}),state=await login(c,'基础设置管理系统');
 const started=Date.now();page=await operationPage(c,state,BASE+cfg.home);const clip=page.video();await ui.dismissNotices(page);
 check('本次进入199基础设置管理系统',page.url().startsWith(BASE+'/apps/19/')&&(await page.title()).includes('基础设置管理系统'),{url:page.url(),title:await page.title()});
 guide=require('/work/teaching_support.cjs')(page,path.join(OUT,'guidance.json'),started);
 await guide.cue('查看'+cfg.object+'配置，并安全退出','从基础设置管理系统菜单进入；本次不保存任何更改',null);await pause(8500);await shot('已登录基础设置管理系统；本课查看检查项目配置、核对编辑回填并取消退出。');
 const menu=page.locator('.portal-menu-button');await guide.cue('点击顶部“菜单”','在“医嘱字典”分组查找“'+cfg.object+'”',menu);await menu.click();await pause(3000);await shot('展开顶部菜单，“医嘱字典”分组中可见“检查项目”。');await guide.clear();
 const entry=page.getByText(cfg.object,{exact:true}).filter({visible:true});check('菜单目标入口唯一',await entry.count()===1,cfg.object);
 await guide.cue('点击“'+cfg.object+'”','进入已有检查项目列表',entry);await entry.click();await page.waitForURL(BASE+cfg.route,{timeout:20000});await ui.dismissNotices(page);
 const cell=page.getByText(cfg.sample,{exact:true}).filter({visible:true}).first();await cell.waitFor({state:'visible',timeout:15000});await pause(2000);await shot('进入检查项目列表，找到示例记录“'+cfg.sample+'”。');await guide.clear();
 let row=page.locator('.dx-data-row').filter({hasText:cfg.sample});check('目标记录唯一',await row.count()===1,cfg.sample);
 const before=(await row.locator('td').allInnerTexts()).map(s=>s.trim());const header=page.getByRole('columnheader',{name:'Column '+cfg.fields[0].header,exact:true}).filter({visible:true});check('主表表头锚点唯一',await header.count()===1,cfg.fields[0].header);const headers=(await header.locator('..').locator('td').allInnerTexts()).map(s=>s.trim());
 const original={};for(const f of cfg.fields){check('列表列义匹配：'+f.header,headers[f.column]===f.header,{column:f.column,actual:headers[f.column]});original[f.key]=before[f.column];}
 check('当前样例名称正确',original[cfg.name_key]===cfg.sample,original);
 await guide.cue('选中“'+cfg.sample+'”','核对同一条检查项目，展开行首三点菜单',cell);await cell.click();await pause(500);const more=await ui.visibleRowAction(page,cell);check('同行操作按钮真实可见',await more.isVisible(),cfg.sample);await more.click();const edit=page.getByText('编辑',{exact:true}).filter({visible:true});await edit.first().waitFor({state:'visible',timeout:5000});check('编辑菜单唯一',await edit.count()===1,'编辑');await pause(2500);await shot('点选同一条记录并通过真实可见三点按钮展开操作菜单，编辑项可见。');await guide.clear();
 await guide.cue('点击“编辑”','右侧展开所选检查项目的编辑区域',edit);await edit.click();await ui.dismissNotices(page);const nameInput=await ui.exactField(page,'检查名称');await pause(2500);await shot('打开所选记录的真实编辑区域，左侧仍可核对同一列表记录。');await guide.clear();
 const current={};for(const f of cfg.fields){const input=await ui.exactField(page,f.label);current[f.key]=await input.inputValue();check('编辑回填与同行列一致：'+f.label,current[f.key]===original[f.key],{label:f.label,value:current[f.key],column_header:f.header});}
 await guide.cue('核对检查名称、检查简称和计价项目','三项回填与同一条列表记录一致；不修改字段',nameInput);await pause(7500);await shot('检查名称和检查简称均为“'+cfg.sample+'”，计价项目为“'+current.template+'”；三项与所选记录一致。');await guide.clear();
 const cancel=page.getByRole('button',{name:/^取\s*消$/}).filter({visible:true});await cancel.scrollIntoViewIfNeeded();await pause(500);await guide.cue('点击“取消”退出编辑','如出现离开提示再确认；本次不保存',cancel);const exit=await ui.cancelPreview(page);check('取消后真实编辑状态已结束',exit.editor_closed===true,exit);await pause(2500);await guide.clear();
 row=page.locator('.dx-data-row').filter({hasText:cfg.sample});const after=(await row.locator('td').allInnerTexts()).map(s=>s.trim());for(const f of cfg.fields)check('退出后列表值未改变：'+f.header,after[f.column]===original[f.key],after[f.column]);await shot('取消后回到完整列表；该记录的名称、简称和计价项目保持原值。'+(exit.confirmation_shown?'本次已处理离开确认提示。':'本次未出现离开确认提示。'));
 await guide.cue('已完成查看、回填核对和取消退出','没有执行保存、复制或启停；未核验保存后的效果',null);await pause(9000);await shot('本次只验证已有检查项目查看、编辑回填和取消退出；原用例的保存等其他分支未执行。');guide.finish();
 const result={title:'检查项目：查看已有配置并取消退出',baseUrl:BASE,account:'DBA',submitted:false,producer:'Codex',steps,checks,observed:{original,current,exit,headers},source_case_ids:cfg.source_case_ids,source_tests_not_wholly_verified:true,finishedAt:new Date().toISOString()};await page.close();const raw=await clip.path();await c.close();fs.renameSync(raw,path.join(OUT,'tutorial.webm'));fs.writeFileSync(path.join(OUT,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({completed:true,checks:checks.length,steps:steps.length,submitted:false}));
 }catch(e){if(page&&!page.isClosed())await page.screenshot({path:path.join(OUT,'failure.png')}).catch(()=>{});fs.writeFileSync(path.join(OUT,'failure.json'),JSON.stringify({error:e.message,checks}));throw e;}finally{await b.close();}})().catch(e=>{console.error(e.name+': '+e.message);process.exitCode=1});
