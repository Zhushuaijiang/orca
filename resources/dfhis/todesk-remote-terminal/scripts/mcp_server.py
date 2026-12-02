#!/usr/bin/env python3
"""Zero-dependency cross-platform stdio MCP Server (`his-remote-ops`) for ToDesk hospital ops.

Provides high-level, credential-isolated, OCR-backed tools so any AI agent (Claude, Codex,
Antigravity, OpenCode, Grok, etc. on macOS or Windows) can troubleshoot hospital environments
over ToDesk Remote Terminal in a single tool call without manually crafting PowerShell wrappers
or reading screenshots.

Tools exposed:
  1. todesk_status          Read-only ToDesk window preflight + optional hospital .md inspection
  2. todesk_loki_query      One-shot Grafana/Loki auth + LogQL query (supports Chinese keywords)
  3. todesk_pg_readonly     One-shot pure-Python PG v3 read-only SELECT query over ToDesk
  4. todesk_nacos_get       One-shot Nacos namespace/config inspection (auto-masks YAML secrets)
  5. todesk_exec_powershell Universal PowerShell 5.1 escape hatch (+ passive capture mode)
  6. todesk_cleanup         Wipe remote `$global:*` session tokens/headers and verify LEFT=0
"""
import json
import os
import random
import re
import subprocess
import sys
import tempfile
import time

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import hospital_env_runner as env_runner  # noqa: E402
import native_ocr  # noqa: E402
import pscheck  # noqa: E402
import todesk_exec  # noqa: E402

SERVER_NAME = 'his-remote-ops'
SERVER_VERSION = '1.0.0'
SUPPORTED_PROTOCOLS = ('2025-06-18', '2025-03-26', '2024-11-05')
DEFAULT_PROTOCOL = '2024-11-05'

CLEANUP_TEMPLATE = os.path.join(os.path.dirname(SCRIPT_DIR), 'templates', 'cred_cleanup.ps1')
BUILD_PG_SCRIPT = os.path.join(SCRIPT_DIR, 'build_pg_probe.py')


def ps_ascii_string_expr(text):
    """Encode arbitrary UTF-8 string (including Chinese) into a pure-ASCII PowerShell expression."""
    if text == '':
        return "''"
    chunks = []
    ascii_buf = []

    def flush_ascii():
        if ascii_buf:
            s = ''.join(ascii_buf).replace("'", "''")
            chunks.append(f"'{s}'")
            ascii_buf.clear()

    for ch in text:
        code = ord(ch)
        if 32 <= code <= 126:
            ascii_buf.append(ch)
        elif ch == '\n':
            flush_ascii()
            chunks.append('[char]10')
        elif ch == '\r':
            flush_ascii()
            chunks.append('[char]13')
        elif ch == '\t':
            flush_ascii()
            chunks.append('[char]9')
        elif code <= 0xFFFF:
            flush_ascii()
            chunks.append(f'[char]0x{code:04x}')
        else:
            flush_ascii()
            u16 = ch.encode('utf-16-le')
            lo = int.from_bytes(u16[0:2], 'little')
            hi = int.from_bytes(u16[2:4], 'little')
            chunks.append(f'([string][char]0x{lo:04x}+[char]0x{hi:04x})')
    flush_ascii()
    return chunks[0] if len(chunks) == 1 else '(' + ' + '.join(chunks) + ')'


def collect_secrets_from_md(env_md_path):
    secrets = []
    if env_md_path and os.path.isfile(os.path.expanduser(env_md_path)):
        try:
            svcs = env_runner.parse_hospital_env_md(os.path.expanduser(env_md_path))
            for v in svcs.values():
                sec = v.get('secret', '')
                if sec and len(sec) >= 2:
                    secrets.append(sec)
        except Exception:
            pass
    return secrets


def redact_text(text, secrets):
    if not text:
        return ''
    out = text
    for sec in secrets:
        if sec and len(sec) >= 2:
            out = out.replace(sec, '***REDACTED***')
    out = re.sub(r'(?i)(Authorization\s*[:=]\s*(?:Basic|Bearer)\s+)[A-Za-z0-9._+/=-]{6,}', r'\1***REDACTED***', out)
    out = re.sub(r'(?i)(accessToken=)[^&\s\'"]+', r'\1***REDACTED***', out)
    # Scrub accidental command-not-found echo if a secret was ever pasted onto a raw prompt
    out = re.sub(r"(?m)^[^\r\n]*is not recognized as the name of a cmdlet[^\r\n]*$", '[REDACTED_CMD_NOT_FOUND_LINE]', out)
    return out


def extract_clean_ocr_block(ocr_text, run_tag=None):
    """If OCR text contains `BEGIN <tag>`, trim noisy base64 paste lines above `BEGIN`."""
    if not ocr_text:
        return '', False
    lines = ocr_text.splitlines()
    begin_idx = None
    has_end = False
    for idx, ln in enumerate(lines):
        if run_tag:
            if f'BEGIN {run_tag}' in ln:
                begin_idx = idx
                has_end = False
            elif f'END {run_tag}' in ln:
                has_end = True
        else:
            if re.search(r'\bBEGIN\s+\d{4,6}\b', ln):
                begin_idx = idx
                has_end = False
            elif re.search(r'\bEND\s+\d{4,6}\b', ln):
                has_end = True
    if begin_idx is not None:
        lines = lines[begin_idx:]
    return '\n'.join(lines).strip(), has_end


def _ensure_private_capture_dir():
    artifact_dir = os.path.join(tempfile.gettempdir(), f'dfhis-remote-ops-{os.getuid() if hasattr(os, "getuid") else "win"}')
    os.makedirs(artifact_dir, mode=0o700, exist_ok=True)
    if os.name != 'nt':
        try:
            os.chmod(artifact_dir, 0o700)
        except OSError:
            pass
    # Prune any leftover debug captures older than 5 minutes (zero PHI retention)
    now = time.time()
    try:
        for fn in os.listdir(artifact_dir):
            fp = os.path.join(artifact_dir, fn)
            if os.path.isfile(fp) and (now - os.path.getmtime(fp)) > 300:
                try:
                    os.remove(fp)
                except OSError:
                    pass
    except OSError:
        pass
    return artifact_dir


