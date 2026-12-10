import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const profile=JSON.parse(await readFile(path.join(here,'../references/company-environment/local-15-3-release-profile.json'),'utf8'));
const action=process.argv[2]||'inspect',args=process.argv.slice(3);
const option=name=>{const i=args.indexOf(name);return i<0?'':args[i+1]||'';};
if(!['inspect','check','execute','task'].includes(action))throw Error('Supported actions: inspect, check, execute, task. Shared Jenkins changes require a separately authorized operation.');
let credential;
if(process.platform==='win32'){
 const encrypted=await readFile(path.join(homedir(),profile.credentialRelativePath));
 const decryptScript="Add-Type -AssemblyName System.Security; $qcBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $qcPlain=[Security.Cryptography.ProtectedData]::Unprotect($qcBytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::OutputEncoding=[Text.UTF8Encoding]::new(); [Console]::Write([Text.Encoding]::UTF8.GetString($qcPlain))";
 const result=spawnSync('powershell.exe',['-NoProfile','-Command',decryptScript],{input:encrypted.toString('base64'),encoding:'utf8',windowsHide:true});
 if(result.status!==0)throw Error('Cannot decrypt this Windows user credential; provide credentials on this machine.');
 credential=JSON.parse(result.stdout);
}else{
 credential=JSON.parse(await readFile(path.join(homedir(),profile.credentialRelativePath.replace(/\.dpapi$/,'.json')),'utf8'));
}
if(credential.baseUrl!==profile.baseUrl)throw Error('Credential target mismatch');
const login=await fetch(profile.baseUrl+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:credential.username,password:credential.password}),signal:AbortSignal.timeout(15000)});
if(!login.ok)throw Error('Login HTTP '+login.status+'; no mutation requested.');
credential.password=null;
const cookie=login.headers.getSetCookie().map(x=>x.split(';')[0]).join('; ');
async function request(route,options={}){const r=await fetch(profile.baseUrl+route,{...options,headers:{Cookie:cookie,...options.headers},signal:AbortSignal.timeout(20000)});if(!r.ok)throw Error('HTTP '+r.status+' '+route);return r;}
const json=async route=>(await request(route)).json();
const defaults=await json('/api/defaults');
for(const key of ['branch','uploadDir','jenkinsBaseUrl','opsBaseUrl'])if(defaults[key]!==profile[key])throw Error('Live target differs from 15.3 profile: '+key+'; inspect and confirm, do not force defaults.');
const stateFile=option('--state');
let state=stateFile?JSON.parse(await readFile(stateFile,'utf8').catch(()=>'{}')):{};
async function save(){if(!stateFile)return;await mkdir(path.dirname(path.resolve(stateFile)),{recursive:true});await writeFile(stateFile,JSON.stringify(state,null,2));}
const runtime=await json('/api/runtime/status');
if(action==='inspect'){console.log(JSON.stringify({environment:profile.environment,defaults,runtime,services:await json('/api/services')},null,2));}
else if(action==='task'){
 const id=option('--id')||state.taskId;if(!id)throw Error('Task ID required');
 const response=await request('/api/events/'+encodeURIComponent(id));
 const reader=response.body.getReader();let raw='';const timer=setTimeout(()=>reader.cancel(),3000);
 try{while(raw.length<1500000){const c=await reader.read();if(c.done)break;raw+=new TextDecoder().decode(c.value);}}finally{clearTimeout(timer);await reader.cancel().catch(()=>{});}
 const events=raw.split('\n').filter(l=>l.startsWith('data: ')).flatMap(l=>{try{return [JSON.parse(l.slice(6))];}catch{return [];}});
 state.taskId=id;state.events=events;state.lastCursor=Math.max(0,...events.map(e=>e.sequence||0));state.done=events.findLast(e=>e.type==='done')||null;state.updatedAt=new Date().toISOString();await save();
 console.log(JSON.stringify({taskId:id,runtime,nextCursor:state.lastCursor,done:state.done,events:events.filter(e=>e.sequence>Number(option('--after')||0))},null,2));
}
else {
 if(!stateFile)throw Error('--state is required to persist the task receipt');
 if(state.taskId||state.phase==='requesting'||state.phase==='unknown')throw Error('Existing or uncertain request: inspect its task/runtime; use a new state file only for an authorized new request.');
 if(runtime.activeRun)throw Error('Another shared task is active: '+runtime.activeRun.id+'; wait without interrupting it.');
 if(action==='execute'&&(!args.includes('--allow-mutations')||option('--confirmation')!=='BUILD'))throw Error('Execution requires fresh user authorization, --allow-mutations and --confirmation BUILD');
 const names=option('--services').split(',').map(x=>x.trim()).filter(Boolean);if(!names.length)throw Error('Explicit service scope required');
 const available=await json('/api/services');const selected=names.map(n=>{const value=n.endsWith('-2sftp')?n:n+'-2sftp';if(available.filter(x=>x.value===value).length!==1)throw Error('Missing/ambiguous service '+n);return value;});
 const body={serviceNames:[...new Set(selected)],branch:profile.branch,uploadDir:profile.uploadDir,autoBuild:action==='execute',buildConfirmation:action==='execute'?'BUILD':''};
 state={environment:profile.environment,action,input:body,phase:'requesting',requestedAt:new Date().toISOString()};await save();
 try{const receipt=await(await request('/api/run',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})).json();if(!receipt.id)throw Error('Task receipt missing');state.taskId=receipt.id;state.phase='accepted';await save();console.log(JSON.stringify({accepted:true,taskId:state.taskId,scope:body.serviceNames,branch:body.branch,uploadDir:body.uploadDir,automaticOps:defaults.automation},null,2));}
 catch(e){state.phase='unknown';state.error=e.message;await save();throw e;}
}
