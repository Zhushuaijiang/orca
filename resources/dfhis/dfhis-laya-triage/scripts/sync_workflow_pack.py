#!/usr/bin/env python3
"""Compare/apply a scoped workflow pack; preserve diverged destination files."""
import argparse
import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path
from workflow_advisor import atomic_json


def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None


def sync(source,targets,paths,baseline,backup,apply=False):
 rows=[]
 for target in targets:
  for rel in paths:
   part=Path(rel)
   if part.is_absolute() or '..' in part.parts: raise ValueError('unsafe_manifest_path')
   src=source/part;dst=target/part
   if not src.is_file(): raise ValueError('missing_source:'+rel)
   if not (target/part.parts[0]).exists() and part.parts[0]!='dfhis-laya-triage':
    rows.append({'target':str(target),'file':rel,'status':'skill_not_installed'});continue
   if any((target/Path(*part.parts[:i])).is_symlink() for i in range(len(part.parts)+1)):
    rows.append({'target':str(target),'file':rel,'status':'symlink_review'});continue
   old=sha(dst);new=sha(src)
   if old==new:status='identical'
   elif old is not None and old!=baseline.get(rel):status='conflict'
   else:
    status='would_copy'
    if apply:
     if dst.exists():
      b=backup/hashlib.sha256(str(target).encode()).hexdigest()[:12]/old/part;b.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(dst,b)
     dst.parent.mkdir(parents=True,exist_ok=True)
     fd,tmp=tempfile.mkstemp(prefix='.'+dst.name,dir=dst.parent);os.close(fd)
     try:shutil.copy2(src,tmp);os.replace(tmp,dst)
     finally:
      if os.path.exists(tmp):os.unlink(tmp)
     status='copied'
   rows.append({'target':str(target),'file':rel,'status':status})
 return rows


def main():
 ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('--source',default=str(Path(__file__).resolve().parents[2]));ap.add_argument('--target',action='append',required=True);ap.add_argument('--manifest',required=True);ap.add_argument('--baseline',required=True);ap.add_argument('--backup-dir',required=True);ap.add_argument('--out',required=True);ap.add_argument('--apply',action='store_true');a=ap.parse_args()
 rows=sync(Path(a.source),[Path(t) for t in a.target],json.loads(Path(a.manifest).read_text()),json.loads(Path(a.baseline).read_text()),Path(a.backup_dir),a.apply)
 atomic_json(a.out,rows)
 print(json.dumps({s:sum(r['status']==s for r in rows) for s in sorted(set(r['status'] for r in rows))}))
 return 1 if any(r['status'] in ('conflict','symlink_review') for r in rows) else 0
if __name__=='__main__':raise SystemExit(main())
