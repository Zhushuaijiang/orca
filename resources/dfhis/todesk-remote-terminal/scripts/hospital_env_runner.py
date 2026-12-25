#!/usr/bin/env python3
"""Hospital-agnostic Markdown environment parser & one-shot ToDesk probe launcher.

Works on ANY machine (macOS / Windows / Linux) against ANY DFHIS hospital environment
Markdown table (`<医院生产/测试环境信息>.md`), keeping all credentials strictly in process
memory (never echoed, never written into `.ps1` files, never passed on CLI argv).

Subcommands:
  inspect       Parse `<环境信息>.md` and print non-sensitive endpoints & usernames ONLY
                (passwords redacted as `***`), verifying table extraction before execution.
  loki-init     One-shot (~5s): parse Grafana/Loki URL + user + secret from `<环境信息>.md`,
                generate temporary pure-ASCII `.ps1`, inject secret via `todesk_exec.py run-ps
                --secret-env` in memory, set `$global:lokiBase` / `$global:lokiHeaders` /
                `$global:lokiDsId` on remote PowerShell, list service labels, and capture output.
  nacos-init    One-shot (~5s): parse Nacos URL + user + secret from `<环境信息>.md` and
                initialize `$global:nacosBase` + `$global:nacosAccessToken` without echo.
  pg-query      One-shot (~5s): parse PostgreSQL `host:port` + user + secret from `<环境信息>.md`,
                generate read-only PG v3 `.ps1` via `build_pg_probe.py`, and execute over ToDesk.
  selftest      Offline self-test verifying Markdown parsing, redaction, and script generation.
"""
import argparse
import ipaddress
import json
import os
import re
import subprocess
import sys
sys.dont_write_bytecode = True
import tempfile

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
TODESK_EXEC = os.path.join(SCRIPT_DIR, 'todesk_exec.py')
BUILD_PG = os.path.join(SCRIPT_DIR, 'build_pg_probe.py')
PSCHECK = os.path.join(SCRIPT_DIR, 'pscheck.py')


def clean_md_cell(cell):
    s = cell.strip()
    # Strip markdown links `[text](url)` -> keep visible text if it looks like host/url, else url
    s = re.sub(r'\[([^\]]*)\]\(([^)]+)\)', lambda m: m.group(1) if re.search(r'\d+\.\d+', m.group(1)) else m.group(2), s)
    s = re.sub(r'<br\s*/?>', ' ', s, flags=re.IGNORECASE)
    s = s.replace('\\_', '_').replace('\\[', '[').replace('\\]', ']').replace('\\|', '|')
    if len(s) >= 2 and s.startswith('`') and s.endswith('`'):
        s = s[1:-1]
    return s.strip()


def extract_http_url(text):
    # Handle broken markdown links like `[http://192.168.1.147:](...)9160` or `[http://](...)192.168.1.151:9000`
    raw = re.sub(r'\[([^\]]*)\]\([^)]*\)', r'\1', text)
    m = re.search(r'(https?://[A-Za-z0-9._-]+(?::\d+)?(?:/[A-Za-z0-9._/-]*)?)', raw)
    if m:
        return m.group(1).rstrip('/')
    m2 = re.search(r'(\d{1,3}(?:\.\d{1,3}){3}:\d+(?:/[A-Za-z0-9._/-]*)?)', raw)
    if m2:
        return 'http://' + m2.group(1).rstrip('/')
    return ''


_ZONE_ID_RE = re.compile(r'^[A-Za-z0-9._-]+$')


