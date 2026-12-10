#!/usr/bin/env python3
"""Generate a zero-dependency, pscheck-compliant PowerShell 5.1 read-only PostgreSQL probe.

Hospital Windows machines accessed via ToDesk frequently lack `psql` or `psycopg2`, but usually
have either Python 3 (`python` / `py -3`) or Node.js (`node.exe`). This generator embeds BOTH:
  1. Primary runtime: pure Python 3 standard-library PostgreSQL v3 wire-protocol client
  2. Fallback runtime: zero-dependency Node.js (`net` + `crypto`) PostgreSQL v3 client

Both runtimes support Trust, Cleartext, MD5, and SCRAM-SHA-256 authentication and enforce
identical read-only safety guards:
  - Strict single-statement lexical whitelist (`validate_readonly_sql`, no `$` dollar-quoting)
  - Session-level `SET default_transaction_read_only = on`
  - Per-query `BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '8000'; SET LOCAL lock_timeout = '2000'` + `ROLLBACK`
  - Streaming row cap (`max_rows`), UTF-8 output, `ZeroFreeBSTR` cleanup, and `Env:PG_PASS` removal.
"""
import argparse
import json
import os
import re
import sys
sys.dont_write_bytecode = True

ALLOWED_PREFIX_RE = re.compile(r'^\s*(SELECT|WITH|SHOW|EXPLAIN|VALUES)\b', re.IGNORECASE)
FORBIDDEN_SQL_RE = re.compile(
    r'\b('
    r'INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|COPY|CALL|DO|'
    r'SET|RESET|LOCK|VACUUM|DISCARD|COMMENT|SECURITY|REINDEX|CLUSTER|REFRESH|'
    r'LISTEN|NOTIFY|UNLISTEN|PREPARE|EXECUTE|DEALLOCATE|'
    r'pg_terminate_backend|pg_cancel_backend|pg_reload_conf|pg_rotate_logfile|'
    r'set_config|lo_import|lo_export|lo_unlink|setval|nextval|pg_advisory_lock|pg_sleep'
    r')\b',
    re.IGNORECASE,
)

TX_BEGIN_SQL = "BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '8000'; SET LOCAL lock_timeout = '2000'"


def strip_sql_literals_and_comments(sql):
    """Blank out standard single/double-quoted literals and `--` / nested `/* ... */` comments.

    Explicitly rejects PostgreSQL escape/Unicode literals (`E'...'`, `U&'...'`), backslash-quote
    sequences inside string literals, dollar-quoted blocks (`$...$`), unterminated quotes, and
    unterminated block comments to prevent lexical guard bypasses.
    """
    out = []
    i, n = 0, len(sql)
    while i < n:
        c = sql[i]
        prev_is_ident = (i > 0 and (sql[i - 1].isalnum() or sql[i - 1] in ('_', '$')))
        if not prev_is_ident and c in ('e', 'E') and i + 1 < n and sql[i + 1] == "'":
            raise ValueError("PostgreSQL escape string literals (`E'...'`) are not permitted in read-only probes")
        if not prev_is_ident and c in ('u', 'U') and i + 2 < n and sql[i + 1] == '&' and sql[i + 2] in ("'", '"'):
            raise ValueError("PostgreSQL Unicode string/identifier literals (`U&'...'`) are not permitted in read-only probes")
        if c == "'":
            out.append(' ')
            i += 1
            closed = False
            while i < n:
                if sql[i] == '\\' and i + 1 < n and sql[i + 1] == "'":
                    raise ValueError("Backslash-escaped quotes (`\\'`) are not permitted inside SQL string literals")
                if sql[i] == "'":
                    if i + 1 < n and sql[i + 1] == "'":
                        out.extend([' ', ' '])
                        i += 2
                        continue
                    out.append(' ')
                    i += 1
                    closed = True
                    break
                out.append(' ')
                i += 1
            if not closed:
                raise ValueError('Unterminated single-quoted string literal in SQL')
        elif c == '"':
            out.append(' ')
            i += 1
            closed = False
            while i < n:
                if sql[i] == '"':
                    if i + 1 < n and sql[i + 1] == '"':
                        out.extend([' ', ' '])
                        i += 2
                        continue
                    out.append(' ')
                    i += 1
                    closed = True
                    break
                out.append(' ')
                i += 1
            if not closed:
                raise ValueError('Unterminated double-quoted identifier in SQL')
        elif c == '-' and i + 1 < n and sql[i + 1] == '-':
            end = sql.find('\n', i + 2)
            stop = n if end < 0 else end
            out.extend(' ' for _ in range(stop - i))
            i = stop
        elif c == '/' and i + 1 < n and sql[i + 1] == '*':
            depth = 1
            out.extend([' ', ' '])
            i += 2
            while i < n and depth > 0:
                if sql[i] == '/' and i + 1 < n and sql[i + 1] == '*':
                    depth += 1
                    out.extend([' ', ' '])
                    i += 2
                elif sql[i] == '*' and i + 1 < n and sql[i + 1] == '/':
                    depth -= 1
                    out.extend([' ', ' '])
                    i += 2
                else:
                    out.append(' ')
                    i += 1
            if depth != 0:
                raise ValueError('Unterminated block comment (`/*`) in SQL')
        elif c == '$':
            # Reject dollar-quoted blocks in ad-hoc read-only queries to prevent disguising tokens
            raise ValueError('Dollar-quoted SQL strings (`$$...$$`) are not permitted in read-only probes')
        else:
            out.append(c)
            i += 1
    return ''.join(out)


