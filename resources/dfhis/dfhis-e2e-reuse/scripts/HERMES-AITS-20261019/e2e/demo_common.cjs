const fs = require('fs');
const BASE = 'http://192.168.199.101:8015';
async function login(context, system) {
  // Adapted from independently verified bot2-000026, with current assertions.
  const p = await context.newPage();
  await p.goto(BASE+'/', {waitUntil:'domcontentloaded', timeout:60000});
  await p.getByPlaceholder('请输入账户/账号').fill('DBA');
  await p.getByPlaceholder('请输入您的密码').fill(process.env.E2E_PASSWORD);
  await p.getByPlaceholder('请选择系统').click();
  const item=p.locator('.el-select-dropdown:visible li, .applicationPop .app-item:visible').filter({hasText:system}).first();
  await item.waitFor({state:'visible',timeout:20000}); await item.click();
  await p.getByRole('button',{name:/登\s*录/}).click();
  await p.waitForTimeout(12000);
  const dialog=p.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible').filter({hasText:'选择科室'}).first();
  if(await dialog.isVisible()) { await dialog.getByRole('button',{name:/确\s*定/}).last().click(); await p.waitForTimeout(2000); }
  if(!p.url().includes('/apps/')) throw Error('Login did not enter an application');
  const state=await p.evaluate(()=>({ss:Object.fromEntries(Object.entries(sessionStorage)),ls:Object.fromEntries(Object.entries(localStorage))}));
  const loginVideo=p.video();await p.close();
  if(loginVideo){const clip=await loginVideo.path();if(fs.existsSync(clip))fs.unlinkSync(clip);}
  return state; // State remains in memory; never logged or serialized.
}
async function operationPage(context,state,url) {
  const p=await context.newPage();
  await p.addInitScript(({ss,ls,origin})=>{if(location.origin!==origin)return;for(const [k,v] of Object.entries(ss))sessionStorage.setItem(k,v);for(const [k,v] of Object.entries(ls))localStorage.setItem(k,v);},{...state,origin:BASE});
  await p.goto(url,{waitUntil:'domcontentloaded',timeout:60000});
  await p.waitForTimeout(6000);
  if(await p.getByPlaceholder('请输入您的密码').isVisible().catch(()=>false)) throw Error('Operation page lost login context');
  return p;
}
module.exports={BASE,login,operationPage};
