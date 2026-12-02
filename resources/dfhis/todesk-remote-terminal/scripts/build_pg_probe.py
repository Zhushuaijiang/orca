#!/usr/bin/env python3
"""Generate a zero-dependency, pscheck-compliant PowerShell 5.1 read-only PostgreSQL probe.

Hospital Windows machines accessed via ToDesk frequently have Python 3 installed (`python` or `py`)
but lack `psql` or `psycopg2`. This generator embeds a pure Python standard-library
PostgreSQL v3 wire-protocol client (supporting Cleartext, MD5, and SCRAM-SHA-256 auth)
with strict single-statement read-only validation, `BEGIN TRANSACTION READ ONLY` +
`statement_timeout`/`lock_timeout` + `ROLLBACK`, streaming row cap, and `ZeroFreeBSTR` cleanup.

Usage:
  python3 -I -X utf8 build_pg_probe.py \
    --host 192.168.1.141 --port 5000 --user df_zhushuju --dbname df_his \
    --sql "SELECT canshuid, canshuzhi FROM df_zhushuju.gy_canshu WHERE canshuid LIKE '%自动执行%'" \
    --out "$TMPDIR/pg_probe.ps1"
"""
import argparse
import base64
import json
import os
import re
import sys
import zlib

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


def strip_sql_literals_and_comments(sql):
    """Blank out single/double-quoted literals and `--` / `/* ... */` comments for safe token checks."""
    out = []
    i, n = 0, len(sql)
    while i < n:
        c = sql[i]
        if c == "'":
            out.append(' ')
            i += 1
            while i < n:
                if sql[i] == "'":
                    if i + 1 < n and sql[i + 1] == "'":
                        out.extend([' ', ' '])
                        i += 2
                        continue
                    out.append(' ')
                    i += 1
                    break
                out.append(' ')
                i += 1
        elif c == '"':
            out.append(' ')
            i += 1
            while i < n:
                if sql[i] == '"':
                    if i + 1 < n and sql[i + 1] == '"':
                        out.extend([' ', ' '])
                        i += 2
                        continue
                    out.append(' ')
                    i += 1
                    break
                out.append(' ')
                i += 1
        elif c == '-' and i + 1 < n and sql[i + 1] == '-':
            end = sql.find('\n', i + 2)
            stop = n if end < 0 else end
            out.extend(' ' for _ in range(stop - i))
            i = stop
        elif c == '/' and i + 1 < n and sql[i + 1] == '*':
            end = sql.find('*/', i + 2)
            stop = n if end < 0 else end + 2
            out.extend(' ' for _ in range(stop - i))
            i = stop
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


