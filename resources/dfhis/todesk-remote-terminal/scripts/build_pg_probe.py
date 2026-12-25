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

SSLMODES = ('disable', 'prefer', 'require')
DEFAULT_SSLMODE = 'prefer'
PG_SSL_REQUEST_CODE = 80877103  # 0x04D2162F
TX_BEGIN_SQL = "BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '8000'; SET LOCAL lock_timeout = '2000'"


def normalize_sslmode(sslmode):
    if sslmode is None:
        return DEFAULT_SSLMODE
    if not isinstance(sslmode, str) or sslmode not in SSLMODES:
        raise ValueError(f'Invalid sslmode {sslmode!r}; expected one of: {", ".join(SSLMODES)}')
    return sslmode


def strip_ipv6_brackets(host):
    s = str(host or '').strip()
    if len(s) >= 2 and s[0] == '[' and s[-1] == ']':
        return s[1:-1]
    return s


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


PY_PG_CLIENT_HEADER = '''import base64,hashlib,hmac,ipaddress,json,os,re,socket,struct,sys,time
sys.stdout.reconfigure(encoding="utf-8",errors="replace")
_TL=[0,0]
def _pt(v):
 if not _TL[1]:_TL[0]=1 if v else 0;_TL[1]=1;print("PG_TLS="+("1" if v else "0"))
def _cl(x):return re.sub(r"[\\x00\\r\\n\\x0b\\x0c\\x85\\u2028\\u2029]"," ",str(x))
def _cx(s):
 try:s.close()
 except Exception:pass
def _dr(s,e):_cx(s);raise RuntimeError(e)
def _pe(b):
 d={};o=0;n=len(b)
 while o<n and b[o]:
  k=chr(b[o]);e=b.find(b"\\x00",o+1);v=b[o+1:] if e<0 else b[o+1:e]
  if k in("S","C","M"):d[k]=_cl(v.decode("utf-8","replace"))
  o=n if e<0 else e+1
 sm=" ".join(d[k] for k in("S","C","M") if k in d)
 return d.get("C",""),d.get("M",""),sm or _cl(b.decode("utf-8","replace"))
def _ne(c,m):return (c=="28000" or "pg_hba" in m.lower()) and re.search(r"(?:no pg_hba\\.conf entry for .*,\\s*(?:no encryption|SSL off)|pg_hba\\.conf.*[,\\uff0c\\u3001\\s](?:\\u672a\\u52a0\\u5bc6|\\u65e0\\u52a0\\u5bc6)|(?:\\u672a\\u52a0\\u5bc6|\\u65e0\\u52a0\\u5bc6)\\u7684\\s*pg_hba\\.conf\\s*\\u8bb0\\u5f55)[.\\u3002\\s]*$",m,re.I)
def _ip(h):
 try:ipaddress.ip_address(h);return 1
 except ValueError:return 0
def _op(h,p,m):
 h=h.strip("[]");dl=time.monotonic()+16.0
 def _pr(o):
  _cx(o);rm=dl-time.monotonic()
  if rm<=0.1:raise RuntimeError("PG_SSL_RETRY_TIMEOUT")
  s2=socket.create_connection((h,p),timeout=min(8.0,rm));s2.settimeout(15);return s2,0,b""
 if m=="disable":s=socket.create_connection((h,p),timeout=8);s.settimeout(15);return s,0,b""
 try:import ssl
 except Exception as e:
  if m=="require":raise RuntimeError(f"PG_SSL_UNAVAILABLE:{type(e).__name__}")
  print("PG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN");s=socket.create_connection((h,p),timeout=8);s.settimeout(15);return s,0,b""
 s=socket.create_connection((h,p),timeout=8)
 try:s.settimeout(max(0.5,min(8.0,dl-time.monotonic())));s.sendall(struct.pack("!II",8,80877103));r=s.recv(2)
 except (ConnectionResetError,BrokenPipeError,ConnectionAbortedError):
  if m=="require":_dr(s,"PG_SSL_REQUIRED:RST")
  return _pr(s)
 except Exception:_cx(s);raise
 if not r:
  if m=="require":_dr(s,"PG_SSL_REQUIRED:EOF")
  return _pr(s)
 f=r[:1]
 if f==b"S":
  if len(r)>1:_dr(s,"PG_SSL_PROTO:trailing")
  try:
   c=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT);c.check_hostname=False;c.verify_mode=ssl.CERT_NONE
   ts=c.wrap_socket(s,server_hostname=None if _ip(h) else h);ts.settimeout(15);return ts,1,b""
  except Exception as e:_dr(s,f"PG_SSL_ERR:{type(e).__name__}:{_cl(str(e))}")
 if f==b"N":
  if m=="require":_dr(s,"PG_SSL_REQUIRED:N")
  s.settimeout(15);return s,0,r[1:]
 if f==b"E":
  if m=="require":_dr(s,"PG_SSL_REQUIRED:E")
  return _pr(s)
 _dr(s,f"PG_SSL_PROTO:{f!r}")
def pg_connect(host,port,user,pw,db,m="prefer"):
 s,tl,lo=_op(host,port,m);_pt(tl);bf=bytearray(lo)
 try:
  p=f"user\\x00{user}\\x00database\\x00{db}\\x00client_encoding\\x00UTF8\\x00\\x00".encode()
  s.sendall(struct.pack("!II",8+len(p),196608)+p)
  def rx(n):
   while len(bf)<n:
    c=s.recv(n-len(bf))
    if not c:raise EOFError("closed")
    bf.extend(c)
   o=bytes(bf[:n]);del bf[:n];return o
  def rm():
   t=rx(1);ln=struct.unpack("!I",rx(4))[0]
   if ln<4:raise RuntimeError("bad frame")
   return t,rx(ln-4)
  def sm(t,b):s.sendall(t+struct.pack("!I",4+len(b))+b)
  while 1:
   t,b=rm()
   if t==b"E":
    c,ms,sy=_pe(b)
    if _ne(c,ms):print("PG_HINT=SSL_REQUIRED_NO_ENCRYPTION");raise RuntimeError("PG_HBA_NO_ENCRYPTION:"+sy)
    raise RuntimeError("PG_ERR:"+sy)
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
     t3,b3=rm()
     if t3==b"E":raise RuntimeError("SCRAM failed:"+_pe(b3)[2])
    else:raise RuntimeError(f"Unsupported auth_type={a}")
   elif t==b"Z":return s,rm
 except Exception:_cx(s);raise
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
  elif t==b"E":_,_,err=_pe(b)
  elif t==b"Z":
   if err:raise RuntimeError(_cl(err))
   return rows,tot
'''

