# Dongfang Medical HIS Dual MCP (desktop-cua + his-remote-ops) Standalone Installer (Windows PowerShell 5.1+ / PS 7+)
# Supports: [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; $wc = New-Object Net.WebClient; $wc.Encoding = [Text.UTF8Encoding]::new($false); iex ($wc.DownloadString('<url>/install-his-mcp.ps1'))
# Compliance red line: NEVER install or enable cua-perception (AGPL-3.0-only).
param(
  [string]$BaseUrl = "",
  [string]$ZipPath = "",
  [string]$ManifestPath = "",
  [string]$Mode = "",
  [string]$TargetHome = "",
  [string]$Targets = "",
  [switch]$SkipCuaInstall,
  [switch]$NonInteractive,
  [switch]$Help
)

function Test-WindowsStorePythonStub {
  param([string]$CandidatePath)
  if ([string]::IsNullOrWhiteSpace($CandidatePath)) {
    return $false
  }
  $norm = $CandidatePath.Replace("/", "\").ToLowerInvariant()
  return $norm.Contains("\microsoft\windowsapps\")
}

function Test-PythonCandidate {
  param(
    [string]$Executable,
    [string[]]$ExtraArgs
  )
  if ([string]::IsNullOrWhiteSpace($Executable)) {
    return $null
  }
  if (Test-WindowsStorePythonStub -CandidatePath $Executable) {
    return $null
  }
  if (-not [System.IO.Path]::IsPathRooted($Executable)) {
    $cmdInfo = Get-Command -Name $Executable -ErrorAction SilentlyContinue
    if ($null -eq $cmdInfo -or [string]::IsNullOrWhiteSpace($cmdInfo.Source)) {
      return $null
    }
    if (Test-WindowsStorePythonStub -CandidatePath $cmdInfo.Source) {
      return $null
    }
    $Executable = $cmdInfo.Source
  } elseif (-not (Test-Path -LiteralPath $Executable -PathType Leaf)) {
    return $null
  }

  try {
    $probeCode = "import sys; assert sys.version_info >= (3, 7); print(sys.executable)"
    $probeArgs = @()
    if ($null -ne $ExtraArgs) {
      $probeArgs += $ExtraArgs
    }
    $probeArgs += @("-c", $probeCode)
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $outLines = & $Executable @probeArgs 2>$null
    $rc = $LASTEXITCODE
    $ErrorActionPreference = $prevPref
    if ($rc -ne 0) {
      return $null
    }
    $resolved = ""
    foreach ($ln in @($outLines)) {
      $trimmed = ([string]$ln).Trim()
      if (-not [string]::IsNullOrWhiteSpace($trimmed)) {
        $resolved = $trimmed
      }
    }
    if ([string]::IsNullOrWhiteSpace($resolved)) {
      return $null
    }
    if (Test-WindowsStorePythonStub -CandidatePath $resolved) {
      return $null
    }
    if (Test-Path -LiteralPath $resolved -PathType Leaf) {
      return $resolved
    }
  } catch {
    return $null
  }
  return $null
}

function Resolve-RealPython {
  $ordered = @(
    @{ Exe = "py"; Extra = @("-3") },
    @{ Exe = "python"; Extra = @() },
    @{ Exe = "python3"; Extra = @() }
  )
  foreach ($item in $ordered) {
    $found = Test-PythonCandidate -Executable $item.Exe -ExtraArgs $item.Extra
    if (-not [string]::IsNullOrWhiteSpace($found)) {
      return $found
    }
  }

  $searchRoots = @()
  if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    $searchRoots += (Join-Path $env:LOCALAPPDATA "Programs\Python")
  }
  if (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
    $searchRoots += $env:ProgramFiles
  }
  $searchRoots += "C:\"

  foreach ($root in $searchRoots) {
    if (-not (Test-Path -LiteralPath $root -PathType Container)) {
      continue
    }
    $dirs = Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -match "^Python3[0-9]+$" } |
      Sort-Object Name -Descending
    foreach ($d in $dirs) {
      $candExe = Join-Path $d.FullName "python.exe"
      $found = Test-PythonCandidate -Executable $candExe -ExtraArgs @()
      if (-not [string]::IsNullOrWhiteSpace($found)) {
        return $found
      }
    }
  }
  return $null
}

function Resolve-CuaDriverBinary {
  param([string]$HomeDir)
  $cmdInfo = Get-Command -Name "cua-driver" -ErrorAction SilentlyContinue
  if ($null -ne $cmdInfo -and -not [string]::IsNullOrWhiteSpace($cmdInfo.Source)) {
    if (Test-Path -LiteralPath $cmdInfo.Source -PathType Leaf) {
      return $cmdInfo.Source
    }
  }
  $cands = @()
  if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    $cands += (Join-Path $env:LOCALAPPDATA "Programs\Cua\cua-driver\bin\cua-driver.exe")
  }
  if (-not [string]::IsNullOrWhiteSpace($HomeDir)) {
    $cands += (Join-Path $HomeDir ".cua-driver\packages\current\cua-driver.exe")
  }
  if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE) -and $env:USERPROFILE -ne $HomeDir) {
    $cands += (Join-Path $env:USERPROFILE ".cua-driver\packages\current\cua-driver.exe")
  }
  if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    $cands += (Join-Path $env:LOCALAPPDATA "Programs\trycua\cua-driver-rs\bin\cua-driver.exe")
    $cands += (Join-Path $env:LOCALAPPDATA "Programs\cua-driver\cua-driver.exe")
    $cands += (Join-Path $env:LOCALAPPDATA "cua-driver\cua-driver.exe")
  }
  if (-not [string]::IsNullOrWhiteSpace($HomeDir)) {
    $cands += (Join-Path $HomeDir ".local\bin\cua-driver.exe")
  }
  if (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
    $cands += (Join-Path $env:ProgramFiles "cua-driver\cua-driver.exe")
  }
  foreach ($cand in $cands) {
    if (Test-Path -LiteralPath $cand -PathType Leaf) {
      return $cand
    }
  }
  return $null
}

function Download-TextStrict {
  param(
    [string]$Url,
    [int]$TimeoutMs = 15000
  )
  $uriObj = [System.Uri]$Url
  $req = [System.Net.HttpWebRequest]::Create($uriObj)
  $req.Method = "GET"
  $req.Timeout = $TimeoutMs
  $req.ReadWriteTimeout = 30000
  $req.UserAgent = "his-mcp-standalone-installer/1.0"
  $hostLower = $uriObj.Host.ToLowerInvariant()
  if ($hostLower -eq "192.168.1.10" -or $hostLower -eq "localhost" -or $hostLower -eq "127.0.0.1") {
    $req.Proxy = $null
  }
  $resp = $req.GetResponse()
  try {
    $stream = $resp.GetResponseStream()
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
    try {
      return $reader.ReadToEnd()
    } finally {
      $reader.Dispose()
    }
  } finally {
    $resp.Close()
  }
}