PY_PG_CLIENT_HEADER = '''import base64, hashlib, hmac, json, os, socket, struct, sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

def pg_connect(host, port, user, password, database):
    s = socket.create_connection((host, port), timeout=8)
    s.settimeout(15)
    params = f"user\\x00{user}\\x00database\\x00{database}\\x00client_encoding\\x00UTF8\\x00\\x00".encode("utf-8")
    s.sendall(struct.pack("!II", 8 + len(params), 196608) + params)

    def recv_exact(n):
        buf = b""
        while len(buf) < n:
            chunk = s.recv(n - len(buf))
            if not chunk:
                raise EOFError("socket closed")
            buf += chunk
        return buf

    def recv_msg():
        t = recv_exact(1)
        ln = struct.unpack("!I", recv_exact(4))[0]
        body = recv_exact(ln - 4)
        return t, body

    while True:
        t, body = recv_msg()
        if t == b"E":
            raise RuntimeError("PG_ERR:" + body.decode("utf-8", "replace"))
        if t == b"R":
            auth_type = struct.unpack("!I", body[:4])[0]
            if auth_type == 0:
                pass
            elif auth_type == 3:
                pw = password.encode("utf-8") + b"\\x00"
                s.sendall(b"p" + struct.pack("!I", 4 + len(pw)) + pw)
            elif auth_type == 5:
                salt = body[4:8]
                h1 = hashlib.md5((password + user).encode("utf-8")).hexdigest().encode("ascii")
                h2 = "md5" + hashlib.md5(h1 + salt).hexdigest()
                pw = h2.encode("ascii") + b"\\x00"
                s.sendall(b"p" + struct.pack("!I", 4 + len(pw)) + pw)
            elif auth_type == 10:
                nonce = base64.b64encode(os.urandom(18)).decode("ascii")
                c_bare = f"n=,r={nonce}"
                c_first = "n,," + c_bare
                mech = b"SCRAM-SHA-256\\x00"
                cf_bytes = c_first.encode("utf-8")
                pkt = mech + struct.pack("!I", len(cf_bytes)) + cf_bytes
                s.sendall(b"p" + struct.pack("!I", 4 + len(pkt)) + pkt)
                t2, b2 = recv_msg()
                if t2 != b"R" or struct.unpack("!I", b2[:4])[0] != 11:
                    raise RuntimeError("SCRAM step1 unexpected")
                s_first = b2[4:].decode("utf-8")
                kv = dict(item.split("=", 1) for item in s_first.split(","))
                r_full = kv["r"]
                salt = base64.b64decode(kv["s"])
                iters = int(kv["i"])
                salted_pw = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iters)
                client_key = hmac.new(salted_pw, b"Client Key", hashlib.sha256).digest()
                stored_key = hashlib.sha256(client_key).digest()
                c_final_no_proof = f"c=biws,r={r_full}"
                auth_msg = f"{c_bare},{s_first},{c_final_no_proof}".encode("utf-8")
                client_sig = hmac.new(stored_key, auth_msg, hashlib.sha256).digest()
                proof = bytes(a ^ b for a, b in zip(client_key, client_sig))
                c_final = f"{c_final_no_proof},p={base64.b64encode(proof).decode('ascii')}".encode("utf-8")
                s.sendall(b"p" + struct.pack("!I", 4 + len(c_final)) + c_final)
                t3, b3 = recv_msg()
                if t3 == b"E":
                    raise RuntimeError("SCRAM auth failed")
            else:
                raise RuntimeError(f"Unsupported auth_type={auth_type}")
        elif t == b"Z":
            return s, recv_msg

def pg_query_dicts(s, recv_msg, sql, max_rows=50):
    q = sql.encode("utf-8") + b"\\x00"
    s.sendall(b"Q" + struct.pack("!I", 4 + len(q)) + q)
    cols = []
    rows = []
    total_rows = 0
    err = None
    while True:
        t, body = recv_msg()
        if t == b"T":
            ncols = struct.unpack("!H", body[:2])[0]
            pos = 2
            cols = []
            for _ in range(ncols):
                end = body.index(b"\\x00", pos)
                cols.append(body[pos:end].decode("utf-8", "replace").lower())
                pos = end + 1 + 18
        elif t == b"D":
            total_rows += 1
            if len(rows) < max_rows:
                ncols = struct.unpack("!H", body[:2])[0]
                pos = 2
                row = []
                for _ in range(ncols):
                    ln = struct.unpack("!i", body[pos:pos+4])[0]
                    pos += 4
                    if ln == -1:
                        row.append(None)
                    else:
                        row.append(body[pos:pos+ln].decode("utf-8", "replace"))
                        pos += ln
                rows.append(dict(zip(cols, row)))
        elif t == b"E":
            err = body.decode("utf-8", "replace")
        elif t == b"Z":
            if err:
                raise RuntimeError(err)
            return rows, total_rows
'''


def build_ps1(host, port, user, dbname, sql_list, max_rows, secret_var):
    if not re.match(r'^[A-Za-z_][A-Za-z0-9_]*$', secret_var):
        raise ValueError(f'Invalid secret_var name: {secret_var!r}')
    validated_queries = [validate_readonly_sql(q) for q in sql_list]
    capped_max_rows = max(1, min(int(max_rows), 50))

    queries_json = json.dumps(validated_queries, ensure_ascii=True)
    py_body = f'''{PY_PG_CLIENT_HEADER}
try:
    pw = os.environ.get("PG_PASS", "")
    s, rm = pg_connect({host!r}, {int(port)}, {user!r}, pw, {dbname!r})
    pg_query_dicts(s, rm, "SET default_transaction_read_only = on")
    queries = json.loads({queries_json!r})
    for qi, q in enumerate(queries):
        try:
            pg_query_dicts(s, rm, "BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '10000'; SET LOCAL lock_timeout = '2000'")
            try:
                rows, total_cnt = pg_query_dicts(s, rm, q, max_rows={capped_max_rows})
            finally:
                try:
                    pg_query_dicts(s, rm, "ROLLBACK")
                except Exception:
                    pass
            print(f"Q{{qi}}_CNT={{total_cnt}}")
            for ri, row in enumerate(rows):
                compact = " | ".join(f"{{k}}={{v}}" for k, v in row.items())
                print(f"Q{{qi}}[{{ri}}] {{compact}}")
        except Exception as qe:
            print(f"Q{{qi}}_ERR {{type(qe).__name__}}: {{str(qe)[:140]}}")
    s.close()
except Exception as ex:
    print("PG_EX:", type(ex).__name__, str(ex)[:140])
'''
    compile(py_body, '<pg_probe>', 'exec')
    co = zlib.compressobj(9, zlib.DEFLATED, -15)
    comp = co.compress(py_body.encode('utf-8')) + co.flush()
    b64 = base64.b64encode(comp).decode('ascii')

    return f'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Out-Chunk([string]$tag, [string]$s, [int]$maxLines) {{
    $clean = ($s -replace '[\\r\\n\\t]+', ' ').Trim()
    $idx = 0; $cnt = 0
    while ($idx -lt $clean.Length -and $cnt -lt $maxLines) {{
        $len = [Math]::Min(84, $clean.Length - $idx)
        Write-Output ($tag + $clean.Substring($idx, $len))
        $idx += 84; $cnt++
    }}
}}

