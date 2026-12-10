# Dongfang Medical HIS Triple MCP (desktop-cua + his-remote-ops + his-plugin-dev) Standalone Installer (Windows PowerShell 5.1+ / PS 7+)
# Supports: [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12; $wc = New-Object Net.WebClient; $wc.Encoding = [Text.UTF8Encoding]::new($false); iex ($wc.DownloadString('<url>/install-his-mcp.ps1'))
# Compliance red line: NEVER install or enable cua-perception (AGPL-3.0-only).
param(
  [string]$BaseUrl = "",
  [string]$ZipPath = "",
  [string]$ManifestPath = "",
  [string]$Mode = "",
  [string]$TargetHome = "",
  [string]$Targets = "",
  [string]$CuaMirrorBaseUrl = "",
  [string]$CuaOfflineDir = "",
  [switch]$ForceCuaInstall,
  [switch]$SkipCuaInstall,
  [switch]$RequireNode,
  [string]$NodeCmd = "",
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

function Test-IsVenvScriptsPython {
  param([string]$CandidatePath)
  if ([string]::IsNullOrWhiteSpace($CandidatePath)) {
    return 0
  }
  $norm = $CandidatePath.Replace("/", "\").ToLowerInvariant()
  if ($norm.Contains("\scripts\") -or $norm.Contains("\venv\") -or $norm.Contains("\.venv\")) {
    return 1
  }
  return 0
}

function Test-IsPrivateOrLoopbackHost {
  param([string]$HostName)
  if ([string]::IsNullOrWhiteSpace($HostName)) {
    return $false
  }
  $h = $HostName.Trim().ToLowerInvariant()
  if ($h.StartsWith("[") -and $h.EndsWith("]")) {
    $h = $h.Substring(1, $h.Length - 2)
  }
  if ($h -eq "localhost" -or $h -eq "::1") {
    return $true
  }
  if ($h -match '^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$') {
    $a = [int]$Matches[1]
    $b = [int]$Matches[2]
    $c = [int]$Matches[3]
    $d = [int]$Matches[4]
    if ($a -gt 255 -or $b -gt 255 -or $c -gt 255 -or $d -gt 255) {
      return $false
    }
    if ($a -eq 127 -or $a -eq 10) {
      return $true
    }
    if ($a -eq 192 -and $b -eq 168) {
      return $true
    }
    if ($a -eq 172 -and $b -ge 16 -and $b -le 31) {
      return $true
    }
  }
  return $false
}

function Test-PythonCandidateInfo {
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
    $probeCode = "import sys; assert sys.version_info >= (3, 7); print(sys.version_info[0], sys.version_info[1], sys.version_info[2], sys.executable, sep=chr(124))"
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
    $lastLine = ""
    foreach ($ln in @($outLines)) {
      $trimmed = ([string]$ln).Trim()
      if (-not [string]::IsNullOrWhiteSpace($trimmed)) {
        $lastLine = $trimmed
      }
    }
    if ([string]::IsNullOrWhiteSpace($lastLine)) {
      return $null
    }
    $maj = 0
    $min = 0
    $mic = 0
    $resolved = $lastLine
    if ($lastLine -match '^(\d+)\|(\d+)\|(\d+)\|(.+)$') {
      $maj = [int]$Matches[1]
      $min = [int]$Matches[2]
      $mic = [int]$Matches[3]
      $resolved = $Matches[4].Trim()
    }
    if ([string]::IsNullOrWhiteSpace($resolved)) {
      return $null
    }
    if (Test-WindowsStorePythonStub -CandidatePath $resolved) {
      return $null
    }
    if (Test-Path -LiteralPath $resolved -PathType Leaf) {
      return [pscustomobject]@{
        Path = $resolved
        Major = $maj
        Minor = $min
        Micro = $mic
        IsVenvScript = (Test-IsVenvScriptsPython -CandidatePath $resolved)
      }
    }
  } catch {
    return $null
  }
  return $null
}

function Find-ShallowPythonExecutables {
  param(
    [string]$RootDir,
    [int]$MaxDepth = 5,
    [int]$MaxResults = 24
  )
  $found = New-Object System.Collections.Generic.List[string]
  if ([string]::IsNullOrWhiteSpace($RootDir) -or -not (Test-Path -LiteralPath $RootDir -PathType Container)) {
    return $found.ToArray()
  }

  $pruneNames = New-Object "System.Collections.Generic.HashSet[string]" ([System.StringComparer]::OrdinalIgnoreCase)
  foreach ($pn in @(
    "node_modules", ".git", "site-packages", "lib", "include", "tcl", "doc", "tools",
    "cache", "caches", "logs", "tmp", "temp", "worktrees", "sessions", "blobs",
    "backups", "skills", "__pycache__"
  )) {
    [void]$pruneNames.Add($pn)
  }

  $seenFiles = New-Object "System.Collections.Generic.HashSet[string]" ([System.StringComparer]::OrdinalIgnoreCase)
  $queue = New-Object System.Collections.Generic.Queue[object]
  $queue.Enqueue([pscustomobject]@{ Dir = $RootDir; Depth = 0 })

  while ($queue.Count -gt 0 -and $found.Count -lt $MaxResults) {
    $node = $queue.Dequeue()
    $curDir = $node.Dir
    $depth = [int]$node.Depth

    foreach ($exeName in @("python.exe", "python3.exe")) {
      $candExe = Join-Path $curDir $exeName
      if ((Test-Path -LiteralPath $candExe -PathType Leaf) -and -not (Test-WindowsStorePythonStub -CandidatePath $candExe)) {
        if ($seenFiles.Add($candExe)) {
          $found.Add($candExe)
          if ($found.Count -ge $MaxResults) {
            break
          }
        }
      }
    }

    if ($depth -lt $MaxDepth -and $found.Count -lt $MaxResults) {
      $subDirs = Get-ChildItem -LiteralPath $curDir -Directory -ErrorAction SilentlyContinue
      foreach ($sd in @($subDirs)) {
        if ($null -eq $sd) {
          continue
        }
        if ($pruneNames.Contains($sd.Name)) {
          continue
        }
        if (($sd.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
          continue
        }
        $queue.Enqueue([pscustomobject]@{ Dir = $sd.FullName; Depth = ($depth + 1) })
      }
    }
  }
  return $found.ToArray()
}

function Select-BestPythonFromTier {
  param(
    [object[]]$CandidateSpecs,
    [System.Collections.Generic.HashSet[string]]$ProbedKeys
  )
  $verified = New-Object System.Collections.Generic.List[object]
  $seq = 0
  foreach ($spec in @($CandidateSpecs)) {
    if ($null -eq $spec) {
      continue
    }
    $exe = [string]$spec.Exe
    $extra = @($spec.Extra)
    $key = ($exe + "|" + ($extra -join " ")).ToLowerInvariant()
    if (-not $ProbedKeys.Add($key)) {
      continue
    }
    $info = Test-PythonCandidateInfo -Executable $exe -ExtraArgs $extra
    if ($null -ne $info) {
      $verified.Add([pscustomobject]@{
        Path = $info.Path
        Major = $info.Major
        Minor = $info.Minor
        Micro = $info.Micro
        IsVenvScript = $info.IsVenvScript
        Seq = $seq
      })
      $seq += 1
    }
  }
  if ($verified.Count -eq 0) {
    return $null
  }
  $sortSpecs = @(
    @{ Expression = { $_.IsVenvScript }; Ascending = $true },
    @{ Expression = { $_.Major }; Descending = $true },
    @{ Expression = { $_.Minor }; Descending = $true },
    @{ Expression = { $_.Micro }; Descending = $true },
    @{ Expression = { $_.Seq }; Ascending = $true }
  )
  $best = @($verified.ToArray() | Sort-Object -Property $sortSpecs)[0]
  return $best.Path
}

function Resolve-RealPython {
  param([string]$HomeDir = "")
  $userHome = if (-not [string]::IsNullOrWhiteSpace($HomeDir)) { $HomeDir } else { $env:USERPROFILE }
  $probedKeys = New-Object "System.Collections.Generic.HashSet[string]" ([System.StringComparer]::OrdinalIgnoreCase)

  # Tier 1: PATH (Get-Command -All to bypass WindowsApps stubs positioned before real Python) + py -3
  $tier1 = New-Object System.Collections.Generic.List[object]
  $pathCmds = Get-Command -Name "python.exe", "python3.exe", "python", "python3" -All -ErrorAction SilentlyContinue
  foreach ($cmdObj in @($pathCmds)) {
    if ($null -ne $cmdObj -and -not [string]::IsNullOrWhiteSpace($cmdObj.Source)) {
      if (-not (Test-WindowsStorePythonStub -CandidatePath $cmdObj.Source)) {
        $tier1.Add([pscustomobject]@{ Exe = $cmdObj.Source; Extra = @() })
      }
    }
  }
  $tier1.Add([pscustomobject]@{ Exe = "py"; Extra = @("-3") })
  $hit1 = Select-BestPythonFromTier -CandidateSpecs $tier1.ToArray() -ProbedKeys $probedKeys
  if (-not [string]::IsNullOrWhiteSpace($hit1)) {
    return $hit1
  }

  # Tier 2: Official Windows Python install roots (numeric version descending: Python313 > Python312 > Python39)
  $tier2Raw = New-Object System.Collections.Generic.List[object]
  $searchRoots = @()
  if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    $searchRoots += (Join-Path $env:LOCALAPPDATA "Programs\Python")
  }
  if (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
    $searchRoots += $env:ProgramFiles
  }
  $pfX86 = [Environment]::GetEnvironmentVariable("ProgramFiles(x86)")
  if (-not [string]::IsNullOrWhiteSpace($pfX86)) {
    $searchRoots += $pfX86
  }
  $searchRoots += "C:\"

  foreach ($root in $searchRoots) {
    if (-not (Test-Path -LiteralPath $root -PathType Container)) {
      continue
    }
    $dirs = Get-ChildItem -LiteralPath $root -Directory -ErrorAction SilentlyContinue
    foreach ($d in @($dirs)) {
      if ($null -ne $d -and $d.Name -match '^Python3(\d+)$') {
        $minorNum = [int]$Matches[1]
        foreach ($exeName in @("python.exe", "python3.exe")) {
          $candExe = Join-Path $d.FullName $exeName
          if ((Test-Path -LiteralPath $candExe -PathType Leaf) -and -not (Test-WindowsStorePythonStub -CandidatePath $candExe)) {
            $tier2Raw.Add([pscustomobject]@{ MinorNum = $minorNum; Exe = $candExe; Extra = @() })
          }
        }
      }
    }
  }
  $tier2Sorted = @($tier2Raw.ToArray() | Sort-Object @{ Expression = { $_.MinorNum }; Descending = $true }, @{ Expression = { $_.Exe }; Ascending = $true })
  $hit2 = Select-BestPythonFromTier -CandidateSpecs $tier2Sorted -ProbedKeys $probedKeys
  if (-not [string]::IsNullOrWhiteSpace($hit2)) {
    return $hit2
  }

  # Tier 3: IDE / Agent / uv / Orca embedded & managed Python
  $tier3 = New-Object System.Collections.Generic.List[object]

  # Explicit fast-path for WorkBuddy / WorkBuddy AI / CodeBuddy / Qoder binaries\python\versions\*
  if (-not [string]::IsNullOrWhiteSpace($userHome)) {
    foreach ($dotDir in @(".workbuddy", ".workbuddy-ai", ".codebuddy", ".qoder")) {
      $verRoot = Join-Path $userHome (Join-Path $dotDir "binaries\python\versions")
      if (-not (Test-Path -LiteralPath $verRoot -PathType Container)) {
        continue
      }
      $verDirs = Get-ChildItem -LiteralPath $verRoot -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending
      foreach ($vd in @($verDirs)) {
        if ($null -eq $vd) {
          continue
        }
        foreach ($rel in @("python.exe", "python3.exe", "bin\python.exe", "bin\python3.exe")) {
          $candExe = Join-Path $vd.FullName $rel
          if ((Test-Path -LiteralPath $candExe -PathType Leaf) -and -not (Test-WindowsStorePythonStub -CandidatePath $candExe)) {
            $tier3.Add([pscustomobject]@{ Exe = $candExe; Extra = @() })
          }
        }
      }
    }
  }

  # Bounded BFS (MaxDepth = 5, inspecting depths 0..5 including depth-5 files)
  $bfsRoots = New-Object System.Collections.Generic.List[string]
  if (-not [string]::IsNullOrWhiteSpace($userHome)) {
    foreach ($relRoot in @(".workbuddy", ".workbuddy-ai", ".codebuddy", ".qoder", ".local\share\uv\python", ".uv\python", ".orca")) {
      $bfsRoots.Add((Join-Path $userHome $relRoot))
    }
  }
  if (-not [string]::IsNullOrWhiteSpace($env:APPDATA)) {
    $bfsRoots.Add((Join-Path $env:APPDATA "uv\python"))
  }
  if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    foreach ($relLocal in @(
      "uv\python", "Orca", "WorkBuddy", "WorkBuddy-AI", "CodeBuddy", "Qoder",
      "Programs\WorkBuddy", "Programs\WorkBuddy-AI", "Programs\CodeBuddy", "Programs\Qoder"
    )) {
      $bfsRoots.Add((Join-Path $env:LOCALAPPDATA $relLocal))
    }
  }

  foreach ($bRoot in $bfsRoots.ToArray()) {
    $foundExes = Find-ShallowPythonExecutables -RootDir $bRoot -MaxDepth 5 -MaxResults 24
    foreach ($fx in @($foundExes)) {
      $tier3.Add([pscustomobject]@{ Exe = $fx; Extra = @() })
    }
  }

  $hit3 = Select-BestPythonFromTier -CandidateSpecs $tier3.ToArray() -ProbedKeys $probedKeys
  if (-not [string]::IsNullOrWhiteSpace($hit3)) {
    return $hit3
  }
  return $null
}

function Test-CuaDriverExecutable {
  param([string]$BinaryPath)
  if ([string]::IsNullOrWhiteSpace($BinaryPath) -or -not (Test-Path -LiteralPath $BinaryPath -PathType Leaf)) {
    return $false
  }
  try {
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $verOut = & $BinaryPath --version 2>$null
    $rc = $LASTEXITCODE
    $ErrorActionPreference = $prevPref
    return ($rc -eq 0 -and -not [string]::IsNullOrWhiteSpace(([string](@($verOut) -join " ")).Trim()))
  } catch {
    return $false
  }
}

function Resolve-CuaDriverBinary {
  param(
    [string]$HomeDir,
    [switch]$IsolatedHome
  )
  if ($IsolatedHome.IsPresent) {
    if (-not [string]::IsNullOrWhiteSpace($HomeDir)) {
      $isoCand = Join-Path $HomeDir ".local\bin\cua-driver.exe"
      if (Test-CuaDriverExecutable -BinaryPath $isoCand) {
        return $isoCand
      }
    }
    return $null
  }

  $cmdInfo = Get-Command -Name "cua-driver" -ErrorAction SilentlyContinue
  if ($null -ne $cmdInfo -and -not [string]::IsNullOrWhiteSpace($cmdInfo.Source)) {
    if (Test-CuaDriverExecutable -BinaryPath $cmdInfo.Source) {
      return $cmdInfo.Source
    }
  }

  $cands = @()
  if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    $cands += (Join-Path $env:LOCALAPPDATA "cua-driver\bin\cua-driver.exe")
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
    $cands += (Join-Path $HomeDir ".cargo\bin\cua-driver.exe")
  }
  if (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
    $cands += (Join-Path $env:ProgramFiles "cua-driver\bin\cua-driver.exe")
    $cands += (Join-Path $env:ProgramFiles "cua-driver\cua-driver.exe")
  }
  foreach ($cand in $cands) {
    if (Test-CuaDriverExecutable -BinaryPath $cand) {
      return $cand
    }
  }
  return $null
}

