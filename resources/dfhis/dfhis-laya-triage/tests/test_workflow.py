import importlib.util
import contextlib
import io
import subprocess
import json
import math
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
import workflow_advisor as a
import evaluate_advice as e
import sqlite3
import review_store
import triage
import llm_bridge
import sync_workflow_pack as sync

class WorkflowTests(unittest.TestCase):
 def sample(self): return [{'id':'DFHIS-1','title':'门诊挂号显示转诊科室','description':'挂号列表显示最后一次转诊的科室'}]
 def response(self,payload): return {'results':[{'answers':{'category':{'choice':'outpatient','confidence':0.9}}} for _ in payload['states']]}
 def test_review_store_keeps_history_exports_latest(self):
  db=sqlite3.connect(':memory:')
  advice={'id':'x','task':'requirement','input_sha256':'one','content_sha256':'same'}
  review_store.record(db,advice,'outpatient','agent','evidence.md','family','calibration')
  review_store.record(db,advice,'orders','human','review.md','family','calibration')
  self.assertEqual(db.execute('select count(*) from reviews').fetchone()[0],2)
  rows=review_store.export(db,'requirement');self.assertEqual(len(rows),1);self.assertEqual(rows[0]['label'],'orders')
  db.close()
 def test_legacy_missing_and_invalid_gate(self):
  with tempfile.TemporaryDirectory() as td:
   root=Path(td);(root/'input.jsonl').write_text(json.dumps({'id':'x','text':'error'})+'\n')
   (root/'questions.json').write_text(json.dumps({'category':{'type':'choice','criteria':{'a':'a','b':'b'}}}))
   for gate in (None,{'noul':float('nan')},{'noul':'oops'}):
    answers={'category':{'choice':'a','confidence':0.99}}
    if gate is not None:answers['guard']=gate
    argv=['triage.py','--input',str(root/'input.jsonl'),'--questions',str(root/'questions.json'),'--gate-field','guard','--out',str(root/'out')]
    with patch.object(sys,'argv',argv),patch.object(triage,'call_ok',return_value=({'results':[{'answers':answers}]},None)),contextlib.redirect_stdout(io.StringIO()):triage.main()
    self.assertEqual((root/'out/auto.jsonl').read_text(),'')
    self.assertIn('escalate',(root/'out/escalate.jsonl').read_text())
 def test_bridge_cache_configuration_change(self):
  with tempfile.TemporaryDirectory() as td:
   p=Path(td);(p/'escalate.jsonl').write_text(json.dumps({'id':'x','text':'empty field','laya':{'category':{'choice':'a','confidence':0.4}}})+'\n')
   hits=[]
   for extra in ([],[],['--model-fast','different'],['--base-url','http://localhost:1234'],['--context-revision','new-code']):
    result=subprocess.run([sys.executable,'-B',str(Path(llm_bridge.__file__)),'--dir',td,'--provider','mock','--labels','a,b',*extra],capture_output=True,text=True)
    self.assertEqual(result.returncode,0)
    hits.append(json.loads((p/'llm_bridge_report.json').read_text())['answered_by_cache'])
   self.assertEqual(hits,[0,1,0,0,0])
 def test_bridge_noncontiguous_indices(self):
  _,prompt=llm_bridge.build_prompt([{'_gi':2,'text':'a'},{'_gi':7,'text':'b'}],['a','b'])
  self.assertTrue(prompt.startswith('2|'));self.assertIn('\n7|',prompt)
 def test_sync_preserves_divergence(self):
  with tempfile.TemporaryDirectory() as td:
   root=Path(td);src=root/'source';dst=root/'target';rel='dfhis-laya-triage/SKILL.md'
   for path,body in ((src/rel,'new'),(dst/rel,'local edits')):
    path.parent.mkdir(parents=True,exist_ok=True);path.write_text(body)
   rows=sync.sync(src,[dst],[rel],{rel:'old-hash'},root/'backup',True)
   self.assertEqual(rows[0]['status'],'conflict');self.assertEqual((dst/rel).read_text(),'local edits')
 def test_sync_backup_and_apply(self):
  with tempfile.TemporaryDirectory() as td:
   root=Path(td);src=root/'source';dst=root/'target';rel='dfhis-laya-triage/SKILL.md'
   for path,body in ((src/rel,'new'),(dst/rel,'old')):
    path.parent.mkdir(parents=True,exist_ok=True);path.write_text(body)
   old=sync.sha(dst/rel);rows=sync.sync(src,[dst],[rel],{rel:old},root/'backup',True)
   self.assertEqual((dst/rel).read_text(),'new');self.assertEqual(rows[0]['status'],'copied')
   self.assertEqual(next((root/'backup').rglob('SKILL.md')).read_text(),'old')
 def test_allowlist(self):
  r=self.sample()[0]|{'truth':'secret-answer','token':'credential','rationale':'answer','meta':{'password':'p'}}
  self.assertEqual(a.sanitize(r),self.sample()[0])
 def test_redaction(self):
  text='Authorization: Bearer ABCDEF password=abc; 患者姓名：张三，身份证号：123456789012345678，电话13812345678 test@example.com'
  result=a.redact(text)
  for secret in ('ABCDEF','abc','张三','123456789012345678','13812345678','test@example.com'): self.assertNotIn(secret,result)
 def test_json_description_extract(self):
  with tempfile.TemporaryDirectory() as td:
   p=Path(td)/'DFHIS-1';p.mkdir();(p/'description.md').write_text(json.dumps({'htmlValue':'挂号列表','jsonMLValue':['must-not-appear']}));(p/'requirement.md').write_text('# DFHIS-1 挂号\n- Assignee: hidden')
   r=a.archive_record(p);self.assertEqual(r['description'],'挂号列表');self.assertNotIn('hidden',str(r))
 def test_loopback_only(self):
  for url in ('http://example.com','http://127.0.0.1@evil.test','http://localhost?key=abc','file:///tmp/a'):
   with self.assertRaises(ValueError):a.local_endpoint(url)
 def test_offline_keeps_mandatory(self):
  rows,s=a.run(self.sample(),'requirement',[],'http://127.0.0.1',offline=True)
  self.assertEqual(rows[0]['mandatory_skills'],a.MANDATORY);self.assertFalse(rows[0]['auto_allowed']);self.assertEqual(s['requests'],0)
 def test_high_confidence_never_auto(self):
  with patch.object(a,'post',side_effect=lambda b,p,t:self.response(p)):
   rows,s=a.run(self.sample(),'requirement',[],'http://127.0.0.1')
  self.assertFalse(rows[0]['auto_allowed']);self.assertEqual(rows[0]['decision_status'],'needs_agent_review')
 def test_bad_answer(self):
  for conf in (float('nan'),float('inf'),True,-1,1.1,'0.9',None):
   with self.assertRaises(ValueError):a.validate_answer({'choice':'outpatient','confidence':conf},a.DOMAINS)
  with self.assertRaises(ValueError):a.validate_answer({'choice':'invented','confidence':1},a.DOMAINS)
 def test_count_mismatch_fallback(self):
  with patch.object(a,'post',return_value={'results':[]}):
   rows,s=a.run(self.sample(),'requirement',[],'http://127.0.0.1')
  self.assertEqual(s['fallback'],1);self.assertIsNone(rows[0]['prediction'])
 def test_circuit_breaker(self):
  records=[self.sample()[0]|{'id':f'DFHIS-{n}','title':f'场景{n}'} for n in range(5)]
  with patch.object(a,'post',side_effect=TimeoutError('secret body')) as post:
   rows,s=a.run(records,'requirement',[],'http://127.0.0.1',batch_size=1)
  self.assertEqual(post.call_count,1);self.assertEqual(s['fallback'],5);self.assertNotIn('secret body',str(rows))
 def test_duplicates_rejected(self):
  with self.assertRaises(ValueError):a.run(self.sample()*2,'requirement',[],'http://127.0.0.1',offline=True)
 def test_dedup_preserves_identity(self):
  records=self.sample()+[self.sample()[0]|{'id':'DFHIS-2'}]
  with patch.object(a,'post',side_effect=lambda b,p,t:self.response(p)) as post:
   rows,s=a.run(records,'requirement',[],'http://127.0.0.1')
  self.assertEqual(len(post.call_args.args[1]['states']),1);self.assertEqual([r['id'] for r in rows],['DFHIS-1','DFHIS-2'])
 def test_revision_invalidates_cache(self):
  with tempfile.TemporaryDirectory() as td,patch.object(a,'post',side_effect=lambda b,p,t:self.response(p)) as post:
   p=Path(td)/'cache.sqlite'
   for rev in ('sha1','sha1','sha2'):
    rows,s=a.run(self.sample(),'requirement',[],'http://127.0.0.1',p,rev)
   self.assertEqual(post.call_count,2)
 def test_unversioned_disables_persistent_cache(self):
  with tempfile.TemporaryDirectory() as td,patch.object(a,'post',side_effect=lambda b,p,t:self.response(p)) as post:
   p=Path(td)/'cache.sqlite'
   for _ in range(2):a.run(self.sample(),'requirement',[],'http://127.0.0.1',p)
   self.assertFalse(p.exists());self.assertEqual(post.call_count,2)
 def test_legacy_invalid_conf_escalates(self):
  for value in (None,float('nan'),float('inf'),True,'0.9'):
   self.assertEqual(triage.decide_route(value,0.6)[0],'escalate')
 def test_evaluation_missing_is_not_success(self):
  t=[{'id':'x','label':'billing','reviewer':'agent','evidence':'fixture','group':'g','split':'test'}]
  report=e.evaluate([],t,'requirement');self.assertEqual(report['accuracy'],0);self.assertEqual(report['missing_predictions'],['x'])
 def test_evaluation_rejects_split_leak(self):
  t=[{'id':str(n),'label':'billing','reviewer':'agent','evidence':'fixture','group':'same','split':s} for n,s in enumerate(('calibration','test'))]
  with self.assertRaises(ValueError):e.evaluate([],t,'requirement')
 def test_evaluation_requires_evidence(self):
  with self.assertRaises(ValueError):e.evaluate([],[{'id':'x','label':'billing'}],'requirement')

if __name__=='__main__':unittest.main()