def validate_readonly_sql(raw_sql):
    cleaned = raw_sql.strip()
    if cleaned.endswith(';'):
        cleaned = cleaned[:-1].strip()
    if not cleaned:
        raise ValueError('Empty SQL query')
    masked = strip_sql_literals_and_comments(cleaned)
    if ';' in masked:
        raise ValueError(f'Multi-statement SQL (`;`) is forbidden in read-only probe: {raw_sql}')
    if not ALLOWED_PREFIX_RE.match(masked):
        raise ValueError(f'Read-only probe only permits SELECT/WITH/SHOW/EXPLAIN: {raw_sql}')
    m = FORBIDDEN_SQL_RE.search(masked)
    if m:
        raise ValueError(f'Read-only guard rejected forbidden SQL keyword/function {m.group(1)!r} in: {raw_sql}')
    return cleaned


PY_PG_CLIENT_HEADER = '''import base64,hashlib,hmac,json,os,socket,struct,sys
sys.stdout.reconfigure(encoding="utf-8",errors="replace")
def pg_connect(host,port,user,pw,db):
 s=socket.create_connection((host,port),timeout=8);s.settimeout(15)
 p=f"user\\x00{user}\\x00database\\x00{db}\\x00client_encoding\\x00UTF8\\x00\\x00".encode()
 s.sendall(struct.pack("!II",8+len(p),196608)+p)
 def rx(n):
  b=b""
  while len(b)<n:
   c=s.recv(n-len(b))
   if not c:raise EOFError("closed")
   b+=c
  return b
 def rm():
  t=rx(1);ln=struct.unpack("!I",rx(4))[0];return t,rx(ln-4)
 def sm(t,b):s.sendall(t+struct.pack("!I",4+len(b))+b)
 while 1:
  t,b=rm()
  if t==b"E":raise RuntimeError("PG_ERR:"+b.decode("utf-8","replace"))
  if t==b"R":
   a=struct.unpack("!I",b[:4])[0]
   if a in(0,12):pass
   elif a==3:sm(b"p",pw.encode()+b"\\x00")
   elif a==5:
    h1=hashlib.md5((pw+user).encode()).hexdigest().encode("ascii")
    sm(b"p",("md5"+hashlib.md5(h1+b[4:8]).hexdigest()).encode("ascii")+b"\\x00")
   elif a==10:
    nc=base64.b64encode(os.urandom(18)).decode("ascii");cb=f"n=,r={nc}";cf=("n,,"+cb).encode()
    sm(b"p",b"SCRAM-SHA-256\\x00"+struct.pack("!I",len(cf))+cf)
    t2,b2=rm()
    if t2!=b"R" or struct.unpack("!I",b2[:4])[0]!=11:raise RuntimeError("SCRAM step1")
    sf=b2[4:].decode();kv=dict(x.split("=",1) for x in sf.split(","))
    sp=hashlib.pbkdf2_hmac("sha256",pw.encode(),base64.b64decode(kv["s"]),int(kv["i"]))
    ck=hmac.new(sp,b"Client Key",hashlib.sha256).digest();sk=hashlib.sha256(ck).digest()
    cn=f"c=biws,r={kv['r']}";sg=hmac.new(sk,f"{cb},{sf},{cn}".encode(),hashlib.sha256).digest()
    pr=base64.b64encode(bytes(x^y for x,y in zip(ck,sg))).decode("ascii")
    sm(b"p",f"{cn},p={pr}".encode())
    t3,_=rm()
    if t3==b"E":raise RuntimeError("SCRAM failed")
   else:raise RuntimeError(f"Unsupported auth_type={a}")
  elif t==b"Z":return s,rm
def pg_q(s,rm,sql,mr=50):
 q=sql.encode()+b"\\x00";s.sendall(b"Q"+struct.pack("!I",4+len(q))+q)
 cols,rows,tot,err=[],[],0,None
 while 1:
  t,b=rm()
  if t==b"T":
   nc=struct.unpack("!H",b[:2])[0];o=2;cols=[]
   for _ in range(nc):e=b.index(b"\\x00",o);cols.append(b[o:e].decode("utf-8","replace").lower());o=e+19
  elif t==b"D":
   tot+=1
   if len(rows)<mr:
    nc=struct.unpack("!H",b[:2])[0];o=2;r=[]
    for _ in range(nc):
     ln=struct.unpack("!i",b[o:o+4])[0];o+=4
     if ln==-1:r.append(None)
     else:r.append(b[o:o+ln].decode("utf-8","replace"));o+=ln
    rows.append(dict(zip(cols,r)))
  elif t==b"E":err=b.decode("utf-8","replace")
  elif t==b"Z":
   if err:raise RuntimeError(err)
   return rows,tot
'''