NODE_PG_CLIENT_TEMPLATE = r'''const net=require("net"),cr=require("crypto"),C=__CFG_JSON__,PW=process.env.PG_PASS||"";
const md5=d=>cr.createHash("md5").update(d).digest("hex");
const hm=(k,d)=>cr.createHmac("sha256",k).update(d).digest();
const sh=d=>cr.createHash("sha256").update(d).digest();
const xr=(a,b)=>Buffer.from(a.map((v,i)=>v^b[i]));
const wm=(s,t,p)=>{const b=Buffer.alloc(5+p.length);b[0]=t.charCodeAt(0);b.writeInt32BE(4+p.length,1);p.copy(b,5);s.write(b)};
const cl=x=>String(x).replace(/[\x00\r\n\x0b\x0c\x85\u2028\u2029]/g," ");
const pe=b=>{const d={};let o=0;while(o<b.length&&b[o]){const k=String.fromCharCode(b[o]),e=b.indexOf(0,o+1),v=cl(b.slice(o+1,e<0?b.length:e).toString("utf8"));if(k==="S"||k==="C"||k==="M")d[k]=v;o=e<0?b.length:e+1}const a=["S","C","M"].filter(k=>d[k]).map(k=>d[k]);return{c:d.C||"",m:d.M||"",s:a.length?a.join(" "):cl(b.toString("utf8"))}};
const ne=e=>(e.c==="28000"||/pg_hba/i.test(e.m))&&/(?:no pg_hba\.conf entry for .*,\s*(?:no encryption|SSL off)|pg_hba\.conf.*[,\uff0c\u3001\s](?:\u672a\u52a0\u5bc6|\u65e0\u52a0\u5bc6)|(?:\u672a\u52a0\u5bc6|\u65e0\u52a0\u5bc6)\u7684\s*pg_hba\.conf\s*\u8bb0\u5f55)[.\u3002\s]*$/i.test(e.m);
const se=e=>new Error("PG_SSL_ERR:"+(e&&e.code?e.code+":":"")+cl(e&&e.message?e.message:e));
const strip=o=>{o.setTimeout(0);["data","timeout","close","connect","error"].forEach(ev=>o.removeAllListeners(ev))};
let tp=0,tf=0;const pt=v=>{if(!tp){tf=v?1:0;tp=1;process.stdout.write("PG_TLS="+tf+"\n")}};
function pgConnect(){
return new Promise((res,rej)=>{
const m=C.sslmode||"prefer",h0=String(C.host||"").replace(/^\[|\]$/g,""),sni=h0&&!net.isIP(h0)?h0:0,dl=Date.now()+16000;
let tl=null;
if(m!=="disable"){try{tl=require("tls")}catch(e){if(m==="require"){pt(0);rej(new Error("PG_SSL_UNAVAILABLE:"+cl(e&&e.code?e.code:e)));return}process.stdout.write("PG_WARN:SSL_UNAVAILABLE_FALLBACK_PLAIN\n")}}
let cur=null,rt=0,acc=Buffer.alloc(0),ok=0,closed=0,sb="",pd=null,ph="s";
const fail=e=>{closed=1;ph="x";if(!ok){ok=1;pt(tf);rej(e)}else if(pd){const p=pd;pd=null;p.j(e)}try{if(cur)cur.destroy()}catch(_){}};
const rm=()=>Math.max(500,Math.min(8000,dl-Date.now()));
const st=()=>{const p=Buffer.from(`user\0${C.user}\0database\0${C.dbname}\0client_encoding\0UTF8\0\0`);const b=Buffer.alloc(8+p.length);b.writeInt32BE(8+p.length,0);b.writeInt32BE(196608,4);p.copy(b,8);cur.write(b)};
const retry=o=>{rt=1;acc=Buffer.alloc(0);try{strip(o);o.on("error",()=>{});o.destroy()}catch(_){}const r=dl-Date.now();if(r<=100){fail(new Error("PG_SSL_RETRY_TIMEOUT"));return}dial(1,Math.min(8000,r))};
const onData=ck=>{try{acc=Buffer.concat([acc,ck]);
if(ph==="s"){if(!acc.length)return;const r=acc[0];acc=acc.slice(1);
if(r===83){if(acc.length){fail(new Error("PG_SSL_PROTO:trailing"));return}const raw=cur;strip(raw);
let ts;try{ts=tl.connect(sni?{socket:raw,rejectUnauthorized:false,servername:sni}:{socket:raw,rejectUnauthorized:false})}catch(e){raw.on("error",()=>{});fail(se(e));return}
raw.on("error",e=>{if(ts===cur)fail(tf?e:se(e))});
cur=ts;ph="m";ts.setTimeout(rm());
ts.on("error",e=>{if(ts===cur)fail(tf?e:se(e))}).on("timeout",()=>{if(ts===cur)fail(new Error(tf?"timeout":"PG_SSL_ERR:timeout"))}).on("close",()=>{if(ts===cur){closed=1;if(!ok||pd)fail(new Error(tf?"closed":"PG_SSL_ERR:closed"))}}).on("data",c=>{if(ts===cur)onData(c)}).once("secureConnect",()=>{if(ts===cur){pt(1);ts.setTimeout(15000);st()}});return}
if(r===78){if(m==="require"){fail(new Error("PG_SSL_REQUIRED:N"));return}pt(0);ph="m";cur.setTimeout(15000);st();if(!acc.length)return}
else if(r===69){if(m==="require"){fail(new Error("PG_SSL_REQUIRED:E"));return}if(!rt){retry(cur);return}fail(new Error("PG_SSL_PROTO:E"));return}
else{fail(new Error("PG_SSL_PROTO:"+r));return}}
while(acc.length>=5){
const t=String.fromCharCode(acc[0]),ln=acc.readInt32BE(1);if(ln<4)throw new Error("bad frame");if(acc.length<1+ln)break;
const b=acc.slice(5,1+ln);acc=acc.slice(1+ln);
if(!ok){
if(t==="E"){const e=pe(b);if(ne(e)){process.stdout.write("PG_HINT=SSL_REQUIRED_NO_ENCRYPTION\n");fail(new Error("PG_HBA_NO_ENCRYPTION:"+e.s));return}fail(new Error("PG_ERR:"+e.s));return}
if(t==="R"){const a=b.readInt32BE(0);
if(a===0||a===12){}
else if(a===3)wm(cur,"p",Buffer.from(PW+"\0"));
else if(a===5){const h1=md5(Buffer.from(PW+C.user));wm(cur,"p",Buffer.from("md5"+md5(Buffer.concat([Buffer.from(h1,"ascii"),b.slice(4,8)]))+"\0","ascii"))}
else if(a===10){sb=`n=,r=${cr.randomBytes(18).toString("base64")}`;const mm=Buffer.from("SCRAM-SHA-256\0","ascii"),cf=Buffer.from(`n,,${sb}`),p=Buffer.alloc(mm.length+4+cf.length);mm.copy(p,0);p.writeInt32BE(cf.length,mm.length);cf.copy(p,mm.length+4);wm(cur,"p",p)}
else if(a===11){const sf=b.slice(4).toString("utf8"),kv={};for(const x of sf.split(",")){const q=x.indexOf("=");if(q>0)kv[x.slice(0,q)]=x.slice(q+1)}
const sp=cr.pbkdf2Sync(PW,Buffer.from(kv.s,"base64"),parseInt(kv.i,10),32,"sha256"),ck=hm(sp,"Client Key"),sk=sh(ck),cn=`c=biws,r=${kv.r}`,pr=xr(ck,hm(sk,`${sb},${sf},${cn}`)).toString("base64");
wm(cur,"p",Buffer.from(`${cn},p=${pr}`))}
else{fail(new Error(`Unsupported auth_type=${a}`));return}}
else if(t==="Z"){ok=1;res({
q:(sql,mr)=>new Promise((r,j)=>{if(closed||cur.destroyed||!cur.writable){j(new Error("closed"));return}pd={c:[],r:[],n:0,m:mr||50,e:null,ok:r,j};wm(cur,"Q",Buffer.from(sql+"\0"))}),
close:()=>{closed=1;try{wm(cur,"X",Buffer.alloc(0))}catch(_){}try{cur.end()}catch(_){}}
})}}
else if(pd){
if(t==="T"){const n=b.readInt16BE(0);let o=2;pd.c=[];for(let i=0;i<n;i++){const z=b.indexOf(0,o);pd.c.push(b.slice(o,z).toString("utf8").toLowerCase());o=z+19}}
else if(t==="D"){pd.n++;if(pd.r.length<pd.m){const n=b.readInt16BE(0);let o=2;const row={};for(let i=0;i<n;i++){const fl=b.readInt32BE(o);o+=4;const v=fl===-1?null:b.slice(o,o+fl).toString("utf8");if(fl>0)o+=fl;row[pd.c[i]||`c${i}`]=v}pd.r.push(row)}}
else if(t==="E"){pd.e=pe(b).s}
else if(t==="Z"){const p=pd;pd=null;if(p.e)p.j(new Error(p.e));else p.ok({rows:p.r,tot:p.n})}
}}}catch(e){fail(e)}};
function dial(sk,ct){const n=net.createConnection({host:h0,port:C.port});cur=n;ph=(sk||m==="disable"||!tl)?"m":"s";acc=Buffer.alloc(0);n.setTimeout(ct||8000);
n.on("error",e=>{if(n!==cur)return;if(ph==="s"&&!ok&&!closed&&e&&(e.code==="ECONNRESET"||e.code==="EPIPE"||e.code==="ECONNABORTED")){if(m==="require"){fail(new Error("PG_SSL_REQUIRED:RST"));return}if(!rt){retry(n);return}}fail(e)}).on("timeout",()=>{if(n===cur)fail(new Error("timeout"))}).on("close",()=>{if(n!==cur)return;if(ph==="s"&&!ok&&!closed&&!acc.length){if(m==="require"){fail(new Error("PG_SSL_REQUIRED:EOF"));return}if(!rt){retry(n);return}}closed=1;if(!ok||pd)fail(new Error("closed"))}).on("data",c=>{if(n===cur)onData(c)}).on("connect",()=>{if(n!==cur)return;if(ph==="s"){n.setTimeout(rm());const b=Buffer.alloc(8);b.writeInt32BE(8,0);b.writeInt32BE(80877103,4);n.write(b)}else{pt(0);n.setTimeout(15000);st()}})}
dial(0,8000)})}
(async()=>{let cn=null;const out=x=>process.stdout.write(x+"\n");
try{cn=await pgConnect();await cn.q("SET default_transaction_read_only = on",1);
for(let qi=0;qi<C.queries.length;qi++){try{
await cn.q("BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '8000'; SET LOCAL lock_timeout = '2000'",1);
let r;try{r=await cn.q(C.queries[qi],C.max_rows)}finally{try{await cn.q("ROLLBACK",1)}catch(_){}}
out(`Q${qi}_CNT=${r.tot}`);
r.rows.forEach((rw,ri)=>out(`Q${qi}[${ri}] `+Object.keys(rw).map(k=>`${cl(k)}=${rw[k]===null?"None":cl(rw[k])}`).join(" | ")));
}catch(qe){out(`Q${qi}_ERR Error: ${cl(qe&&qe.message?qe.message:qe).slice(0,140)}`)}}
}catch(ex){pt(tf);out(`PG_EX: Error ${cl(ex&&ex.message?ex.message:ex).slice(0,160)}`)}
finally{if(cn)cn.close()}})();'''


