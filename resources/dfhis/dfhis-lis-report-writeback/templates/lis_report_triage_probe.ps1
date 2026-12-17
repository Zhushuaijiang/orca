$ErrorActionPreference = 'Stop'

# Read-only ToDesk PowerShell 5.1 triage probe for DFHIS `/LIS/saveJianYanBg`:
#   1. Extracts inbound report JSON payloads from df-sapi Loki logs (baoGaoRuCan marker)
#   2. Splits comma-separated `jianYanSqdId` (1..N application IDs per report)
#   3. Verifies current HIS report state via `/df-sapi/LIS/getJianYanBg` using `shenQingDIdLike`
#      (NEVER exact `shenQingDId` alone; avoids sub-second log timestamp pairing errors!)
#   4. Populates `$global:lisReplayCases` without echoing patient PHI or auth tokens

function W([string]$s) {
    if ($s.Length -gt 93) { $s = $s.Substring(0, 92) + '~' }
    Write-Output $s
}

function Split-SqdIds([string]$csv) {
    return @(@($csv -split ',') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
}

function Extract-FirstJsonObject([string]$text, [int]$startAt) {
    $open = $text.IndexOf('{', $startAt)
    if ($open -lt 0) { return $null }
    $depth = 0; $inStr = $false; $esc = $false
    for ($i = $open; $i -lt $text.Length; $i++) {
        $ch = $text[$i]
        if ($inStr) {
            if ($esc) { $esc = $false; continue }
            if ($ch -eq [char]'\') { $esc = $true; continue }
            if ($ch -eq [char]'"') { $inStr = $false }
            continue
        }
        if ($ch -eq [char]'"') { $inStr = $true; continue }
        if ($ch -eq [char]'{') { $depth++ }
        elseif ($ch -eq [char]'}') {
            $depth--
            if ($depth -eq 0) { return $text.Substring($open, $i - $open + 1) }
        }
    }
    return $null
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
            $rows += [pscustomobject]@{ Ns = [long]$v[0]; Line = [string]$v[1] }
        }
    }
    return @($rows | Sort-Object Ns)
}

function Get-ActiveReportsForSqd([string]$sqdId) {
    $q = @{ shenQingDIdLike = $sqdId; isNeedBaoGaoMx = 0; pageIndex = 1; pageSize = 100 } | ConvertTo-Json -Compress
    $uri = $global:hisGatewayBase.TrimEnd('/') + '/df-sapi/LIS/getJianYanBg'
    $resp = Invoke-RestMethod -Uri $uri -Method Post -Headers $global:hisAuthHeaders -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($q)) -TimeoutSec 45
    if ([string]$resp.returnCode -ne '1') { throw 'GET_JIANYANBG_FAILED' }
    $items = @()
    if ($null -ne $resp.returnData -and $null -ne $resp.returnData.list) {
        $items = @($resp.returnData.list | Where-Object { $null -ne $_ })
    }
    return @(
        $items | Where-Object {
            $parts = Split-SqdIds ([string]$_.shenQingDId)
            ($parts -contains $sqdId) -and ([string]$_.jianYanZt -eq '1') -and [string]::IsNullOrWhiteSpace([string]$_.quXiaoSj)
        }
    )
}

$runTag = Get-Date -Format 'HHmmss'
Clear-Host
try {
    W ('BEGIN ' + $runTag + ' LIS_TRIAGE_PROBE')
    # Customize window & namespace; requires $global:lokiBase, $global:lokiHeaders, $global:hisGatewayBase, $global:hisAuthHeaders
    $winStart = [DateTimeOffset]::Parse('2026-11-29T07:00:00+08:00')
    $winEnd   = [DateTimeOffset]::Parse('2026-11-29T12:00:00+08:00')
    $marker   = [string]([char]0x62A5) + [char]0x544A + [char]0x5165 + [char]0x53C2

    $rawRows = @()
    $cur = $winStart
    while ($cur -lt $winEnd) {
        $nxt = $cur.AddHours(2); if ($nxt -gt $winEnd) { $nxt = $winEnd }
        $rawRows += @(Invoke-LokiSlice '{namespace="prod",app=~"df-sapi.*"} |= "/LIS/saveJianYanBg"' $cur $nxt 5000)
        $cur = $nxt
    }

    $byReportId = [ordered]@{}
    foreach ($r in $rawRows) {
        $ln = [string]$r.Line
        $mIdx = $ln.IndexOf($marker)
        if ($mIdx -lt 0) { continue }
        $jsonBody = Extract-FirstJsonObject $ln ($mIdx + $marker.Length)
        if ([string]::IsNullOrWhiteSpace($jsonBody)) { continue }
        $dto = $jsonBody | ConvertFrom-Json
        $bgId = [string]$dto.baoGaoDanId
        if ([string]::IsNullOrWhiteSpace($bgId)) { continue }
        $byReportId[$bgId] = [pscustomobject]@{ Ns = $r.Ns; Dto = $dto; Json = $jsonBody }
    }

    $cases = @(); $idx = 0
    foreach ($k in $byReportId.Keys) {
        $idx++
        $entry = $byReportId[$k]
        $dto = $entry.Dto
        $ids = Split-SqdIds ([string]$dto.jianYanSqdId)
        $detCount = @($dto.jianYanBgMxList | Where-Object { $null -ne $_ }).Count
        $covered = 0
        foreach ($sqd in $ids) {
            $activeHits = Get-ActiveReportsForSqd $sqd
            if ($activeHits.Count -gt 0) { $covered++ }
        }
        $status = 'HAS_VALID'
        if ($covered -eq 0) { $status = 'MISSING' }
        elseif ($covered -lt $ids.Count) { $status = 'PARTIAL_ANOMALY' }

        $cases += [pscustomobject]@{
            Label       = ('C' + $idx)
            Status      = $status
            Type        = [string]$dto.menZhenZyBz
            BaoGaoLx    = [string]$dto.baoGaoLx
            Ids         = $ids
            DetailCount = $detCount
            Dto         = $dto
            Json        = [string]$entry.Json
        }
    }
    $global:lisReplayCases = $cases
    $missOp = @($cases | Where-Object { $_.Status -eq 'MISSING' -and $_.Type -in @('0','1') }).Count
    $missIp = @($cases | Where-Object { $_.Status -eq 'MISSING' -and $_.Type -eq '2' }).Count
    $hasOk  = @($cases | Where-Object { $_.Status -eq 'HAS_VALID' }).Count
    $anom   = @($cases | Where-Object { $_.Status -eq 'PARTIAL_ANOMALY' }).Count
    W ('SUMMARY TOTAL=' + $cases.Count + ' VALID=' + $hasOk + ' MISS_OP=' + $missOp + ' MISS_IP=' + $missIp + ' ANOMALY=' + $anom)
}
catch {
    W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name)
}
W ('END ' + $runTag)