def _cleanup_capture_files(files_to_remove):
    for fp in files_to_remove:
        if fp and os.path.isfile(fp):
            try:
                os.remove(fp)
            except OSError:
                pass


def execute_ps_and_ocr(
    ps1_content,
    secret_value=None,
    window_title=None,
    wait_ms=5000,
    activate=True,
    extra_secrets=None,
    expect_end_marker=True,
    run_tag=None,
    max_passive_polls=3,
):
    """Run pure-ASCII PowerShell over ToDesk, auto-poll passive captures until END marker, OCR, and purge PNGs."""
    problems = pscheck.check_text(ps1_content.encode('utf-8'))
    if problems:
        return {
            'ok': False,
            'stage': 'pscheck',
            'error': 'PowerShell 5.1 pre-flight check failed:\n' + '\n'.join(f'- {p}' for p in problems),
        }

    secrets_to_scrub = list(extra_secrets or [])
    if secret_value and len(secret_value) >= 2:
        secrets_to_scrub.append(secret_value)

    artifact_dir = _ensure_private_capture_dir()
    stamp = time.strftime('%Y%m%d_%H%M%S') + f'_{os.getpid()}_{random.randint(100, 999)}'
    out_prefix = os.path.join(artifact_dir, f'cap_{stamp}')
    created_pngs = []

    try:
        with tempfile.TemporaryDirectory() as td:
            ps1_path = os.path.join(td, 'probe.ps1')
            with open(ps1_path, 'w', encoding='ascii', newline='\n') as f:
                f.write(ps1_content)

            wait_int = max(0, int(wait_ms))
            cmd = [
                sys.executable, '-I', '-X', 'utf8',
                os.path.join(SCRIPT_DIR, 'todesk_exec.py'),
                'run-ps', ps1_path, out_prefix,
                '--auto-window', '--wait-ms', str(wait_int),
            ]
            if activate:
                cmd.append('--activate')
            if window_title:
                cmd.extend(['--window-title', str(window_title)])

            env = os.environ.copy()
            if secret_value:
                env['_DFHIS_MCP_SEC'] = secret_value
                cmd.extend(['--secret-env', '_DFHIS_MCP_SEC'])

            proc_timeout = max(60, (wait_int // 1000) + 35)
            res = subprocess.run(cmd, env=env, capture_output=True, encoding='utf-8', errors='replace', timeout=proc_timeout)
            created_pngs.extend([f'{out_prefix}_term.png', f'{out_prefix}_term_big.png'])
            if res.returncode != 0:
                err_msg = redact_text((res.stderr or res.stdout).strip(), secrets_to_scrub)
                _cleanup_capture_files(created_pngs)
                return {
                    'ok': False,
                    'stage': 'todesk_exec',
                    'error': err_msg or f'todesk_exec exited with code {res.returncode}',
                }

        big_img = f'{out_prefix}_term_big.png'
        raw_img = f'{out_prefix}_term.png'
        target_img = big_img if os.path.isfile(big_img) else raw_img

        ocr = native_ocr.recognize_image(target_img)
        cleaned_text, has_end = extract_clean_ocr_block(ocr.get('text', ''), run_tag=run_tag)

        polls = 0
        while expect_end_marker and not has_end and polls < max_passive_polls:
            polls += 1
            poll_prefix = f'{out_prefix}_p{polls}'
            cap_cmd = [
                sys.executable, '-I', '-X', 'utf8',
                os.path.join(SCRIPT_DIR, 'todesk_exec.py'),
                'capture', poll_prefix, '--auto-window', '--wait-ms', '2500',
            ]
            if window_title:
                cap_cmd.extend(['--window-title', str(window_title)])
            cap_res = subprocess.run(cap_cmd, capture_output=True, encoding='utf-8', errors='replace', timeout=25)
            created_pngs.extend([f'{poll_prefix}_term.png', f'{poll_prefix}_term_big.png'])
            if cap_res.returncode != 0:
                break
            p_big = f'{poll_prefix}_term_big.png'
            p_raw = f'{poll_prefix}_term.png'
            target_img = p_big if os.path.isfile(p_big) else p_raw
            ocr = native_ocr.recognize_image(target_img)
            cleaned_text, has_end = extract_clean_ocr_block(ocr.get('text', ''), run_tag=run_tag)

        safe_text = redact_text(cleaned_text or ocr.get('text', ''), secrets_to_scrub)
        ocr_ok = bool(ocr.get('ok'))
        # Purge PHI terminal screenshots immediately once OCR succeeds
        if ocr_ok:
            _cleanup_capture_files(created_pngs)
        return {
            'ok': True,
            'ocrOk': ocr_ok,
            'ocrEngine': ocr.get('engine', 'unknown'),
            'endMarkerSeen': has_end,
            'passivePolls': polls,
            'terminalText': safe_text,
            **(({'debugScreenshotPath': target_img}) if not ocr_ok else {}),
        }
    except Exception:
        _cleanup_capture_files(created_pngs)
        raise


def build_loki_query_ps1(loki_url, loki_user, logql, minutes_ago, start_time, end_time, limit, direction, run_tag):
    if not re.match(r'^https?://[A-Za-z0-9._:-]+(?:/[A-Za-z0-9._/-]*)?$', loki_url):
        raise ValueError(f'Invalid Loki URL: {loki_url!r}')
    if not re.match(r'^[A-Za-z0-9._@-]+$', loki_user):
        raise ValueError(f'Invalid Loki username: {loki_user!r}')
    direction_clean = 'FORWARD' if str(direction).upper() == 'FORWARD' else 'BACKWARD'
    limit_int = max(1, min(int(limit), 100))
    logql_expr = ps_ascii_string_expr(logql)

    if start_time and end_time:
        if not re.match(r'^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$', start_time):
            raise ValueError('start_time must match YYYY-MM-DD HH:MM:SS')
        if not re.match(r'^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$', end_time):
            raise ValueError('end_time must match YYYY-MM-DD HH:MM:SS')
        time_block = f'''    $dtStart = [DateTime]::Parse('{start_time}').ToUniversalTime()
    $dtEnd = [DateTime]::Parse('{end_time}').ToUniversalTime()'''
    else:
        mins = max(1, min(int(minutes_ago), 1440))
        time_block = f'''    $dtEnd = [DateTime]::UtcNow
    $dtStart = $dtEnd.AddMinutes(-{mins})'''

    sort_flag = '' if direction_clean == 'FORWARD' else '-Descending'

    return f'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function W([string]$s) {{
    $clean = ($s -replace '[\\r\\n\\t]+', ' ').Trim()
    if ($clean.Length -gt 108) {{ $clean = $clean.Substring(0, 107) + '~' }}
    Write-Output $clean
}}

