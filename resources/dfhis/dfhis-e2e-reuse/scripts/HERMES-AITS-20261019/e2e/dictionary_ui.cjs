// Real-UI helpers. No navigation guesses, credentials, DOM rewriting or business writes.
function strictCheck(checks,name,predicate,evidence){
 if(typeof predicate!=='boolean'){checks.push({name,status:'failed',evidence:{reason:'non_boolean_predicate',type:typeof predicate}});throw new TypeError(name+': expected boolean comparison');}
 checks.push({name,status:predicate?'passed':'failed',evidence});if(!predicate)throw new Error(name);
}
async function visibleRowAction(page,cell){
 await cell.waitFor({state:'visible',timeout:10000});await cell.scrollIntoViewIfNeeded();const box=await cell.boundingBox();
 if(!box)throw Error('Target record cell has no visible bounds');
 const buttons=page.locator('.df-button-list button').filter({visible:true});const n=await buttons.count();
 if(n>100)throw Error('Too many action nodes; scope target table first');
 const candidates=[];
 for(let i=0;i<n;i++){const v=await buttons.nth(i).boundingBox();if(v&&Math.abs(v.y+v.height/2-box.y-box.height/2)<8&&v.x<box.x)candidates.push(i);}
 if(candidates.length!==1)throw Error('Same-row visible action is not unique: '+candidates.length);
 return buttons.nth(candidates[0]);
}
async function exactField(page,label){
 const escaped=label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const text=new RegExp('^[\\s*＊]*'+escaped+'[\\s:：]*$');
 const item=page.locator('.df-form-item').filter({has:page.locator('.df-form-item__label').filter({hasText:text})}).filter({visible:true});
 if(await item.count()!==1)throw Error('Field label is not unique: '+label);
 const input=item.locator('input').filter({visible:true});if(await input.count()!==1)throw Error('Field input is not unique: '+label);
 return input;
}
async function dismissNotices(page){
 let handled=0;
 for(let i=0;i<8;i++){const later=page.getByRole('button',{name:'稍后',exact:true}).filter({visible:true});if(!await later.count())break;await later.first().click();handled++;await page.waitForTimeout(200);}
 return handled;
}
async function cancelPreview(page){
 const cancel=page.getByRole('button',{name:/^取\s*消$/}).filter({visible:true});if(await cancel.count()!==1)throw Error('Cancel button is not unique');
 await cancel.scrollIntoViewIfNeeded();await cancel.click();
 const prompt=page.getByText('离开页面会丢失当前编辑的内容，确定要离开吗？',{exact:true});await prompt.waitFor({state:'visible',timeout:5000}).catch(()=>{});
 const shown=await prompt.isVisible().catch(()=>false);
 if(shown){const confirm=page.getByRole('button',{name:/^确\s*定$/}).filter({visible:true});if(await confirm.count()!==1)throw Error('Leave confirmation is not unique');await confirm.click();}
 const back=page.getByRole('button',{name:'返回列表',exact:true});await back.waitFor({state:'hidden',timeout:10000});
 return {confirmation_shown:shown,editor_closed:!(await back.isVisible().catch(()=>false))};
}
module.exports={strictCheck,visibleRowAction,exactField,dismissNotices,cancelPreview};
