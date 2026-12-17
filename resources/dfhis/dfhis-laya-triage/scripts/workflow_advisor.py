#!/usr/bin/env python3
"""Local, advisory-only Yunxiao/skill/log triage. Standard library only."""
from __future__ import annotations
import argparse
import hashlib
import html
import json
import math
import os
import re
import sqlite3
import tempfile
import time
import urllib.request
from pathlib import Path
from urllib.parse import urlsplit

VERSION = 'workflow-advisor-v1'
HERE = Path(__file__).resolve().parent
DOMAINS = {
 'outpatient': '门诊就诊、挂号、候诊、门诊处方和诊间流程',
 'inpatient': '住院、入出院、病区、护士站和床位流程',
 'orders': '医嘱项目维护、医嘱开立、检查检验申请和药房执行',
 'billing': '收费结算、退费、医保金额与费用计算',
 'records': '电子病历、护理记录、模板、文书、报卡和打印',
 'integration': '第三方接口、PACS、消息推送、外部系统集成',
 'platform': '账号权限、字典、公共参数、菜单与基础平台',
 'other': '跨多个领域、信息不足或不属于以上类别',
}
FAILURES = {
 'environment': '依赖、运行时版本、命令缺失或本机环境故障',
 'network': '网络、连接超时、服务不可达或访问鉴权失败',
 'compile': '编译、类型检查、语法或打包失败',
 'test': '测试断言不满足或用例失败',
 'runtime': '程序运行异常、页面报错或崩溃',
 'other': '无法仅从日志确定，需要进一步取证',
}
LESSONS = {
 'workflow': '归档、需求契约、交付评论或云效流转经验',
 'verification': '编译、测试、运行验证、部署和发版经验',
 'business': 'HIS业务口径、表字段、患者流程或业务代码经验',
 'ui': '视觉规范、布局和界面交互规范经验',
 'transient': '仅一次发生的临时状态，无稳定可复用结论',
 'other': '证据不足或归属不明确，需要主智能体判断',
}
TASKS = {'requirement': DOMAINS, 'failure': FAILURES, 'lesson': LESSONS}
QUESTIONS = {
 'requirement': '判断这项需求主要属于哪个业务领域，仅作为检索建议。跨域或不明确选other。',
 'failure': '根据错误证据判断故障类别；不能从日志证明时选other。',
 'lesson': '这条已提供的经验更适合归属哪个类别？不足以形成经验时选other。',
}
MANDATORY = ['yunxiao-requirement-archiver', 'his-evidence-prompt-guide']
RISK_PATTERNS = {
 'money': r'金额|收费|退费|结算|计费|医保',
 'patient_context': r'患者|病人|就诊|住院号',
 'shared_contract': r'Feign|DTO|df-his-api|共享接口|接口契约',
 'data_change': r'删[除数]|数据迁移|表结构|DDL|ALTER\s+TABLE',
 'external_integration': r'PACS|第三方|三方|SOAP|外部接口',
 'rendering': r'白屏|空白|崩溃|页面.*报错',
 'reopen': r'重打开|再次打开|测试打回|仍未解决|仍然.*问题',
}


