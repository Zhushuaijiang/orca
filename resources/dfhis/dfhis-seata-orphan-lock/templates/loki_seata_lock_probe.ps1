$ErrorActionPreference = 'Stop'

# Read-only ToDesk PowerShell 5.1 probe for Seata orphan global locks:
#   1. Queries Loki (2-hour slices to avoid Grafana proxy timeout) for `get global lock fail`
#   2. Parses exact 9-char `lockKeys:` offset and comma-separated multi-PKs per table
#   3. Optionally reads non-sensitive Seata timeout keys from Nacos ($global:nacosAccessToken)

function W([string]$s) {
    if ($s.Length -gt 93) { $s = $s.Substring(0, 92) + '~' }
    Write-Output $s
}

function Invoke-LokiSlice([string]$logql, [DateTimeOffset]$sDto, [DateTimeOffset]$eDto, [int]$lim) {
    if (-not $global:lokiDsId) {
        $ds = @(Invoke-RestMethod -Uri ($global:lokiBase + '/api/datasources') -Headers $global:lokiHeaders -Method Get -TimeoutSec 20)
        $global:lokiDsId = @($ds | Where-Object { $_.type -eq 'loki' })[0].id
    }
    $sNs = $sDto.ToUnixTimeMilliseconds() * 1000000
    $eNs = $eDto.ToUnixTimeMilliseconds() * 1000000
    $u = $global:lokiBase + '/api/datasources/proxy/' + $global:lokiDsId + '/loki/api/v1/query_range?query=' + [uri]::EscapeDataString($logql) + '&start=' + $sNs + '&end=' + $eNs + '&limit=' + $lim + '&direction=forward'
    $r = Invoke-RestMethod -Uri $u -Headers $global:lokiHeaders -Method Get -TimeoutSec 60
    $rows = @()
    foreach ($st in $r.data.result) {
        foreach ($v in $st.values) {
            $rows += [pscustomobject]@{ Ns = [long]$v[0]; App = [string]$st.stream.app; Line = [string]$v[1] }
        }
    }
    return @($rows | Sort-Object Ns)
}

function Add-LockKeys([string]$line, [hashtable]$byTable, [hashtable]$byUri) {
    $um = [regex]::Match($line, 'uri:\[([^\]]{1,60})\]')
    $uri = $(if ($um.Success) { $um.Groups[1].Value } else { 'NO_URI' })
    if (-not $byUri.ContainsKey($uri)) { $byUri[$uri] = 0 }
    $byUri[$uri]++

    $idx = $line.IndexOf('lockKeys:')
    if ($idx -lt 0) { return }
    $seg = ([regex]::Split($line.Substring($idx + 9), '[\s"\]\r\n]'))[0]
    foreach ($part in ($seg -split ';')) {
        $c = $part.IndexOf(':')
        if ($c -le 0) { continue }
        $tbl = $part.Substring(0, $c).Trim()
        if (-not $byTable.ContainsKey($tbl)) { $byTable[$tbl] = @{} }
        foreach ($pk in ($part.Substring($c + 1) -split ',')) {
            $k = $pk.Trim()
            if ($k -ne '') { $byTable[$tbl][$k] = 1 }
        }
    }
}

$runTag = Get-Date -Format 'HHmmss'
Clear-Host
try {
    W ('BEGIN ' + $runTag + ' SEATA_LOCK_PROBE')
    # Customize window & target app (e.g. app="lc-shenqingdanzx" or app=~".*")
    $winStart = [DateTimeOffset]::Parse('2026-11-29T06:00:00+08:00')
    $winEnd   = [DateTimeOffset]::Parse('2026-11-29T12:00:00+08:00')
    $query    = '{namespace="prod",app="lc-shenqingdanzx"} |= "get global lock fail"'

    $all = @()
    $cur = $winStart
    while ($cur -lt $winEnd) {
        $nxt = $cur.AddHours(2)
        if ($nxt -gt $winEnd) { $nxt = $winEnd }
        $all += @(Invoke-LokiSlice $query $cur $nxt 3000)
        $cur = $nxt
    }
    $global:seataLockRows = $all
    $byTbl = @{}; $byUri = @{}
    foreach ($r in $all) { Add-LockKeys ([string]$r.Line) $byTbl $byUri }

    W ('LOCK_ROWS=' + $all.Count + ' TABLES=' + $byTbl.Count + ' URIS=' + $byUri.Count)
    foreach ($u in ($byUri.Keys | Sort-Object)) {
        W ('URI ' + $u + ' count=' + $byUri[$u])
    }
    foreach ($t in ($byTbl.Keys | Sort-Object)) {
        W ('TBL ' + $t + ' distinctPks=' + $byTbl[$t].Count)
    }

    # Optional: check Nacos seataServer.properties non-sensitive timeout keys if $global:nacosAccessToken is set
    if (-not [string]::IsNullOrWhiteSpace([string]$global:nacosAccessToken)) {
        $cu = $global:nacosBase + '/nacos/v1/cs/configs?dataId=seataServer.properties&group=SEATA_GROUP&accessToken=' + [uri]::EscapeDataString($global:nacosAccessToken)
        $cfg = [string](Invoke-RestMethod -Uri $cu -Method Get -TimeoutSec 15)
        foreach ($ln in ($cfg -split '\r?\n')) {
            if ($ln -match '^\s*(store\.mode|server\.maxRollbackRetryTimeout|server\.maxCommitRetryTimeout|server\.rollbackRetryTimeoutUnlockEnable)\s*=') {
                W ('NACOS ' + $ln.Trim())
            }
        }
    }
}
catch {
    W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name)
}
W ('END ' + $runTag)
