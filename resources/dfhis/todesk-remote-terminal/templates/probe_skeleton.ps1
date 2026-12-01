$ErrorActionPreference = 'Stop'

# Single-line width cap (<= 93 chars) so ToDesk terminal region screenshots never wrap or clip
function W([string]$s) {
    if ($s.Length -gt 93) { $s = $s.Substring(0, 92) + '~' }
    Write-Output $s
}

# Multi-chunk output for slightly longer safe strings without wrapping
function Out-Chunk([string]$tag, [string]$s, [int]$maxLines) {
    $idx = 0; $cnt = 0
    while ($idx -lt $s.Length -and $cnt -lt $maxLines) {
        $len = [Math]::Min(84, $s.Length - $idx)
        Write-Output ($tag + $s.Substring($idx, $len))
        $idx += 84; $cnt++
    }
    if ($idx -lt $s.Length) {
        Write-Output ($tag + '...+' + [Math]::Ceiling(($s.Length - $idx) / 84.0))
    }
}

# Read-only Loki query helper via Grafana datasource proxy (requires $global:lokiBase and $global:lokiHeaders)
function Invoke-LokiQuery([string]$logql, [DateTimeOffset]$startDto, [DateTimeOffset]$endDto, [int]$limit) {
    if (-not $global:lokiDsId) {
        $dsList = Invoke-RestMethod -Uri ($global:lokiBase + '/api/datasources') -Headers $global:lokiHeaders -Method Get -TimeoutSec 20
        $lokiDs = @($dsList | Where-Object { $_.type -eq 'loki' })
        if ($lokiDs.Count -eq 0) { throw 'NO_LOKI_DATASOURCE' }
        $global:lokiDsId = $lokiDs[0].id
    }
    $sNs = $startDto.ToUnixTimeMilliseconds() * 1000000
    $eNs = $endDto.ToUnixTimeMilliseconds() * 1000000
    $url = $global:lokiBase + '/api/datasources/proxy/' + $global:lokiDsId + '/loki/api/v1/query_range?query=' + [uri]::EscapeDataString($logql) + '&start=' + $sNs + '&end=' + $eNs + '&limit=' + $limit + '&direction=forward'
    $resp = Invoke-RestMethod -Uri $url -Headers $global:lokiHeaders -Method Get -TimeoutSec 60
    $rows = @()
    foreach ($stream in $resp.data.result) {
        foreach ($val in $stream.values) {
            $rows += [pscustomobject]@{
                Ns   = [long]$val[0]
                App  = [string]$stream.stream.app
                Pod  = [string]$stream.stream.pod
                Line = [string]$val[1]
            }
        }
    }
    return @($rows | Sort-Object Ns)
}

$runTag = Get-Date -Format 'HHmmss'
Clear-Host
try {
    W ('BEGIN ' + $runTag + ' PS=' + $PSVersionTable.PSVersion.ToString())
    # Put read-only diagnostic logic here; store multi-row results in $global:pageBuf and print <= 18 lines per run
}
catch {
    W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name)
}
W ('END ' + $runTag)