function ConvertFrom-SecureToPlainAndClear([string]$varName) {{
    $sv = Get-Variable -Scope Global -Name $varName -ErrorAction SilentlyContinue
    if ($null -eq $sv -or $null -eq $sv.Value -or ($sv.Value -isnot [securestring])) {{
        throw ('MISSING_SECURE_VAR_' + $varName)
    }}
    $bstr = [IntPtr]::Zero
    try {{
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sv.Value)
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    }}
    finally {{
        if ($bstr -ne [IntPtr]::Zero) {{
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
        }}
        try {{ $sv.Value.Dispose() }} catch {{ }}
        Remove-Variable -Scope Global -Name $varName -Force -ErrorAction SilentlyContinue
    }}
}}

$runTag = Get-Date -Format 'HHmmss'
Clear-Host
try {{
    Write-Output ('BEGIN ' + $runTag + ' PG_RO')
    $env:PG_PASS = ConvertFrom-SecureToPlainAndClear '{secret_var}'
    try {{
        $msIn = New-Object IO.MemoryStream(,[Convert]::FromBase64String('{b64}'))
        $df = New-Object IO.Compression.DeflateStream($msIn, [IO.Compression.CompressionMode]::Decompress)
        $sr = New-Object IO.StreamReader($df, [Text.Encoding]::UTF8)
        $pySrc = $sr.ReadToEnd()
        $sr.Close()
        $oldEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        $hasPy = $false
        try {{ [void](& python -c 'import sys' 2>$null); if ($LASTEXITCODE -eq 0) {{ $hasPy = $true }} }} catch {{ }}
        if ($hasPy) {{
            $pyOut = @($pySrc | & python -X utf8 -)
        }} elseif ($null -ne (Get-Command py -ErrorAction SilentlyContinue)) {{
            $pyOut = @($pySrc | & py -3 -X utf8 -)
        }} else {{
            throw 'REMOTE_PYTHON3_NOT_FOUND'
        }}
        $ErrorActionPreference = $oldEap
        foreach ($ln in $pyOut) {{
            Out-Chunk '' ([string]$ln) 2
        }}
    }}
    finally {{
        Remove-Item Env:PG_PASS -ErrorAction SilentlyContinue
    }}
}}
catch {{
    Write-Output ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name + ' ' + $_.Exception.Message)
}}
Write-Output ('END ' + $runTag)
'''


def main():
    p = argparse.ArgumentParser(description='Build read-only PostgreSQL PowerShell probe for ToDesk')
    p.add_argument('--host', required=True, help='PostgreSQL host')
    p.add_argument('--port', type=int, default=5432, help='PostgreSQL port')
    p.add_argument('--user', required=True, help='PostgreSQL username')
    p.add_argument('--dbname', default='df_his', help='Database name (default: df_his)')
    p.add_argument('--sql', action='append', required=True, help='Read-only SQL query (repeatable)')
    p.add_argument('--max-rows', type=int, default=8, help='Max rows printed per query (default: 8)')
    p.add_argument('--secret-var', default='sec', help='Global SecureString variable name (default: sec)')
    p.add_argument('--out', required=True, help='Output .ps1 file path')
    args = p.parse_args()

    ps1 = build_ps1(args.host, args.port, args.user, args.dbname, args.sql, args.max_rows, args.secret_var)
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, 'w', encoding='ascii', newline='\n') as f:
        f.write(ps1)
    print(f'GENERATED_PG_PROBE={args.out} bytes={len(ps1)}')


if __name__ == '__main__':
    main()
