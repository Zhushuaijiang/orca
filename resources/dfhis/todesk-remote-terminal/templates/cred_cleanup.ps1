$ErrorActionPreference = 'Stop'

function Out-C([string]$tag, [string]$s, [int]$maxLines) {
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

try {
    $explicitRemove = @(
        'sec', 'LokiSecure', 'NacosSecure', 'DbSecure', 'KsSecure', 'PortalSecure',
        'lokiHeaders', 'headers', 'hisAuthHeaders', 'nacosAccessToken', 'nacosConfigText',
        'basic', 'cred', 'plain', 'tok', 'token', 'loginResp', 'pageBuf'
    )
    $allBefore = @(Get-Variable -Scope Global)
    $targets = @($allBefore | Where-Object {
        ($explicitRemove -contains $_.Name) -or
        ($_.Name -match '^(?i)(dfhis|probe|ops|loki|nacos|hisAuth)') -or
        ($_.Name -match '(?i)(secret|passw|cred|token|bearer|cookie|jwt)')
    })
    $removedNames = @()
    foreach ($v in $targets) {
        try {
            if ($v.Value -is [securestring]) { $v.Value.Dispose() }
        } catch { }
        Remove-Variable -Scope Global -Name $v.Name -Force -ErrorAction SilentlyContinue
        $removedNames += $v.Name
    }
    $afterVars = @(Get-Variable -Scope Global)
    $remainingSuspect = @(
        $afterVars |
        Where-Object { $_.Name -match '(?i)(secret|passw|cred|token|loki|nacos|hisAuth|bearer|jwt)' } |
        ForEach-Object { $_.Name } |
        Sort-Object -Unique
    )
    Write-Output ('CLEANUP REMOVED=' + $removedNames.Count + ' LEFT=' + $remainingSuspect.Count)
    if ($remainingSuspect.Count -gt 0) {
        Out-C 'LEFT_NAMES ' ($remainingSuspect -join ',') 3
    }
}
catch {
    Write-Output ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name)
}
Write-Output 'END'