def digest(obj):
 return hashlib.sha256(json.dumps(obj,ensure_ascii=False,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def atomic_json(path, obj):
 path=Path(path);path.parent.mkdir(parents=True,exist_ok=True)
 fd,tmp=tempfile.mkstemp(prefix='.'+path.name,dir=path.parent)
 try:
  with os.fdopen(fd,'w',encoding='utf-8') as f: json.dump(obj,f,ensure_ascii=False,indent=2,allow_nan=False)
  os.replace(tmp,path)
 finally:
  if os.path.exists(tmp): os.unlink(tmp)


def redact(text):
 """Best-effort minimization, not a guarantee of anonymous text; loopback only."""
 text=html.unescape(str(text)).replace('\\"','"')
 text=re.sub(r'(?is)<(script|style)\b[^>]*>.*?</\1>',' ',text)
 text=re.sub(r'<[^>]+>',' ',text)
 text=re.sub(r'(?i)\b(?:Bearer|Basic)\s+[^\s"\',;<>]+','[REDACTED_AUTH]',text)
 text=re.sub(r"(?i)((?:xingming|xingMing|bingrenxm|patient_name)\s*[\"']?\s*[:=]\s*)[\"']?[^\s,，;；\"'}]+[\"']?",r'\1[REDACTED]',text)
 text=re.sub(r'\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+','[REDACTED_JWT]',text)
 text=re.sub(r'(?i)((?:authorization|cookie|password|passwd|api[_-]?key|access[_-]?token|secret|密码|口令)\s*["\']?\s*[:=]\s*)[^\n,，;；}]+',r'\1[REDACTED]',text)
 text=re.sub(r'(?i)\b(?:https?|postgres(?:ql)?|mysql|redis)://[^\s/]+:[^\s/@]+@','[REDACTED_URL]@',text)
 text=re.sub(r'(?i)\bsk-[A-Za-z0-9_-]{12,}','[REDACTED_KEY]',text)
 text=re.sub(r'(?<!\d)\d{17}[\dXx](?!\w)','[REDACTED_ID]',text)
 text=re.sub(r'(?<!\d)1[3-9]\d{9}(?!\d)','[REDACTED_PHONE]',text)
 text=re.sub(r'[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}','[REDACTED_EMAIL]',text)
 text=re.sub(r'((?:患者姓名|病人姓名|姓名|身份证号|住院号|门诊号|病历号)\s*[:：=]\s*)[^\s,，;；"}]+',r'\1[REDACTED]',text)
 text=re.sub(r'\b(?:\d{1,3}\.){3}\d{1,3}\b','[REDACTED_IP]',text)
 return re.sub(r'\s+',' ',text).strip()


def sanitize(record,task='requirement'):
 allowed=('title','description','module') if task=='requirement' else ('title','text')
 result={k:redact(record[k]) for k in allowed if isinstance(record.get(k),str)}
 # ID never enters the model. Reject duplicates at the caller.
 ident=str(record.get('id',''))
 if not re.fullmatch(r'[A-Za-z0-9_.:-]{1,100}',ident): raise ValueError('invalid_id')
 if not any(result.values()): raise ValueError('empty_input')
 result['id']=ident
 return result


def archive_record(directory):
 directory=Path(directory)
 if not re.fullmatch(r'(DFHIS|ORIGIN)-\d+',directory.name): raise ValueError('invalid_archive_name')
 title=''
 f=directory/'requirement.md'
 if f.is_file():
  with f.open(encoding='utf-8') as stream: title=stream.readline().strip().lstrip('# ').removeprefix(directory.name).strip()
 f=directory/'description.md'
 description=f.read_text(encoding='utf-8') if f.is_file() else ''
 try:
  value=json.loads(description)
  if isinstance(value,dict): description=value.get('htmlValue','')
  elif isinstance(value,str): description=value
  else: description=''
 except json.JSONDecodeError: pass
 return sanitize({'id':directory.name,'title':title,'description':description})


def load_catalog(root):
 result=[]
 for f in sorted(Path(root).glob('*/SKILL.md')):
  if not f.parent.name.startswith(('dfhis-','his-','yunxiao-','requirement-','ui-spec','skill-memory','ygt')): continue
  txt=f.read_text(encoding='utf-8')
  front=txt.split('---',2)[1] if txt.startswith('---') else ''
  match=re.search(r'(?ms)^description:\s*(.*?)(?=\n[A-Za-z_-]+:|\Z)',front)
  desc=match.group(1).strip() if match else ''
  result.append({'name':f.parent.name,'description':desc,'sha256':hashlib.sha256(f.read_bytes()).hexdigest()})
 return result


def tokens(text):
 text=re.sub(r'【[^】]*(?:医院|人民|医共体|分支)[^】]*】', ' ', text)
 for phrase in ('需求或问题描述','修改要求','相关截图','提出科室/角色','相关材料','注意事项','目标','用于','设计','修改','评审','诊断','需求','问题','相关','需要','人民医院','医院','是否','可以','能够','显示','用户','支持','当前','默认','之后','时候'):
  text=text.replace(phrase,' ')
 text=re.sub(r'\b(?:DFHIS|ORIGIN)-\d+\b',' ',text,flags=re.I)
 return set(re.findall(r'[a-z][a-z0-9_-]{2,}',text.lower())) | {s[i:i+n] for s in re.findall(r'[\u4e00-\u9fff]+',text) for n in (2,3,4) for i in range(len(s)-n+1)}


def candidates(record,catalog,limit=6):
 query=tokens((record.get('description','')+' '+record.get('text',''))[:1500])
 title=tokens(record.get('title',''))
 docs=[tokens(r['description']+' '+r['name']) for r in catalog]
 freq={t:sum(t in d for d in docs) for t in query|title}
 average=sum(map(len,docs))/max(1,len(docs))
 ranked=[]
 for row,terms in zip(catalog,docs):
  if row['name'] in MANDATORY or row['name'] in ('dfhis-laya-triage','skill-memory','requirement-quality-audit'): continue
  hits=terms & (query|title)
  score=sum((5 if t in title else 1)*math.log(1+len(docs)/(1+freq[t])) for t in hits)/(0.25+0.75*len(terms)/max(1,average))
  if score:
   ranked.append({'name':row['name'],'score':round(score,3),'matched_terms':sorted(hits,key=lambda t:(-len(t),t))[:6],'source':'local_skill_description'})
 return sorted(ranked,key=lambda r:(-r['score'],r['name']))[:limit]


def validate_answer(answer,labels):
 if not isinstance(answer,dict): raise ValueError('missing_answer')
 label=answer.get('choice');conf=answer.get('confidence')
 if label not in labels: raise ValueError('invalid_label')
 if isinstance(conf,bool) or not isinstance(conf,(int,float)) or not math.isfinite(conf) or not 0<=conf<=1: raise ValueError('invalid_confidence')
 return {'label':label,'confidence':conf}


def local_endpoint(base):
 u=urlsplit(base)
 if u.scheme not in ('http','https') or u.hostname not in ('127.0.0.1','localhost','::1') or u.username or u.password or u.query or u.fragment:
  raise ValueError('loopback_endpoint_required')
 return base.rstrip('/')


def post(base,payload,timeout):
 req=urllib.request.Request(base+'/decide/batch',data=json.dumps(payload).encode(),headers={'Content-Type':'application/json'})
 # Ignore proxy environment for local input; redirects are explicitly disabled.
 class NoRedirect(urllib.request.HTTPRedirectHandler):
  def redirect_request(self,*args,**kwargs): return None
 opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),NoRedirect())
 with opener.open(req,timeout=timeout) as r: return json.load(r)