function Add-UserPathEntryIdempotent {
  param(
    [string]$DirPath,
    [switch]$PersistUserEnv
  )
  if ([string]::IsNullOrWhiteSpace($DirPath)) {
    return
  }
  $normTarget = $DirPath.Trim().TrimEnd("\")
  if ([string]::IsNullOrWhiteSpace($normTarget)) {
    return
  }

  $procParts = @($env:PATH -split ";" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
  $inProc = $false
  foreach ($p in $procParts) {
    if ($p.Trim().TrimEnd("\").Equals($normTarget, [System.StringComparison]::OrdinalIgnoreCase)) {
      $inProc = $true
      break
    }
  }
  if (-not $inProc) {
    $env:PATH = $normTarget + ";" + $env:PATH
  }

  if (-not $PersistUserEnv.IsPresent) {
    return
  }
  try {
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $parts = @()
    if (-not [string]::IsNullOrWhiteSpace($userPath)) {
      $parts = @($userPath -split ";" | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    }
    $exists = $false
    foreach ($p in $parts) {
      if ($p.Trim().TrimEnd("\").Equals($normTarget, [System.StringComparison]::OrdinalIgnoreCase)) {
        $exists = $true
        break
      }
    }
    if (-not $exists) {
      $newPath = if ($parts.Count -gt 0) { ($parts -join ";") + ";" + $normTarget } else { $normTarget }
      [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
      Write-Output ("  Added to User PATH: " + $normTarget)
    }
  } catch {
    Write-Warning ("Could not update User PATH for " + $normTarget + ": " + $_.Exception.Message)
  }
}

function Invoke-HttpGetTextOnce {
  param(
    [string]$Url,
    [int]$TimeoutMs,
    [bool]$BypassProxy
  )
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $uriObj = [System.Uri]$Url
  $req = [System.Net.HttpWebRequest]::Create($uriObj)
  $req.Method = "GET"
  $req.Timeout = $TimeoutMs
  $req.ReadWriteTimeout = 30000
  $req.UserAgent = "his-mcp-standalone-installer/1.0"
  if ($BypassProxy) {
    $req.Proxy = $null
  }
  $resp = $req.GetResponse()
  try {
    $stream = $resp.GetResponseStream()
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.UTF8Encoding]::new($false))
    try {
      return $reader.ReadToEnd()
    } finally {
      $reader.Dispose()
    }
  } finally {
    $resp.Close()
  }
}

function Download-TextStrict {
  param(
    [string]$Url,
    [int]$TimeoutMs = 15000
  )
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $uriObj = [System.Uri]$Url
  $isPriv = Test-IsPrivateOrLoopbackHost -HostName $uriObj.Host

  if ($isPriv) {
    return (Invoke-HttpGetTextOnce -Url $Url -TimeoutMs $TimeoutMs -BypassProxy $true)
  }

  $firstErr = $null
  try {
    return (Invoke-HttpGetTextOnce -Url $Url -TimeoutMs $TimeoutMs -BypassProxy $false)
  } catch [System.Net.WebException] {
    $respObj = $_.Exception.Response
    if ($null -ne $respObj -and $respObj -is [System.Net.HttpWebResponse]) {
      if ([int]$respObj.StatusCode -eq 404) {
        throw
      }
    }
    $firstErr = $_.Exception
  } catch {
    $firstErr = $_.Exception
  }

  # Fallback 1: direct connection bypassing residual/dead IE/system proxy
  try {
    return (Invoke-HttpGetTextOnce -Url $Url -TimeoutMs $TimeoutMs -BypassProxy $true)
  } catch [System.Net.WebException] {
    $respObj = $_.Exception.Response
    if ($null -ne $respObj -and $respObj -is [System.Net.HttpWebResponse]) {
      if ([int]$respObj.StatusCode -eq 404) {
        throw
      }
    }
  } catch {
    # Continue to System32\curl.exe --ssl-no-revoke fallback
  }

  # Fallback 2: System32\curl.exe --ssl-no-revoke (first with system proxy, then --noproxy "*")
  $curlBin = Join-Path $env:SystemRoot "System32\curl.exe"
  if (-not (Test-Path -LiteralPath $curlBin -PathType Leaf)) {
    $curlCmd = Get-Command -Name "curl.exe" -ErrorAction SilentlyContinue
    $curlBin = if ($null -ne $curlCmd) { $curlCmd.Source } else { "" }
  }
  if (-not [string]::IsNullOrWhiteSpace($curlBin)) {
    $tmpOut = Join-Path ([System.IO.Path]::GetTempPath()) ("his-curl-" + [System.Guid]::NewGuid().ToString("N") + ".txt")
    $secTimeout = [Math]::Max(5, [int][Math]::Ceiling($TimeoutMs / 1000.0))
    try {
      foreach ($noProx in @($false, $true)) {
        $cArgs = @("-fsSL", "--ssl-no-revoke", "--connect-timeout", [string]$secTimeout, "--max-time", [string]([Math]::Max(30, $secTimeout * 2)))
        if ($noProx) {
          $cArgs += @("--noproxy", "*")
        }
        $cArgs += @($Url, "-o", $tmpOut)
        $prevPref = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        $curlOut = & $curlBin @cArgs 2>$null
        $cRc = $LASTEXITCODE
        $ErrorActionPreference = $prevPref
        if ($cRc -eq 0 -and (Test-Path -LiteralPath $tmpOut -PathType Leaf)) {
          return [System.IO.File]::ReadAllText($tmpOut, [System.Text.UTF8Encoding]::new($false))
        }
      }
    } finally {
      if (Test-Path -LiteralPath $tmpOut) {
        Remove-Item -LiteralPath $tmpOut -Force -ErrorAction SilentlyContinue
      }
    }
  }

  if ($null -ne $firstErr) {
    throw $firstErr
  }
  throw ("Failed to download text from " + $Url)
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
    Write-Output "Env vars: HIS_MCP_BASE_URL, HIS_MCP_ZIP_PATH, HIS_MCP_MANIFEST_PATH, HIS_MCP_MODE, HIS_MCP_HOME, HIS_MCP_TARGETS, HIS_MCP_CUA_MIRROR_BASE_URL, HIS_MCP_CUA_OFFLINE_DIR, HIS_MCP_FORCE_CUA_INSTALL, HIS_MCP_SKIP_CUA_INSTALL, HIS_MCP_REQUIRE_NODE, HIS_MCP_NODE_BIN, HIS_MCP_NONINTERACTIVE"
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
  $effCuaMirrorBase = if (-not [string]::IsNullOrWhiteSpace($CuaMirrorBaseUrl)) { $CuaMirrorBaseUrl } else { [string]$env:HIS_MCP_CUA_MIRROR_BASE_URL }
  $effCuaLanBase = if (-not [string]::IsNullOrWhiteSpace($env:HIS_MCP_CUA_LAN_BASE_URL)) { $env:HIS_MCP_CUA_LAN_BASE_URL } else { "http://192.168.1.10:18800/static/downloads/dfhis/cua-driver" }
  $effCuaExtBase = if (-not [string]::IsNullOrWhiteSpace($env:HIS_MCP_CUA_EXTERNAL_BASE_URL)) { $env:HIS_MCP_CUA_EXTERNAL_BASE_URL } else { "https://bot-direct.dfounder.cn/static/downloads/dfhis/cua-driver" }
  $effCuaOfflineDir = if (-not [string]::IsNullOrWhiteSpace($CuaOfflineDir)) { $CuaOfflineDir } else { [string]$env:HIS_MCP_CUA_OFFLINE_DIR }
  $effForceCua = $ForceCuaInstall.IsPresent -or ($env:HIS_MCP_FORCE_CUA_INSTALL -eq "1")
  $effSkipCua = $SkipCuaInstall.IsPresent -or ($env:HIS_MCP_SKIP_CUA_INSTALL -eq "1")
  $effRequireNode = $RequireNode.IsPresent -or ($env:HIS_MCP_REQUIRE_NODE -eq "1")
  $effNodeCmd = if (-not [string]::IsNullOrWhiteSpace($NodeCmd)) { $NodeCmd } else { [string]$env:HIS_MCP_NODE_BIN }
  $effCuaUrl = if (-not [string]::IsNullOrWhiteSpace($env:HIS_MCP_CUA_INSTALL_URL)) { $env:HIS_MCP_CUA_INSTALL_URL } else { "https://cua.ai/driver/install.ps1" }

  $normHome = [System.IO.Path]::GetFullPath($effHome)
  if ($normHome.Length -gt 3) {
    $normHome = $normHome.TrimEnd("\")
  }
  $normUserProfile = if (-not [string]::IsNullOrWhiteSpace($env:USERPROFILE)) { [System.IO.Path]::GetFullPath($env:USERPROFILE) } else { $normHome }
  if ($normUserProfile.Length -gt 3) {
    $normUserProfile = $normUserProfile.TrimEnd("\")
  }
  $isIsolatedHome = -not $normHome.Equals($normUserProfile, [System.StringComparison]::OrdinalIgnoreCase)

  Write-Output "[Step 1/5] Checking Python 3.7+ (PATH / official / IDE & uv embedded; excluding WindowsApps stubs) and cua-driver..."
  $pyExe = Resolve-RealPython -HomeDir $normHome
  if ([string]::IsNullOrWhiteSpace($pyExe)) {
    Write-Error "Python 3.7+ was not found (Microsoft Store WindowsApps stubs are excluded; checked PATH, official roots, WorkBuddy/CodeBuddy/Qoder/uv/Orca). Install via: winget install -e --id Python.Python.3.12  or  https://www.python.org/downloads/windows/"
    throw "Python 3.7+ is required"
  }
  Write-Output ("  Python: " + $pyExe)

  $tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("his-mcp-install-" + [System.Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

  try {
    $pyLines = @(
    '#!/usr/bin/env python3',
    'import argparse',
    'import ctypes',
    'import hashlib',
    'import json',
    'import os',
    'import platform',
    'import re',
    'import shutil',
    'import socket',
    'import stat',
    'import subprocess',
    'import sys',
    'import tarfile',
    'import tempfile',
    'import time',
    'import urllib.error',
    'import urllib.parse',
    'import urllib.request',
    'import zipfile',
    '',
    'CORE_SKILLS = (''desktop-computer-use'', ''todesk-remote-terminal'', ''his-plugin-dev'')',
    'REQUIRED_CORE_ENTRIES = (',
    '    ''desktop-computer-use/scripts/cua_mcp_guard.py'',',
    '    ''desktop-computer-use/scripts/register_mcp.py'',',
    '    ''todesk-remote-terminal/scripts/mcp_server.py'',',
    '    ''todesk-remote-terminal/scripts/register_mcp.py'',',
    '    ''his-plugin-dev/scripts/mcp_server.mjs'',',
    '    ''his-plugin-dev/scripts/register_mcp.py'',',
    ')',
    'MIN_NODE_MAJOR = 18',
    'EXPECTED_PLUGIN_DEV_TOOL_COUNT = 15',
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
    'ALLOWED_CUA_LICENSES = frozenset({''MIT'', ''Apache-2.0''})',
    'DOWNLOAD_TIMEOUT_SEC = 180',
    'HANDSHAKE_TIMEOUT_SEC = 15',
    '',
    '',
    'class CuaIntegrityError(RuntimeError):',
    '    """Fail-closed integrity/compliance/explicit-mirror error (must abort with rc=2)."""',
    '',
    '',
    'def _is_private_or_loopback_host(host):',
    '    h = (host or '''').strip().lower()',
    '    if h.startswith(''['') and h.endswith('']''):',
    '        h = h[1:-1]',
    '    if h in (''localhost'', ''::1''):',
    '        return True',
    '    m = re.match(r''^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$'', h)',
    '    if not m:',
    '        return False',
    '    a, b, c, d = (int(m.group(1)), int(m.group(2)), int(m.group(3)), int(m.group(4)))',
    '    if a > 255 or b > 255 or c > 255 or d > 255:',
    '        return False',
    '    if a == 127 or a == 10:',
    '        return True',
    '    if a == 192 and b == 168:',
    '        return True',
    '    if a == 172 and 16 <= b <= 31:',
    '        return True',
    '    return False',
    '',
    '',
    'def _should_bypass_proxy(url, force_no_proxy=False):',
    '    if force_no_proxy:',
    '        return True',
    '    try:',
    '        host = (urllib.parse.urlparse(url).hostname or '''').lower()',
    '    except Exception:',
    '        host = ''''',
    '    return _is_private_or_loopback_host(host)',
    '',
    '',
    'def _make_opener(url, force_no_proxy=False):',
    '    if _should_bypass_proxy(url, force_no_proxy=force_no_proxy):',
    '        return urllib.request.build_opener(urllib.request.ProxyHandler({}))',
    '    return urllib.request.build_opener()',
    '',
    '',
    'def _has_system_proxy():',
    '    try:',
    '        return bool(urllib.request.getproxies())',
    '    except Exception:',
    '        return False',
    '',
    '',
    'def _find_windows_curl_exe():',
    '    if os.name != ''nt'':',
    '        return None',
    '    sys_root = os.environ.get(''SystemRoot'') or r''C:\Windows''',
    '    cand = os.path.join(sys_root, ''System32'', ''curl.exe'')',
    '    if os.path.isfile(cand):',
    '        return cand',
    '    return shutil.which(''curl.exe'')',
    '',
    '',
    'def _curl_download_windows(url, dest_path, connect_timeout=10, max_time=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=False):',
    '    curl_exe = _find_windows_curl_exe()',
    '    if not curl_exe:',
    '        return False, ''curl.exe not found''',
    '    schemes = [True] if force_no_proxy else [False, True]',
    '    last_err = ''''',
    '    for no_proxy in schemes:',
    '        cmd = [',
    '            curl_exe,',
    '            ''-fsSL'',',
    '            ''--ssl-no-revoke'',',
    '            ''--connect-timeout'',',
    '            str(max(1, int(connect_timeout))),',
    '            ''--max-time'',',
    '            str(max(5, int(max_time))),',
    '        ]',
    '        if no_proxy:',
    '            cmd.extend([''--noproxy'', ''*''])',
    '        cmd.extend([url, ''-o'', dest_path])',
    '        try:',
    '            proc = subprocess.run(cmd, capture_output=True, encoding=''utf-8'', errors=''replace'', timeout=max_time + 15)',
    '            if proc.returncode == 0 and os.path.isfile(dest_path):',
    '                return True, ''ok''',
    '            last_err = (proc.stderr or proc.stdout or f''curl rc={proc.returncode}'').strip()',
    '        except Exception as exc:',
    '            last_err = str(exc)',
    '    return False, last_err',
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
    'def _probe_manifest_url_once(manifest_url, connect_timeout, total_timeout, force_no_proxy=False):',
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
    'def _probe_manifest_url(manifest_url, connect_timeout, total_timeout, force_no_proxy=False):',
    '    bypass = _should_bypass_proxy(manifest_url, force_no_proxy=force_no_proxy)',
    '    ok, status, reason = _probe_manifest_url_once(',
    '        manifest_url, connect_timeout, total_timeout, force_no_proxy=bypass',
    '    )',
    '    if not ok and status == 0 and not bypass and _has_system_proxy():',
    '        print(''  [INFO] \u68c0\u6d4b\u5230\u7cfb\u7edf\u4ee3\u7406\u8fde\u63a5\u5f02\u5e38\uff0c\u5df2\u81ea\u52a8\u5207\u6362\u76f4\u8fde\u91cd\u8bd5...'')',
    '        ok2, status2, reason2 = _probe_manifest_url_once(',
    '            manifest_url, connect_timeout, total_timeout, force_no_proxy=True',
    '        )',
    '        if ok2:',
    '            return True, status2, ''ok-direct-fallback''',
    '        return False, status2, f''{reason}; direct={reason2}''',
    '    return ok, status, reason',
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
    '                used_no_proxy = no_proxy or reason == ''ok-direct-fallback''',
    '                return ''explicit'', m_url, z_url, used_no_proxy, status',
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
    '        used_no_proxy = ext_no_proxy or reason_ext == ''ok-direct-fallback''',
    '        return ''external'', ext_m, ext_z, used_no_proxy, status_ext',
    '',
    '    raise RuntimeError(',
    '        f''\u5185\u7f51\u6e90\u4e0e\u5916\u7f51\u6e90\u5747\u4e0d\u53ef\u8fbe\uff1a\u5185\u7f51({lan_m}: {reason_lan})\uff1b\u5916\u7f51({ext_m}: {reason_ext})''',
    '    )',
    '',
    '',
    'def _sha256_and_size_file(file_path):',
    '    h = hashlib.sha256()',
    '    total = 0',
    '    with open(file_path, ''rb'') as f:',
    '        while True:',
    '            chunk = f.read(65536)',
    '            if not chunk:',
    '                break',
    '            h.update(chunk)',
    '            total += len(chunk)',
    '    return total, h.hexdigest().lower()',
    '',
    '',
    'def _download_file_once(url, dest_path, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=False):',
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
    'def _download_file(url, dest_path, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=False):',
    '    bypass = _should_bypass_proxy(url, force_no_proxy=force_no_proxy)',
    '    try:',
    '        return _download_file_once(url, dest_path, timeout_sec=timeout_sec, force_no_proxy=bypass)',
    '    except urllib.error.HTTPError:',
    '        raise',
    '    except (urllib.error.URLError, socket.timeout, TimeoutError, OSError) as exc:',
    '        if not bypass and _has_system_proxy():',
    '            print(''  [INFO] \u68c0\u6d4b\u5230\u7cfb\u7edf\u4ee3\u7406\u5f02\u5e38\uff0c\u4e0b\u8f7d\u81ea\u52a8\u5207\u6362\u76f4\u8fde\u91cd\u8bd5...'')',
    '            try:',
    '                return _download_file_once(url, dest_path, timeout_sec=timeout_sec, force_no_proxy=True)',
    '            except urllib.error.HTTPError:',
    '                raise',
    '            except (urllib.error.URLError, socket.timeout, TimeoutError, OSError) as exc2:',
    '                if os.name == ''nt'':',
    '                    ok_c, err_c = _curl_download_windows(',
    '                        url, dest_path, connect_timeout=10, max_time=timeout_sec, force_no_proxy=False',
    '                    )',
    '                    if ok_c:',
    '                        return _sha256_and_size_file(dest_path)',
    '                    raise RuntimeError(f''\u4e0b\u8f7d\u5931\u8d25 {url}: {exc2}; curl={err_c}'')',
    '                raise',
    '        if os.name == ''nt'':',
    '            ok_c, err_c = _curl_download_windows(',
    '                url, dest_path, connect_timeout=10, max_time=timeout_sec, force_no_proxy=bypass',
    '            )',
    '            if ok_c:',
    '                return _sha256_and_size_file(dest_path)',
    '            raise RuntimeError(f''\u4e0b\u8f7d\u5931\u8d25 {url}: {exc}; curl={err_c}'')',
    '        raise',
    '',
    '',
    'def _validate_rel_path(raw_path):',
    '    if not isinstance(raw_path, str) or not raw_path or ''\x00'' in raw_path:',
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
    'def _detect_cua_platform_key(override=''''):',
    '    if override and str(override).strip():',
    '        return str(override).strip().lower()',
    '    mach = (platform.machine() or '''').strip().lower()',
    '    if os.name == ''nt'':',
    '        if mach in (''amd64'', ''x86_64'', ''x64''):',
    '            return ''windows-x86_64''',
    '        if mach in (''arm64'', ''aarch64''):',
    '            return ''windows-arm64''',
    '        return f''windows-{mach or "unknown"}''',
    '    if sys.platform == ''darwin'':',
    '        if mach in (''arm64'', ''aarch64''):',
    '            return ''darwin-arm64''',
    '        if mach in (''x86_64'', ''amd64''):',
    '            return ''darwin-x86_64''',
    '        return f''darwin-{mach or "unknown"}''',
    '    if mach in (''x86_64'', ''amd64''):',
    '        return ''linux-x86_64''',
    '    if mach in (''arm64'', ''aarch64''):',
    '        return ''linux-arm64''',
    '    return f''linux-{mach or "unknown"}''',
    '',
    '',
    'def _assert_not_perception_or_agpl(val, label):',
    '    low = str(val or '''').lower()',
    '    if ''cua-perception'' in low or ''cua_perception'' in low or ''agpl'' in low:',
    '        raise CuaIntegrityError(f''\u5408\u89c4\u62e6\u622a\uff08{label}\uff09\uff1a\u7981\u6b62\u5305\u542b cua-perception \u6216 AGPL \u6761\u76ee ({val!r})'')',
    '',
    '',
    'def _validate_cua_manifest(data, platform_key):',
    '    if not isinstance(data, dict):',
    '        raise CuaIntegrityError(''cua-driver manifest \u6839\u5bf9\u8c61\u4e0d\u662f JSON Object'')',
    '    if type(data.get(''schemaVersion'')) is not int or data.get(''schemaVersion'') != 1:',
    '        raise CuaIntegrityError(''cua-driver manifest schemaVersion \u5fc5\u987b\u4e3a\u6574\u6570 1'')',
    '    if data.get(''package'') != ''cua-driver'':',
    '        raise CuaIntegrityError(f''cua-driver manifest package \u4e0d\u5339\u914d: {data.get("package")!r}'')',
    '    version = data.get(''version'')',
    '    if not isinstance(version, str) or not re.match(r''^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][A-Za-z0-9._-]+)?$'', version.strip()):',
    '        raise CuaIntegrityError(f''cua-driver manifest version \u975e\u6cd5: {version!r}'')',
    '    top_lic = data.get(''license'')',
    '    if not isinstance(top_lic, str) or top_lic not in ALLOWED_CUA_LICENSES:',
    '        raise CuaIntegrityError(f''cua-driver manifest \u9876\u5c42\u8bb8\u53ef\u8bc1\u4e0d\u5408\u89c4\uff08\u4ec5\u5141\u8bb8 MIT / Apache-2.0\uff09: {top_lic!r}'')',
    '    agpl_flag = data.get(''agplFreeConfirmed'')',
    '    if type(agpl_flag) is not bool or agpl_flag is not True:',
    '        raise CuaIntegrityError(f''cua-driver manifest \u7f3a\u5c11\u4e25\u683c\u5e03\u5c14\u503c agplFreeConfirmed=true: {agpl_flag!r}'')',
    '',
    '    platforms = data.get(''platforms'')',
    '    if not isinstance(platforms, dict):',
    '        raise CuaIntegrityError(''cua-driver manifest \u7f3a\u5c11 platforms \u6620\u5c04'')',
    '    pinfo = platforms.get(platform_key)',
    '    if not isinstance(pinfo, dict):',
    '        raise CuaIntegrityError(f''cua-driver manifest \u672a\u5305\u542b\u5f53\u524d\u5e73\u53f0 {platform_key!r}'')',
    '',
    '    plat_lic = pinfo.get(''license'')',
    '    if not isinstance(plat_lic, str) or plat_lic not in ALLOWED_CUA_LICENSES:',
    '        raise CuaIntegrityError(f''cua-driver \u5e73\u53f0\u8bb8\u53ef\u8bc1\u4e0d\u5408\u89c4\uff08\u4ec5\u5141\u8bb8 MIT / Apache-2.0\uff09: {plat_lic!r}'')',
    '',
    '    arch_fmt = pinfo.get(''archiveFormat'')',
    '    if arch_fmt not in (''zip'', ''tar.gz''):',
    '        raise CuaIntegrityError(f''cua-driver archiveFormat \u975e\u6cd5: {arch_fmt!r}'')',
    '',
    '    filename = pinfo.get(''filename'')',
    '    if (',
    '        not isinstance(filename, str)',
    '        or not filename',
    '        or ''/'' in filename',
    '        or ''\\'' in filename',
    '        or ''..'' in filename',
    '        or ''\x00'' in filename',
    '        or not re.match(r''^[A-Za-z0-9._-]+$'', filename)',
    '    ):',
    '        raise CuaIntegrityError(f''cua-driver filename \u975e\u6cd5: {filename!r}'')',
    '    expected_ext = ''.zip'' if arch_fmt == ''zip'' else ''.tar.gz''',
    '    if not filename.endswith(expected_ext):',
    '        raise CuaIntegrityError(f''cua-driver filename ({filename}) \u4e0e archiveFormat ({arch_fmt}) \u4e0d\u5339\u914d'')',
    '    _assert_not_perception_or_agpl(filename, ''filename'')',
    '',
    '    sha = pinfo.get(''sha256'')',
    '    if not isinstance(sha, str) or not re.match(r''^[a-fA-F0-9]{64}$'', sha.strip()):',
    '        raise CuaIntegrityError(f''cua-driver sha256 \u683c\u5f0f\u975e\u6cd5: {sha!r}'')',
    '',
    '    size = pinfo.get(''size'')',
    '    if type(size) is not int or size <= 0:',
    '        raise CuaIntegrityError(f''cua-driver size \u5fc5\u987b\u4e3a\u6b63\u6574\u6570: {size!r}'')',
    '',
    '    try:',
    '        bin_rel = _validate_rel_path(pinfo.get(''binaryRelPath''))',
    '    except RuntimeError as exc:',
    '        raise CuaIntegrityError(f''cua-driver binaryRelPath \u975e\u6cd5: {exc}'')',
    '    _assert_not_perception_or_agpl(bin_rel, ''binaryRelPath'')',
    '',
    '    companions = []',
    '    if ''companionRelPaths'' in pinfo and pinfo[''companionRelPaths''] is not None:',
    '        raw_comp = pinfo[''companionRelPaths'']',
    '        if not isinstance(raw_comp, list):',
    '            raise CuaIntegrityError(''cua-driver companionRelPaths \u5fc5\u987b\u4e3a\u6570\u7ec4'')',
    '        for item in raw_comp:',
    '            try:',
    '                rel = _validate_rel_path(item)',
    '            except RuntimeError as exc:',
    '                raise CuaIntegrityError(f''cua-driver companionRelPaths \u6761\u76ee\u975e\u6cd5: {exc}'')',
    '            _assert_not_perception_or_agpl(rel, ''companionRelPaths'')',
    '            companions.append(rel)',
    '',
    '    app_bundle_rel = ''''',
    '    if ''appBundleRelPath'' in pinfo and pinfo[''appBundleRelPath''] is not None:',
    '        try:',
    '            app_bundle_rel = _validate_rel_path(pinfo[''appBundleRelPath''])',
    '        except RuntimeError as exc:',
    '            raise CuaIntegrityError(f''cua-driver appBundleRelPath \u975e\u6cd5: {exc}'')',
    '        _assert_not_perception_or_agpl(app_bundle_rel, ''appBundleRelPath'')',
    '',
    '    return {',
    '        ''version'': version.strip(),',
    '        ''license'': plat_lic,',
    '        ''filename'': filename,',
    '        ''sha256'': sha.strip().lower(),',
    '        ''size'': size,',
    '        ''archiveFormat'': arch_fmt,',
    '        ''binaryRelPath'': bin_rel,',
    '        ''companionRelPaths'': companions,',
    '        ''appBundleRelPath'': app_bundle_rel,',
    '    }',
    '',
    '',
    'def _fetch_cua_manifest_http(manifest_url, connect_timeout, total_timeout, force_no_proxy=False):',
    '    bypass = _should_bypass_proxy(manifest_url, force_no_proxy=force_no_proxy)',
    '',
    '    def _try_once(no_proxy):',
    '        opener = _make_opener(manifest_url, force_no_proxy=no_proxy)',
    '        req = urllib.request.Request(',
    '            manifest_url,',
    '            headers={''Accept'': ''application/json'', ''User-Agent'': ''his-mcp-standalone-installer/1.0''},',
    '        )',
    '        t0 = time.monotonic()',
    '        try:',
    '            with opener.open(req, timeout=connect_timeout) as resp:',
    '                status = getattr(resp, ''status'', None) or resp.getcode()',
    '                if status not in (200, 206):',
    '                    return False, int(status or 0), None, f''HTTP {status}''',
    '                buf = bytearray()',
    '                while True:',
    '                    if time.monotonic() - t0 > total_timeout:',
    '                        return False, 0, None, f''manifest timeout > {total_timeout}s''',
    '                    chunk = resp.read(65536)',
    '                    if not chunk:',
    '                        break',
    '                    buf.extend(chunk)',
    '                    if len(buf) > 1024 * 1024:',
    '                        raise CuaIntegrityError(''cua-driver manifest.json \u8d85\u8fc7 1 MiB \u5b89\u5168\u4e0a\u9650'')',
    '                return True, int(status), bytes(buf), ''ok''',
    '        except urllib.error.HTTPError as exc:',
    '            return False, int(exc.code), None, f''HTTP {exc.code}''',
    '        except (urllib.error.URLError, socket.timeout, TimeoutError, OSError) as exc:',
    '            return False, 0, None, str(exc)',
    '',
    '    ok, status, raw_bytes, reason = _try_once(bypass)',
    '    if ok:',
    '        return True, status, raw_bytes, bypass, ''ok''',
    '    if status == 0 and not bypass and _has_system_proxy():',
    '        print(''  [INFO] \u68c0\u6d4b\u5230\u7cfb\u7edf\u4ee3\u7406\u5f02\u5e38\uff0ccua-driver \u955c\u50cf\u63a2\u6d4b\u81ea\u52a8\u5207\u6362\u76f4\u8fde\u91cd\u8bd5...'')',
    '        ok2, status2, raw2, reason2 = _try_once(True)',
    '        if ok2:',
    '            return True, status2, raw2, True, ''ok-direct-fallback''',
    '        reason = f''{reason}; direct={reason2}''',
    '        status = status2',
    '    if status == 0 and os.name == ''nt'':',
    '        with tempfile.TemporaryDirectory(prefix=''his-cua-mf-'') as td:',
    '            mf_tmp = os.path.join(td, ''manifest.json'')',
    '            ok_c, err_c = _curl_download_windows(',
    '                manifest_url, mf_tmp, connect_timeout=connect_timeout, max_time=total_timeout, force_no_proxy=bypass',
    '            )',
    '            if ok_c:',
    '                with open(mf_tmp, ''rb'') as f:',
    '                    return True, 200, f.read(), bypass, ''ok-curl-fallback''',
    '            reason = f''{reason}; curl={err_c}''',
    '    return False, status, None, bypass, reason',
    '',
    '',
    'def _preaudit_and_extract_cua_archive(archive_path, fmt, spec, extract_root):',
    '    real_extract = os.path.realpath(extract_root)',
    '    required_files = [spec[''binaryRelPath''], *spec[''companionRelPaths'']]',
    '    app_bundle_rel = spec.get(''appBundleRelPath'') or ''''',
    '',
    '    if fmt == ''zip'':',
    '        try:',
    '            zf_obj = zipfile.ZipFile(archive_path, ''r'')',
    '        except Exception as exc:',
    '            raise CuaIntegrityError(f''cua-driver zip \u5f52\u6863\u635f\u574f: {exc}'')',
    '        with zf_obj as zf:',
    '            audited = {}',
    '            dirs_seen = set()',
    '            for info in zf.infolist():',
    '                mode_bits = (info.external_attr >> 16) & 0o170000',
    '                if mode_bits == 0o120000:',
    '                    raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1acua-driver zip \u5305\u542b\u7b26\u53f7\u94fe\u63a5\u6761\u76ee {info.filename!r}'')',
    '                if mode_bits not in (0, 0o100000, 0o040000):',
    '                    raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1acua-driver zip \u5305\u542b\u975e\u5e38\u89c4\u6587\u4ef6\u6761\u76ee {info.filename!r}'')',
    '                raw_name = info.filename',
    '                if info.is_dir():',
    '                    stripped = raw_name.rstrip(''/\\'')',
    '                    if stripped:',
    '                        try:',
    '                            rel_d = _validate_rel_path(stripped)',
    '                        except RuntimeError as exc:',
    '                            raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1acua-driver zip \u76ee\u5f55\u6761\u76ee\u975e\u6cd5: {exc}'')',
    '                        _assert_not_perception_or_agpl(rel_d, ''zip-entry'')',
    '                        dirs_seen.add(rel_d)',
    '                    continue',
    '                try:',
    '                    rel = _validate_rel_path(raw_name)',
    '                except RuntimeError as exc:',
    '                    raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1acua-driver zip \u6761\u76ee\u975e\u6cd5: {exc}'')',
    '                _assert_not_perception_or_agpl(rel, ''zip-entry'')',
    '                if rel in audited:',
    '                    raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1acua-driver zip \u5b58\u5728\u91cd\u590d\u6761\u76ee {rel!r}'')',
    '                audited[rel] = info',
    '',
    '            missing_req = [r for r in required_files if r not in audited]',
    '            if missing_req:',
    '                raise CuaIntegrityError(f''cua-driver zip \u7f3a\u5931\u58f0\u660e\u6587\u4ef6: {", ".join(missing_req)}'')',
    '            if app_bundle_rel:',
    '                has_app = app_bundle_rel in dirs_seen or any(k.startswith(app_bundle_rel + ''/'') for k in audited)',
    '                if not has_app:',
    '                    raise CuaIntegrityError(f''cua-driver zip \u7f3a\u5931\u58f0\u660e\u5e94\u7528\u5305: {app_bundle_rel}'')',
    '',
    '            for rel, info in audited.items():',
    '                out_path = os.path.join(extract_root, *rel.split(''/''))',
    '                os.makedirs(os.path.dirname(out_path), exist_ok=True)',
    '                real_parent = os.path.realpath(os.path.dirname(out_path))',
    '                if not (real_parent == real_extract or real_parent.startswith(real_extract + os.sep)):',
    '                    raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1acua-driver \u89e3\u5305\u76ee\u6807\u8d8a\u754c {rel!r}'')',
    '                with zf.open(info, ''r'') as src, open(out_path, ''wb'') as dst:',
    '                    while True:',
    '                        chunk = src.read(65536)',
    '                        if not chunk:',
    '                            break',
    '                        dst.write(chunk)',
    '                if os.name != ''nt'':',
    '                    unix_mode = (info.external_attr >> 16) & 0o777',
    '                    if unix_mode & 0o111 or rel == spec[''binaryRelPath'']:',
    '                        os.chmod(out_path, (unix_mode & 0o777) | 0o755)',
    '    else:',
    '        try:',
    '            tf_obj = tarfile.open(archive_path, ''r:gz'')',
    '        except Exception as exc:',
    '            raise CuaIntegrityError(f''cua-driver tar.gz \u5f52\u6863\u635f\u574f: {exc}'')',
    '        with tf_obj as tf:',
    '            audited = {}',
    '            dirs_seen = set()',
    '            for m in tf.getmembers():',
    '                if m.issym() or m.islnk() or m.ischr() or m.isblk() or m.isfifo() or m.isdev():',
    '                    raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1acua-driver tar.gz \u5305\u542b\u7b26\u53f7\u94fe\u63a5/\u786c\u94fe\u63a5/\u8bbe\u5907\u6587\u4ef6 {m.name!r}'')',
    '                if not (m.isfile() or m.isdir()):',
    '                    raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1acua-driver tar.gz \u5305\u542b\u672a\u77e5\u7c7b\u578b\u6761\u76ee {m.name!r}'')',
    '                raw_name = m.name',
    '                if raw_name in (''.'', ''./''):',
    '                    continue',
    '                if raw_name.startswith(''./''):',
    '                    raw_name = raw_name[2:]',
    '                if m.isdir():',
    '                    stripped = raw_name.rstrip(''/\\'')',
    '                    if stripped:',
    '                        try:',
    '                            rel_d = _validate_rel_path(stripped)',
    '                        except RuntimeError as exc:',
    '                            raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1acua-driver tar.gz \u76ee\u5f55\u6761\u76ee\u975e\u6cd5: {exc}'')',
    '                        _assert_not_perception_or_agpl(rel_d, ''tar-entry'')',
    '                        dirs_seen.add(rel_d)',
    '                    continue',
    '                try:',
    '                    rel = _validate_rel_path(raw_name)',
    '                except RuntimeError as exc:',
    '                    raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1acua-driver tar.gz \u6761\u76ee\u975e\u6cd5: {exc}'')',
    '                _assert_not_perception_or_agpl(rel, ''tar-entry'')',
    '                if rel in audited:',
    '                    raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1acua-driver tar.gz \u5b58\u5728\u91cd\u590d\u6761\u76ee {rel!r}'')',
    '                audited[rel] = m',
    '',
    '            missing_req = [r for r in required_files if r not in audited]',
    '            if missing_req:',
    '                raise CuaIntegrityError(f''cua-driver tar.gz \u7f3a\u5931\u58f0\u660e\u6587\u4ef6: {", ".join(missing_req)}'')',
    '            if app_bundle_rel:',
    '                has_app = app_bundle_rel in dirs_seen or any(k.startswith(app_bundle_rel + ''/'') for k in audited)',
    '                if not has_app:',
    '                    raise CuaIntegrityError(f''cua-driver tar.gz \u7f3a\u5931\u58f0\u660e\u5e94\u7528\u5305: {app_bundle_rel}'')',
    '',
    '            for rel, m in audited.items():',
    '                out_path = os.path.join(extract_root, *rel.split(''/''))',
    '                os.makedirs(os.path.dirname(out_path), exist_ok=True)',
    '                real_parent = os.path.realpath(os.path.dirname(out_path))',
    '                if not (real_parent == real_extract or real_parent.startswith(real_extract + os.sep)):',
    '                    raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1acua-driver \u89e3\u5305\u76ee\u6807\u8d8a\u754c {rel!r}'')',
    '                src = tf.extractfile(m)',
    '                if src is None:',
    '                    raise CuaIntegrityError(f''\u65e0\u6cd5\u8bfb\u53d6 tar.gz \u6587\u4ef6\u5185\u5bb9: {rel!r}'')',
    '                with src, open(out_path, ''wb'') as dst:',
    '                    while True:',
    '                        chunk = src.read(65536)',
    '                        if not chunk:',
    '                            break',
    '                        dst.write(chunk)',
    '                if os.name != ''nt'':',
    '                    mode_bits = (m.mode & 0o777) | 0o600',
    '                    if rel == spec[''binaryRelPath'']:',
    '                        mode_bits |= 0o755',
    '                    os.chmod(out_path, mode_bits)',
    '',
    '    for rel in required_files:',
    '        p = os.path.join(extract_root, *rel.split(''/''))',
    '        rp = os.path.realpath(p)',
    '        if not (rp.startswith(real_extract + os.sep) and os.path.isfile(rp)):',
    '            raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1a\u58f0\u660e\u6587\u4ef6\u8d8a\u754c\u6216\u7f3a\u5931 {rel!r}'')',
    '    if app_bundle_rel:',
    '        ap = os.path.join(extract_root, *app_bundle_rel.split(''/''))',
    '        rap = os.path.realpath(ap)',
    '        if not (rap.startswith(real_extract + os.sep) and os.path.isdir(rap)):',
    '            raise CuaIntegrityError(f''\u5b89\u5168\u62e6\u622a\uff1a\u58f0\u660e\u5e94\u7528\u5305\u8d8a\u754c\u6216\u7f3a\u5931 {app_bundle_rel!r}'')',
    '',
    '',
    'def _verify_cua_binary_runs(bin_path):',
    '    try:',
    '        proc = subprocess.run(',
    '            [bin_path, ''--version''],',
    '            capture_output=True,',
    '            encoding=''utf-8'',',
    '            errors=''replace'',',
    '            timeout=10,',
    '        )',
    '    except Exception as exc:',
    '        raise CuaIntegrityError(f''cua-driver \u53ef\u6267\u884c\u6821\u9a8c\u5931\u8d25\uff08{bin_path}\uff09: {exc}'')',
    '    out = ((proc.stdout or '''') + ''\n'' + (proc.stderr or '''')).strip()',
    '    if proc.returncode != 0 or not out:',
    '        raise CuaIntegrityError(f''cua-driver --version \u6821\u9a8c\u5931\u8d25 (rc={proc.returncode}): {out}'')',
    '    return out.splitlines()[0].strip()',
    '',
    '',
    'def _atomic_replace_files(dst_dir, file_pairs):',
    '    """Atomically swap `[(src_path, dst_filename, is_exec), ...]` inside `dst_dir` with full rollback."""',
    '    os.makedirs(dst_dir, exist_ok=True)',
    '    tag = f''{os.getpid()}.{time.time_ns()}''',
    '    staged = []',
    '    backups = []',
    '    swapped = []',
    '    try:',
    '        for src_path, dst_name, is_exec in file_pairs:',
    '            stg_path = os.path.join(dst_dir, f''.{dst_name}.staging.{tag}'')',
    '            shutil.copy2(src_path, stg_path)',
    '            if os.name != ''nt'':',
    '                os.chmod(stg_path, 0o755 if is_exec else 0o644)',
    '            staged.append((stg_path, os.path.join(dst_dir, dst_name), dst_name))',
    '',
    '        for stg_path, final_path, dst_name in staged:',
    '            bak_path = os.path.join(dst_dir, f''.{dst_name}.old.{tag}'')',
    '            if os.path.lexists(final_path):',
    '                os.rename(final_path, bak_path)',
    '                backups.append((bak_path, final_path))',
    '            os.replace(stg_path, final_path)',
    '            swapped.append(final_path)',
    '',
    '        for bak_path, _ in backups:',
    '            try:',
    '                if os.path.isdir(bak_path) and not os.path.islink(bak_path):',
    '                    shutil.rmtree(bak_path, ignore_errors=True)',
    '                elif os.path.lexists(bak_path):',
    '                    os.unlink(bak_path)',
    '            except OSError:',
    '                pass',
    '    except Exception as exc:',
    '        for final_path in swapped:',
    '            try:',
    '                if os.path.lexists(final_path):',
    '                    os.unlink(final_path)',
    '            except OSError:',
    '                pass',
    '        for bak_path, final_path in reversed(backups):',
    '            try:',
    '                if os.path.lexists(bak_path) and not os.path.lexists(final_path):',
    '                    os.rename(bak_path, final_path)',
    '            except OSError:',
    '                pass',
    '        raise CuaIntegrityError(',
    '            f''\u539f\u5b50\u843d\u76d8 cua-driver \u5931\u8d25\uff08\u5df2\u56de\u6eda\u5e76\u4fdd\u7559\u65e7\u7248\u672c\uff0c\u82e5 Windows \u8fdb\u7a0b\u5360\u7528\u8bf7\u5148\u5173\u95ed\u8fd0\u884c\u4e2d\u7684 cua-driver\uff09: {exc}''',
    '        )',
    '    finally:',
    '        for stg_path, _, _ in staged:',
    '            if os.path.lexists(stg_path):',
    '                try:',
    '                    os.unlink(stg_path)',
    '                except OSError:',
    '                    pass',
    '',
    '',
    'def _install_cua_from_extracted(extract_root, spec, home_dir, isolated_home):',
    '    staged_bin = os.path.join(extract_root, *spec[''binaryRelPath''].split(''/''))',
    '    ver_out = _verify_cua_binary_runs(staged_bin)',
    '',
    '    app_bundle_rel = spec.get(''appBundleRelPath'') or ''''',
    '    if sys.platform == ''darwin'' and not isolated_home and app_bundle_rel:',
    '        app_src = os.path.join(extract_root, *app_bundle_rel.split(''/''))',
    '        apps_root = ''/Applications''',
    '        if os.path.isdir(app_src) and os.path.isdir(apps_root) and os.access(apps_root, os.W_OK):',
    '            tag = f''{os.getpid()}.{time.time_ns()}''',
    '            app_staging = os.path.join(apps_root, f''.CuaDriver.app.staging.{tag}'')',
    '            app_backup = os.path.join(apps_root, f''.CuaDriver.app.old.{tag}'')',
    '            app_dest = os.path.join(apps_root, ''CuaDriver.app'')',
    '            moved_old = False',
    '            try:',
    '                r_ditto = subprocess.run([''ditto'', app_src, app_staging], capture_output=True, text=True, timeout=60)',
    '                if r_ditto.returncode == 0:',
    '                    r_sign = subprocess.run(',
    '                        [''codesign'', ''--verify'', ''--deep'', ''--strict'', app_staging],',
    '                        capture_output=True, text=True, timeout=30,',
    '                    )',
    '                    app_staged_bin = os.path.join(app_staging, ''Contents'', ''MacOS'', ''cua-driver'')',
    '                    if r_sign.returncode == 0 and os.path.isfile(app_staged_bin):',
    '                        ver_out = _verify_cua_binary_runs(app_staged_bin)',
    '                        if os.path.lexists(app_dest):',
    '                            os.rename(app_dest, app_backup)',
    '                            moved_old = True',
    '                        os.rename(app_staging, app_dest)',
    '                        if moved_old and os.path.lexists(app_backup):',
    '                            shutil.rmtree(app_backup, ignore_errors=True)',
    '                        local_bin_dir = os.path.join(home_dir, ''.local'', ''bin'')',
    '                        os.makedirs(local_bin_dir, exist_ok=True)',
    '                        final_link = os.path.join(local_bin_dir, ''cua-driver'')',
    '                        tmp_link = os.path.join(local_bin_dir, f''.cua-driver.link.{tag}'')',
    '                        os.symlink(os.path.join(app_dest, ''Contents'', ''MacOS'', ''cua-driver''), tmp_link)',
    '                        os.replace(tmp_link, final_link)',
    '                        return final_link, ver_out',
    '            except Exception:',
    '                if moved_old and os.path.lexists(app_backup) and not os.path.lexists(app_dest):',
    '                    try:',
    '                        os.rename(app_backup, app_dest)',
    '                    except OSError:',
    '                        pass',
    '            finally:',
    '                if os.path.lexists(app_staging):',
    '                    shutil.rmtree(app_staging, ignore_errors=True)',
    '',
    '    if os.name == ''nt'':',
    '        local_app = os.environ.get(''LOCALAPPDATA'', '''').strip()',
    '        if (not isolated_home) and local_app:',
    '            dst_dir = os.path.join(local_app, ''cua-driver'', ''bin'')',
    '        else:',
    '            dst_dir = os.path.join(home_dir, ''.local'', ''bin'')',
    '        pairs = [(staged_bin, ''cua-driver.exe'', True)]',
    '        for rel in spec.get(''companionRelPaths'') or []:',
    '            src_c = os.path.join(extract_root, *rel.split(''/''))',
    '            base_c = os.path.basename(rel)',
    '            if base_c.lower() == ''cua-driver.exe'':',
    '                continue',
    '            pairs.append((src_c, base_c, base_c.lower().endswith(''.exe'')))',
    '        _atomic_replace_files(dst_dir, pairs)',
    '        final_bin = os.path.join(dst_dir, ''cua-driver.exe'')',
    '        ver_out = _verify_cua_binary_runs(final_bin)',
    '        return final_bin, ver_out',
    '',
    '    dst_dir = os.path.join(home_dir, ''.local'', ''bin'')',
    '    bin_pairs = [(staged_bin, ''cua-driver'', True)]',
    '    notice_pairs = []',
    '    for rel in spec.get(''companionRelPaths'') or []:',
    '        src_c = os.path.join(extract_root, *rel.split(''/''))',
    '        base_c = os.path.basename(rel)',
    '        if base_c == ''cua-driver'':',
    '            continue',
    '        if base_c in (''LICENSE'', ''THIRD_PARTY_NOTICES.md''):',
    '            notice_pairs.append((src_c, base_c, False))',
    '        else:',
    '            bin_pairs.append((src_c, base_c, True))',
    '    _atomic_replace_files(dst_dir, bin_pairs)',
    '    if notice_pairs:',
    '        _atomic_replace_files(os.path.join(home_dir, ''.local'', ''share'', ''cua-driver''), notice_pairs)',
    '    final_bin = os.path.join(dst_dir, ''cua-driver'')',
    '    ver_out = _verify_cua_binary_runs(final_bin)',
    '    return final_bin, ver_out',
    '',
    '',
    'def run_cua_mirror_install(args):',
    '    home_dir = os.path.abspath(os.path.expanduser(args.home))',
    '    isolated_home = bool(args.isolated_home)',
    '    platform_key = _detect_cua_platform_key(args.cua_platform)',
    '    offline_dir = (args.cua_offline_dir or '''').strip()',
    '    explicit_mirror = (args.cua_mirror_base_url or '''').strip()',
    '    explicit_base = (args.base_url or '''').strip()',
    '    lan_base = (args.cua_lan_base_url or '''').strip()',
    '    ext_base = (args.cua_external_base_url or '''').strip()',
    '',
    '    with tempfile.TemporaryDirectory(prefix=''his-cua-stage-'') as stage_tmp:',
    '        archive_path = ''''',
    '        source_kind = ''''',
    '        spec = None',
    '',
    '        if offline_dir:',
    '            off_root = os.path.abspath(os.path.expanduser(offline_dir))',
    '            mf_path = os.path.join(off_root, ''manifest.json'')',
    '            if not os.path.isfile(mf_path):',
    '                raise CuaIntegrityError(f''\u663e\u5f0f\u79bb\u7ebf cua-driver \u955c\u50cf\u76ee\u5f55\u7f3a\u5c11 manifest.json: {mf_path}'')',
    '            try:',
    '                with open(mf_path, ''r'', encoding=''utf-8'') as f:',
    '                    mf_data = json.load(f)',
    '            except Exception as exc:',
    '                raise CuaIntegrityError(f''\u79bb\u7ebf cua-driver manifest.json \u89e3\u6790\u5931\u8d25: {exc}'')',
    '            spec = _validate_cua_manifest(mf_data, platform_key)',
    '            archive_path = os.path.join(off_root, spec[''filename''])',
    '            if not os.path.isfile(archive_path):',
    '                raise CuaIntegrityError(f''\u79bb\u7ebf cua-driver \u955c\u50cf\u7f3a\u5c11\u6587\u4ef6: {archive_path}'')',
    '            source_kind = f''offline-mirror ({off_root})''',
    '        elif explicit_mirror:',
    '            mbase = explicit_mirror.rstrip(''/'')',
    '            if mbase.endswith(''/manifest.json''):',
    '                mbase = mbase[:-len(''/manifest.json'')]',
    '            m_url = mbase + ''/manifest.json''',
    '            no_proxy = _should_bypass_proxy(m_url)',
    '            ok, status, raw_bytes, used_no_proxy, reason = _fetch_cua_manifest_http(',
    '                m_url, connect_timeout=3 if no_proxy else 5, total_timeout=10, force_no_proxy=no_proxy',
    '            )',
    '            if not ok:',
    '                raise CuaIntegrityError(',
    '                    f''\u663e\u5f0f\u6307\u5b9a\u7684 HIS_MCP_CUA_MIRROR_BASE_URL \u4e0d\u53ef\u8fbe\uff08Fail-Closed\uff0c\u7edd\u4e0d\u6f02\u79fb\uff09\uff1a{m_url} -> {reason}''',
    '                )',
    '            try:',
    '                mf_data = json.loads(raw_bytes.decode(''utf-8''))',
    '            except Exception as exc:',
    '                raise CuaIntegrityError(f''cua-driver manifest.json \u89e3\u6790\u5931\u8d25\uff08{m_url}\uff09: {exc}'')',
    '            spec = _validate_cua_manifest(mf_data, platform_key)',
    '            archive_url = mbase + ''/'' + spec[''filename'']',
    '            archive_path = os.path.join(stage_tmp, spec[''filename''])',
    '            try:',
    '                _download_file(archive_url, archive_path, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=used_no_proxy)',
    '            except Exception as exc:',
    '                raise CuaIntegrityError(f''\u663e\u5f0f\u955c\u50cf\u4e0b\u8f7d cua-driver \u5f52\u6863\u5931\u8d25\uff08{archive_url}\uff09: {exc}'')',
    '            source_kind = f''explicit-mirror ({mbase})''',
    '        elif explicit_base:',
    '            eb = explicit_base.rstrip(''/'')',
    '            if eb.endswith(''/dfhis-skill-pack.json''):',
    '                eb = eb[:-len(''/dfhis-skill-pack.json'')]',
    '            cand_bases = [eb + ''/cua-driver'']',
    '            if not eb.endswith(''/static/downloads/dfhis''):',
    '                cand_bases.append(eb + ''/static/downloads/dfhis/cua-driver'')',
    '            locked = None',
    '            attempts = []',
    '            for idx, cb in enumerate(cand_bases):',
    '                m_url = cb + ''/manifest.json''',
    '                no_proxy = _should_bypass_proxy(m_url)',
    '                ok, status, raw_bytes, used_no_proxy, reason = _fetch_cua_manifest_http(',
    '                    m_url, connect_timeout=3 if no_proxy else 5, total_timeout=8, force_no_proxy=no_proxy',
    '                )',
    '                attempts.append(f''{m_url} -> {reason}'')',
    '                if ok:',
    '                    locked = (cb, raw_bytes, used_no_proxy)',
    '                    break',
    '                if idx == 0 and status == 404 and len(cand_bases) > 1:',
    '                    continue',
    '                break',
    '            if locked is None:',
    '                print(',
    '                    f''  [INFO] \u663e\u5f0f\u6e90\u672a\u6258\u7ba1 cua-driver \u955c\u50cf\uff08{" ; ".join(attempts)}\uff09\uff0c\u7edd\u4e0d\u6f02\u79fb\u81f3\u9ed8\u8ba4\u6e90\uff0c\u4f18\u96c5\u964d\u7ea7\u7ee7\u7eed\u6b65\u9aa4 2~5\u3002''',
    '                )',
    '                return 11',
    '            cb, raw_bytes, used_no_proxy = locked',
    '            try:',
    '                mf_data = json.loads(raw_bytes.decode(''utf-8''))',
    '            except Exception as exc:',
    '                raise CuaIntegrityError(f''cua-driver manifest.json \u89e3\u6790\u5931\u8d25\uff08{cb}/manifest.json\uff09: {exc}'')',
    '            spec = _validate_cua_manifest(mf_data, platform_key)',
    '            archive_url = cb + ''/'' + spec[''filename'']',
    '            archive_path = os.path.join(stage_tmp, spec[''filename''])',
    '            try:',
    '                _download_file(archive_url, archive_path, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=used_no_proxy)',
    '            except Exception as exc:',
    '                raise CuaIntegrityError(f''\u4e0b\u8f7d cua-driver \u5f52\u6863\u5931\u8d25\uff08{archive_url}\uff09: {exc}'')',
    '            source_kind = f''explicit-base-mirror ({cb})''',
    '        else:',
    '            lan_clean = lan_base.rstrip(''/'')',
    '            ext_clean = ext_base.rstrip(''/'')',
    '            ok_lan, status_lan, raw_lan, np_lan, reason_lan = _fetch_cua_manifest_http(',
    '                lan_clean + ''/manifest.json'', connect_timeout=2, total_timeout=3, force_no_proxy=True',
    '            )',
    '            locked = None',
    '            if ok_lan:',
    '                locked = (''lan-mirror'', lan_clean, raw_lan, True)',
    '            else:',
    '                print(f''  [INFO] \u516c\u53f8\u5185\u7f51 cua-driver \u955c\u50cf\u4e0d\u53ef\u8fbe\uff08{reason_lan}\uff09\uff0c\u5c1d\u8bd5\u5916\u7f51\u955c\u50cf\u6e90...'')',
    '                ext_np = _should_bypass_proxy(ext_clean + ''/manifest.json'', force_no_proxy=False)',
    '                ok_ext, status_ext, raw_ext, np_ext, reason_ext = _fetch_cua_manifest_http(',
    '                    ext_clean + ''/manifest.json'', connect_timeout=5, total_timeout=8, force_no_proxy=ext_np',
    '                )',
    '                if ok_ext:',
    '                    locked = (''external-mirror'', ext_clean, raw_ext, np_ext)',
    '                else:',
    '                    print(f''  [INFO] \u5916\u7f51 cua-driver \u955c\u50cf\u4e0d\u53ef\u8fbe\uff08{reason_ext}\uff09\uff0c\u5c06\u56de\u9000\u5b98\u65b9\u6e90\u5c1d\u8bd5\u5b89\u88c5...'')',
    '                    return 10',
    '            skind, mbase, raw_bytes, used_no_proxy = locked',
    '            try:',
    '                mf_data = json.loads(raw_bytes.decode(''utf-8''))',
    '            except Exception as exc:',
    '                raise CuaIntegrityError(f''cua-driver manifest.json \u89e3\u6790\u5931\u8d25\uff08{mbase}/manifest.json\uff09: {exc}'')',
    '            spec = _validate_cua_manifest(mf_data, platform_key)',
    '            archive_url = mbase + ''/'' + spec[''filename'']',
    '            archive_path = os.path.join(stage_tmp, spec[''filename''])',
    '            try:',
    '                _download_file(archive_url, archive_path, timeout_sec=DOWNLOAD_TIMEOUT_SEC, force_no_proxy=used_no_proxy)',
    '            except Exception as exc:',
    '                raise CuaIntegrityError(f''\u955c\u50cf\u4e0b\u8f7d cua-driver \u5f52\u6863\u5931\u8d25\uff08{archive_url}\uff09: {exc}'')',
    '            source_kind = f''{skind} ({mbase})''',
    '',
    '        actual_size, actual_sha = _sha256_and_size_file(archive_path)',
    '        if actual_size != spec[''size'']:',
    '            raise CuaIntegrityError(',
    '                f''cua-driver \u5f52\u6863 size \u6821\u9a8c\u5931\u8d25\uff08{spec["filename"]}\uff09\uff1a\u671f\u671b {spec["size"]} bytes\uff0c\u5b9e\u9645 {actual_size} bytes\uff08\u5df2\u62d2\u88c5\u4e14\u672a\u4fee\u6539\u65e2\u6709\u6587\u4ef6\uff09''',
    '            )',
    '        if actual_sha != spec[''sha256'']:',
    '            raise CuaIntegrityError(',
    '                f''cua-driver \u5f52\u6863 SHA-256 \u6821\u9a8c\u5931\u8d25\uff08{spec["filename"]}\uff09\uff1a\u671f\u671b {spec["sha256"]}\uff0c\u5b9e\u9645 {actual_sha}\uff08\u5df2\u62d2\u88c5\u4e14\u672a\u4fee\u6539\u65e2\u6709\u6587\u4ef6\uff09''',
    '            )',
    '',
    '        extract_root = os.path.join(stage_tmp, ''extracted'')',
    '        os.makedirs(extract_root, exist_ok=True)',
    '        _preaudit_and_extract_cua_archive(archive_path, spec[''archiveFormat''], spec, extract_root)',
    '        installed_bin, version_text = _install_cua_from_extracted(extract_root, spec, home_dir, isolated_home)',
    '',
    '        result_payload = {',
    '            ''ok'': True,',
    '            ''binary'': installed_bin,',
    '            ''version'': version_text,',
    '            ''manifestVersion'': spec[''version''],',
    '            ''license'': spec[''license''],',
    '            ''source'': source_kind,',
    '            ''platform'': platform_key,',
    '            ''isolatedHome'': isolated_home,',
    '        }',
    '        print(''CUA_MIRROR_RESULT='' + json.dumps(result_payload, ensure_ascii=False))',
    '        return 0',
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
    'def _is_windows_store_stub(path):',
    '    if not path:',
    '        return False',
    '    norm = str(path).replace(''/'', ''\\'').lower()',
    '    return ''\\microsoft\\windowsapps\\'' in norm',
    '',
    '',
    'def _probe_node_ge18(node_bin):',
    '    if not node_bin:',
    '        return None',
    '    raw = str(node_bin).strip()',
    '    if os.name == ''nt'' and _is_windows_store_stub(raw):',
    '        return None',
    '    snippet = (',
    '        ''const v=process.versions.node.split(".").map(Number);''',
    '        ''if(!v[0]||v[0]<18)process.exit(2);''',
    '        ''console.log(process.versions.node+"|"+process.execPath);''',
    '    )',
    '    try:',
    '        proc = subprocess.run(',
    '            [raw, ''-e'', snippet],',
    '            capture_output=True,',
    '            encoding=''utf-8'',',
    '            errors=''replace'',',
    '            timeout=5,',
    '        )',
    '        if proc.returncode != 0:',
    '            return None',
    '        lines = [ln.strip() for ln in (proc.stdout or '''').splitlines() if ln.strip()]',
    '        if not lines or ''|'' not in lines[-1]:',
    '            return None',
    '        ver_s, exe = lines[-1].split(''|'', 1)',
    '        m = re.match(r''^v?(\d+)\.(\d+)\.(\d+)'', ver_s.strip())',
    '        if not m:',
    '            return None',
    '        ver = (int(m.group(1)), int(m.group(2)), int(m.group(3)))',
    '        exe = exe.strip()',
    '        if ver[0] < MIN_NODE_MAJOR or not exe or not os.path.isfile(exe):',
    '            return None',
    '        if os.name == ''nt'' and _is_windows_store_stub(exe):',
    '            return None',
    '        return {''path'': exe, ''version'': ver, ''versionStr'': ver_s.strip()}',
    '    except Exception:',
    '        return None',
    '',
    '',
    'def detect_node_ge18(home_dir, explicit_node=''''):',
    '    if explicit_node:',
    '        return _probe_node_ge18(explicit_node)',
    '',
    '    cands = []',
    '    seen = set()',
    '',
    '    def _add(p):',
    '        if not p:',
    '            return',
    '        key = p.replace(''/'', ''\\'').lower() if os.name == ''nt'' else p',
    '        if key in seen:',
    '            return',
    '        if os.name == ''nt'' and _is_windows_store_stub(p):',
    '            return',
    '        if os.path.isfile(p):',
    '            seen.add(key)',
    '            cands.append(p)',
    '',
    '    exe_name = ''node.exe'' if os.name == ''nt'' else ''node''',
    '    raw_path = os.environ.get(''PATH'') or os.environ.get(''Path'') or ''''',
    '    for entry in raw_path.split(os.pathsep):',
    '        d = entry.strip().strip(''"'')',
    '        if d:',
    '            _add(os.path.join(d, exe_name))',
    '',
    '    if os.name == ''nt'':',
    '        pf = os.environ.get(''ProgramFiles'') or ''''',
    '        pf86 = os.environ.get(''ProgramFiles(x86)'') or ''''',
    '        lapp = os.environ.get(''LOCALAPPDATA'') or ''''',
    '        for p in (',
    '            os.path.join(pf, ''nodejs'', ''node.exe'') if pf else '''',',
    '            os.path.join(pf86, ''nodejs'', ''node.exe'') if pf86 else '''',',
    '            os.path.join(lapp, ''Programs'', ''nodejs'', ''node.exe'') if lapp else '''',',
    '            os.path.join(home_dir, ''.volta'', ''bin'', ''node.exe''),',
    '            ''C:\\nodejs\\node.exe'',',
    '        ):',
    '            _add(p)',
    '        for dotdir in (''.workbuddy'', ''.workbuddy-ai'', ''.codebuddy'', ''.qoder''):',
    '            vroot = os.path.join(home_dir, dotdir, ''binaries'', ''node'', ''versions'')',
    '            if os.path.isdir(vroot):',
    '                try:',
    '                    for vname in sorted(os.listdir(vroot), reverse=True):',
    '                        _add(os.path.join(vroot, vname, ''node.exe''))',
    '                        _add(os.path.join(vroot, vname, ''bin'', ''node.exe''))',
    '                except OSError:',
    '                    pass',
    '    else:',
    '        for p in (''/opt/homebrew/bin/node'', ''/usr/local/bin/node'', ''/usr/bin/node''):',
    '            _add(p)',
    '        nvm_root = os.path.join(home_dir, ''.nvm'', ''versions'', ''node'')',
    '        if os.path.isdir(nvm_root):',
    '            try:',
    '                for vname in sorted(os.listdir(nvm_root), reverse=True):',
    '                    _add(os.path.join(nvm_root, vname, ''bin'', ''node''))',
    '            except OSError:',
    '                pass',
    '        _add(os.path.join(home_dir, ''.volta'', ''bin'', ''node''))',
    '        for dotdir in (''.workbuddy'', ''.workbuddy-ai'', ''.codebuddy'', ''.qoder''):',
    '            vroot = os.path.join(home_dir, dotdir, ''binaries'', ''node'', ''versions'')',
    '            if os.path.isdir(vroot):',
    '                try:',
    '                    for vname in sorted(os.listdir(vroot), reverse=True):',
    '                        _add(os.path.join(vroot, vname, ''bin'', ''node''))',
    '                except OSError:',
    '                    pass',
    '',
    '    best = None',
    '    for cand in cands:',
    '        info = _probe_node_ge18(cand)',
    '        if not info:',
    '            continue',
    '        if best is None or info[''version''] > best[''version'']:',
    '            best = info',
    '    return best',
    '',
    '',
    'def run_node_registrar(py_cmd, script_path, home_dir, node_cmd, targets_csv=None):',
    '    cmd = [py_cmd, ''-I'', ''-X'', ''utf8'', script_path, ''--home'', home_dir, ''--node-cmd'', node_cmd, ''--json'']',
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
    'def probe_node_mcp_stdio(node_cmd, server_script, expected_tool_count=EXPECTED_PLUGIN_DEV_TOOL_COUNT, tool_name=''his_plugin_diagnose_env'', home_dir=None):',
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
    '        {''jsonrpc'': ''2.0'', ''id'': 2, ''method'': ''tools/list''},',
    '        {''jsonrpc'': ''2.0'', ''id'': 3, ''method'': ''tools/call'', ''params'': {''name'': tool_name, ''arguments'': {}}},',
    '    ]',
    '    payload = (''\n''.join(json.dumps(r, ensure_ascii=False) for r in reqs) + ''\n'').encode(''utf-8'')',
    '    env = os.environ.copy()',
    '    if home_dir:',
    '        env[''HOME''] = home_dir',
    '        env[''USERPROFILE''] = home_dir',
    '    try:',
    '        proc = subprocess.run(',
    '            [node_cmd, server_script],',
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
    '    list_resp = responses.get(2)',
    '    call_resp = responses.get(3)',
    '    if not init_resp or ''result'' not in init_resp:',
    '        err = proc.stderr.decode(''utf-8'', errors=''replace'').strip()',
    '        return {''ok'': False, ''error'': f''initialize \u63e1\u624b\u5931\u8d25 (rc={proc.returncode}): {err}''}',
    '    if not list_resp or ''result'' not in list_resp:',
    '        err = proc.stderr.decode(''utf-8'', errors=''replace'').strip()',
    '        return {''ok'': False, ''error'': f''tools/list \u5931\u8d25 (rc={proc.returncode}): {err}''}',
    '    tools = list_resp[''result''].get(''tools'') or []',
    '    if len(tools) != expected_tool_count:',
    '        return {''ok'': False, ''error'': f''tools/list \u5de5\u5177\u6570\u4e0d\u7b26: \u9884\u671f {expected_tool_count}\uff0c\u5b9e\u9645 {len(tools)}''}',
    '    if not call_resp or ''result'' not in call_resp:',
    '        err = proc.stderr.decode(''utf-8'', errors=''replace'').strip()',
    '        return {''ok'': False, ''error'': f''{tool_name} \u8c03\u7528\u5931\u8d25 (rc={proc.returncode}): {err}''}',
    '',
    '    result_obj = call_resp[''result'']',
    '    is_err = bool(result_obj.get(''isError''))',
    '    content = result_obj.get(''content'') or []',
    '    body_text = content[0].get(''text'', '''') if content and isinstance(content[0], dict) else ''''',
    '    try:',
    '        parsed_body = json.loads(body_text)',
    '    except Exception:',
    '        parsed_body = {''raw'': body_text[:400]}',
    '',
    '    diag_ok = (not is_err) and isinstance(parsed_body, dict) and bool(parsed_body.get(''ok'')) and bool(parsed_body.get(''sandbox_ready''))',
    '    return {',
    '        ''ok'': diag_ok,',
    '        ''toolCount'': len(tools),',
    '        ''serverInfo'': init_resp[''result''].get(''serverInfo'', {}),',
    '        ''body'': parsed_body,',
    '        ''error'': None if diag_ok else f''{tool_name} \u81ea\u68c0\u8fd4\u56de\u672a\u5c31\u7eea'',',
    '    }',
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
    '    p = argparse.ArgumentParser(description=''HIS MCP standalone deployment engine'')',
    '    p.add_argument(''--cua-mirror-install'', action=''store_true'')',
    '    p.add_argument(''--isolated-home'', action=''store_true'')',
    '    p.add_argument(''--cua-mirror-base-url'', default='''')',
    '    p.add_argument(''--cua-lan-base-url'', default=''http://192.168.1.10:18800/static/downloads/dfhis/cua-driver'')',
    '    p.add_argument(''--cua-external-base-url'', default=''https://bot-direct.dfounder.cn/static/downloads/dfhis/cua-driver'')',
    '    p.add_argument(''--cua-offline-dir'', default='''')',
    '    p.add_argument(''--cua-platform'', default='''')',
    '    p.add_argument(''--python-cmd'', default='''')',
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
    '    p.add_argument(''--require-node'', action=''store_true'')',
    '    p.add_argument(''--node-cmd'', default='''')',
    '    args = p.parse_args()',
    '',
    '    if args.cua_mirror_install:',
    '        return run_cua_mirror_install(args)',
    '',
    '    if not args.python_cmd.strip():',
    '        print(''[ERROR] \u7f3a\u5c11\u5fc5\u586b\u53c2\u6570 --python-cmd'', file=sys.stderr)',
    '        return 2',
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
    '            _, zip_sha256 = _sha256_and_size_file(zip_file)',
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
    '    print(''[Step 4/5] \u5e42\u7b49\u6ce8\u518c\u4e09 MCP\uff08desktop-cua + his-remote-ops + his-plugin-dev\uff09\u5e76\u6e05\u7406\u76f4\u8fde\u7ed5\u8fc7\u9879...'')',
    '    cua_reg_script = os.path.join(home_dir, ''.agents'', ''skills'', ''desktop-computer-use'', ''scripts'', ''register_mcp.py'')',
    '    td_reg_script = os.path.join(home_dir, ''.agents'', ''skills'', ''todesk-remote-terminal'', ''scripts'', ''register_mcp.py'')',
    '    plugin_reg_script = os.path.join(home_dir, ''.agents'', ''skills'', ''his-plugin-dev'', ''scripts'', ''register_mcp.py'')',
    '    reg_cua = run_registrar(args.python_cmd, cua_reg_script, home_dir, targets_csv=targets_csv)',
    '    reg_td = run_registrar(args.python_cmd, td_reg_script, home_dir, targets_csv=targets_csv)',
    '',
    '    node_info = detect_node_ge18(home_dir, explicit_node=args.node_cmd.strip())',
    '    if node_info:',
    '        reg_plugin = run_node_registrar(args.python_cmd, plugin_reg_script, home_dir, node_info[''path''], targets_csv=targets_csv)',
    '    else:',
    '        reg_plugin = {',
    '            ''ok'': not args.require_node,',
    '            ''status'': ''skipped-no-node18'',',
    '            ''error'': ''\u672a\u68c0\u6d4b\u5230 Node.js >= 18\uff08\u5df2\u8bbe HIS_MCP_REQUIRE_NODE=1\uff0cFail-Closed \u963b\u65ad\uff09'' if args.require_node else None,',
    '            ''targets'': [],',
    '        }',
    '',
    '    print(''[Step 5/5] \u6267\u884c\u4e09 MCP \u771f\u5b9e stdio JSON-RPC \u63e1\u624b\u81ea\u68c0...'')',
    '    cua_srv_script = os.path.join(home_dir, ''.agents'', ''skills'', ''desktop-computer-use'', ''scripts'', ''cua_mcp_guard.py'')',
    '    td_srv_script = os.path.join(home_dir, ''.agents'', ''skills'', ''todesk-remote-terminal'', ''scripts'', ''mcp_server.py'')',
    '    plugin_srv_script = os.path.join(home_dir, ''.agents'', ''skills'', ''his-plugin-dev'', ''scripts'', ''mcp_server.mjs'')',
    '    hs_cua = probe_mcp_stdio(',
    '        args.python_cmd, cua_srv_script, ''desktop_doctor'', home_dir=home_dir, cua_driver_bin=args.cua_driver_bin',
    '    )',
    '    hs_td = probe_mcp_stdio(',
    '        args.python_cmd, td_srv_script, ''todesk_status'', home_dir=home_dir, cua_driver_bin=args.cua_driver_bin',
    '    )',
    '    if node_info:',
    '        hs_plugin = probe_node_mcp_stdio(',
    '            node_info[''path''],',
    '            plugin_srv_script,',
    '            expected_tool_count=EXPECTED_PLUGIN_DEV_TOOL_COUNT,',
    '            tool_name=''his_plugin_diagnose_env'',',
    '            home_dir=home_dir,',
    '        )',
    '    else:',
    '        hs_plugin = {',
    '            ''ok'': not args.require_node,',
    '            ''status'': ''skipped-no-node18'',',
    '            ''error'': ''\u672a\u68c0\u6d4b\u5230 Node.js >= 18'' if args.require_node else None,',
    '        }',
    '',
    '    print('''')',
    '    print(''============================================================'')',
    '    print(''  \u4e1c\u6609\u533b\u7597 HIS \u4e09 MCP \u72ec\u7acb\u90e8\u7f72\u4f53\u68c0\u62a5\u544a'')',
    '    print(''============================================================'')',
    '    print(f''\u7528\u6237\u76ee\u5f55   : {home_dir}'')',
    '    print(f''\u6280\u80fd\u6765\u6e90   : {source_desc}'' + (f'' [version={manifest_version}]'' if manifest_version else ''''))',
    '    print(f''\u5b89\u88c5\u6a21\u5f0f   : {mode}\uff08\u5df2\u843d\u76d8 {len(deployed_skills)} \u4e2a\u6280\u80fd\uff0c\u6821\u9a8c {verified_count} \u4e2a\u6587\u4ef6'' + (''\uff1b\u7eaf\u79bb\u7ebf\u65e0 manifest \u964d\u7ea7'' if offline_no_manifest else ''\uff1bSHA-256 100% \u5339\u914d'') + ''\uff09'')',
    '    print(f''Python \u8def\u5f84: {args.python_cmd}'')',
    '    if node_info:',
    '        print(f''Node \u8def\u5f84  : {node_info["path"]} (v{node_info["versionStr"]})'')',
    '    else:',
    '        print(''Node \u8def\u5f84  : \u672a\u68c0\u6d4b\u5230 Node.js >= 18\uff08his-plugin-dev: skipped-no-node18\uff09'')',
    '    print(f''cua-driver : {args.cua_driver_bin or "\u672a\u5b89\u88c5\uff08\u964d\u7ea7\u6a21\u5f0f\u53ef\u7528 desktop_doctor\uff09"} ({args.cua_driver_note or "unknown"})'')',
    '    print('''')',
    '    print(''[1] \u5ba2\u6237\u7aef MCP \u914d\u7f6e\u6ce8\u518c\u660e\u7ec6'')',
    '    for label, reg in ((''desktop-cua'', reg_cua), (''his-remote-ops'', reg_td), (''his-plugin-dev'', reg_plugin)):',
    '        if reg.get(''status'') == ''skipped-no-node18'':',
    '            print(f''  - {label}: skipped-no-node18\uff08\u6280\u80fd\u5df2\u843d\u76d8\uff0c\u5b89\u88c5 Node.js 18+ \u540e\u91cd\u8dd1\u5373\u53ef\u81ea\u52a8\u6ce8\u518c\uff09'')',
    '            if reg.get(''error''):',
    '                print(f''    ERROR: {reg["error"]}'')',
    '            continue',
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
    '    print(''[3] \u4e09 MCP \u771f\u5b9e stdio JSON-RPC \u63e1\u624b\u7ed3\u679c'')',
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
    '    if hs_plugin.get(''status'') == ''skipped-no-node18'':',
    '        print(''  * his-plugin-dev: skipped-no-node18 | \u8bf7\u5b89\u88c5 Node.js 18+\uff08macOS: brew install node@20\uff1bWindows: winget install -e --id OpenJS.NodeJS.LTS \u6216 https://nodejs.org/\uff09\u540e\u91cd\u8dd1'')',
    '    elif hs_plugin.get(''ok''):',
    '        b = hs_plugin.get(''body'') or {}',
    '        print(f''  * his-plugin-dev: \u63e1\u624b\u6210\u529f | tools={hs_plugin.get("toolCount")} | sandbox_ready={b.get("sandbox_ready")} | node={b.get("nodeVersion")}'')',
    '    else:',
    '        print(f''  * his-plugin-dev: \u63e1\u624b\u5931\u8d25 | {hs_plugin.get("error")}'')',
    '',
    '    print('''')',
    '    print(''[4] \u540e\u7eed\u4f7f\u7528\u6307\u5f15'')',
    '    print(''  - WorkBuddy / WorkBuddy AI\uff1a\u91cd\u542f\u5ba2\u6237\u7aef\u540e\uff0c\u9996\u6b21\u5728\u300c\u8fde\u63a5\u5668\uff08MCP\uff09\u300d\u4e2d\u70b9\u51fb\u4fe1\u4efb/\u542f\u7528 desktop-cua\u3001his-remote-ops \u4e0e his-plugin-dev\u3002'')',
    '    if not node_info:',
    '        print(''  - \u542f\u7528\u63d2\u4ef6\u5f00\u53d1 MCP\uff08his-plugin-dev\uff09\uff1a\u672c\u673a\u672a\u68c0\u6d4b\u5230 Node.js >= 18\uff0c\u8bf7\u5b89\u88c5 Node.js 18+ \u540e\u91cd\u8dd1\u672c\u811a\u672c\u5373\u53ef\u81ea\u52a8\u5b8c\u6210\u6ce8\u518c\u4e0e 15 \u5de5\u5177\u63e1\u624b\u4f53\u68c0\u3002'')',
    '    if sys.platform == ''darwin'':',
    '        print(''  - macOS \u6743\u9650\uff1a\u8bf7\u5728\u300c\u7cfb\u7edf\u8bbe\u7f6e \u2192 \u9690\u79c1\u4e0e\u5b89\u5168\u6027\u300d\u4e3a\u5bbf\u4e3b\u5ba2\u6237\u7aef\u6388\u4e88\u300c\u8f85\u52a9\u529f\u80fd\u300d\u4e0e\u300c\u5c4f\u5e55\u5f55\u5236\u300d\u6743\u9650\uff0c\u6216\u8fd0\u884c cua-driver permissions grant\u3002'')',
    '    print(''  - \u5408\u89c4\u7ea2\u7ebf\uff1a\u4e25\u7981\u5b89\u88c5\u6216\u542f\u7528 cua-perception\uff08AGPL-3.0-only\uff09\u3002'')',
    '    print(''============================================================'')',
    '',
    '    overall_ok = bool(',
    '        reg_cua.get(''ok'')',
    '        and reg_td.get(''ok'')',
    '        and reg_plugin.get(''ok'')',
    '        and hs_cua.get(''ok'')',
    '        and hs_td.get(''ok'')',
    '        and hs_plugin.get(''ok'')',
    '    )',
    '    return 0 if overall_ok else 1',
    '',
    '',
    'if __name__ == ''__main__'':',
    '    try:',
    '        sys.exit(main())',
    '    except CuaIntegrityError as exc:',
    '        print(f''[ERROR] cua-driver \u5b89\u5168/\u5b8c\u6574\u6027\u6821\u9a8c\u62d2\u7edd\u5b89\u88c5: {exc}'', file=sys.stderr)',
    '        sys.exit(2)',
    '    except Exception as exc:',
    '        print(f''[ERROR] \u90e8\u7f72\u4e2d\u6b62: {exc}'', file=sys.stderr)',
    '        sys.exit(1)'
    )
    $enginePy = Join-Path $tmpDir "deploy_engine.py"
    [System.IO.File]::WriteAllLines($enginePy, $pyLines, [System.Text.UTF8Encoding]::new($false))

    $cuaBin = if (-not $effForceCua) { Resolve-CuaDriverBinary -HomeDir $normHome -IsolatedHome:$isIsolatedHome } else { $null }
    $cuaNote = ""
    if (-not [string]::IsNullOrWhiteSpace($cuaBin)) {
      $cuaNote = "already-installed"
      Write-Output ("  cua-driver: " + $cuaBin + " (already installed)")
    } elseif ($effSkipCua) {
      $cuaNote = "skipped-by-env"
      Write-Output "  [INFO] Skipping cua-driver auto-install (HIS_MCP_SKIP_CUA_INSTALL=1); continuing Steps 2-5."
    } else {
      Write-Output "  cua-driver not found; trying LAN/External verified mirror first (MIT; NEVER install cua-perception / AGPL-3.0-only)..."
      $cuaArgs = @(
        "-I", "-X", "utf8", $enginePy,
        "--cua-mirror-install",
        "--home", $normHome,
        "--cua-lan-base-url", $effCuaLanBase,
        "--cua-external-base-url", $effCuaExtBase
      )
      if ($isIsolatedHome) {
        $cuaArgs += "--isolated-home"
      }
      if (-not [string]::IsNullOrWhiteSpace($effBaseUrl)) {
        $cuaArgs += @("--base-url", $effBaseUrl)
      }
      if (-not [string]::IsNullOrWhiteSpace($effCuaMirrorBase)) {
        $cuaArgs += @("--cua-mirror-base-url", $effCuaMirrorBase)
      }
      if (-not [string]::IsNullOrWhiteSpace($effCuaOfflineDir)) {
        $cuaArgs += @("--cua-offline-dir", $effCuaOfflineDir)
      }
      if (-not [string]::IsNullOrWhiteSpace($env:HIS_MCP_CUA_PLATFORM)) {
        $cuaArgs += @("--cua-platform", $env:HIS_MCP_CUA_PLATFORM)
      }

      $prevPref = $ErrorActionPreference
      $ErrorActionPreference = "Continue"
      $cuaOutLines = & $pyExe @cuaArgs
      $mirrorRc = $LASTEXITCODE
      $ErrorActionPreference = $prevPref

      $mirrorJsonRaw = ""
      foreach ($ln in @($cuaOutLines)) {
        $sLn = [string]$ln
        if ($sLn.StartsWith("CUA_MIRROR_RESULT=")) {
          $mirrorJsonRaw = $sLn.Substring("CUA_MIRROR_RESULT=".Length)
        } else {
          Write-Output $sLn
        }
      }

      if ($mirrorRc -eq 0) {
        if (-not [string]::IsNullOrWhiteSpace($mirrorJsonRaw)) {
          try {
            $parsedCua = $mirrorJsonRaw | ConvertFrom-Json
            if ($null -ne $parsedCua -and -not [string]::IsNullOrWhiteSpace([string]$parsedCua.binary)) {
              $cuaBin = [string]$parsedCua.binary
            }
          } catch {}
        }
        if ([string]::IsNullOrWhiteSpace($cuaBin)) {
          $cuaBin = Resolve-CuaDriverBinary -HomeDir $normHome -IsolatedHome:$isIsolatedHome
        }
        if (-not [string]::IsNullOrWhiteSpace($cuaBin)) {
          $cuaBinDir = Split-Path -Parent $cuaBin
          Add-UserPathEntryIdempotent -DirPath $cuaBinDir -PersistUserEnv:(-not $isIsolatedHome)
          $cuaNote = "installed-from-mirror"
          Write-Output ("  cua-driver installed from mirror: " + $cuaBin)
        } else {
          $cuaNote = "install-unverified-degraded"
          Write-Warning "cua-driver mirror finished without verified binary; degrading gracefully for Steps 2-5."
        }
      } elseif ($mirrorRc -eq 2) {
        throw "cua-driver mirror integrity/compliance/explicit-source verification failed (Fail-Closed, rc=2)"
      } elseif ($mirrorRc -eq 11) {
        $cuaNote = "explicit-base-no-cua-mirror-degraded"
      } else {
        Write-Output "  cua-driver mirrors unreachable; falling back to official installer (NEVER install cua-perception / AGPL-3.0-only)..."
        try {
          $cuaScriptBody = Download-TextStrict -Url $effCuaUrl -TimeoutMs 15000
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
          $cuaBin = Resolve-CuaDriverBinary -HomeDir $normHome -IsolatedHome:$isIsolatedHome
          if ($cuaRc -eq 0 -and -not [string]::IsNullOrWhiteSpace($cuaBin)) {
            $cuaNote = "installed-from-official"
            Write-Output ("  cua-driver installed from official source: " + $cuaBin)
          } else {
            $cuaNote = "install-unverified-degraded"
            Write-Warning ("cua-driver official installer finished without verified binary (rc=" + $cuaRc + "); degrading gracefully for Steps 2-5.")
          }
        } catch {
          $cuaNote = "install-failed-degraded"
          Write-Warning ("Failed to download/install cua-driver from mirrors or " + $effCuaUrl + ": " + $_.Exception.Message)
          Write-Warning "Manual install when online: irm https://cua.ai/driver/install.ps1 | iex (NEVER install cua-perception)"
        }
      }
    }

    if (-not [string]::IsNullOrWhiteSpace($cuaBin)) {
      $prevPref = $ErrorActionPreference
      $ErrorActionPreference = "Continue"
      try { & $cuaBin telemetry disable *> $null } catch {}
      if (-not $isIsolatedHome) {
        try { & $cuaBin autostart enable *> $null } catch {}
        try { & $cuaBin autostart kick *> $null } catch {}
      }
      $ErrorActionPreference = $prevPref
    }

    $engineArgs = @(
      "-I", "-X", "utf8", $enginePy,
      "--python-cmd", $pyExe,
      "--home", $normHome,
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
    if ($effRequireNode) {
      $engineArgs += "--require-node"
    }
    if (-not [string]::IsNullOrWhiteSpace($effNodeCmd)) {
      $engineArgs += @("--node-cmd", $effNodeCmd)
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