NODE_PG_CLIENT_TEMPLATE = r'''const net=require("net"),cr=require("crypto"),C=__CFG_JSON__,PW=process.env.PG_PASS||"";
const md5=d=>cr.createHash("md5").update(d).digest("hex");
const hm=(k,d)=>cr.createHmac("sha256",k).update(d).digest();
const sh=d=>cr.createHash("sha256").update(d).digest();
const xr=(a,b)=>Buffer.from(a.map((v,i)=>v^b[i]));
const wm=(s,t,p)=>{const b=Buffer.alloc(5+p.length);b[0]=t.charCodeAt(0);b.writeInt32BE(4+p.length,1);p.copy(b,5);s.write(b)};
const pe=b=>{const a=[];let o=0;while(o<b.length&&b[o]){const c=String.fromCharCode(b[o]),e=b.indexOf(0,o+1),v=b.slice(o+1,e<0?b.length:e).toString("utf8");if(c==="S"||c==="C"||c==="M")a.push(v);o=e<0?b.length:e+1}return a.length?a.join(" "):b.toString("utf8")};
function pgConnect(){
return new Promise((res,rej)=>{
const s=net.createConnection({host:C.host,port:C.port});s.setTimeout(15000);
let acc=Buffer.alloc(0),ok=0,closed=0,sb="",pd=null;
const fail=e=>{closed=1;if(!ok){ok=1;rej(e)}else if(pd){const p=pd;pd=null;p.j(e)}try{s.destroy()}catch(_){}};
s.on("error",fail);s.on("timeout",()=>fail(new Error("timeout")));s.on("close",()=>{closed=1;if(!ok||pd)fail(new Error("closed"))});
s.on("connect",()=>{const p=Buffer.from(`user\0${C.user}\0database\0${C.dbname}\0client_encoding\0UTF8\0\0`);const b=Buffer.alloc(8+p.length);b.writeInt32BE(8+p.length,0);b.writeInt32BE(196608,4);p.copy(b,8);s.write(b)});
s.on("data",ck=>{try{acc=Buffer.concat([acc,ck]);while(acc.length>=5){
const t=String.fromCharCode(acc[0]),ln=acc.readInt32BE(1);if(ln<4)throw new Error("bad frame");if(acc.length<1+ln)break;
const b=acc.slice(5,1+ln);acc=acc.slice(1+ln);
if(!ok){
if(t==="E"){fail(new Error("PG_ERR:"+pe(b)));return}
if(t==="R"){const a=b.readInt32BE(0);
if(a===0||a===12){}
else if(a===3)wm(s,"p",Buffer.from(PW+"\0"));
else if(a===5){const h1=md5(Buffer.from(PW+C.user));wm(s,"p",Buffer.from("md5"+md5(Buffer.concat([Buffer.from(h1,"ascii"),b.slice(4,8)]))+"\0","ascii"))}
else if(a===10){sb=`n=,r=${cr.randomBytes(18).toString("base64")}`;const m=Buffer.from("SCRAM-SHA-256\0","ascii"),cf=Buffer.from(`n,,${sb}`),p=Buffer.alloc(m.length+4+cf.length);m.copy(p,0);p.writeInt32BE(cf.length,m.length);cf.copy(p,m.length+4);wm(s,"p",p)}
else if(a===11){const sf=b.slice(4).toString("utf8"),kv={};for(const x of sf.split(",")){const q=x.indexOf("=");if(q>0)kv[x.slice(0,q)]=x.slice(q+1)}
const sp=cr.pbkdf2Sync(PW,Buffer.from(kv.s,"base64"),parseInt(kv.i,10),32,"sha256"),ck=hm(sp,"Client Key"),sk=sh(ck),cn=`c=biws,r=${kv.r}`,pr=xr(ck,hm(sk,`${sb},${sf},${cn}`)).toString("base64");
wm(s,"p",Buffer.from(`${cn},p=${pr}`))}
else{fail(new Error(`Unsupported auth_type=${a}`));return}}
else if(t==="Z"){ok=1;res({
q:(sql,mr)=>new Promise((r,j)=>{if(closed||s.destroyed||!s.writable){j(new Error("closed"));return}pd={c:[],r:[],n:0,m:mr||50,e:null,ok:r,j};wm(s,"Q",Buffer.from(sql+"\0"))}),
close:()=>{closed=1;try{wm(s,"X",Buffer.alloc(0))}catch(_){}try{s.end()}catch(_){}}
})}}
else if(pd){
if(t==="T"){const n=b.readInt16BE(0);let o=2;pd.c=[];for(let i=0;i<n;i++){const z=b.indexOf(0,o);pd.c.push(b.slice(o,z).toString("utf8").toLowerCase());o=z+19}}
else if(t==="D"){pd.n++;if(pd.r.length<pd.m){const n=b.readInt16BE(0);let o=2;const row={};for(let i=0;i<n;i++){const fl=b.readInt32BE(o);o+=4;const v=fl===-1?null:b.slice(o,o+fl).toString("utf8");if(fl>0)o+=fl;row[pd.c[i]||`c${i}`]=v}pd.r.push(row)}}
else if(t==="E"){pd.e=pe(b)}
else if(t==="Z"){const p=pd;pd=null;if(p.e)p.j(new Error(p.e));else p.ok({rows:p.r,tot:p.n})}
}}}catch(e){fail(e)}})})}
(async()=>{let cn=null;const out=x=>process.stdout.write(x+"\n");
try{cn=await pgConnect();await cn.q("SET default_transaction_read_only = on",1);
for(let qi=0;qi<C.queries.length;qi++){try{
await cn.q("BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '8000'; SET LOCAL lock_timeout = '2000'",1);
let r;try{r=await cn.q(C.queries[qi],C.max_rows)}finally{try{await cn.q("ROLLBACK",1)}catch(_){}}
out(`Q${qi}_CNT=${r.tot}`);
r.rows.forEach((rw,ri)=>out(`Q${qi}[${ri}] `+Object.keys(rw).map(k=>`${k}=${rw[k]===null?"None":rw[k]}`).join(" | ")));
}catch(qe){out(`Q${qi}_ERR Error: ${String(qe&&qe.message?qe.message:qe).slice(0,140)}`)}}
}catch(ex){out(`PG_EX: Error ${String(ex&&ex.message?ex.message:ex).slice(0,140)}`)}
finally{if(cn)cn.close()}})();'''