function Invoke-HisMcpStandaloneDeploy {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  try {
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  } catch {
    # Best-effort UTF-8 console encoding
  }

  if ($Help) {
    Write-Output "Usage (LAN): `$wc = New-Object Net.WebClient; `$wc.Proxy = `$null; `$wc.Encoding = [Text.UTF8Encoding]::new(`$false); iex (`$wc.DownloadString('http://192.168.1.10:18800/static/downloads/dfhis/install-his-mcp.ps1'))"
    Write-Output "Env vars: HIS_MCP_BASE_URL, HIS_MCP_ZIP_PATH, HIS_MCP_MANIFEST_PATH, HIS_MCP_MODE, HIS_MCP_HOME, HIS_MCP_TARGETS, HIS_MCP_SKIP_CUA_INSTALL, HIS_MCP_NONINTERACTIVE"
    return
  }

  $effBaseUrl = if (-not [string]::IsNullOrWhiteSpace($BaseUrl)) { $BaseUrl } else { [string]$env:HIS_MCP_BASE_URL }
  $effLanBase = if (-not [string]::IsNullOrWhiteSpace($env:HIS_MCP_LAN_BASE_URL)) { $env:HIS_MCP_LAN_BASE_URL } else { "http://192.168.1.10:18800/static/downloads/dfhis" }
  $effExtBase = if (-not [string]::IsNullOrWhiteSpace($env:HIS_MCP_EXTERNAL_BASE_URL)) { $env:HIS_MCP_EXTERNAL_BASE_URL } else { "https://bot-direct.dfounder.cn/static/downloads/dfhis" }
  $effZipPath = if (-not [string]::IsNullOrWhiteSpace($ZipPath)) { $ZipPath } else { [string]$env:HIS_MCP_ZIP_PATH }
  $effManifest = if (-not [string]::IsNullOrWhiteSpace($ManifestPath)) { $ManifestPath } else { [string]$env:HIS_MCP_MANIFEST_PATH }
  $effMode = if (-not [string]::IsNullOrWhiteSpace($Mode)) { $Mode } elseif (-not [string]::IsNullOrWhiteSpace($env:HIS_MCP_MODE)) { $env:HIS_MCP_MODE } else { "core" }
  $effHome = if (-not [string]::IsNullOrWhiteSpace($TargetHome)) { $TargetHome } elseif (-not [string]::IsNullOrWhiteSpace($env:HIS_MCP_HOME)) { $env:HIS_MCP_HOME } else { $env:USERPROFILE }
  $effTargets = if (-not [string]::IsNullOrWhiteSpace($Targets)) { $Targets } else { [string]$env:HIS_MCP_TARGETS }
  $effSkipCua = $SkipCuaInstall.IsPresent -or ($env:HIS_MCP_SKIP_CUA_INSTALL -eq "1")
  $effCuaUrl = if (-not [string]::IsNullOrWhiteSpace($env:HIS_MCP_CUA_INSTALL_URL)) { $env:HIS_MCP_CUA_INSTALL_URL } else { "https://cua.ai/driver/install.ps1" }

  Write-Output "[Step 1/5] Checking Python 3.7+ (excluding WindowsApps stubs) and cua-driver..."
  $pyExe = Resolve-RealPython
  if ([string]::IsNullOrWhiteSpace($pyExe)) {
    Write-Error "Python 3.7+ was not found (Microsoft Store WindowsApps stubs are excluded). Install via: winget install -e --id Python.Python.3.12  or  https://www.python.org/downloads/windows/"
    throw "Python 3.7+ is required"
  }
  Write-Output ("  Python: " + $pyExe)

  $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("his-mcp-install-" + [System.Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

  try {
    $cuaBin = Resolve-CuaDriverBinary -HomeDir $effHome
    $cuaNote = ""
    if (-not [string]::IsNullOrWhiteSpace($cuaBin)) {
      $cuaNote = "already-installed"
      Write-Output ("  cua-driver: " + $cuaBin + " (already installed)")
    } elseif ($effSkipCua) {
      $cuaNote = "skipped-by-env"
      Write-Output "  [INFO] Skipping cua-driver auto-install (HIS_MCP_SKIP_CUA_INSTALL=1); continuing Steps 2-5."
    } else {
      Write-Output "  cua-driver not found; attempting official install (NEVER install cua-perception / AGPL-3.0-only)..."
      try {
        $cuaScriptBody = Download-TextStrict -Url $effCuaUrl -TimeoutMs 10000
        $cuaPs1Path = Join-Path $tmpDir "install-cua-driver.ps1"
        [System.IO.File]::WriteAllText($cuaPs1Path, $cuaScriptBody, [System.Text.UTF8Encoding]::new($false))
        $prevPref = $ErrorActionPreference
        $prevNoConnect = $env:CUA_DRIVER_NO_CONNECT
        $prevNoTest = $env:CUA_DRIVER_NO_TEST
        $cuaRc = 1
        try {
          $env:CUA_DRIVER_NO_CONNECT = "1"
          $env:CUA_DRIVER_NO_TEST = "1"
          $ErrorActionPreference = "Continue"
          & powershell -NoProfile -ExecutionPolicy Bypass -File $cuaPs1Path -NoConnect -NoTest
          $cuaRc = $LASTEXITCODE
        } finally {
          $ErrorActionPreference = $prevPref
          if ($null -eq $prevNoConnect) {
            Remove-Item Env:CUA_DRIVER_NO_CONNECT -ErrorAction SilentlyContinue
          } else {
            $env:CUA_DRIVER_NO_CONNECT = $prevNoConnect
          }
          if ($null -eq $prevNoTest) {
            Remove-Item Env:CUA_DRIVER_NO_TEST -ErrorAction SilentlyContinue
          } else {
            $env:CUA_DRIVER_NO_TEST = $prevNoTest
          }
        }
        $cuaBin = Resolve-CuaDriverBinary -HomeDir $effHome
        if ($cuaRc -eq 0 -and -not [string]::IsNullOrWhiteSpace($cuaBin)) {
          $cuaNote = "installed-now"
          Write-Output ("  cua-driver installed: " + $cuaBin)
        } else {
          $cuaNote = "install-unverified-degraded"
          Write-Warning ("cua-driver installer finished without verified binary (rc=" + $cuaRc + "); degrading gracefully for Steps 2-5.")
        }
      } catch {
        $cuaNote = "install-failed-degraded"
        Write-Warning ("Failed to download/install cua-driver from " + $effCuaUrl + ": " + $_.Exception.Message)
        Write-Warning "Manual install when online: irm https://cua.ai/driver/install.ps1 | iex (NEVER install cua-perception)"
      }
    }

    if (-not [string]::IsNullOrWhiteSpace($cuaBin)) {
      $prevPref = $ErrorActionPreference
      $ErrorActionPreference = "Continue"
      try { & $cuaBin telemetry disable *> $null } catch {}
      try { & $cuaBin autostart enable *> $null } catch {}
      try { & $cuaBin autostart kick *> $null } catch {}
      $ErrorActionPreference = $prevPref
    }

    $pyLines = @(
    '#!/usr/bin/env python3',
    'import argparse',
    'import ctypes',
    'import hashlib',
    'import json',
    'import os',
    'import re',
    'import shutil',
    'import socket',
    'import stat',
    'import subprocess',
    'import sys',
    'import tempfile',
    'import time',
    'import urllib.error',
    'import urllib.parse',
    'import urllib.request',
    'import zipfile',
    '',
    'CORE_SKILLS = (''desktop-computer-use'', ''todesk-remote-terminal'')',
    'REQUIRED_CORE_ENTRIES = (',
    '    ''desktop-computer-use/scripts/cua_mcp_guard.py'',',
    '    ''desktop-computer-use/scripts/register_mcp.py'',',
    '    ''todesk-remote-terminal/scripts/mcp_server.py'',',
    '    ''todesk-remote-terminal/scripts/register_mcp.py'',',
    ')',
    'SKIP_NAMES = frozenset({''__pycache__'', ''.DS_Store'', ''.bundle-manifest.json'', ''.keepers.local.md''})',
    'VALID_TARGETS = (',
    '    ''antigravity'',',
    '    ''gemini'',',
    '    ''claude'',',
    '    ''codex'',',
    '    ''cursor'',',
    '    ''workbuddy'',',
    '    ''workbuddy-ai'',',
    '    ''codebuddy'',',
    '    ''qoder'',',
    ')',
    'CLIENT_SKILL_SPECS = (',
    '    (''workbuddy'', (''.workbuddy'',), (''.workbuddy'', ''skills'')),',
    '    (''workbuddy-ai'', (''.workbuddy-ai'',), (''.workbuddy-ai'', ''skills'')),',
    '    (''codebuddy'', (''.codebuddy'',), (''.codebuddy'', ''skills'')),',
    '    (''qoder'', (''.qoder'',), (''.qoder'', ''skills'')),',
    '    (''cursor'', (''.cursor'',), (''.cursor'', ''skills'')),',
    '    (''claude'', (''.claude'',), (''.claude'', ''skills'')),',
    '    (''codex'', (''.codex'',), (''.codex'', ''skills'')),',
    '    (''gemini'', (''.gemini'',), (''.gemini'', ''skills'')),',
    '    (''antigravity'', (''.gemini'', ''config''), (''.gemini'', ''config'', ''skills'')),',
    ')',
    'DOWNLOAD_TIMEOUT_SEC = 180',
    'HANDSHAKE_TIMEOUT_SEC = 15',
    '',
    '',
    'def _should_bypass_proxy(url, force_no_proxy=False):',
    '    if force_no_proxy:',
    '        return True',
    '    try:',
    '        host = (urllib.parse.urlparse(url).hostname or '''').lower()',
    '    except Exception:',
    '        host = ''''',
    '    return host in (''127.0.0.1'', ''localhost'', ''::1'', ''192.168.1.10'')',
    '',
    '',
    'def _make_opener(url, force_no_proxy=False):',
    '    if _should_bypass_proxy(url, force_no_proxy=force_no_proxy):',
    '        return urllib.request.build_opener(urllib.request.ProxyHandler({}))',
    '    return urllib.request.build_opener()',
    '',
    '',
    'def _candidate_pairs_for_base(base_url):',
    '    base = base_url.strip().rstrip(''/'')',
    '    if base.endswith(''/dfhis-skill-pack.json''):',
    '        parent = base[:-len(''/dfhis-skill-pack.json'')]',
    '        return [(base, parent + ''/dfhis-skill-pack.zip'')]',
    '    pairs = [(base + ''/dfhis-skill-pack.json'', base + ''/dfhis-skill-pack.zip'')]',
    '    if not base.endswith(''/static/downloads/dfhis''):',
    '        sub = base + ''/static/downloads/dfhis''',
    '        pairs.append((sub + ''/dfhis-skill-pack.json'', sub + ''/dfhis-skill-pack.zip''))',
    '    return pairs',
    '',
    '',
    'def _probe_manifest_url(manifest_url, connect_timeout, total_timeout, force_no_proxy=False):',
    '    opener = _make_opener(manifest_url, force_no_proxy=force_no_proxy)',
    '    req = urllib.request.Request(',
    '        manifest_url,',
    '        headers={',
    '            ''Range'': ''bytes=0-511'',',
    '            ''Accept-Encoding'': ''identity'',',
    '            ''User-Agent'': ''his-mcp-standalone-installer/1.0'',',
    '        },',
    '    )',
    '    t0 = time.monotonic()',
    '    try:',
    '        with opener.open(req, timeout=connect_timeout) as resp:',
    '            status = getattr(resp, ''status'', None) or resp.getcode()',
    '            if status not in (200, 206):',
    '                return False, int(status or 0), f''HTTP {status}''',
    '            buf = bytearray()',
    '            while len(buf) < 4096:',
    '                if time.monotonic() - t0 > total_timeout:',
    '                    return False, int(status), f''probe timeout > {total_timeout}s''',
    '                chunk = resp.read(min(1024, 4096 - len(buf)))',
    '                if not chunk:',
    '                    break',
    '                buf.extend(chunk)',
    '            prefix = buf.decode(''utf-8'', errors=''replace'')',
    '            if ''"skillPackId"'' in prefix and ''"dfhis"'' in prefix and ''"files"'' in prefix:',
    '                return True, int(status), ''ok''',
    '            return False, int(status), ''\u54cd\u5e94\u524d\u6bb5\u7f3a\u5c11 skillPackId/dfhis/files \u6807\u8bb0''',
    '    except urllib.error.HTTPError as exc:',
    '        return False, int(exc.code), f''HTTP {exc.code}''',
    '    except (urllib.error.URLError, socket.timeout, TimeoutError, OSError) as exc:',
    '        return False, 0, str(exc)',
    '',
    '',
    'def _resolve_online_source(explicit_base, lan_base, ext_base):',
    '    if explicit_base:',
    '        pairs = _candidate_pairs_for_base(explicit_base)',
    '        attempts = []',
    '        for idx, (m_url, z_url) in enumerate(pairs):',
    '            no_proxy = _should_bypass_proxy(m_url)',
    '            ok, status, reason = _probe_manifest_url(',
    '                m_url,',
    '                connect_timeout=3 if no_proxy else 5,',
    '                total_timeout=5 if no_proxy else 8,',
    '                force_no_proxy=no_proxy,',
    '            )',
    '            attempts.append(f''{m_url} -> {reason}'')',
    '            if ok:',
    '                return ''explicit'', m_url, z_url, no_proxy, status',
    '            if idx == 0 and status == 404 and len(pairs) > 1:',
    '                continue',
    '            break',
    '        raise RuntimeError(',
    '            ''\u663e\u5f0f\u6307\u5b9a\u7684 HIS_MCP_BASE_URL \u4e0d\u53ef\u8fbe\uff08Fail-Closed\uff0c\u7edd\u4e0d\u81ea\u52a8\u6f02\u79fb\u81f3\u9ed8\u8ba4\u6e90\uff09\uff1a''',
    '            + '' ; ''.join(attempts)',
    '        )',
    '',
    '    lan_m, lan_z = _candidate_pairs_for_base(lan_base)[0]',
    '    ok_lan, status_lan, reason_lan = _probe_manifest_url(',
    '        lan_m, connect_timeout=2, total_timeout=3, force_no_proxy=True',
    '    )',
    '    if ok_lan:',
    '        return ''lan'', lan_m, lan_z, True, status_lan',
    '',
    '    print(f''  [INFO] \u516c\u53f8\u5185\u7f51\u6e90\u4e0d\u53ef\u8fbe\uff08{reason_lan}\uff09\uff0c\u81ea\u52a8\u56de\u843d\u5916\u7f51\u6b63\u5f0f\u6e90...'')',
    '    ext_m, ext_z = _candidate_pairs_for_base(ext_base)[0]',
    '    ext_no_proxy = _should_bypass_proxy(ext_m, force_no_proxy=False)',
    '    ok_ext, status_ext, reason_ext = _probe_manifest_url(',
    '        ext_m, connect_timeout=5, total_timeout=8, force_no_proxy=ext_no_proxy',
    '    )',
    '    if ok_ext:',
    '        return ''external'', ext_m, ext_z, ext_no_proxy, status_ext',
    '',
    '    raise RuntimeError(',
    '        f''\u5185\u7f51\u6e90\u4e0e\u5916\u7f51\u6e90\u5747\u4e0d\u53ef\u8fbe\uff1a\u5185\u7f51({lan_m}: {reason_lan})\uff1b\u5916\u7f51({ext_m}: {reason_ext})''',
    '    )',
    '',
    '',
    'def _download_file(url, dest_path, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=False):',
    '    opener = _make_opener(url, force_no_proxy=force_no_proxy)',
    '    req = urllib.request.Request(',
    '        url,',
    '        headers={''User-Agent'': ''his-mcp-standalone-installer/1.0''},',
    '    )',
    '    t0 = time.monotonic()',
    '    h = hashlib.sha256()',
    '    total = 0',
    '    with opener.open(req, timeout=timeout_sec) as resp, open(dest_path, ''wb'') as out:',
    '        status = getattr(resp, ''status'', None) or resp.getcode()',
    '        if status not in (200, 206):',
    '            raise RuntimeError(f''\u4e0b\u8f7d\u5931\u8d25 {url}: HTTP {status}'')',
    '        while True:',
    '            if time.monotonic() - t0 > timeout_sec:',
    '                raise RuntimeError(f''\u4e0b\u8f7d\u8d85\u65f6\uff08>{timeout_sec}s\uff09: {url}'')',
    '            chunk = resp.read(65536)',
    '            if not chunk:',
    '                break',
    '            out.write(chunk)',
    '            h.update(chunk)',
    '            total += len(chunk)',
    '    return total, h.hexdigest().lower()',
    '',
    '',
    'def _validate_rel_path(raw_path):',
    '    if not raw_path or ''\x00'' in raw_path:',
    '        raise RuntimeError(f''\u975e\u6cd5\u7a7a\u8def\u5f84\u6216\u542b\u7a7a\u5b57\u8282\u8def\u5f84: {raw_path!r}'')',
    '    if raw_path.startswith(''/'') or raw_path.startswith(''\\'') or re.match(r''^[A-Za-z]:'', raw_path):',
    '        raise RuntimeError(f''\u62d2\u7edd\u7edd\u5bf9\u8def\u5f84\u6216\u76d8\u7b26\u8def\u5f84: {raw_path!r}'')',
    '    norm = raw_path.replace(''\\'', ''/'')',
    '    if norm.startswith(''/''):',
    '        raise RuntimeError(f''\u62d2\u7edd\u7edd\u5bf9\u8def\u5f84: {raw_path!r}'')',
    '    parts = [p for p in norm.split(''/'') if p != '''']',
    '    if not parts:',
    '        raise RuntimeError(f''\u975e\u6cd5\u7a7a\u8def\u5f84: {raw_path!r}'')',
    '    for part in parts:',
    '        if part in (''.'', ''..''):',
    '            raise RuntimeError(f''\u62d2\u7edd\u8def\u5f84\u7a7f\u8d8a\u6761\u76ee: {raw_path!r}'')',
    '    return ''/''.join(parts)',
    '',
    '',
    'def _is_noise_path(rel_path):',
    '    for part in rel_path.split(''/''):',
    '        if part in SKIP_NAMES or part.endswith(''.pyc''):',
    '            return True',
    '    return False',
    '',
    '',
    'def _parse_manifest_file(manifest_path):',
    '    with open(manifest_path, ''r'', encoding=''utf-8'') as f:',
    '        data = json.load(f)',
    '    if not isinstance(data, dict):',
    '        raise RuntimeError(''manifest \u6839\u5bf9\u8c61\u4e0d\u662f JSON Object'')',
    '    if data.get(''schemaVersion'') != 1 or data.get(''skillPackId'') != ''dfhis'' or not isinstance(data.get(''files''), list):',
    '        raise RuntimeError(''manifest schema \u6821\u9a8c\u5931\u8d25\uff08\u8981\u6c42 schemaVersion=1, skillPackId="dfhis", files=[]\uff09'')',
    '    return data',
    '',
    '',
    'def _extract_and_verify_pack(zip_path, manifest_data, zip_sha256, mode, unpack_root):',
    '    if manifest_data is not None:',
    '        exp_zip_sha = manifest_data.get(''zipSha256'')',
    '        if exp_zip_sha:',
    '            if not re.match(r''^[a-fA-F0-9]{64}$'', str(exp_zip_sha)) or str(exp_zip_sha).lower() != zip_sha256:',
    '                raise RuntimeError(',
    '                    f''zipSha256 \u6821\u9a8c\u5931\u8d25\uff1a\u671f\u671b {exp_zip_sha}\uff0c\u5b9e\u9645 {zip_sha256}''',
    '                )',
    '',
    '    all_entries = {}',
    '    with zipfile.ZipFile(zip_path, ''r'') as zf:',
    '        for info in zf.infolist():',
    '            mode_bits = (info.external_attr >> 16) & 0o170000',
    '            if mode_bits == 0o120000:',
    '                raise RuntimeError(f''\u5b89\u5168\u62e6\u622a\uff1azip \u5305\u542b\u7b26\u53f7\u94fe\u63a5\u6761\u76ee {info.filename!r}'')',
    '            raw_name = info.filename',
    '            if info.is_dir():',
    '                if raw_name.strip(''/\\''):',
    '                    _validate_rel_path(raw_name.rstrip(''/\\''))',
    '                continue',
    '            rel = _validate_rel_path(raw_name)',
    '            if _is_noise_path(rel):',
    '                continue',
    '            if rel in all_entries:',
    '                raise RuntimeError(f''\u5b89\u5168\u62e6\u622a\uff1azip \u5b58\u5728\u91cd\u590d\u8def\u5f84\u6761\u76ee {rel!r}'')',
    '            all_entries[rel] = info',
    '',
    '        if mode == ''core'':',
    '            target_skills = set(CORE_SKILLS)',
    '        else:',
    '            discovered = set()',
    '            if manifest_data is not None:',
    '                for item in manifest_data[''files'']:',
    '                    if isinstance(item, dict) and isinstance(item.get(''path''), str):',
    '                        rpath = _validate_rel_path(item[''path''])',
    '                        if ''/'' in rpath and not _is_noise_path(rpath):',
    '                            discovered.add(rpath.split(''/'', 1)[0])',
    '            else:',
    '                for rel in all_entries:',
    '                    if ''/'' in rel:',
    '                        discovered.add(rel.split(''/'', 1)[0])',
    '            target_skills = discovered | set(CORE_SKILLS)',
    '',
    '        expected_manifest_hashes = None',
    '        if manifest_data is not None:',
    '            expected_manifest_hashes = {}',
    '            for item in manifest_data[''files'']:',
    '                if not isinstance(item, dict):',
    '                    raise RuntimeError(''manifest.files \u5305\u542b\u975e\u6cd5\u6761\u76ee'')',
    '                rpath = _validate_rel_path(str(item.get(''path'') or ''''))',
    '                if _is_noise_path(rpath) or ''/'' not in rpath:',
    '                    continue',
    '                skill = rpath.split(''/'', 1)[0]',
    '                if skill not in target_skills:',
    '                    continue',
    '                sha = str(item.get(''sha256'') or '''').strip().lower()',
    '                if not re.match(r''^[a-f0-9]{64}$'', sha):',
    '                    raise RuntimeError(f''manifest \u6587\u4ef6\u7f3a\u5c11\u5408\u6cd5 sha256: {rpath}'')',
    '                expected_manifest_hashes[rpath] = sha',
    '',
    '            missing_core = [p for p in REQUIRED_CORE_ENTRIES if p not in expected_manifest_hashes]',
    '            if missing_core:',
    '                raise RuntimeError(f''manifest \u7f3a\u5c11\u6838\u5fc3\u5165\u53e3\u58f0\u660e: {", ".join(missing_core)}'')',
    '',
    '            missing_in_zip = sorted(set(expected_manifest_hashes.keys()) - set(all_entries.keys()))',
    '            if missing_in_zip:',
    '                raise RuntimeError(',
    '                    f''zip \u7f3a\u5931 manifest \u58f0\u660e\u6587\u4ef6\uff08\u5171 {len(missing_in_zip)} \u9879\uff0c\u793a\u4f8b\uff1a{", ".join(missing_in_zip[:5])}\uff09''',
    '                )',
    '            to_extract = sorted(expected_manifest_hashes.keys())',
    '        else:',
    '            to_extract = sorted(',
    '                rel for rel in all_entries',
    '                if ''/'' in rel and rel.split(''/'', 1)[0] in target_skills',
    '            )',
    '',
    '        real_unpack = os.path.realpath(unpack_root)',
    '        extracted_hashes = {}',
    '        for rel in to_extract:',
    '            info = all_entries[rel]',
    '            out_path = os.path.join(unpack_root, *rel.split(''/''))',
    '            os.makedirs(os.path.dirname(out_path), exist_ok=True)',
    '            real_out = os.path.realpath(os.path.dirname(out_path))',
    '            if not (real_out == real_unpack or real_out.startswith(real_unpack + os.sep)):',
    '                raise RuntimeError(f''\u5b89\u5168\u62e6\u622a\uff1a\u89e3\u5305\u76ee\u6807\u8d8a\u754c {rel!r}'')',
    '            h = hashlib.sha256()',
    '            with zf.open(info, ''r'') as src, open(out_path, ''wb'') as dst:',
    '                while True:',
    '                    chunk = src.read(65536)',
    '                    if not chunk:',
    '                        break',
    '                    dst.write(chunk)',
    '                    h.update(chunk)',
    '            actual_sha = h.hexdigest().lower()',
    '            if expected_manifest_hashes is not None and actual_sha != expected_manifest_hashes[rel]:',
    '                raise RuntimeError(',
    '                    f''SHA-256 \u6821\u9a8c\u5931\u8d25\uff08{rel}\uff09\uff1a\u671f\u671b {expected_manifest_hashes[rel]}\uff0c\u5b9e\u9645 {actual_sha}''',
    '                )',
    '            extracted_hashes[rel] = actual_sha',
    '            if os.name != ''nt'' and (rel.endswith(''.sh'') or (''/scripts/'' in rel and rel.endswith(''.py''))):',
    '                os.chmod(out_path, 0o755)',
    '',
    '    missing_core_after = [p for p in REQUIRED_CORE_ENTRIES if p not in extracted_hashes]',
    '    if missing_core_after:',
    '        raise RuntimeError(f''\u89e3\u5305\u540e\u7f3a\u5c11\u6838\u5fc3\u5165\u53e3\u6587\u4ef6: {", ".join(missing_core_after)}'')',
    '',
    '    deployed_skills = sorted(s for s in target_skills if os.path.isdir(os.path.join(unpack_root, s)))',
    '    return deployed_skills, len(extracted_hashes)',
    '',
    '',
    'def is_symlink_or_junction(path):',
    '    if os.path.islink(path):',
    '        return True',
    '    if os.name == ''nt'' and os.path.lexists(path):',
    '        try:',
    '            st = os.lstat(path)',
    '            attrs = getattr(st, ''st_file_attributes'', 0)',
    '            if attrs & 0x0400:',
    '                return True',
    '        except OSError:',
    '            pass',
    '        try:',
    '            attrs = ctypes.windll.kernel32.GetFileAttributesW(str(path))',
    '            if attrs != -1 and (attrs & 0x0400):',
    '                return True',
    '        except Exception:',
    '            pass',
    '    return False',
    '',
    '',
    'def remove_link_only(path):',
    '    if os.name == ''nt'' and os.path.isdir(path):',
    '        os.rmdir(path)',
    '    else:',
    '        os.unlink(path)',
    '',
    '',
    'def _same_realpath(p1, p2):',
    '    try:',
    '        return os.path.normcase(os.path.realpath(p1)) == os.path.normcase(os.path.realpath(p2))',
    '    except OSError:',
    '        return False',
    '',
    '',
    'def _copy_clean_tree(src_dir, dst_dir):',
    '    os.makedirs(dst_dir, exist_ok=True)',
    '    for root, dirs, files in os.walk(src_dir):',
    '        dirs[:] = [d for d in dirs if d not in SKIP_NAMES]',
    '        rel_root = os.path.relpath(root, src_dir)',
    '        out_root = dst_dir if rel_root == ''.'' else os.path.join(dst_dir, rel_root)',
    '        os.makedirs(out_root, exist_ok=True)',
    '        for fname in files:',
    '            if fname in SKIP_NAMES or fname.endswith(''.pyc''):',
    '                continue',
    '            s_file = os.path.join(root, fname)',
    '            d_file = os.path.join(out_root, fname)',
    '            shutil.copy2(s_file, d_file)',
    '',
    '',
    'def atomic_replace_dir(src_dir, dst_dir):',
    '    parent = os.path.dirname(dst_dir)',
    '    name = os.path.basename(dst_dir)',
    '    os.makedirs(parent, exist_ok=True)',
    '    tag = f''{os.getpid()}.{time.time_ns()}''',
    '    staging = os.path.join(parent, f''.{name}.staging.{tag}'')',
    '    backup_old = os.path.join(parent, f''.{name}.old.{tag}'')',
    '    moved_old = False',
    '    try:',
    '        _copy_clean_tree(src_dir, staging)',
    '        if is_symlink_or_junction(dst_dir):',
    '            remove_link_only(dst_dir)',
    '        elif os.path.exists(dst_dir):',
    '            os.rename(dst_dir, backup_old)',
    '            moved_old = True',
    '        try:',
    '            os.rename(staging, dst_dir)',
    '        except Exception:',
    '            if moved_old and os.path.exists(backup_old) and not os.path.exists(dst_dir):',
    '                try:',
    '                    os.rename(backup_old, dst_dir)',
    '                except OSError:',
    '                    pass',
    '            raise',
    '        if moved_old and os.path.exists(backup_old):',
    '            shutil.rmtree(backup_old, ignore_errors=True)',
    '    finally:',
    '        if os.path.exists(staging):',
    '            shutil.rmtree(staging, ignore_errors=True)',
    '',
    '',
    'def parse_targets_csv(raw):',
    '    if not raw or not str(raw).strip():',
    '        return None',
    '    out = []',
    '    seen = set()',
    '    invalid = []',
    '    for item in str(raw).split('',''):',
    '        tok = item.strip().lower()',
    '        if not tok:',
    '            continue',
    '        if tok not in VALID_TARGETS:',
    '            invalid.append(tok)',
    '        elif tok not in seen:',
    '            seen.add(tok)',
    '            out.append(tok)',
    '    if invalid:',
    '        raise RuntimeError(f''\u975e\u6cd5\u76ee\u6807\u5ba2\u6237\u7aef: {", ".join(invalid)}\uff1b\u5141\u8bb8\u503c: {", ".join(VALID_TARGETS)}'')',
    '    if not out:',
    '        raise RuntimeError(''HIS_MCP_TARGETS \u4e0d\u80fd\u4e3a\u7a7a'')',
    '    return tuple(out)',
    '',
    '',
    'def sync_client_skills(home_dir, deployed_skills, selected_targets=None):',
    '    agents_skills = os.path.join(home_dir, ''.agents'', ''skills'')',
    '    results = []',
    '    for client, root_parts, skills_parts in CLIENT_SKILL_SPECS:',
    '        if selected_targets is not None and client not in selected_targets:',
    '            continue',
    '        client_root = os.path.join(home_dir, *root_parts)',
    '        client_skills = os.path.join(home_dir, *skills_parts)',
    '        if not os.path.isdir(client_root):',
    '            results.append({''client'': client, ''skillsDir'': client_skills, ''status'': ''skipped-not-installed''})',
    '            continue',
    '        if os.path.exists(client_skills) and _same_realpath(client_skills, agents_skills):',
    '            results.append({''client'': client, ''skillsDir'': client_skills, ''status'': ''already-linked-to-agents''})',
    '            continue',
    '',
    '        os.makedirs(client_skills, exist_ok=True)',
    '        replaced_links = []',
    '        synced = []',
    '        for skill in deployed_skills:',
    '            src_skill = os.path.join(agents_skills, skill)',
    '            dst_skill = os.path.join(client_skills, skill)',
    '            if is_symlink_or_junction(dst_skill):',
    '                remove_link_only(dst_skill)',
    '                atomic_replace_dir(src_skill, dst_skill)',
    '                replaced_links.append(skill)',
    '                synced.append(skill)',
    '            elif os.path.exists(dst_skill) and _same_realpath(dst_skill, src_skill):',
    '                continue',
    '            else:',
    '                atomic_replace_dir(src_skill, dst_skill)',
    '                synced.append(skill)',
    '        results.append({',
    '            ''client'': client,',
    '            ''skillsDir'': client_skills,',
    '            ''status'': ''synced'',',
    '            ''syncedSkills'': synced,',
    '            ''replacedSymlinks'': replaced_links,',
    '        })',
    '    return results',
    '',
    '',
    'def run_registrar(py_cmd, script_path, home_dir, targets_csv=None):',
    '    cmd = [py_cmd, ''-I'', ''-X'', ''utf8'', script_path, ''--home'', home_dir, ''--python-cmd'', py_cmd, ''--json'']',
    '    if targets_csv:',
    '        cmd.extend([''--targets'', targets_csv])',
    '    proc = subprocess.run(cmd, capture_output=True, encoding=''utf-8'', errors=''replace'', timeout=30)',
    '    data = None',
    '    if proc.stdout.strip():',
    '        try:',
    '            data = json.loads(proc.stdout)',
    '        except Exception:',
    '            data = None',
    '    if not isinstance(data, dict):',
    '        return {',
    '            ''ok'': False,',
    '            ''error'': (proc.stderr or proc.stdout or f''exit code {proc.returncode}'').strip(),',
    '            ''targets'': [],',
    '        }',
    '    if proc.returncode != 0:',
    '        data[''ok''] = False',
    '    return data',
    '',
    '',
    'def probe_mcp_stdio(py_cmd, server_script, tool_name, home_dir=None, cua_driver_bin=''''):',
    '    reqs = [',
    '        {',
    '            ''jsonrpc'': ''2.0'',',
    '            ''id'': 1,',
    '            ''method'': ''initialize'',',
    '            ''params'': {',
    '                ''protocolVersion'': ''2024-11-05'',',
    '                ''capabilities'': {},',
    '                ''clientInfo'': {''name'': ''his-mcp-installer'', ''version'': ''1.0''},',
    '            },',
    '        },',
    '        {''jsonrpc'': ''2.0'', ''method'': ''notifications/initialized''},',
    '        {''jsonrpc'': ''2.0'', ''id'': 2, ''method'': ''tools/call'', ''params'': {''name'': tool_name, ''arguments'': {}}},',
    '    ]',
    '    payload = (''\n''.join(json.dumps(r, ensure_ascii=False) for r in reqs) + ''\n'').encode(''utf-8'')',
    '    env = os.environ.copy()',
    '    if home_dir:',
    '        env[''HOME''] = home_dir',
    '        env[''USERPROFILE''] = home_dir',
    '    if cua_driver_bin and not env.get(''CUA_DRIVER_BIN''):',
    '        env[''CUA_DRIVER_BIN''] = cua_driver_bin',
    '    try:',
    '        proc = subprocess.run(',
    '            [py_cmd, ''-I'', ''-X'', ''utf8'', server_script],',
    '            input=payload,',
    '            capture_output=True,',
    '            env=env,',
    '            timeout=HANDSHAKE_TIMEOUT_SEC,',
    '        )',
    '    except subprocess.TimeoutExpired:',
    '        return {''ok'': False, ''error'': f''stdio \u63e1\u624b\u8d85\u65f6\uff08>{HANDSHAKE_TIMEOUT_SEC}s\uff09''}',
    '    except Exception as exc:',
    '        return {''ok'': False, ''error'': str(exc)}',
    '',
    '    responses = {}',
    '    for ln in proc.stdout.decode(''utf-8'', errors=''replace'').splitlines():',
    '        ln = ln.strip()',
    '        if not ln:',
    '            continue',
    '        try:',
    '            obj = json.loads(ln)',
    '            if isinstance(obj, dict) and ''id'' in obj:',
    '                responses[obj[''id'']] = obj',
    '        except Exception:',
    '            continue',
    '',
    '    init_resp = responses.get(1)',
    '    call_resp = responses.get(2)',
    '    if not init_resp or ''result'' not in init_resp:',
    '        err = proc.stderr.decode(''utf-8'', errors=''replace'').strip()',
    '        return {''ok'': False, ''error'': f''initialize \u63e1\u624b\u5931\u8d25 (rc={proc.returncode}): {err}''}',
    '    if not call_resp or ''result'' not in call_resp:',
    '        err = proc.stderr.decode(''utf-8'', errors=''replace'').strip()',
    '        return {''ok'': False, ''error'': f''{tool_name} \u8c03\u7528\u5931\u8d25 (rc={proc.returncode}): {err}''}',
    '',
    '    result_obj = call_resp[''result'']',
    '    is_err = bool(result_obj.get(''isError''))',
    '    content = result_obj.get(''content'') or []',
    '    body_text = content[0].get(''text'', '''') if content and isinstance(content[0], dict) else ''''',
    '    parsed_body = None',
    '    try:',
    '        parsed_body = json.loads(body_text)',
    '    except Exception:',
    '        parsed_body = {''raw'': body_text[:400]}',
    '',
    '    return {',
    '        ''ok'': not is_err,',
    '        ''serverInfo'': init_resp[''result''].get(''serverInfo'', {}),',
    '        ''body'': parsed_body,',
    '    }',
    '',
    '',
    'def main():',
    '    p = argparse.ArgumentParser(description=''HIS MCP standalone deployment engine (Steps 2-5)'')',
    '    p.add_argument(''--python-cmd'', required=True)',
    '    p.add_argument(''--home'', required=True)',
    '    p.add_argument(''--base-url'', default='''')',
    '    p.add_argument(''--lan-base-url'', default=''http://192.168.1.10:18800/static/downloads/dfhis'')',
    '    p.add_argument(''--external-base-url'', default=''https://bot-direct.dfounder.cn/static/downloads/dfhis'')',
    '    p.add_argument(''--zip-path'', default='''')',
    '    p.add_argument(''--manifest-path'', default='''')',
    '    p.add_argument(''--mode'', default=''core'')',
    '    p.add_argument(''--targets'', default='''')',
    '    p.add_argument(''--cua-driver-bin'', default='''')',
    '    p.add_argument(''--cua-driver-note'', default='''')',
    '    args = p.parse_args()',
    '',
    '    home_dir = os.path.abspath(os.path.expanduser(args.home))',
    '    mode = (args.mode or ''core'').strip().lower()',
    '    if mode not in (''core'', ''full''):',
    '        print(f''[ERROR] \u975e\u6cd5 --mode={mode!r}\uff0c\u4ec5\u652f\u6301 core \u6216 full'', file=sys.stderr)',
    '        return 2',
    '',
    '    selected_targets = parse_targets_csv(args.targets) if args.targets.strip() else None',
    '    targets_csv = '',''.join(selected_targets) if selected_targets else None',
    '',
    '    print(''[Step 2/5] \u83b7\u53d6\u5e76\u6821\u9a8c DFHIS \u6280\u80fd\u5305\uff08SHA-256 + \u9632\u7a7f\u8d8a + \u53ef\u56de\u6eda\u843d\u76d8\uff09...'')',
    '    source_desc = ''''',
    '    manifest_version = ''''',
    '    offline_no_manifest = False',
    '',
    '    with tempfile.TemporaryDirectory(prefix=''his-mcp-stage-'') as stage_tmp:',
    '        manifest_data = None',
    '        if args.zip_path.strip():',
    '            zip_file = os.path.abspath(os.path.expanduser(args.zip_path.strip()))',
    '            if not os.path.isfile(zip_file):',
    '                raise RuntimeError(f''\u79bb\u7ebf zip \u4e0d\u5b58\u5728: {zip_file}'')',
    '            h = hashlib.sha256()',
    '            with open(zip_file, ''rb'') as f:',
    '                while True:',
    '                    b = f.read(65536)',
    '                    if not b:',
    '                        break',
    '                    h.update(b)',
    '            zip_sha256 = h.hexdigest().lower()',
    '            source_desc = f''offline-zip ({zip_file})''',
    '            if args.manifest_path.strip():',
    '                mf_file = os.path.abspath(os.path.expanduser(args.manifest_path.strip()))',
    '                if not os.path.isfile(mf_file):',
    '                    raise RuntimeError(f''\u79bb\u7ebf manifest \u4e0d\u5b58\u5728: {mf_file}'')',
    '                manifest_data = _parse_manifest_file(mf_file)',
    '                manifest_version = str(manifest_data.get(''version'') or '''')',
    '            else:',
    '                offline_no_manifest = True',
    '                print(''  [WARN] \u7eaf\u79bb\u7ebf zip \u6a21\u5f0f\u672a\u63d0\u4f9b manifest\uff0c\u5df2\u8df3\u8fc7\u9010\u6587\u4ef6 SHA-256 \u6821\u9a8c\uff0c\u4ecd\u5f3a\u5236\u6267\u884c\u8def\u5f84\u9632\u7a7f\u8d8a\u4e0e\u6838\u5fc3\u5165\u53e3\u6821\u9a8c\u3002'')',
    '        else:',
    '            kind, m_url, z_url, no_proxy, probe_status = _resolve_online_source(',
    '                args.base_url.strip(),',
    '                args.lan_base_url.strip(),',
    '                args.external_base_url.strip(),',
    '            )',
    '            source_desc = f''{kind} ({m_url}, probe HTTP {probe_status})''',
    '            print(f''  \u5df2\u9501\u5b9a\u53ef\u7528\u6e90: {source_desc}'')',
    '            mf_file = os.path.join(stage_tmp, ''dfhis-skill-pack.json'')',
    '            zip_file = os.path.join(stage_tmp, ''dfhis-skill-pack.zip'')',
    '            mf_size, _ = _download_file(m_url, mf_file, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=no_proxy)',
    '            zip_size, zip_sha256 = _download_file(z_url, zip_file, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=no_proxy)',
    '            print(f''  \u4e0b\u8f7d\u5b8c\u6210: manifest={mf_size} bytes, zip={zip_size} bytes'')',
    '            manifest_data = _parse_manifest_file(mf_file)',
    '            manifest_version = str(manifest_data.get(''version'') or '''')',
    '',
    '        unpack_root = os.path.join(stage_tmp, ''unpacked'')',
    '        os.makedirs(unpack_root, exist_ok=True)',
    '        deployed_skills, verified_count = _extract_and_verify_pack(',
    '            zip_file, manifest_data, zip_sha256, mode, unpack_root',
    '        )',
    '',
    '        agents_skills_dir = os.path.join(home_dir, ''.agents'', ''skills'')',
    '        os.makedirs(agents_skills_dir, exist_ok=True)',
    '        for skill in deployed_skills:',
    '            atomic_replace_dir(os.path.join(unpack_root, skill), os.path.join(agents_skills_dir, skill))',
    '        print(f''  \u6b63\u672c\u843d\u76d8\u5b8c\u6210: {agents_skills_dir}\uff08\u6280\u80fd\u6570={len(deployed_skills)}\uff0c\u6821\u9a8c\u6587\u4ef6\u6570={verified_count}\uff09'')',
    '',
    '    print(''[Step 3/5] \u540c\u6b65\u6280\u80fd\u526f\u672c\u81f3\u672c\u673a\u5df2\u5b89\u88c5\u5ba2\u6237\u7aef skills/ \u76ee\u5f55...'')',
    '    skill_sync_results = sync_client_skills(home_dir, deployed_skills, selected_targets=selected_targets)',
    '',
    '    print(''[Step 4/5] \u5e42\u7b49\u6ce8\u518c\u53cc MCP\uff08desktop-cua + his-remote-ops\uff09\u5e76\u6e05\u7406\u76f4\u8fde\u7ed5\u8fc7\u9879...'')',
    '    cua_reg_script = os.path.join(home_dir, ''.agents'', ''skills'', ''desktop-computer-use'', ''scripts'', ''register_mcp.py'')',
    '    td_reg_script = os.path.join(home_dir, ''.agents'', ''skills'', ''todesk-remote-terminal'', ''scripts'', ''register_mcp.py'')',
    '    reg_cua = run_registrar(args.python_cmd, cua_reg_script, home_dir, targets_csv=targets_csv)',
    '    reg_td = run_registrar(args.python_cmd, td_reg_script, home_dir, targets_csv=targets_csv)',
    '',
    '    print(''[Step 5/5] \u6267\u884c\u53cc MCP \u771f\u5b9e stdio JSON-RPC \u63e1\u624b\u81ea\u68c0...'')',
    '    cua_srv_script = os.path.join(home_dir, ''.agents'', ''skills'', ''desktop-computer-use'', ''scripts'', ''cua_mcp_guard.py'')',
    '    td_srv_script = os.path.join(home_dir, ''.agents'', ''skills'', ''todesk-remote-terminal'', ''scripts'', ''mcp_server.py'')',
    '    hs_cua = probe_mcp_stdio(',
    '        args.python_cmd, cua_srv_script, ''desktop_doctor'', home_dir=home_dir, cua_driver_bin=args.cua_driver_bin',
    '    )',
    '    hs_td = probe_mcp_stdio(',
    '        args.python_cmd, td_srv_script, ''todesk_status'', home_dir=home_dir, cua_driver_bin=args.cua_driver_bin',
    '    )',
    '',
    '    print('''')',
    '    print(''============================================================'')',
    '    print(''  \u4e1c\u6609\u533b\u7597 HIS \u53cc MCP \u72ec\u7acb\u90e8\u7f72\u4f53\u68c0\u62a5\u544a'')',
    '    print(''============================================================'')',
    '    print(f''\u7528\u6237\u76ee\u5f55   : {home_dir}'')',
    '    print(f''\u6280\u80fd\u6765\u6e90   : {source_desc}'' + (f'' [version={manifest_version}]'' if manifest_version else ''''))',
    '    print(f''\u5b89\u88c5\u6a21\u5f0f   : {mode}\uff08\u5df2\u843d\u76d8 {len(deployed_skills)} \u4e2a\u6280\u80fd\uff0c\u6821\u9a8c {verified_count} \u4e2a\u6587\u4ef6'' + (''\uff1b\u7eaf\u79bb\u7ebf\u65e0 manifest \u964d\u7ea7'' if offline_no_manifest else ''\uff1bSHA-256 100% \u5339\u914d'') + ''\uff09'')',
    '    print(f''Python \u8def\u5f84: {args.python_cmd}'')',
    '    print(f''cua-driver : {args.cua_driver_bin or "\u672a\u5b89\u88c5\uff08\u964d\u7ea7\u6a21\u5f0f\u53ef\u7528 desktop_doctor\uff09"} ({args.cua_driver_note or "unknown"})'')',
    '    print('''')',
    '    print(''[1] \u5ba2\u6237\u7aef MCP \u914d\u7f6e\u6ce8\u518c\u660e\u7ec6'')',
    '    for label, reg in ((''desktop-cua'', reg_cua), (''his-remote-ops'', reg_td)):',
    '        print(f''  - {label}: ok={reg.get("ok")}'')',
    '        if reg.get(''error''):',
    '            print(f''    ERROR: {reg["error"]}'')',
    '        for item in reg.get(''targets'', []):',
    '            extra = []',
    '            if item.get(''backupPath''):',
    '                extra.append(f''\u5907\u4efd={item["backupPath"]}'')',
    '            if item.get(''removedBypass''):',
    '                extra.append(f''\u5df2\u6e05\u7406\u76f4\u8fde\u7ed5\u8fc7={",".join(item["removedBypass"])}'')',
    '            suffix = ('' ['' + '' | ''.join(extra) + '']'') if extra else ''''',
    '            print(f''    * {item.get("client", "?"):13s} {item.get("status", "?"):22s} {item.get("target", "")}{suffix}'')',
    '',
    '    print('''')',
    '    print(''[2] \u5ba2\u6237\u7aef\u6280\u80fd\u76ee\u5f55\u540c\u6b65\u660e\u7ec6'')',
    '    for s in skill_sync_results:',
    '        extra = ''''',
    '        if s.get(''replacedSymlinks''):',
    '            extra = f'' [\u5df2\u5b89\u5168\u89e3\u9664\u8f6f\u94fe\u5e76\u843d\u76d8\u5b9e\u76ee\u5f55: {",".join(s["replacedSymlinks"])}]''',
    '        print(f''  * {s["client"]:13s} {s["status"]:24s} {s["skillsDir"]}{extra}'')',
    '',
    '    print('''')',
    '    print(''[3] \u53cc MCP \u771f\u5b9e stdio JSON-RPC \u63e1\u624b\u7ed3\u679c'')',
    '    if hs_cua.get(''ok''):',
    '        b = hs_cua.get(''body'') or {}',
    '        cd = b.get(''cuaDriver'') or {}',
    '        tools = b.get(''exposedTools'') or []',
    '        print(f''  * desktop-cua   : \u63e1\u624b\u6210\u529f | exposedTools={len(tools)} | cuaDriver.installed={cd.get("installed")} | version={cd.get("version")}'')',
    '    else:',
    '        print(f''  * desktop-cua   : \u63e1\u624b\u5931\u8d25 | {hs_cua.get("error")}'')',
    '',
    '    if hs_td.get(''ok''):',
    '        b = hs_td.get(''body'') or {}',
    '        tw = b.get(''terminalWindows'') or []',
    '        cb = b.get(''cuaBackground'') or {}',
    '        print(f''  * his-remote-ops: \u63e1\u624b\u6210\u529f | todeskReady={b.get("ready")} | terminalWindows={len(tw)} | cuaBackground={cb.get("available")}'')',
    '    else:',
    '        print(f''  * his-remote-ops: \u63e1\u624b\u5931\u8d25 | {hs_td.get("error")}'')',
    '',
    '    print('''')',
    '    print(''[4] \u540e\u7eed\u4f7f\u7528\u6307\u5f15'')',
    '    print(''  - WorkBuddy / WorkBuddy AI\uff1a\u91cd\u542f\u5ba2\u6237\u7aef\u540e\uff0c\u9996\u6b21\u5728\u300c\u8fde\u63a5\u5668\uff08MCP\uff09\u300d\u4e2d\u70b9\u51fb\u4fe1\u4efb/\u542f\u7528 desktop-cua \u4e0e his-remote-ops\u3002'')',
    '    if sys.platform == ''darwin'':',
    '        print(''  - macOS \u6743\u9650\uff1a\u8bf7\u5728\u300c\u7cfb\u7edf\u8bbe\u7f6e \u2192 \u9690\u79c1\u4e0e\u5b89\u5168\u6027\u300d\u4e3a\u5bbf\u4e3b\u5ba2\u6237\u7aef\u6388\u4e88\u300c\u8f85\u52a9\u529f\u80fd\u300d\u4e0e\u300c\u5c4f\u5e55\u5f55\u5236\u300d\u6743\u9650\uff0c\u6216\u8fd0\u884c cua-driver permissions grant\u3002'')',
    '    print(''  - \u5408\u89c4\u7ea2\u7ebf\uff1a\u4e25\u7981\u5b89\u88c5\u6216\u542f\u7528 cua-perception\uff08AGPL-3.0-only\uff09\u3002'')',
    '    print(''============================================================'')',
    '',
    '    overall_ok = bool(reg_cua.get(''ok'') and reg_td.get(''ok'') and hs_cua.get(''ok'') and hs_td.get(''ok''))',
    '    return 0 if overall_ok else 1',
    '',
    '',
    'if __name__ == ''__main__'':',
    '    try:',
    '        sys.exit(main())',
    '    except Exception as exc:',
    '        print(f''[ERROR] \u90e8\u7f72\u4e2d\u6b62: {exc}'', file=sys.stderr)',
    '        sys.exit(1)'
    )
    $enginePy = Join-Path $tmpDir "deploy_engine.py"
    [System.IO.File]::WriteAllLines($enginePy, $pyLines, [System.Text.UTF8Encoding]::new($false))

    $engineArgs = @(
      "-I", "-X", "utf8", $enginePy,
      "--python-cmd", $pyExe,
      "--home", $effHome,
      "--lan-base-url", $effLanBase,
      "--external-base-url", $effExtBase,
      "--mode", $effMode
    )
    if (-not [string]::IsNullOrWhiteSpace($cuaBin)) {
      $engineArgs += @("--cua-driver-bin", $cuaBin)
    }
    if (-not [string]::IsNullOrWhiteSpace($cuaNote)) {
      $engineArgs += @("--cua-driver-note", $cuaNote)
    }
    if (-not [string]::IsNullOrWhiteSpace($effBaseUrl)) {
      $engineArgs += @("--base-url", $effBaseUrl)
    }
    if (-not [string]::IsNullOrWhiteSpace($effZipPath)) {
      $engineArgs += @("--zip-path", $effZipPath)
    }
    if (-not [string]::IsNullOrWhiteSpace($effManifest)) {
      $engineArgs += @("--manifest-path", $effManifest)
    }
    if (-not [string]::IsNullOrWhiteSpace($effTargets)) {
      $engineArgs += @("--targets", $effTargets)
    }

    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    & $pyExe @engineArgs
    $engineRc = $LASTEXITCODE
    $ErrorActionPreference = $prevPref
    if ($engineRc -ne 0) {
      throw ("HIS MCP standalone deployment engine failed with exit code " + $engineRc)
    }
  } finally {
    if (Test-Path -LiteralPath $tmpDir) {
      Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
}

Invoke-HisMcpStandaloneDeploy