def run(records,task,catalog,base,cache_path=None,model_revision='unversioned',offline=False,timeout=15,batch_size=16):
 if task not in TASKS: raise ValueError('invalid_task')
 base=local_endpoint(base)
 records=[sanitize(r,task) for r in records]
 ids=[r['id'] for r in records]
 if len(ids)!=len(set(ids)): raise ValueError('duplicate_id')
 questions={'category':{'type':'choice','instructions':QUESTIONS[task],'criteria':TASKS[task]}}
 states=['\n'.join(f'{k}: {v}' for k,v in r.items() if k!='id')[:4000] for r in records]
 signature=digest({'version':VERSION,'implementation_sha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),'questions':questions,'model':'multilingual','revision':model_revision,'base':base,'max_chars':4000})
 # No persistent inference reuse without an operator-supplied checkpoint revision.
 db=None
 if cache_path and model_revision!='unversioned' and not offline:
  Path(cache_path).parent.mkdir(parents=True,exist_ok=True)
  db=sqlite3.connect(cache_path,timeout=10)
  db.execute('CREATE TABLE IF NOT EXISTS results (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
 keys=[digest([signature,s]) for s in states];answers={};origins={};errors={}
 unique={k:s for k,s in zip(keys,states)}
 for key in unique:
  if db:
   row=db.execute('SELECT value FROM results WHERE key=?',(key,)).fetchone()
   if row:
    try:
     value=json.loads(row[0]);answers[key]=validate_answer({'choice':value['label'],'confidence':value['confidence']},TASKS[task]);origins[key]='cache'
    except (ValueError,KeyError,TypeError): pass
 pending=[k for k in unique if k not in answers]
 started=time.monotonic();calls=0;broken=False
 for pos in range(0,len(pending),batch_size):
  block=pending[pos:pos+batch_size]
  if offline or broken:
   for key in block: errors[key]='offline' if offline else 'circuit_open'
   continue
  try:
   calls+=1
   response=post(base,{'states':[unique[k] for k in block],'model':'multilingual','questions':questions,'chunk':16,'amp':False},timeout)
   rows=response.get('results')
   if not isinstance(rows,list) or len(rows)!=len(block): raise ValueError('response_count_mismatch')
   valid=[validate_answer(row.get('answers',{}).get('category'),TASKS[task]) for row in rows]
   for key,answer in zip(block,valid):
    answers[key]=answer;origins[key]='laya'
    if db: db.execute('INSERT OR REPLACE INTO results VALUES (?,?)',(key,json.dumps(answer)))
   if db: db.commit()
  except Exception as exc:
   # Do not serialize response bodies, input, endpoint secrets or exception messages.
   for key in block: errors[key]='service_or_schema_error:'+type(exc).__name__
   broken=True
 if db: db.close()
 outputs=[]
 for record,key,state in zip(records,keys,states):
  text=' '.join(v for k,v in record.items() if k!='id')
  answer=answers.get(key)
  risks=[name for name,pattern in RISK_PATTERNS.items() if re.search(pattern,text,re.I)] if task=='requirement' else []
  entry={'id':record['id'],'schema_version':VERSION,'task':task,'mode':'advisory','auto_allowed':False,
   'decision_status':'retrieval_only' if offline else ('needs_agent_review' if answer else 'fallback'),'prediction':answer,
   'prediction_source':origins.get(key,'none'),'prediction_usage':'shadow_only','error':errors.get(key),
   'input_sha256':digest(record),'content_sha256':digest(state),'inference_signature':signature,'catalog_sha256':digest(catalog),
   'mandatory_skills':MANDATORY if task=='requirement' else [],
   'candidate_skills':candidates(record,catalog),'risk_signals':risks,
   'repository_hints':sorted(set(re.findall(r'\bdf-(?:web|mic|agg|sapi|his-api)[A-Za-z0-9_-]*',text))),
   'truncated':len('\n'.join(f'{k}: {v}' for k,v in record.items() if k!='id'))>4000,
   'evidence_boundary':'Suggestions only; verify current code, attachments and comments. No acceptance or permission decision.'}
  outputs.append(entry)
 return outputs,{'count':len(outputs),'unique_inputs':len(unique),'requests':calls,'cache_hits':sum(o['prediction_source']=='cache' for o in outputs),'fallback':sum(o['decision_status']=='fallback' for o in outputs),'retrieval_only':sum(o['decision_status']=='retrieval_only' for o in outputs),'wall_s':round(time.monotonic()-started,3),'auto_allowed':False,'model_revision':model_revision}


def main():
 ap=argparse.ArgumentParser(description=__doc__)
 src=ap.add_mutually_exclusive_group(required=True)
 src.add_argument('--archive');src.add_argument('--archive-root');src.add_argument('--input')
 ap.add_argument('--task',choices=TASKS,default='requirement')
 ap.add_argument('--skills-root',default=str(HERE.parent.parent))
 ap.add_argument('--out',required=True,help='Output directory; existing source archives are never changed')
 ap.add_argument('--base-url',default=os.environ.get('LAYA_BASE','http://127.0.0.1:8760'))
 ap.add_argument('--model-revision',default=os.environ.get('LAYA_MODEL_REVISION','unversioned'))
 ap.add_argument('--cache');ap.add_argument('--offline',action='store_true');ap.add_argument('--timeout',type=float,default=15)
 ap.add_argument('--limit',type=int);ap.add_argument('--batch-size',type=int,default=16)
 args=ap.parse_args()
 if args.timeout<=0 or args.batch_size<1 or args.batch_size>64 or (args.limit is not None and args.limit<1): ap.error('invalid bounds')
 if args.task!='requirement' and (args.archive or args.archive_root): ap.error('archives support requirement task only')
 skipped=[]
 if args.archive or args.archive_root:
  dirs=[Path(args.archive)] if args.archive else sorted(p for p in Path(args.archive_root).iterdir() if p.is_dir() and re.fullmatch(r'(DFHIS|ORIGIN)-\d+',p.name))
  if args.limit: dirs=dirs[:args.limit]
  records=[]
  for d in dirs:
   try: records.append(archive_record(d))
   except (ValueError,OSError) as e: skipped.append({'id':d.name,'reason':type(e).__name__})
 else:
  records=[json.loads(line) for line in Path(args.input).read_text().splitlines() if line.strip()]
  if args.limit: records=records[:args.limit]
 rows,summary=run(records,args.task,load_catalog(args.skills_root),args.base_url,args.cache,args.model_revision,args.offline,args.timeout,args.batch_size)
 out=Path(args.out);out.mkdir(parents=True,exist_ok=True)
 atomic_json(out/'advice.json',rows);summary['skipped']=skipped
 atomic_json(out/'summary.json',summary)
 print(json.dumps(summary,ensure_ascii=False))
 return 0

if __name__=='__main__': raise SystemExit(main())