def build_python_pg_client(host, port, user, dbname, validated_queries, capped_max_rows):
    queries_json = json.dumps(validated_queries, ensure_ascii=True)
    py_body = f'''{PY_PG_CLIENT_HEADER}try:
 pw=os.environ.get("PG_PASS","");s,rm=pg_connect({host!r},{int(port)},{user!r},pw,{dbname!r})
 pg_q(s,rm,"SET default_transaction_read_only = on")
 for qi,q in enumerate(json.loads({queries_json!r})):
  try:
   pg_q(s,rm,{TX_BEGIN_SQL!r})
   try:rows,tot=pg_q(s,rm,q,{int(capped_max_rows)})
   finally:
    try:pg_q(s,rm,"ROLLBACK")
    except Exception:pass
   print(f"Q{{qi}}_CNT={{tot}}")
   for ri,rw in enumerate(rows):print(f"Q{{qi}}[{{ri}}] "+" | ".join(f"{{k}}={{v}}" for k,v in rw.items()))
  except Exception as qe:print(f"Q{{qi}}_ERR {{type(qe).__name__}}: {{str(qe)[:140]}}")
 s.close()
except Exception as ex:print("PG_EX:",type(ex).__name__,str(ex)[:140])
'''
    compile(py_body, '<pg_probe>', 'exec')
    return py_body