def build_python_pg_client(host, port, user, dbname, validated_queries, capped_max_rows, sslmode=DEFAULT_SSLMODE):
    mode = normalize_sslmode(sslmode)
    clean_host = strip_ipv6_brackets(host)
    queries_json = json.dumps(validated_queries, ensure_ascii=True)
    py_body = f'''{PY_PG_CLIENT_HEADER}s=None
try:
 pw=os.environ.get("PG_PASS","");s,rm=pg_connect({clean_host!r},{int(port)},{user!r},pw,{dbname!r},{mode!r})
 pg_q(s,rm,"SET default_transaction_read_only = on")
 for qi,q in enumerate(json.loads({queries_json!r})):
  try:
   pg_q(s,rm,{TX_BEGIN_SQL!r})
   try:rows,tot=pg_q(s,rm,q,{int(capped_max_rows)})
   finally:
    try:pg_q(s,rm,"ROLLBACK")
    except Exception:pass
   print(f"Q{{qi}}_CNT={{tot}}")
   for ri,rw in enumerate(rows):print(f"Q{{qi}}[{{ri}}] "+" | ".join(f"{{_cl(k)}}={{'None' if v is None else _cl(v)}}" for k,v in rw.items()))
  except Exception as qe:print(f"Q{{qi}}_ERR {{type(qe).__name__}}: {{_cl(str(qe))[:140]}}")
except Exception as ex:_pt(_TL[0]);print("PG_EX:",type(ex).__name__,_cl(str(ex))[:160])
finally:
 if s:
  try:s.close()
  except Exception:pass
'''
    compile(py_body, '<pg_probe>', 'exec')
    return py_body