function Strip-CriPrefix([string]$line) {{
    return ($line -replace '^\\S+\\s+std(?:out|err)\\s+[FP]\\s+', '')
}}

function ConvertFrom-SecureToPlainAndClear([string]$varName) {{
    $sv = Get-Variable -Scope Global -Name $varName -ErrorAction SilentlyContinue
    if ($null -eq $sv -or $null -eq $sv.Value -or ($sv.Value -isnot [securestring])) {{
        return $null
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

$runTag = '{run_tag}'
Clear-Host
try {{
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    W ('BEGIN ' + $runTag + ' LOKI_QUERY')
    $lokiBase = '{loki_url}'
    $lokiHeaders = $null
    $plain = ConvertFrom-SecureToPlainAndClear 'sec'
    if ($null -ne $plain) {{
        try {{
            $pairBytes = [Text.Encoding]::UTF8.GetBytes('{loki_user}:' + $plain)
            $basic = [Convert]::ToBase64String($pairBytes)
            [Array]::Clear($pairBytes, 0, $pairBytes.Length)
            $lokiHeaders = @{{ Authorization = ('Basic ' + $basic) }}
        }}
        finally {{
            $plain = $null; $basic = $null
        }}
    }} elseif ($null -ne $global:lokiHeaders -and $global:lokiBase -eq '{loki_url}') {{
        $lokiHeaders = $global:lokiHeaders
    }}
    if ($null -eq $lokiHeaders) {{ throw 'LOKI_AUTH_MISSING' }}

    $dsList = @(Invoke-RestMethod -Uri ($lokiBase + '/api/datasources') -Headers $lokiHeaders -Method Get -TimeoutSec 15)
    $lokiDs = @($dsList | Where-Object {{ $_.type -eq 'loki' }})
    if ($lokiDs.Count -eq 0) {{ throw 'NO_LOKI_DATASOURCE' }}
    $lokiDsId = $lokiDs[0].id

{time_block}
    $epoch = New-Object DateTime(1970, 1, 1, 0, 0, 0, [DateTimeKind]::Utc)
    $startNs = [string][int64](($dtStart - $epoch).TotalMilliseconds * 1000000)
    $endNs = [string][int64](($dtEnd - $epoch).TotalMilliseconds * 1000000)
    $qStr = {logql_expr}
    $uri = $lokiBase + '/api/datasources/proxy/' + $lokiDsId + '/loki/api/v1/query_range?query=' + [uri]::EscapeDataString($qStr) + '&start=' + $startNs + '&end=' + $endNs + '&limit={limit_int}&direction={direction_clean}'
    $resp = Invoke-RestMethod -Uri $uri -Headers $lokiHeaders -Method Get -TimeoutSec 25
    $items = @()
    foreach ($st in @($resp.data.result)) {{
        $appName = [string]$st.stream.app
        if ([string]::IsNullOrEmpty($appName)) {{ $appName = [string]$st.stream.job }}
        foreach ($v in @($st.values)) {{
            $ns = [double]$v[0]
            $localTs = $epoch.AddMilliseconds($ns / 1000000.0).ToLocalTime().ToString('HH:mm:ss.fff')
            $body = Strip-CriPrefix ([string]$v[1])
            $items += [PSCustomObject]@{{ Ns = $ns; Line = ($localTs + ' [' + $appName + '] ' + $body) }}
        }}
    }}
    $sorted = @($items | Sort-Object -Property Ns {sort_flag})
    W ('HITS=' + $sorted.Count)
    $shown = 0
    foreach ($it in $sorted) {{
        if ($shown -ge 28) {{ break }}
        W $it.Line
        $shown++
    }}
}}
catch {{
    W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name + ' ' + $_.Exception.Message)
}}
finally {{
    $lokiHeaders = $null
}}
W ('END ' + $runTag)
'''


def build_nacos_query_ps1(nacos_url, nacos_user, data_id, namespace, group, grep_pattern, run_tag):
    if not re.match(r'^https?://[A-Za-z0-9._:-]+(?:/[A-Za-z0-9._/-]*)?$', nacos_url):
        raise ValueError(f'Invalid Nacos URL: {nacos_url!r}')
    if not re.match(r'^[A-Za-z0-9._@-]+$', nacos_user):
        raise ValueError(f'Invalid Nacos user: {nacos_user!r}')
    ns_expr = ps_ascii_string_expr(namespace or '')
    did_expr = ps_ascii_string_expr(data_id or '')
    grp_expr = ps_ascii_string_expr(group or 'DEFAULT_GROUP')
    grep_expr = ps_ascii_string_expr(grep_pattern or '')

    return f'''$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function W([string]$s) {{
    $clean = ($s -replace '[\\r\\n\\t]+', ' ').Trim()
    if ($clean.Length -gt 105) {{ $clean = $clean.Substring(0, 104) + '~' }}
    Write-Output $clean
}}

function Mask-SecretLine([string]$line) {{
    $pat = '(?i)(password|passwd|secret|token|access[-_]?key|private[-_]?key|api[-_]?key|app[-_]?secret|sm4[-_]?key|aes[-_]?key|sign[-_]?key|jwt[-_]?key)\\s*[:=]'
    if ($line -match $pat) {{
        return ($line -replace '(?i)((?:password|passwd|secret|token|access[-_]?key|private[-_]?key|api[-_]?key|app[-_]?secret|sm4[-_]?key|aes[-_]?key|sign[-_]?key|jwt[-_]?key)\\s*[:=]\\s*).*$', '$1***REDACTED***')
    }}
    return $line
}}

function ConvertFrom-SecureToPlainAndClear([string]$varName) {{
    $sv = Get-Variable -Scope Global -Name $varName -ErrorAction SilentlyContinue
    if ($null -eq $sv -or $null -eq $sv.Value -or ($sv.Value -isnot [securestring])) {{
        return $null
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

$runTag = '{run_tag}'
Clear-Host
try {{
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    W ('BEGIN ' + $runTag + ' NACOS_GET')
    $nacosBase = '{nacos_url}'
    $accessToken = $null
    $plain = ConvertFrom-SecureToPlainAndClear 'sec'
    if ($null -ne $plain) {{
        try {{
            $body = 'username=' + [uri]::EscapeDataString('{nacos_user}') + '&password=' + [uri]::EscapeDataString($plain)
            $login = Invoke-RestMethod -Uri ($nacosBase + '/nacos/v1/auth/users/login') -Method Post -ContentType 'application/x-www-form-urlencoded' -Body $body -TimeoutSec 15
            $accessToken = [string]$login.accessToken
        }}
        finally {{
            $body = $null; $plain = $null
        }}
    }} elseif (-not [string]::IsNullOrWhiteSpace($global:nacosAccessToken)) {{
        $accessToken = $global:nacosAccessToken
    }}
    if ([string]::IsNullOrWhiteSpace($accessToken)) {{ throw 'NACOS_TOKEN_EMPTY' }}
    $nacosHdr = @{{ accessToken = $accessToken }}

    $nsResp = Invoke-RestMethod -Uri ($nacosBase + '/nacos/v1/console/namespaces?accessToken=' + [uri]::EscapeDataString($accessToken)) -Headers $nacosHdr -Method Get -TimeoutSec 15
    $wantNs = {ns_expr}
    $resolvedTenant = $wantNs
    foreach ($n in @($nsResp.data)) {{
        if ($wantNs -ne '' -and ($n.namespace -eq $wantNs -or $n.namespaceShowName -eq $wantNs)) {{
            $resolvedTenant = [string]$n.namespace
            break
        }}
    }}
    $nsList = @($nsResp.data | ForEach-Object {{ [string]$_.namespaceShowName + ':' + [string]$_.namespace + '(' + [string]$_.configCount + ')' }}) -join ';'
    W ('NS=' + $nsList)

    $did = {did_expr}
    $grp = {grp_expr}
    $grep = {grep_expr}
    if ([string]::IsNullOrWhiteSpace($did)) {{
        $listUri = $nacosBase + '/nacos/v1/cs/configs?dataId=&group=&tenant=' + [uri]::EscapeDataString($resolvedTenant) + '&pageNo=1&pageSize=30&search=blur&accessToken=' + [uri]::EscapeDataString($accessToken)
        $cfgList = Invoke-RestMethod -Uri $listUri -Headers $nacosHdr -Method Get -TimeoutSec 15
        $ids = @($cfgList.pageItems | ForEach-Object {{ [string]$_.dataId }}) -join ','
        W ('CONFIGS(' + [string]$cfgList.totalCount + ')=' + $ids)
    }}
    else {{
        $getUri = $nacosBase + '/nacos/v1/cs/configs?dataId=' + [uri]::EscapeDataString($did) + '&group=' + [uri]::EscapeDataString($grp) + '&tenant=' + [uri]::EscapeDataString($resolvedTenant) + '&accessToken=' + [uri]::EscapeDataString($accessToken)
        $rawCfg = [string](Invoke-RestMethod -Uri $getUri -Headers $nacosHdr -Method Get -TimeoutSec 15)
        $cfgLines = @($rawCfg -split '\\r?\\n')
        $printed = 0
        foreach ($ln in $cfgLines) {{
            if ($grep -ne '' -and $ln -notmatch $grep) {{ continue }}
            if ($printed -ge 28) {{ break }}
            W (Mask-SecretLine $ln)
            $printed++
        }}
        W ('SHOWN_LINES=' + $printed + '/' + $cfgLines.Count)
    }}
}}
catch {{
    $errMsg = $_.Exception.Message -replace 'accessToken=[^&\\s]+', 'accessToken=***'
    W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name + ' ' + $errMsg)
}}
finally {{
    $accessToken = $null; $nacosHdr = $null
}}
W ('END ' + $runTag)
'''


# ---------------- MCP Tool Definitions (Strict OpenAI/Gemini/Claude Compatible Schemas) ----------------

TOOLS = [
    {
        'name': 'todesk_status',
        'description': (
            'Read-only preflight check of local ToDesk Remote Terminal window readiness '
            '(macOS/Windows) and optional redacted inspection of a hospital environment Markdown '
            'file (`<医院环境信息>.md`). Never clicks or types.'
        ),
        'inputSchema': {
            'type': 'object',
            'properties': {
                'env_md_path': {
                    'type': 'string',
                    'description': 'Optional path to hospital environment `.md` file to inspect endpoints & usernames (passwords redacted).',
                },
                'window_title': {
                    'type': 'string',
                    'description': 'Optional substring filter when multiple ToDesk terminal windows are open.',
                },
            },
        },
    },
    {
        'name': 'todesk_loki_query',
        'description': (
            'One-shot hospital Grafana/Loki log query over ToDesk Remote Terminal. '
            'Reads Loki credentials from `env_md_path` in local memory (never exposed to LLM), '
            'runs `query_range` (ASCII or Chinese keywords supported), strips containerd CRI '
            'prefixes, sorts streams chronologically, waits for completion, and returns native-OCR plain text.'
        ),
        'inputSchema': {
            'type': 'object',
            'required': ['env_md_path', 'logql'],
            'properties': {
                'env_md_path': {
                    'type': 'string',
                    'description': 'Local path to hospital environment `.md` file containing Loki/Grafana table row.',
                },
                'logql': {
                    'type': 'string',
                    'description': 'LogQL query, e.g. `{app="df-sapi"} |= "yiDongHl"` or `{app="df-oapi"} |= "error"`. Keep broad gateway queries narrow in time.',
                },
                'minutes_ago': {
                    'type': 'integer',
                    'description': 'Lookback window in minutes when `start_time`/`end_time` are omitted (default: 30).',
                    'default': 30,
                },
                'start_time': {
                    'type': 'string',
                    'description': 'Optional explicit hospital local start time `YYYY-MM-DD HH:MM:SS`.',
                },
                'end_time': {
                    'type': 'string',
                    'description': 'Optional explicit hospital local end time `YYYY-MM-DD HH:MM:SS`.',
                },
                'limit': {
                    'type': 'integer',
                    'description': 'Maximum log entries to fetch (default: 30, max: 100).',
                    'default': 30,
                },
                'direction': {
                    'type': 'string',
                    'enum': ['BACKWARD', 'FORWARD'],
                    'default': 'BACKWARD',
                },
                'window_title': {
                    'type': 'string',
                    'description': 'Optional ToDesk terminal window title filter.',
                },
                'wait_ms': {
                    'type': 'integer',
                    'default': 5000,
                },
            },
        },
    },
    {
        'name': 'todesk_pg_readonly',
        'description': (
            'One-shot read-only PostgreSQL query over ToDesk Remote Terminal (requires only '
            'remote Python 3, zero psql/psycopg2 needed; supports Cleartext/MD5/SCRAM-SHA-256). '
            'Enforces single-statement SELECT/WITH/SHOW/EXPLAIN + `BEGIN TRANSACTION READ ONLY` + '
            '10s statement_timeout + `ROLLBACK` and returns OCR text.'
        ),
        'inputSchema': {
            'type': 'object',
            'required': ['env_md_path', 'sql'],
            'properties': {
                'env_md_path': {
                    'type': 'string',
                    'description': 'Local path to hospital environment `.md` file containing PostgreSQL row.',
                },
                'sql': {
                    'type': 'string',
                    'description': 'Primary read-only SQL query (`SELECT ...`). Chinese string literals are supported.',
                },
                'extra_sql': {
                    'type': 'array',
                    'items': {'type': 'string'},
                    'description': 'Optional additional read-only SQL queries executed in the same connection.',
                },
                'dbname': {
                    'type': 'string',
                    'description': 'PostgreSQL database name (default: `df_his`).',
                    'default': 'df_his',
                },
                'max_rows': {
                    'type': 'integer',
                    'description': 'Maximum rows printed per query (default: 12, max: 50).',
                    'default': 12,
                },
                'window_title': {
                    'type': 'string',
                },
                'wait_ms': {
                    'type': 'integer',
                    'default': 5500,
                },
            },
        },
    },
    {
        'name': 'todesk_nacos_get',
        'description': (
            'One-shot hospital Nacos namespace & configuration reader over ToDesk Remote Terminal. '
            'Automatically masks password/secret/token/key lines on the remote screen before capture.'
        ),
        'inputSchema': {
            'type': 'object',
            'required': ['env_md_path'],
            'properties': {
                'env_md_path': {
                    'type': 'string',
                    'description': 'Local path to hospital environment `.md` file containing Nacos row.',
                },
                'data_id': {
                    'type': 'string',
                    'description': 'Optional Nacos `dataId` (e.g. `df-sapi.yml`). Omit to list namespaces and config IDs.',
                },
                'namespace': {
                    'type': 'string',
                    'description': 'Optional Nacos namespace ID or display name (e.g. `prod`).',
                },
                'group': {
                    'type': 'string',
                    'default': 'DEFAULT_GROUP',
                },
                'grep_pattern': {
                    'type': 'string',
                    'description': 'Optional regex filter for returned configuration lines.',
                },
                'window_title': {
                    'type': 'string',
                },
                'wait_ms': {
                    'type': 'integer',
                    'default': 4800,
                },
            },
        },
    },
    {
        'name': 'todesk_exec_powershell',
        'description': (
            'Universal escape hatch: execute a pure-ASCII Windows PowerShell 5.1 script over ToDesk '
            '(validated by `pscheck.py`, Base64+Deflate wrapped) OR passively capture & OCR the '
            'current terminal screen (`passive_capture_only=true` with zero clicks/keystrokes).'
        ),
        'inputSchema': {
            'type': 'object',
            'properties': {
                'script': {
                    'type': 'string',
                    'description': 'Pure-ASCII PowerShell 5.1 script to run (never use bare `exit`; wrap in `try/catch`). Required unless `passive_capture_only=true`.',
                },
                'passive_capture_only': {
                    'type': 'boolean',
                    'description': 'When true, performs ZERO mouse/keyboard actions and only captures + OCRs the current ToDesk terminal window.',
                    'default': False,
                },
                'env_md_path': {
                    'type': 'string',
                    'description': 'Optional hospital `.md` path used strictly to scrub any known secrets from OCR output.',
                },
                'window_title': {
                    'type': 'string',
                },
                'wait_ms': {
                    'type': 'integer',
                    'default': 4500,
                },
            },
        },
    },
    {
        'name': 'todesk_cleanup',
        'description': (
            'Mandatory post-troubleshooting cleanup: wipe `$global:loki*`, `$global:nacos*`, '
            '`$global:pg*`, `$global:sec*` variables from the remote PowerShell session and verify `LEFT=0`.'
        ),
        'inputSchema': {
            'type': 'object',
            'properties': {
                'window_title': {
                    'type': 'string',
                },
            },
        },
    },
]


# ---------------- Tool Execution Handlers ----------------

def handle_todesk_status(args):
    try:
        data = todesk_exec.query_preflight_state()
    except Exception as exc:
        data = {
            'screenCaptureAccess': False,
            'screenLocked': False,
            'frontmostApp': 'unsupported',
            'windows': [],
            'preflightNote': str(exc),
        }
    wins = data.get('windows', [])
    best = todesk_exec.select_best_window(wins, args.get('window_title'))
    result = {
        'hostOs': 'windows' if os.name == 'nt' else sys.platform,
        'screenCaptureAccess': data.get('screenCaptureAccess'),
        'screenLocked': data.get('screenLocked'),
        'frontmostApp': data.get('frontmostApp'),
        'todeskWindows': wins,
        'selectedTerminalWindow': best,
        'ready': bool(data.get('screenCaptureAccess') and not data.get('screenLocked') and best),
    }
    if best:
        result['safeGeometry'] = todesk_exec.compute_safe_geometry(best)

    md_path = args.get('env_md_path')
    if md_path:
        expanded = os.path.expanduser(md_path)
        if not os.path.isfile(expanded):
            result['hospitalEnvError'] = f'File not found: {expanded}'
        else:
            svcs = env_runner.parse_hospital_env_md(expanded)
            redacted = {}
            for k, v in svcs.items():
                d = dict(v)
                if 'secret' in d:
                    d['hasSecret'] = bool(d.pop('secret'))
                redacted[k] = d
            result['hospitalServices'] = redacted
    return result, False


def handle_todesk_loki_query(args):
    md_path = os.path.expanduser(args['env_md_path'])
    if not os.path.isfile(md_path):
        return {'ok': False, 'error': f'env_md_path not found: {md_path}'}, True
    svcs = env_runner.parse_hospital_env_md(md_path)
    lk = svcs.get('loki')
    if not lk or not lk.get('url'):
        return {'ok': False, 'error': 'No Loki/Grafana row found in env_md_path'}, True

    run_tag = time.strftime('%H%M%S') + f'{random.randint(10, 99)}'
    ps1 = build_loki_query_ps1(
        loki_url=lk['url'],
        loki_user=lk['user'],
        logql=args['logql'],
        minutes_ago=args.get('minutes_ago', 30),
        start_time=args.get('start_time'),
        end_time=args.get('end_time'),
        limit=args.get('limit', 30),
        direction=args.get('direction', 'BACKWARD'),
        run_tag=run_tag,
    )
    res = execute_ps_and_ocr(
        ps1_content=ps1,
        secret_value=lk.get('secret', ''),
        window_title=args.get('window_title'),
        wait_ms=args.get('wait_ms', 5000),
        extra_secrets=collect_secrets_from_md(md_path),
        expect_end_marker=True,
        run_tag=run_tag,
    )
    return res, not res.get('ok', False)


def handle_todesk_pg_readonly(args):
    md_path = os.path.expanduser(args['env_md_path'])
    if not os.path.isfile(md_path):
        return {'ok': False, 'error': f'env_md_path not found: {md_path}'}, True
    svcs = env_runner.parse_hospital_env_md(md_path)
    pg = svcs.get('postgresql')
    if not pg or not pg.get('host'):
        return {'ok': False, 'error': 'No PostgreSQL row found in env_md_path'}, True

    raw_sql = args.get('sql', '')
    queries = list(raw_sql) if isinstance(raw_sql, list) else ([raw_sql] if raw_sql else [])
    extra_sql = args.get('extra_sql')
    if isinstance(extra_sql, list):
        queries.extend(str(q) for q in extra_sql if str(q).strip())
    if not queries:
        return {'ok': False, 'error': 'At least one read-only SQL query is required'}, True

    with tempfile.TemporaryDirectory() as td:
        ps1_out = os.path.join(td, 'pg_ro.ps1')
        cmd = [
            sys.executable, '-I', '-X', 'utf8', BUILD_PG_SCRIPT,
            '--host', pg['host'],
            '--port', str(pg['port']),
            '--user', pg['user'],
            '--dbname', str(args.get('dbname', 'df_his')),
            '--max-rows', str(min(max(1, int(args.get('max_rows', 12))), 50)),
            '--out', ps1_out,
        ]
        for q in queries:
            cmd.extend(['--sql', str(q)])
        b_res = subprocess.run(cmd, capture_output=True, encoding='utf-8', errors='replace', timeout=15)
        if b_res.returncode != 0:
            return {'ok': False, 'error': (b_res.stderr or b_res.stdout).strip()}, True
        with open(ps1_out, 'r', encoding='ascii') as f:
            ps1_content = f.read()

    res = execute_ps_and_ocr(
        ps1_content=ps1_content,
        secret_value=pg.get('secret', ''),
        window_title=args.get('window_title'),
        wait_ms=args.get('wait_ms', 5500),
        extra_secrets=collect_secrets_from_md(md_path),
        expect_end_marker=True,
    )
    return res, not res.get('ok', False)


def handle_todesk_nacos_get(args):
    md_path = os.path.expanduser(args['env_md_path'])
    if not os.path.isfile(md_path):
        return {'ok': False, 'error': f'env_md_path not found: {md_path}'}, True
    svcs = env_runner.parse_hospital_env_md(md_path)
    nc = svcs.get('nacos')
    if not nc or not nc.get('url'):
        return {'ok': False, 'error': 'No Nacos row found in env_md_path'}, True

    run_tag = time.strftime('%H%M%S') + f'{random.randint(10, 99)}'
    ps1 = build_nacos_query_ps1(
        nacos_url=nc['url'],
        nacos_user=nc['user'],
        data_id=args.get('data_id', ''),
        namespace=args.get('namespace', ''),
        group=args.get('group', 'DEFAULT_GROUP'),
        grep_pattern=args.get('grep_pattern', ''),
        run_tag=run_tag,
    )
    res = execute_ps_and_ocr(
        ps1_content=ps1,
        secret_value=nc.get('secret', ''),
        window_title=args.get('window_title'),
        wait_ms=args.get('wait_ms', 4800),
        extra_secrets=collect_secrets_from_md(md_path),
        expect_end_marker=True,
        run_tag=run_tag,
    )
    return res, not res.get('ok', False)


def handle_todesk_exec_powershell(args):
    secrets = collect_secrets_from_md(args.get('env_md_path'))
    if args.get('passive_capture_only'):
        artifact_dir = _ensure_private_capture_dir()
        prefix = os.path.join(artifact_dir, f'passive_{time.strftime("%Y%m%d_%H%M%S")}_{os.getpid()}')
        created = [f'{prefix}_term.png', f'{prefix}_term_big.png']
        try:
            wait_int = max(0, int(args.get('wait_ms', 0)))
            cmd = [
                sys.executable, '-I', '-X', 'utf8',
                os.path.join(SCRIPT_DIR, 'todesk_exec.py'),
                'capture', prefix, '--auto-window', '--wait-ms', str(wait_int),
            ]
            if args.get('window_title'):
                cmd.extend(['--window-title', str(args['window_title'])])
            c_res = subprocess.run(cmd, capture_output=True, encoding='utf-8', errors='replace', timeout=max(30, (wait_int // 1000) + 20))
            if c_res.returncode != 0:
                _cleanup_capture_files(created)
                return {'ok': False, 'error': redact_text((c_res.stderr or c_res.stdout).strip(), secrets)}, True
            img = f'{prefix}_term_big.png' if os.path.isfile(f'{prefix}_term_big.png') else f'{prefix}_term.png'
            ocr = native_ocr.recognize_image(img)
            cleaned, has_end = extract_clean_ocr_block(ocr.get('text', ''))
            ocr_ok = bool(ocr.get('ok'))
            if ocr_ok:
                _cleanup_capture_files(created)
            return {
                'ok': True,
                'passiveCaptureOnly': True,
                'ocrOk': ocr_ok,
                'ocrEngine': ocr.get('engine', 'unknown'),
                'endMarkerSeen': has_end,
                'terminalText': redact_text(cleaned or ocr.get('text', ''), secrets),
                **(({'debugScreenshotPath': img}) if not ocr_ok else {}),
            }, False
        except Exception:
            _cleanup_capture_files(created)
            raise

    script = args.get('script', '')
    if not script.strip():
        return {'ok': False, 'error': '`script` is required unless `passive_capture_only=true`'}, True

    expect_end = ('END ' in script or 'CLEANUP_OK' in script)
    res = execute_ps_and_ocr(
        ps1_content=script,
        secret_value=None,
        window_title=args.get('window_title'),
        wait_ms=args.get('wait_ms', 4500),
        extra_secrets=secrets,
        expect_end_marker=expect_end,
    )
    return res, not res.get('ok', False)


def handle_todesk_cleanup(args):
    with open(CLEANUP_TEMPLATE, 'r', encoding='ascii') as f:
        ps1 = f.read()
    res = execute_ps_and_ocr(
        ps1_content=ps1,
        secret_value=None,
        window_title=args.get('window_title'),
        wait_ms=2200,
        expect_end_marker=True,
        max_passive_polls=1,
    )
    return res, not res.get('ok', False)


TOOL_DISPATCH = {
    'todesk_status': handle_todesk_status,
    'todesk_loki_query': handle_todesk_loki_query,
    'todesk_pg_readonly': handle_todesk_pg_readonly,
    'todesk_nacos_get': handle_todesk_nacos_get,
    'todesk_exec_powershell': handle_todesk_exec_powershell,
    'todesk_cleanup': handle_todesk_cleanup,
}


def format_tool_result(payload, is_error):
    text = json.dumps(payload, ensure_ascii=False, indent=2) if isinstance(payload, dict) else str(payload)
    return {
        'content': [{'type': 'text', 'text': text}],
        'isError': bool(is_error),
    }


def handle_jsonrpc_message(msg):
    if not isinstance(msg, dict) or 'method' not in msg:
        return None
    # Per JSON-RPC 2.0, a notification is a request object without an `id` member
    if 'id' not in msg:
        return None

    method = msg.get('method')
    msg_id = msg.get('id')
    raw_params = msg.get('params')
    params = raw_params if isinstance(raw_params, dict) else {}

    if method == 'initialize':
        req_proto = params.get('protocolVersion')
        proto = req_proto if req_proto in SUPPORTED_PROTOCOLS else DEFAULT_PROTOCOL
        return {
            'jsonrpc': '2.0',
            'id': msg_id,
            'result': {
                'protocolVersion': proto,
                'capabilities': {'tools': {}},
                'serverInfo': {'name': SERVER_NAME, 'version': SERVER_VERSION},
            },
        }
    if method == 'ping':
        return {'jsonrpc': '2.0', 'id': msg_id, 'result': {}}
    if method == 'tools/list':
        return {'jsonrpc': '2.0', 'id': msg_id, 'result': {'tools': TOOLS}}
    if method == 'resources/list':
        return {'jsonrpc': '2.0', 'id': msg_id, 'result': {'resources': []}}
    if method == 'prompts/list':
        return {'jsonrpc': '2.0', 'id': msg_id, 'result': {'prompts': []}}
    if method == 'tools/call':
        name = params.get('name')
        raw_tool_args = params.get('arguments')
        tool_args = raw_tool_args if isinstance(raw_tool_args, dict) else {}
        handler = TOOL_DISPATCH.get(name)
        if not handler:
            return {
                'jsonrpc': '2.0',
                'id': msg_id,
                'error': {'code': -32602, 'message': f'Unknown tool: {name}'},
            }
        try:
            payload, is_err = handler(tool_args)
            return {'jsonrpc': '2.0', 'id': msg_id, 'result': format_tool_result(payload, is_err)}
        except Exception as exc:
            return {
                'jsonrpc': '2.0',
                'id': msg_id,
                'result': format_tool_result({'ok': False, 'error': f'{type(exc).__name__}: {exc}'}, True),
            }

    return {
        'jsonrpc': '2.0',
        'id': msg_id,
        'error': {'code': -32601, 'message': f'Method not found: {method}'},
    }


def _write_stdio_reply(stdout, reply_obj, use_content_length):
    payload = json.dumps(reply_obj, ensure_ascii=False).encode('utf-8')
    if use_content_length:
        stdout.write(f'Content-Length: {len(payload)}\r\n\r\n'.encode('ascii') + payload)
    else:
        stdout.write(payload + b'\n')
    stdout.flush()


def serve_stdio():
    """Resilient dual-framing MCP stdio loop: supports newline-delimited JSON AND Content-Length headers."""
    stdin = sys.stdin.buffer
    stdout = sys.stdout.buffer

    while True:
        first_line = stdin.readline()
        if not first_line:
            break
        stripped = first_line.strip()
        if not stripped:
            continue

        use_content_length = False
        # Header-framed mode starts with an ASCII header (`Content-Length:` or `Content-Type:`), not `{` or `[`
        if not stripped.startswith((b'{', b'[')) and b':' in stripped:
            use_content_length = True
            headers = {}
            cur = stripped
            while cur:
                if b':' in cur:
                    hk, hv = cur.split(b':', 1)
                    headers[hk.strip().lower()] = hv.strip()
                nxt = stdin.readline()
                if not nxt or nxt in (b'\r\n', b'\n'):
                    break
                cur = nxt.strip()
            try:
                length = int(headers.get(b'content-length', b'-1'))
            except ValueError:
                length = -1
            if length < 0 or length > 16 * 1024 * 1024:
                _write_stdio_reply(
                    stdout,
                    {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': 'Invalid Content-Length'}},
                    True,
                )
                continue
            raw_body = b''
            while len(raw_body) < length:
                chunk = stdin.read(length - len(raw_body))
                if not chunk:
                    break
                raw_body += chunk
            if len(raw_body) < length:
                break
        else:
            raw_body = stripped

        try:
            msg = json.loads(raw_body.decode('utf-8'))
        except Exception as exc:
            _write_stdio_reply(
                stdout,
                {'jsonrpc': '2.0', 'id': None, 'error': {'code': -32700, 'message': f'Parse error: {exc}'}},
                use_content_length,
            )
            continue

        reply = handle_jsonrpc_message(msg)
        if reply is not None:
            _write_stdio_reply(stdout, reply, use_content_length)


def run_selftest():
    # 1. Verify non-ASCII PowerShell string builder & subpath URLs pass pscheck.py
    loki_ps = build_loki_query_ps1(
        'http://10.0.0.10:3000/grafana',
        'admin',
        '{app="df-sapi"} |= "胡春芳"',
        30,
        None,
        None,
        20,
        'BACKWARD',
        '12000101',
    )
    assert pscheck.check_text(loki_ps.encode('utf-8')) == [], 'Loki PS1 with Chinese keyword failed pscheck'

    nacos_ps = build_nacos_query_ps1('http://10.0.0.14:8848', 'nacos', 'df-sapi.yml', 'prod', 'DEFAULT_GROUP', 'port', '12000102')
    assert pscheck.check_text(nacos_ps.encode('utf-8')) == [], 'Nacos PS1 failed pscheck'

    # 2. Verify strict schema rules (no top-level `oneOf` without `type` in any tool property)
    for tool in TOOLS:
        for prop_name, prop_schema in tool['inputSchema'].get('properties', {}).items():
            assert 'type' in prop_schema and 'oneOf' not in prop_schema, f'Non-strict property {tool["name"]}.{prop_name}'

    # 3. Verify secret redaction (including short secrets, accessToken=, and Basic headers)
    scrubbed = redact_text('pw=Ab1! url=http://x?accessToken=eyJ123 Authorization: Basic YWRtaW46MTIzNDU2Nzg=', ['Ab1!'])
    assert 'Ab1!' not in scrubbed and 'eyJ123' not in scrubbed and 'YWRtaW46MTIzNDU2Nzg=' not in scrubbed

    # 4. Verify PG read-only validator rejects SET / LOCK / pg_terminate_backend / multi-statement
    import build_pg_probe
    for forbidden in (
        'SELECT pg_terminate_backend(123)',
        'SET default_transaction_read_only = off',
        'SELECT 1; SELECT 2',
        'LOCK TABLE gy_canshu',
    ):
        rejected = False
        try:
            build_pg_probe.validate_readonly_sql(forbidden)
        except ValueError:
            rejected = True
        assert rejected, f'Expected read-only guard to reject: {forbidden}'

    # 5. Verify stdio JSON-RPC initialize + tools/list + todesk_status roundtrip
    reqs = [
        {'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2024-11-05', 'capabilities': {}, 'clientInfo': {'name': 'selftest', 'version': '1.0'}}},
        {'jsonrpc': '2.0', 'method': 'notifications/initialized'},
        {'jsonrpc': '2.0', 'id': 2, 'method': 'tools/list'},
    ]
    with tempfile.TemporaryDirectory() as td:
        md_file = os.path.join(td, 'hospital.md')
        with open(md_file, 'w', encoding='utf-8') as f:
            f.write('| grafana地址 | `http://10.0.0.10:3000` | admin | super_secret_pw |\n| postgresql地址 | 10.0.0.11:5000 | df_zhushuju | pg_secret_pw |\n')
        reqs.append({
            'jsonrpc': '2.0',
            'id': 3,
            'method': 'tools/call',
            'params': {'name': 'todesk_status', 'arguments': {'env_md_path': md_file}},
        })
        stdin_bytes = ('\n'.join(json.dumps(r) for r in reqs) + '\n').encode('utf-8')
        proc = subprocess.run(
            [sys.executable, '-I', '-X', 'utf8', os.path.abspath(__file__)],
            input=stdin_bytes,
            capture_output=True,
            timeout=20,
        )
        assert proc.returncode == 0, f'stdio server failed: {proc.stderr.decode("utf-8", "replace")}'
        lines = [json.loads(ln) for ln in proc.stdout.decode('utf-8').splitlines() if ln.strip()]
        assert len(lines) == 3, f'Expected 3 responses, got {len(lines)}: {lines}'
        assert lines[0]['result']['serverInfo']['name'] == SERVER_NAME
        status_text = lines[2]['result']['content'][0]['text']
        assert 'super_secret_pw' not in status_text and 'pg_secret_pw' not in status_text
        status_obj = json.loads(status_text)
        assert status_obj['hospitalServices']['loki']['hasSecret'] is True

    print('MCP_SERVER_SELFTEST_OK', json.dumps({'server': SERVER_NAME, 'tools': len(TOOLS)}))
    return 0


if __name__ == '__main__':
    if '--selftest' in sys.argv:
        sys.exit(run_selftest())
    serve_stdio()