def build_node_pg_client(host, port, user, dbname, validated_queries, capped_max_rows):
    cfg = {
        'host': str(host),
        'port': int(port),
        'user': str(user),
        'dbname': str(dbname),
        'queries': list(validated_queries),
        'max_rows': int(capped_max_rows),
    }
    cfg_json = json.dumps(cfg, ensure_ascii=True)
    return NODE_PG_CLIENT_TEMPLATE.replace('__CFG_JSON__', cfg_json)


def build_ps1(host, port, user, dbname, sql_list, max_rows, secret_var, raw_output=False, run_tag=None):
    if not re.match(r'^[A-Za-z_][A-Za-z0-9_]*$', secret_var):
        raise ValueError(f'Invalid secret_var name: {secret_var!r}')
    if run_tag is not None:
        tag_str = str(run_tag).strip()
        if not re.match(r'^[A-Za-z0-9_-]{1,32}$', tag_str):
            raise ValueError(f'Invalid run_tag: {run_tag!r}')
        run_tag_stmt = f"$runTag='{tag_str}'"
    else:
        run_tag_stmt = "$runTag=Get-Date -Format 'HHmmss'"
    validated_queries = [validate_readonly_sql(q) for q in sql_list]
    capped_max_rows = max(1, min(int(max_rows), 50))

    py_body = build_python_pg_client(host, port, user, dbname, validated_queries, capped_max_rows)
    js_body = build_node_pg_client(host, port, user, dbname, validated_queries, capped_max_rows)

    bundle_ps_literal = json.dumps({'py': py_body, 'js': js_body}, ensure_ascii=True).replace("'", "''")
    emit_line_ps = (
        'Write-Output ([string]$ln)'
        if raw_output
        else "Out-Chunk '' ([string]$ln) 2"
    )

    return f'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$OutputEncoding = [Text.Encoding]::UTF8