def build_node_pg_client(host, port, user, dbname, validated_queries, capped_max_rows, sslmode=DEFAULT_SSLMODE):
    mode = normalize_sslmode(sslmode)
    cfg = {
        'host': strip_ipv6_brackets(host),
        'port': int(port),
        'user': str(user),
        'dbname': str(dbname),
        'queries': list(validated_queries),
        'max_rows': int(capped_max_rows),
        'sslmode': mode,
    }
    cfg_json = json.dumps(cfg, ensure_ascii=True)
    return NODE_PG_CLIENT_TEMPLATE.replace('__CFG_JSON__', cfg_json)


def build_ps1(host, port, user, dbname, sql_list, max_rows, secret_var, raw_output=False, run_tag=None, sslmode=DEFAULT_SSLMODE):
    mode = normalize_sslmode(sslmode)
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

    py_body = build_python_pg_client(host, port, user, dbname, validated_queries, capped_max_rows, sslmode=mode)
    js_body = build_node_pg_client(host, port, user, dbname, validated_queries, capped_max_rows, sslmode=mode)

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
    p.add_argument('--sslmode', choices=SSLMODES, default=DEFAULT_SSLMODE, help='TLS mode aligned with libpq (default: prefer; prefer/require do not verify certificates)')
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
        sslmode=args.sslmode,
    )
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, 'w', encoding='ascii', newline='\n') as f:
        f.write(ps1)
    print(f'GENERATED_PG_PROBE={args.out} bytes={len(ps1)}')


if __name__ == '__main__':
    main()
