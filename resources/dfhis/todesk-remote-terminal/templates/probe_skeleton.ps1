$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

# Single-line width cap (<= 93 chars) so ToDesk terminal screenshots never wrap or clip
function W([string]$s) {
    $clean = ($s -replace '[\r\n\t]+', ' ').Trim()
    if ($clean.Length -gt 93) { $clean = $clean.Substring(0, 92) + '~' }
    Write-Output $clean
}

# Multi-chunk output for slightly longer safe strings without wrapping
function Out-Chunk([string]$tag, [string]$s, [int]$maxLines) {
    $clean = ($s -replace '[\r\n\t]+', ' ').Trim()
    $idx = 0; $cnt = 0
    while ($idx -lt $clean.Length -and $cnt -lt $maxLines) {
        $len = [Math]::Min(84, $clean.Length - $idx)
        Write-Output ($tag + $clean.Substring($idx, $len))
        $idx += 84; $cnt++
    }
    if ($idx -lt $clean.Length) {
        Write-Output ($tag + '...+' + [Math]::Ceiling(($clean.Length - $idx) / 84.0))
    }
}

# Strip containerd CRI prefix (`2026-... stdout F `) so line width is not wasted on K8s timestamps
function Strip-CriPrefix([string]$line) {
    return ($line -replace '^\S+\s+std(out|err)\s+[FP]\s+', '')
}

# Read-only Loki query helper via Grafana datasource proxy (requires $global:lokiBase and $global:lokiHeaders)
function Invoke-LokiQuery([string]$logql, [DateTimeOffset]$startDto, [DateTimeOffset]$endDto, [int]$limit, [string]$direction = 'forward') {
    if (-not $global:lokiDsId) {
        $dsList = Invoke-RestMethod -Uri ($global:lokiBase + '/api/datasources') -Headers $global:lokiHeaders -Method Get -TimeoutSec 20
        $lokiDs = @($dsList | Where-Object { $_.type -eq 'loki' })
        if ($lokiDs.Count -eq 0) { throw 'NO_LOKI_DATASOURCE' }
        $global:lokiDsId = $lokiDs[0].id
    }
    $sNs = ([decimal]$startDto.ToUnixTimeMilliseconds() * 1000000).ToString('0')
    $eNs = ([decimal]$endDto.ToUnixTimeMilliseconds() * 1000000).ToString('0')
    $url = $global:lokiBase + '/api/datasources/proxy/' + $global:lokiDsId + '/loki/api/v1/query_range?query=' + [uri]::EscapeDataString($logql) + '&start=' + $sNs + '&end=' + $eNs + '&limit=' + $limit + '&direction=' + $direction
    $resp = Invoke-RestMethod -Uri $url -Headers $global:lokiHeaders -Method Get -TimeoutSec 40
    $rows = @()
    foreach ($stream in $resp.data.result) {
        foreach ($val in $stream.values) {
            $ms = [long]([decimal]$val[0] / 1000000)
            $ts = [DateTimeOffset]::FromUnixTimeMilliseconds($ms).ToOffset([TimeSpan]::FromHours(8)).ToString('HH:mm:ss.fff')
            $rows += [pscustomobject]@{
                Ns   = [decimal]$val[0]
                Ts   = $ts
                App  = [string]$stream.stream.app
                Pod  = [string]$stream.stream.pod
                Line = (Strip-CriPrefix ([string]$val[1]))
            }
        }
    }
    return @($rows | Sort-Object Ns)
}

$runTag = Get-Date -Format 'HHmmss'
try { Clear-Host } catch { }
try {
    W ('BEGIN ' + $runTag + ' PS=' + $PSVersionTable.PSVersion.ToString())
    # Put read-only diagnostic logic here; store multi-row results in $global:pageBuf and print <= 18 lines per run
}
catch {
    W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name + ' ' + $_.Exception.Message)
}
W ('END ' + $runTag)