def extract_host_port(text, default_port=5432):
    s = text.strip()
    m_v6 = re.search(r'\[([0-9A-Fa-f:.A-Za-z0-9%_-]+)\](?::([^\s,;`|]*))?', s)
    if m_v6:
        host, port_tok = m_v6.group(1), m_v6.group(2)
        base, sep, zone = host.partition('%')
        if sep and not _ZONE_ID_RE.match(zone):
            return '', int(default_port)
        try:
            ipaddress.ip_address(base)
        except ValueError:
            return '', int(default_port)
        if port_tok is None:
            return host, int(default_port)
        if not re.match(r'^\d+$', port_tok):
            return '', int(default_port)
        port = int(port_tok)
        return (host, port) if 1 <= port <= 65535 else ('', int(default_port))
    m_lbl_v4 = re.search(r'[^\s:：]+[:：]\s*(\d{1,3}(?:\.\d{1,3}){3}):(\d+)(?![A-Za-z0-9.:])', s)
    if m_lbl_v4:
        ip_s, port_s = m_lbl_v4.group(1), m_lbl_v4.group(2)
        try:
            ipaddress.IPv4Address(ip_s)
        except ValueError:
            return '', int(default_port)
        port = int(port_s)
        return (ip_s, port) if 1 <= port <= 65535 else ('', int(default_port))
    m_v4p = re.search(r'(?<![A-Za-z0-9._:%-])([A-Za-z0-9._-]+):(\d+)(?![A-Za-z0-9.:])', s)
    if m_v4p:
        host, port_s = m_v4p.group(1), m_v4p.group(2)
        if not re.match(r'^[A-Za-z0-9]', host) or '..' in host:
            return '', int(default_port)
        if re.match(r'^\d+(?:\.\d+)*$', host):
            try:
                ipaddress.IPv4Address(host)
            except ValueError:
                return '', int(default_port)
        port = int(port_s)
        return (host, port) if 1 <= port <= 65535 else ('', int(default_port))
    for tok in re.split(r'[\s,`]+', s):
        if not tok:
            continue
        base, sep, zone = tok.partition('%')
        if sep and not _ZONE_ID_RE.match(zone):
            continue
        try:
            ipaddress.ip_address(base)
            return tok, int(default_port)
        except ValueError:
            pass
    return '', int(default_port)


def parse_hospital_env_md(md_path):
    """Parse standard DFHIS hospital environment Markdown tables without exposing secrets."""
    with open(md_path, 'r', encoding='utf-8') as f:
        text = f.read()

    services = {}
    for line in text.splitlines():
        s = line.strip()
        if not (s.startswith('|') and s.endswith('|')):
            continue
        cols = [c.strip() for c in re.split(r'(?<!\\)\|', s.strip('|'))]
        if len(cols) < 2 or all(re.match(r'^[-:\s]*$', c) for c in cols):
            continue
        key_raw = clean_md_cell(cols[0]).lower()
        addr_raw = clean_md_cell(cols[1]) if cols[1].strip().startswith('`') else cols[1]
        user = clean_md_cell(cols[2]) if len(cols) >= 3 else ''
        secret = cols[3].strip().replace('\\_', '_').replace('\\|', '|') if len(cols) >= 4 else ''
        if len(secret) >= 2 and secret.startswith('`') and secret.endswith('`'):
            secret = secret[1:-1]

        if 'grafana' in key_raw or ('loki' in key_raw and 'loki' not in services):
            services['loki'] = {
                'url': extract_http_url(addr_raw),
                'user': user or 'admin',
                'secret': secret,
            }
        elif 'nacos' in key_raw:
            u = extract_http_url(addr_raw)
            u = re.sub(r'/nacos/?$', '', u, flags=re.IGNORECASE)
            services['nacos'] = {
                'url': u,
                'user': user or 'nacos',
                'secret': secret,
            }
        elif 'postgres' in key_raw or key_raw in ('pg', '数据库', 'postgresql地址'):
            host, port = extract_host_port(clean_md_cell(addr_raw), default_port=5432)
            services['postgresql'] = {
                'host': host,
                'port': port,
                'user': user or 'df_zhushuju',
                'secret': secret,
            }
        elif '网关' in key_raw or 'gateway' in key_raw:
            services['gateway'] = {
                'url': extract_http_url(addr_raw),
            }
        elif 'skywalking' in key_raw or '链路追踪' in key_raw or key_raw in ('sw', 'sw地址'):
            u = extract_http_url(addr_raw)
            services['skywalking'] = {
                'url': u,
                'user': user,
                'secret': secret,
            }
    return services


