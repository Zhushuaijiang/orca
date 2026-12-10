#!/usr/bin/env python3
"""Evaluate independently reviewed labels; report unknown coverage without inventing truth."""
import argparse
import collections
import json
from pathlib import Path
from workflow_advisor import TASKS,atomic_json


def evaluate(rows,truth,task):
 ids=[r['id'] for r in rows];tids=[r['id'] for r in truth]
 if len(ids)!=len(set(ids)) or len(tids)!=len(set(tids)): raise ValueError('duplicate_id')
 predictions={r['id']:r for r in rows};confusion=collections.Counter();counts=collections.Counter();correct=collections.Counter();missing=[];thresholds=[]
 seen_groups={};seen_inputs={}
 for t in truth:
  if not t.get('reviewer') or not t.get('evidence') or not t.get('group') or t.get('split') not in ('calibration','test'): raise ValueError('unreviewed_or_ungrouped_truth')
  if t['label'] not in TASKS[task]: raise ValueError('unknown_truth_label')
  for key,registry in ((t['group'],seen_groups),(t.get('content_sha256') or predictions.get(t['id'],{}).get('content_sha256'),seen_inputs)):
   if key and key in registry and registry[key]!=t['split']: raise ValueError('split_leakage')
   if key: registry[key]=t['split']
  p=predictions.get(t['id'])
  if p and t.get('input_sha256') and p['input_sha256']!=t['input_sha256']: raise ValueError('stale_truth_input')
  if not p or not p.get('prediction'): missing.append(t['id'])
  label=(p.get('prediction') or {}).get('label','missing') if p else 'missing'
  counts[t['label']]+=1;confusion[(t['label'],label)]+=1
  if label==t['label']: correct[label]+=1
 for split in ('calibration','test'):
  subset=[t for t in truth if t['split']==split]
  for threshold in (0,0.5,0.6,0.7,0.8,0.9,0.95):
   accepted=[t for t in subset if (predictions.get(t['id'],{}).get('prediction') or {}).get('confidence',-1)>=threshold]
   hits=sum(predictions[t['id']]['prediction']['label']==t['label'] for t in accepted)
   thresholds.append({'split':split,'threshold':threshold,'n':len(accepted),'coverage':len(accepted)/len(subset) if subset else None,'accuracy':hits/len(accepted) if accepted else None})
 return {'task':task,'reviewed_count':len(truth),'predicted_count':len(rows),'unlabelled_count':len(set(ids)-set(tids)),
 'accuracy':sum(correct.values())/len(truth) if truth else None,'missing_predictions':missing,
 'per_class':{k:{'n':counts[k],'recall':correct[k]/counts[k] if counts[k] else None} for k in TASKS[task]},
 'confusion':[{'truth':a,'prediction':b,'n':n} for (a,b),n in sorted(confusion.items())],
 'thresholds':thresholds,'auto_allowed':False,'note':'Diagnostic report only. Threshold selection uses calibration; test is an independent estimate. No automatic enablement.'}


def main():
 ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('--advice',required=True);ap.add_argument('--truth',required=True);ap.add_argument('--task',choices=TASKS,default='requirement');ap.add_argument('--out',required=True);a=ap.parse_args()
 rows=json.loads(Path(a.advice).read_text());truth=[json.loads(s) for s in Path(a.truth).read_text().splitlines() if s.strip()]
 result=evaluate(rows,truth,a.task);atomic_json(a.out,result);print(json.dumps({'reviewed':result['reviewed_count'],'accuracy':result['accuracy'],'auto_allowed':False}))
if __name__=='__main__':main()