function Out-Chunk([string]$t,[string]$s,[int]$m){{
$c=($s -replace '[\\r\\n\\t]+',' ').Trim();$i=0;$n=0
while($i -lt $c.Length -and $n -lt $m){{$l=[Math]::Min(84,$c.Length-$i);Write-Output($t+$c.Substring($i,$l));$i+=84;$n++}}
}}
function ConvertFrom-SecureToPlainAndClear([string]$v){{
$sv=Get-Variable -Scope Global -Name $v -ErrorAction SilentlyContinue
if($null -eq $sv -or $null -eq $sv.Value -or ($sv.Value -isnot [securestring])){{throw('MISSING_SECURE_VAR_'+$v)}}
$bp=[IntPtr]::Zero
try{{$bp=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($sv.Value);return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bp)}}
finally{{if($bp -ne [IntPtr]::Zero){{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bp)}};try{{$sv.Value.Dispose()}}catch{{}};Remove-Variable -Scope Global -Name $v -Force -ErrorAction SilentlyContinue}}
}}
{run_tag_stmt}
try{{Clear-Host}}catch{{}}
try{{
Write-Output('BEGIN '+$runTag+' PG_RO')
$env:PG_PASS=ConvertFrom-SecureToPlainAndClear '{secret_var}'
try{{
$bundle=('{bundle_ps_literal}'|ConvertFrom-Json)
$oldEap=$ErrorActionPreference;$ErrorActionPreference='Continue'
$pgRuntime=$null;$pgOut=@()
try{{
$pyChk='import sys; raise SystemExit(0 if sys.version_info[0] >= 3 else 1)'
if($null -ne (Get-Command python -ErrorAction SilentlyContinue)){{
try{{[void](& python -c $pyChk);if($LASTEXITCODE -eq 0){{$pgRuntime='python';$pgOut=@([string]$bundle.py|& python -X utf8 -)}}}}catch{{}}
}}
if($null -eq $pgRuntime -and $null -ne (Get-Command py -ErrorAction SilentlyContinue)){{
try{{[void](& py -3 -c $pyChk);if($LASTEXITCODE -eq 0){{$pgRuntime='py-3';$pgOut=@([string]$bundle.py|& py -3 -X utf8 -)}}}}catch{{}}
}}
if($null -eq $pgRuntime){{
$nx=$null;$nc=Get-Command node -ErrorAction SilentlyContinue
if($null -ne $nc){{$nx=$nc.Source}}else{{
$cands=@('C:\\Program Files\\nodejs\\node.exe','C:\\Program Files (x86)\\nodejs\\node.exe')
if(-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)){{$cands+=(Join-Path $env:LOCALAPPDATA 'Programs\\nodejs\\node.exe')}}
foreach($p in $cands){{if(Test-Path -LiteralPath $p){{$nx=$p;break}}}}
}}
if($null -ne $nx){{$pgRuntime='node';$pgOut=@([string]$bundle.js|& $nx)}}
}}
}}finally{{$ErrorActionPreference=$oldEap}}
if($null -eq $pgRuntime){{throw 'REMOTE_PG_RUNTIME_NOT_FOUND: neither Python 3 (python/py -3) nor Node.js (node.exe) found on remote host'}}
Write-Output('PG_RUNTIME='+$pgRuntime)
foreach($ln in $pgOut){{{emit_line_ps}}}
}}finally{{Remove-Item Env:PG_PASS -ErrorAction SilentlyContinue}}
}}catch{{Write-Output('ERR L'+$_.InvocationInfo.ScriptLineNumber+' '+$_.Exception.GetType().Name+' '+$_.Exception.Message)}}
Write-Output('END '+$runTag)
'''


def main():
    p = argparse.ArgumentParser(description='Build read-only PostgreSQL PowerShell probe for ToDesk (Python 3 -> Node.js fallback)')
    p.add_argument('--host', required=True, help='PostgreSQL host')
    p.add_argument('--port', type=int, default=5432, help='PostgreSQL port')
    p.add_argument('--user', required=True, help='PostgreSQL username')
    p.add_argument('--dbname', default='df_his', help='Database name (default: df_his)')
    p.add_argument('--sql', action='append', required=True, help='Read-only SQL query (repeatable)')
    p.add_argument('--max-rows', type=int, default=8, help='Max rows printed per query (default: 8)')
    p.add_argument('--secret-var', default='sec', help='Global SecureString variable name (default: sec)')
    p.add_argument('--raw-output', action='store_true', help='Emit full lines without 84-char OCR chunk wrapping')
    p.add_argument('--run-tag', help='Optional explicit per-call BEGIN/END run tag')
    p.add_argument('--out', required=True, help='Output .ps1 file path')
    args = p.parse_args()

    ps1 = build_ps1(
        args.host,
        args.port,
        args.user,
        args.dbname,
        args.sql,
        args.max_rows,
        args.secret_var,
        raw_output=args.raw_output,
        run_tag=args.run_tag,
    )
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, 'w', encoding='ascii', newline='\n') as f:
        f.write(ps1)
    print(f'GENERATED_PG_PROBE={args.out} bytes={len(ps1)}')


if __name__ == '__main__':
    main()
