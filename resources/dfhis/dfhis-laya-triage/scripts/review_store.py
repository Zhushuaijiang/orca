#!/usr/bin/env python3
"""Store explicit agent/human corrections separately from model inputs; export reviewed truth."""
import argparse
import json
import os
import sqlite3
import tempfile
from pathlib import Path
from workflow_advisor import TASKS


def record(db, advice, label, reviewer, evidence, group, split):
 if label not in TASKS[advice['task']]: raise ValueError('unknown_review_label')
 if not all((reviewer.strip(),evidence.strip(),group.strip())) or split not in ('calibration','test'): raise ValueError('incomplete_review')
 row={'id':advice['id'],'label':label,'task':advice['task'],'reviewer':reviewer,'evidence':evidence,'group':group,'split':split,
      'input_sha256':advice['input_sha256'],'content_sha256':advice.get('content_sha256'),
      'prediction':advice.get('prediction'),'inference_signature':advice.get('inference_signature')}
 db.execute('CREATE TABLE IF NOT EXISTS reviews (seq INTEGER PRIMARY KEY, item_id TEXT NOT NULL, task TEXT NOT NULL, body TEXT NOT NULL)')
 db.execute('INSERT INTO reviews (item_id,task,body) VALUES (?,?,?)',(row['id'],row['task'],json.dumps(row,ensure_ascii=False)))
 db.commit()


def export(db,task):
 return [json.loads(row[0]) for row in db.execute('SELECT body FROM reviews WHERE seq IN (SELECT MAX(seq) FROM reviews WHERE task=? GROUP BY item_id) ORDER BY item_id',(task,))]


def main():
 ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('--db',required=True)
 sub=ap.add_subparsers(dest='command',required=True)
 r=sub.add_parser('record')
 for name in ('advice','id','label','reviewer','evidence','group'):r.add_argument('--'+name,required=True)
 r.add_argument('--split',choices=('calibration','test'),required=True)
 x=sub.add_parser('export');x.add_argument('--task',choices=TASKS,required=True);x.add_argument('--out',required=True)
 a=ap.parse_args();Path(a.db).parent.mkdir(parents=True,exist_ok=True)
 with sqlite3.connect(a.db,timeout=10) as db:
  if a.command=='record':
   rows=json.loads(Path(a.advice).read_text());matches=[r for r in rows if r['id']==a.id]
   if len(matches)!=1:ap.error('id must match exactly one advice record')
   record(db,matches[0],a.label,a.reviewer,a.evidence,a.group,a.split);print('{"recorded":1}')
  else:
   rows=export(db,a.task);p=Path(a.out);p.parent.mkdir(parents=True,exist_ok=True);fd,tmp=tempfile.mkstemp(dir=p.parent)
   try:
    with os.fdopen(fd,'w') as f:
     for row in rows:f.write(json.dumps(row,ensure_ascii=False)+'\n')
    os.replace(tmp,p)
   finally:
    if os.path.exists(tmp):os.unlink(tmp)
   print(json.dumps({'exported':len(rows)}))
if __name__=='__main__':main()
