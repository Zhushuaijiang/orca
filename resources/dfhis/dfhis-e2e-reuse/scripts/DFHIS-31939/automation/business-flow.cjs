const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
module.exports = async ({page:p, context, root, report}) => {
  assert.equal(process.env.DFHIS_ALLOW_MUTATIONS, '1')
  p.setDefaultTimeout(12000)
  const subject='测试删除复验甲', card='200097196', first='622921'
  const fixture=JSON.parse(fs.readFileSync(path.join(root,'fixture.json'),'utf8'))
  const result={subject,card,first,firstLab:fixture.firstLab,second:fixture.second,secondLab:fixture.secondLab,stages:[],saves:[],readbacks:[]}
  let headers, lastPayload
  const persist=()=>fs.writeFileSync(path.join(root,'reports/business-result.json'),JSON.stringify(result,null,2))
  const stage=(name,data={})=>{result.stages.push({name,at:new Date().toISOString(),...data});report.businessPhase=name;persist()}
  p.on('request',async req=>{try{if(new URL(req.url()).pathname.includes('/winbff-linchuangmz/'))headers=await req.allHeaders()}catch{ /* Browser teardown can close an already observed request. */ }})
  p.on('response',async resp=>{
    if(!new URL(resp.url()).pathname.endsWith('/saveMenZhenBlReturnData'))return
    try {
      const body=await resp.json(), req=resp.request().postDataJSON();lastPayload=req
      result.saves.push({visit:req.dtoZjJiuZhenXx?.jiuZhenId,status:req.dtoZjJiuZhenXx?.jiuZhenZt,code:body.returnCode,message:body.returnMessage,
        orders:(req.dtoMzYiZhus||[]).map(x=>({id:x.yiZhuId,name:x.yiZhuMc,state:x.dtoState,fees:(x.dtoMzYiZhuFyList||[]).map(f=>({id:f.yiZhuFyId,state:f.dtoState}))}))});persist()
    }catch{}
  })
  async function later(){for(let i=0;i<4;i++){const b=p.getByRole('button',{name:'稍后',exact:true});let found=false;for(let j=0;j<await b.count();j++)if(await b.nth(j).isVisible()){await b.nth(j).click({force:true});found=true;break}if(!found)break}}
  async function list(){
    await later();await p.getByText('病人列表',{exact:true}).first().click();await p.waitForTimeout(700)
    for(const label of ['未就诊','已接诊','保留中','检查中','已完成']){const c=p.locator('.df-checkbox').filter({hasText:label}).first();if(await c.count()&&!((await c.getAttribute('class'))||'').includes('is-checked'))await c.click()}
    const filter=p.locator('input[type=text]:visible').nth(1);await filter.fill(subject);await filter.press('Tab');await p.waitForTimeout(700)
  }
  async function chart(expected){
    await p.waitForFunction(()=>!!document.querySelector('.jian-cha-cz-layout'),{},{timeout:45000})
    await p.evaluate(()=>{
      const el=[...document.querySelectorAll('.jian-cha-cz-layout')].find(e=>e.getClientRects().length)
      let vm=el?.__vue__;for(let i=0;vm&&i<8&&!vm.tableData;i++)vm=vm.$parent
      let main=vm;for(let i=0;main&&i<10&&!main.$refs?.curJianChaCzRef;i++)main=main.$parent
      window.__flow={orders:vm,main,diagnosis:main?.$refs.curXyZhenDuanRef}
    })
    const identity=await p.evaluate(()=>window.__flow.main.activePatient.dtoZjJiuZhenXx)
    assert.equal(String(identity.bingRenId),'2130331');if(expected)assert.equal(String(identity.jiuZhenId),String(expected))
    const receive=p.getByRole('button',{name:'接诊',exact:true}).last()
    if(await receive.isVisible().catch(()=>false)){await receive.click();await p.waitForTimeout(1800);return chart(expected)}
    return String(identity.jiuZhenId)
  }
  async function openFirst(){await list();const rows=p.locator('tr').filter({hasText:subject}).filter({hasText:'已完成'});assert.equal(await rows.count(),1,'Expected only the completed first test visit');await rows.first().dblclick();await p.waitForTimeout(2500);await chart(first)}
  async function addLab(){
    const existing=await p.evaluate(()=>window.__flow.orders.tableData.filter(x=>x.yiZhuMc==='肾功能常规检查').map(x=>x.yiZhuId))
    if(existing.length){assert.equal(existing.length,1);return existing[0]}
    await p.locator('.jian-cha-cz-layout button').filter({hasText:'检查分类'}).first().click()
    const dlg=p.locator('.df-dialog:visible').filter({hasText:'检验检查'}).first();await dlg.getByText('肾功能常规检查',{exact:true}).first().click()
    await p.waitForTimeout(350)
    const diagnosis=dlg.locator('.df-form-item').filter({has:p.getByText('诊断',{exact:true})}).locator('input:visible').first()
    if(await diagnosis.count()&&!await diagnosis.inputValue())await diagnosis.fill('健康查体（自动化复测）')
    const required=dlg.locator('.df-form-item').filter({has:p.getByText('必填项',{exact:true})})
    if(await required.count()){
      await required.locator('input:not([readonly])').fill('');await required.locator('input:not([readonly])').click()
      await p.locator('.df-select-dropdown:visible li:not(.is-disabled)').filter({hasText:/^2$/}).first().click();await p.keyboard.press('Escape')
    }
    await dlg.getByRole('button',{name:/^确\s*定$/}).last().click();await dlg.waitFor({state:'hidden',timeout:15000})
    const ids=await p.evaluate(()=>window.__flow.orders.tableData.filter(x=>x.yiZhuMc==='肾功能常规检查').map(x=>x.yiZhuId));assert.equal(ids.length,1);return ids[0]
  }
  async function save(complete=false){
    await later()
    const pending=p.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/saveMenZhenBlReturnData'),{timeout:45000})
    pending.catch(()=>{})
    await p.getByRole('button',{name:complete?'完成':'保留中',exact:true}).last().click()
    if(complete){const dlg=p.locator('.df-dialog__wrapper:visible').filter({hasText:'医嘱确认'}).first();await dlg.waitFor({state:'visible',timeout:15000});await dlg.getByRole('button',{name:'确定',exact:true}).last().click()}
    const response=await pending;const body=await response.json();assert.equal(body.returnCode,1,body.returnMessage);await p.waitForTimeout(500)
    const item=result.saves.at(-1);assert.ok(item&&item.code===1,'Save did not return success');return item
  }
  async function post(route,data){
    assert.ok(headers?.authorization,'No genuine authenticated application headers captured')
    const h={...headers};delete h['content-length'];delete h.host
    const r=await context.request.post(new URL('/api/'+route,process.env.DFHIS_BASE_URL).href,{headers:h,data,timeout:45000});const b=await r.json();assert.equal(b.returnCode,1,route+': '+b.returnMessage);return b.returnData
  }
  async function read(ids,label){
    const orders=await post('lc-menzhenjz/menZhenBl/getListYiZhu',ids)
    const fees=await post('lc-menzhenjz/menZhenYzFy/getListYiZhuFyByYzIdList',ids)
    const r={label,orders:(orders||[]).map(x=>({id:x.yiZhuId,visit:x.jiuZhenId,state:x.shouFeiBz})),fees:(fees||[]).map(x=>({id:x.yiZhuFyId,order:x.yiZhuId,amount:x.jieSuanJe}))};result.readbacks.push(r);persist();return r
  }
  async function removeLab(id){
    await p.evaluate(id=>{const vm=window.__flow.orders;const row=vm.tableData.find(x=>String(x.yiZhuId)===String(id));if(!row)throw Error('Expected saved test lab absent');vm.handelDeleteRow(row)},id)
    const confirm=p.locator('.df-message-box:visible,.el-message-box:visible').filter({hasText:'是否确定删除该医嘱'})
    await confirm.getByRole('button',{name:'确定',exact:true}).click();await p.waitForTimeout(400)
  }
  try{
    if(fixture.verifyOnly){
      stage('fresh_readback_after_cleanup');await list()
      const rows=p.locator('tr').filter({hasText:subject}).filter({hasText:'保留中'});assert.equal(await rows.count(),1)
      const loaded=p.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/getBingRenXxJzXx'),{timeout:30000});loaded.catch(()=>{})
      await rows.first().dblclick();const response=await loaded;assert.equal((await response.json()).returnCode,1)
      await p.waitForFunction(()=>{const el=document.querySelector('.jian-cha-cz-layout');return el&&el.innerText.includes('普通门诊诊查费')&&!el.innerText.includes('肾功能常规检查')&&!el.innerText.includes('白细胞过滤')},{},{timeout:30000})
      await p.waitForFunction(()=>![...document.querySelectorAll('.df-loading-mask,.el-loading-mask')].some(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden'),{},{timeout:30000})
      const check=await read(fixture.deletedIds,'fresh_cleanup_readback');assert.equal(check.orders.length,0);assert.equal(check.fees.length,0)
      await p.locator('.jian-cha-cz-layout').screenshot({path:path.join(root,'evidence/screenshots/cleanup-fresh-readback.png')})
      stage('fresh_cleanup_verified');result.verdict='passed';persist();return
    }
    if(fixture.cleanup){
      stage('cleanup_second_test_lab',{visit:result.second,order:result.secondLab});await list()
      const rows=p.locator('tr').filter({hasText:subject}).filter({hasText:'保留中'});assert.equal(await rows.count(),1)
      await rows.first().dblclick();await p.waitForTimeout(2200);await chart(result.second)
      await p.locator('.jian-cha-cz-layout').screenshot({path:path.join(root,'evidence/screenshots/second-lab-preserved-before-cleanup.png')})
      await removeLab(result.secondLab);await save(false)
      const deleted=result.saves.at(-1).orders.filter(x=>x.state==='Delete'||x.state===2).map(x=>x.id)
      const check=await read([...new Set([...(fixture.deletedIds||[]),...deleted])],'test_labs_and_generated_fees_removed')
      assert.equal(check.orders.length,0);assert.equal(check.fees.length,0)
      await p.locator('.jian-cha-cz-layout').screenshot({path:path.join(root,'evidence/screenshots/after-cleanup.png')})
      stage('cleanup_passed',{deletedIds:deleted});result.verdict='passed';report.originalSaveScenario='passed_and_test_labs_cleaned';persist();return
    }
    if(!result.second){
    stage('open_existing_first_test_visit');await openFirst()
    result.firstLab=await addLab();await save(true);stage('first_visit_lab_saved',{order:result.firstLab})
    assert.equal((await read([result.firstLab],'first_saved')).orders.length,1)
    await list();await later();await p.getByRole('button',{name:'诊间挂号',exact:true}).first().click()
    const register=p.locator('.df-dialog:visible').filter({hasText:'门诊诊间挂号'}).first()
    const cardInput=register.getByPlaceholder('请输入就诊卡号或姓名');await cardInput.fill(card);await cardInput.press('Enter');await p.waitForTimeout(1200)
    assert.ok((await register.locator('input').evaluateAll(xs=>xs.map(x=>x.value))).includes(subject))
    await register.getByRole('button',{name:'挂号',exact:true}).click()
    await p.waitForFunction(first=>/\/mz_\d+\/menZhenBl/.test(location.pathname)&&!location.pathname.includes('/mz_'+first+'/'),first,{timeout:45000})
    await p.waitForTimeout(2200);result.second=await chart();assert.notEqual(result.second,first);stage('second_visit_registered',{visit:result.second})
    }else{
      stage('resume_existing_second_visit',{visit:result.second});await list()
      const rows=p.locator('tr').filter({hasText:subject}).filter({hasText:'已接诊'});assert.equal(await rows.count(),1,'Expected exactly the unfinished second test visit')
      await rows.first().dblclick();await p.waitForTimeout(2500);await chart(result.second)
    }
    await p.evaluate(()=>{const vm=window.__flow.diagnosis;vm.$el.setAttribute('data-flow-diagnosis','1');vm.$refs.dxTable.getInstance().editCell(0,'zhenDuanMc')})
    const input=p.locator('[data-flow-diagnosis] input[type=text]:visible').first();await input.fill('Z00');await input.press('ArrowDown');await p.waitForTimeout(500)
    await p.getByText('健康查体',{exact:true}).last().click();await p.keyboard.press('Enter')
    await p.evaluate(()=>window.__flow.diagnosis.$refs.dxTable.getInstance().cellValue(0,'faBingRq',new Date(2026,10,1)))
    const chief=await p.evaluate(async()=>{
      const c=window.__flow.main.$refs.curBingLiRef.$refs.bingLiCom
      await c.getCodeMap()
      const field=(c.codeMap||[]).find(f=>/主诉/.test(f.name||f.bingLiLbMc||''))
      if(!field)throw Error('Chief complaint field not found in active template: '+JSON.stringify((c.codeMap||[]).map(f=>({code:f.code,name:f.name}))))
      await c.bindBingLiFieldTextData([{code:field.code,name:field.name,bingLiNr:'自动化复测专用，健康查体，验证删除医嘱后保存。'}])
      const list=await window.__flow.main.$refs.curBingLiRef.getDataSource()
      return list.filter(x=>/主诉/.test(x.bingLiLbMc||'')).map(x=>({name:x.bingLiLbMc,text:x.bingLiNr}))
    })
    assert.ok(chief.length&&chief.every(x=>x.text),'Editor chief complaint did not bind');stage('second_visit_record_prepared',{chief})
    result.secondLab=await addLab();const beforeSave=result.saves.length;await save(false);assert.ok(result.saves.length>beforeSave);stage('both_visits_same_lab_saved',{firstLab:result.firstLab,secondLab:result.secondLab})
    const before=await read([result.firstLab,result.secondLab],'both_before_delete');assert.equal(before.orders.length,2)
    await openFirst();await removeLab(result.firstLab);const n=result.saves.length;await save(true);assert.ok(result.saves.length>n);const deletion=lastPayload
    const after=await read([result.firstLab,result.secondLab],'after_first_delete');assert.deepEqual(after.orders.map(x=>x.id),[result.secondLab]);assert.ok(after.fees.every(x=>x.order===result.secondLab))
    stage('delete_first_then_complete_passed')
    const replayPath='winbff-linchuangmz/menZhenBingLi/saveMenZhenBlReturnData?requestID='+crypto.randomUUID()
    await post(replayPath,deletion);stage('same_delete_payload_replay_passed')
    const replay=await read([result.firstLab,result.secondLab],'after_replayed_delete');assert.deepEqual(replay.orders.map(x=>x.id),[result.secondLab]);assert.deepEqual(replay.fees,after.fees)
    stage('second_visit_unchanged_after_repeat_delete')
    result.verdict='passed';report.originalSaveScenario='passed_ui_and_persistence';persist()
  }catch(e){result.verdict='failed';result.error=e.message;result.messages=await p.locator('[role=alert]:visible,.df-message:visible,.df-message-box:visible').evaluateAll(xs=>xs.map(e=>e.innerText));persist();throw e}
}