def build_loki_init_ps1(loki_url, loki_user, label_filter_regex):
    if not re.match(r'^https?://[A-Za-z0-9._:-]+(?:/[A-Za-z0-9._/-]*)?$', loki_url):
        raise ValueError(f'Unsafe or invalid Loki base URL: {loki_url!r}')
    if not re.match(r'^[A-Za-z0-9._@-]+$', loki_user):
        raise ValueError(f'Unsafe Loki username: {loki_user!r}')
    if any(ord(c) > 126 for c in label_filter_regex) or "'" in label_filter_regex:
        raise ValueError('label_filter_regex must be pure ASCII without single quotes')

    return f'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function W([string]$s) {{
    $clean = ($s -replace '[\\r\\n\\t]+', ' ').Trim()
    if ($clean.Length -gt 93) {{ $clean = $clean.Substring(0, 92) + '~' }}
    Write-Output $clean
}}

function Out-Chunk([string]$tag, [string]$s, [int]$maxLines) {{
    $clean = ($s -replace '[\\r\\n\\t]+', ' ').Trim()
    $idx = 0; $cnt = 0
    while ($idx -lt $clean.Length -and $cnt -lt $maxLines) {{
        $len = [Math]::Min(80, $clean.Length - $idx)
        Write-Output ($tag + $clean.Substring($idx, $len))
        $idx += 80; $cnt++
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
try {{ Clear-Host }} catch {{ }}
try {{
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    W ('BEGIN ' + $runTag + ' LOKI_INIT')
    $plain = ConvertFrom-SecureToPlainAndClear 'sec'
    try {{
        $pairBytes = [Text.Encoding]::UTF8.GetBytes('{loki_user}:' + $plain)
        $basic = [Convert]::ToBase64String($pairBytes)
        [Array]::Clear($pairBytes, 0, $pairBytes.Length)
        $global:lokiBase = '{loki_url}'
        $global:lokiHeaders = @{{ Authorization = ('Basic ' + $basic) }}
    }}
    finally {{
        $plain = $null
    }}

    $dsList = @(Invoke-RestMethod -Uri ($global:lokiBase + '/api/datasources') -Headers $global:lokiHeaders -Method Get -TimeoutSec 15)
    $lokiDs = @($dsList | Where-Object {{ $_.type -eq 'loki' }})
    if ($lokiDs.Count -eq 0) {{ throw 'NO_LOKI_DS' }}
    $global:lokiDsId = $lokiDs[0].id
    $dsSummary = @($dsList | ForEach-Object {{ [string]$_.id + ':' + [string]$_.type + ':' + [string]$_.name }}) -join ';'
    W ('GRAFANA_OK ds=' + $dsSummary)

    $lblResp = Invoke-RestMethod -Uri ($global:lokiBase + '/api/datasources/proxy/' + $global:lokiDsId + '/loki/api/v1/labels') -Headers $global:lokiHeaders -Method Get -TimeoutSec 15
    foreach ($ln in @('app', 'job', 'service_name')) {{
        if (@($lblResp.data) -contains $ln) {{
            $vr = Invoke-RestMethod -Uri ($global:lokiBase + '/api/datasources/proxy/' + $global:lokiDsId + '/loki/api/v1/label/' + $ln + '/values') -Headers $global:lokiHeaders -Method Get -TimeoutSec 15
            $matched = @($vr.data | Where-Object {{ $_ -match '{label_filter_regex}' }})
            Out-Chunk ($ln + '=') ($matched -join ',') 4
            break
        }}
    }}
}}
catch {{
    W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name + ' ' + $_.Exception.Message)
}}
W ('END ' + $runTag)
'''


def build_nacos_init_ps1(nacos_url, nacos_user):
    if not re.match(r'^https?://[A-Za-z0-9._:-]+(?:/[A-Za-z0-9._/-]*)?$', nacos_url):
        raise ValueError(f'Unsafe or invalid Nacos base URL: {nacos_url!r}')
    if not re.match(r'^[A-Za-z0-9._@-]+$', nacos_user):
        raise ValueError(f'Unsafe Nacos username: {nacos_user!r}')

    return f'''$ErrorActionPreference = 'Stop'
function W([string]$s) {{
    if ($s.Length -gt 93) {{ $s = $s.Substring(0, 92) + '~' }}
    Write-Output $s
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
        if ($bstr -ne [IntPtr]::Zero) {{ [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }}
        try {{ $sv.Value.Dispose() }} catch {{ }}
        Remove-Variable -Scope Global -Name $varName -Force -ErrorAction SilentlyContinue
    }}
}}
$runTag = Get-Date -Format 'HHmmss'
try {{ Clear-Host }} catch {{ }}
try {{
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    W ('BEGIN ' + $runTag + ' NACOS_INIT')
    $plain = ConvertFrom-SecureToPlainAndClear 'sec'
    try {{
        $body = 'username=' + [uri]::EscapeDataString('{nacos_user}') + '&password=' + [uri]::EscapeDataString($plain)
        $global:nacosBase = '{nacos_url}'
        $resp = Invoke-RestMethod -Uri ($global:nacosBase + '/nacos/v1/auth/users/login') -Method Post -ContentType 'application/x-www-form-urlencoded' -Body $body -TimeoutSec 15
        if ([string]::IsNullOrWhiteSpace([string]$resp.accessToken)) {{ throw 'NACOS_TOKEN_EMPTY' }}
        $global:nacosAccessToken = [string]$resp.accessToken
    }}
    finally {{
        $body = $null; $plain = $null
    }}
    $ns = Invoke-RestMethod -Uri ($global:nacosBase + '/nacos/v1/console/namespaces?accessToken=' + [uri]::EscapeDataString($global:nacosAccessToken)) -Method Get -TimeoutSec 15
    $nsSummary = @($ns.data | ForEach-Object {{ [string]$_.namespaceShowName + '(' + [string]$_.configCount + ')' }}) -join ','
    W ('NACOS_OK ttl=' + [string]$resp.tokenTtl + ' ns=' + $nsSummary)
}}
catch {{
    W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name + ' ' + $_.Exception.Message)
}}
W ('END ' + $runTag)
'''


def append_todesk_target_flags(cmd, args):
    if args.activate:
        cmd.append('--activate')
    if args.window_id:
        cmd.extend(['--window-id', str(args.window_id)])
    if args.click_x is not None and args.click_y is not None:
        cmd.extend(['--click-x', str(args.click_x), '--click-y', str(args.click_y)])
    if args.rect:
        cmd.extend(['--rect', args.rect])
    if args.auto_window or (not args.window_id and args.click_x is None):
        cmd.append('--auto-window')
    if args.window_title:
        cmd.extend(['--window-title', args.window_title])
    cmd.extend(['--wait-ms', str(args.wait_ms)])


def run_ps_with_in_memory_secret(ps1_content, secret_value, output_prefix, args):
    if not secret_value:
        raise RuntimeError('Parsed secret is empty in environment Markdown file')
    with tempfile.TemporaryDirectory() as td:
        ps1_path = os.path.join(td, 'probe.ps1')
        with open(ps1_path, 'w', encoding='ascii') as f:
            f.write(ps1_content)
        env = os.environ.copy()
        env['_DFHIS_MEM_SEC'] = secret_value
        cmd = [sys.executable, '-I', '-X', 'utf8', TODESK_EXEC, 'run-ps', ps1_path, output_prefix, '--secret-env', '_DFHIS_MEM_SEC']
        append_todesk_target_flags(cmd, args)
        return subprocess.run(cmd, env=env).returncode


def cmd_inspect(args):
    svcs = parse_hospital_env_md(args.env_md)
    redacted = {}
    for k, v in svcs.items():
        d = dict(v)
        if 'secret' in d:
            d['hasSecret'] = bool(d.pop('secret'))
        redacted[k] = d
    print(json.dumps(redacted, ensure_ascii=False, indent=2))
    return 0


def cmd_loki_init(args):
    svcs = parse_hospital_env_md(args.env_md)
    if 'loki' not in svcs or not svcs['loki'].get('url'):
        sys.stderr.write('No Loki/Grafana entry found in Markdown table\n')
        return 2
    lk = svcs['loki']
    ps1 = build_loki_init_ps1(lk['url'], lk['user'], args.label_filter)
    return run_ps_with_in_memory_secret(ps1, lk['secret'], args.output_prefix, args)


def cmd_nacos_init(args):
    svcs = parse_hospital_env_md(args.env_md)
    if 'nacos' not in svcs or not svcs['nacos'].get('url'):
        sys.stderr.write('No Nacos entry found in Markdown table\n')
        return 2
    nc = svcs['nacos']
    ps1 = build_nacos_init_ps1(nc['url'], nc['user'])
    return run_ps_with_in_memory_secret(ps1, nc['secret'], args.output_prefix, args)


def cmd_pg_query(args):
    svcs = parse_hospital_env_md(args.env_md)
    if 'postgresql' not in svcs or not svcs['postgresql'].get('host'):
        sys.stderr.write('No PostgreSQL entry found in Markdown table\n')
        return 2
    pg = svcs['postgresql']
    with tempfile.TemporaryDirectory() as td:
        ps1_path = os.path.join(td, 'pg_ro.ps1')
        build_cmd = [
            sys.executable, '-I', '-X', 'utf8', BUILD_PG,
            '--host', pg['host'],
            '--port', str(pg['port']),
            '--user', pg['user'],
            '--dbname', args.dbname,
            '--sslmode', args.sslmode,
            '--max-rows', str(args.max_rows),
            '--out', ps1_path,
        ]
        for q in args.sql:
            build_cmd.extend(['--sql', q])
        b_res = subprocess.run(build_cmd)
        if b_res.returncode != 0:
            return b_res.returncode
        env = os.environ.copy()
        env['_DFHIS_MEM_SEC'] = pg['secret']
        cmd = [sys.executable, '-I', '-X', 'utf8', TODESK_EXEC, 'run-ps', ps1_path, args.output_prefix, '--secret-env', '_DFHIS_MEM_SEC']
        append_todesk_target_flags(cmd, args)
        return subprocess.run(cmd, env=env).returncode


def cmd_selftest(_args):
    sample_md = """# 示例医院生产环境信息
| nacos地址 | [http://10.0.0.14:8848/nacos](http://10.0.0.14:8848/nacos) | nacos | mock_nacos_pw |
| --- | --- | --- | --- |
| 网关地址 | [http://10.0.0.17:9000](http://10.0.0.17:9000) | | |
| postgresql地址 | 10.0.0.11:5000 | df\\_zhushuju | mock_pg_pw |
| loki地址 | [http://10.0.0.10:3000](http://10.0.0.10:3000) | admin | mock_loki_pw |
| skywalking地址 | [http://10.0.0.15:28080](http://10.0.0.15:28080) | | |
"""
    with tempfile.TemporaryDirectory() as td:
        md_file = os.path.join(td, 'env.md')
        with open(md_file, 'w', encoding='utf-8') as f:
            f.write(sample_md)
        svcs = parse_hospital_env_md(md_file)
        assert svcs['loki']['url'] == 'http://10.0.0.10:3000' and svcs['loki']['user'] == 'admin'
        assert svcs['nacos']['url'] == 'http://10.0.0.14:8848' and svcs['nacos']['user'] == 'nacos'
        assert svcs['postgresql']['host'] == '10.0.0.11' and svcs['postgresql']['port'] == 5000
        assert svcs['postgresql']['user'] == 'df_zhushuju'
        assert svcs['gateway']['url'] == 'http://10.0.0.17:9000'
        assert svcs['skywalking']['url'] == 'http://10.0.0.15:28080'

        loki_ps1 = os.path.join(td, 'loki.ps1')
        nacos_ps1 = os.path.join(td, 'nacos.ps1')
        with open(loki_ps1, 'w', encoding='ascii') as f:
            f.write(build_loki_init_ps1(svcs['loki']['url'], svcs['loki']['user'], 'oapi|sapi|zhuyuan'))
        with open(nacos_ps1, 'w', encoding='ascii') as f:
            f.write(build_nacos_init_ps1(svcs['nacos']['url'], svcs['nacos']['user']))
        chk = subprocess.run([sys.executable, '-I', PSCHECK, loki_ps1, nacos_ps1], capture_output=True, text=True)
        assert chk.returncode == 0, f'pscheck failed: {chk.stdout} {chk.stderr}'
    print('HOSPITAL_ENV_RUNNER_SELFTEST_OK')
    return 0


def add_common_todesk_args(sp, default_wait=5000):
    sp.add_argument('--activate', action='store_true', help='Activate ToDesk before clicking')
    sp.add_argument('--auto-window', action='store_true', help='Auto-select active ToDesk terminal window')
    sp.add_argument('--window-id', type=int, help='Explicit ToDesk window ID')
    sp.add_argument('--window-title', help='Substring filter for ToDesk window title')
    sp.add_argument('--click-x', type=int, help='Explicit click X')
    sp.add_argument('--click-y', type=int, help='Explicit click Y')
    sp.add_argument('--rect', help='Explicit crop rect x,y,w,h')
    sp.add_argument('--wait-ms', type=int, default=default_wait, help='Wait time after Return before capture')


def build_parser():
    p = argparse.ArgumentParser(description='Generic hospital Markdown environment parser & ToDesk probe runner')
    sub = p.add_subparsers(dest='subcmd', required=True)

    ins = sub.add_parser('inspect', help='Inspect parsed endpoints/usernames with secrets redacted')
    ins.add_argument('--env-md', required=True, help='Path to hospital environment .md file')
    ins.set_defaults(func=cmd_inspect)

    lk = sub.add_parser('loki-init', help='One-shot Grafana/Loki auth + label discovery over ToDesk')
    lk.add_argument('--env-md', required=True, help='Path to hospital environment .md file')
    lk.add_argument('--output-prefix', required=True, help='Screenshot output prefix')
    lk.add_argument('--label-filter', default='oapi|sapi|zhuyuan|shenqing|shengqing|jianyan|gateway|cdr', help='ASCII regex to filter service label values')
    add_common_todesk_args(lk, default_wait=4500)
    lk.set_defaults(func=cmd_loki_init)

    nc = sub.add_parser('nacos-init', help='One-shot Nacos auth + namespace discovery over ToDesk')
    nc.add_argument('--env-md', required=True, help='Path to hospital environment .md file')
    nc.add_argument('--output-prefix', required=True, help='Screenshot output prefix')
    add_common_todesk_args(nc, default_wait=4500)
    nc.set_defaults(func=cmd_nacos_init)

    pg = sub.add_parser('pg-query', help='One-shot read-only PostgreSQL query over ToDesk (requires only remote python)')
    pg.add_argument('--env-md', required=True, help='Path to hospital environment .md file')
    pg.add_argument('--output-prefix', required=True, help='Screenshot output prefix')
    pg.add_argument('--dbname', default='df_his', help='Database name (default: df_his)')
    pg.add_argument('--sslmode', choices=('disable', 'prefer', 'require'), default='prefer', help='PostgreSQL TLS mode aligned with libpq (default: prefer; prefer/require do not verify certificates)')
    pg.add_argument('--sql', action='append', required=True, help='Read-only SELECT query (repeatable)')
    pg.add_argument('--max-rows', type=int, default=10, help='Max rows printed per query')
    add_common_todesk_args(pg, default_wait=5000)
    pg.set_defaults(func=cmd_pg_query)

    st = sub.add_parser('selftest', help='Run offline self-test')
    st.set_defaults(func=cmd_selftest)
    return p


if __name__ == '__main__':
    if '--selftest' in sys.argv[1:]:
        sys.exit(cmd_selftest(None))
    parser = build_parser()
    parsed = parser.parse_args()
    sys.exit(parsed.func(parsed))
