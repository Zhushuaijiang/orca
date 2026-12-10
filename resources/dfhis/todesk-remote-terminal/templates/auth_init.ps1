$ErrorActionPreference = 'Stop'

# Reusable zero-echo authentication initializer for ToDesk remote PowerShell 5.1 sessions.
# Workflow:
#   Step A (handled automatically by `todesk_exec.py` / `his-remote-ops` MCP):
#     Auto-branches on `[Console]::IsInputRedirected`: real consoles use `Read-Host -AsSecureString`,
#     while redirected-pipe Windows ToDesk terminals use `[Console]::In.ReadLine()` + immediate
#     `ConvertTo-SecureString -AsPlainText -Force` + triple screen clear (`Clear-Host` + scroll + ANSI).
#   Step B (manual CLI fallback): inject secret via `paste-secret --env-var` -- NEVER in script or argv!
#   Step C (customize endpoint URL / username below and run this script via run-ps):
#     Builds $global:lokiHeaders / $global:nacosAccessToken / $global:hisAuthHeaders in memory,
#     immediately disposes $global:sec + zeroes unmanaged BSTR, and verifies connectivity without echoing secrets.

function W([string]$s) {
    if ($s.Length -gt 93) { $s = $s.Substring(0, 92) + '~' }
    Write-Output $s
}

function ConvertFrom-SecureToPlainAndClear([string]$varName) {
    $sv = Get-Variable -Scope Global -Name $varName -ErrorAction SilentlyContinue
    if ($null -eq $sv -or $null -eq $sv.Value -or ($sv.Value -isnot [securestring])) {
        throw ('MISSING_SECURE_VAR_' + $varName)
    }
    $bstr = [IntPtr]::Zero
    try {
        $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sv.Value)
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    }
    finally {
        if ($bstr -ne [IntPtr]::Zero) {
            [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
        }
        try { $sv.Value.Dispose() } catch { }
        Remove-Variable -Scope Global -Name $varName -Force -ErrorAction SilentlyContinue
    }
}

# Preemptive HTTP Basic header builder (avoids PS 5.1 Invoke-RestMethod -Credential 401 failure)
function Initialize-GrafanaLokiAuth([string]$baseUrl, [string]$username, [string]$secVarName) {
    $plain = ConvertFrom-SecureToPlainAndClear $secVarName
    try {
        $pairBytes = [Text.Encoding]::UTF8.GetBytes($username + ':' + $plain)
        $basic = [Convert]::ToBase64String($pairBytes)
        [Array]::Clear($pairBytes, 0, $pairBytes.Length)
        $global:lokiBase = $baseUrl.TrimEnd('/')
        $global:lokiHeaders = @{ Authorization = ('Basic ' + $basic) }
    }
    finally {
        $plain = $null
    }
    $health = Invoke-RestMethod -Uri ($global:lokiBase + '/api/health') -Headers $global:lokiHeaders -Method Get -TimeoutSec 15
    $dsList = @(Invoke-RestMethod -Uri ($global:lokiBase + '/api/datasources') -Headers $global:lokiHeaders -Method Get -TimeoutSec 15)
    $lokiDs = @($dsList | Where-Object { $_.type -eq 'loki' })
    if ($lokiDs.Count -gt 0) { $global:lokiDsId = $lokiDs[0].id }
    $types = @($dsList | ForEach-Object { [string]$_.type } | Sort-Object -Unique) -join ','
    W ('GRAFANA_OK ver=' + [string]$health.version + ' dsTypes=[' + $types + '] lokiId=' + [string]$global:lokiDsId)
}

# Nacos read-only config token initializer (never prints token or full properties with passwords)
function Initialize-NacosAuth([string]$baseUrl, [string]$username, [string]$secVarName) {
    $plain = ConvertFrom-SecureToPlainAndClear $secVarName
    try {
        $body = 'username=' + [uri]::EscapeDataString($username) + '&password=' + [uri]::EscapeDataString($plain)
        $global:nacosBase = $baseUrl.TrimEnd('/')
        $resp = Invoke-RestMethod -Uri ($global:nacosBase + '/nacos/v1/auth/users/login') -Method Post -ContentType 'application/x-www-form-urlencoded' -Body $body -TimeoutSec 15
        if ([string]::IsNullOrWhiteSpace([string]$resp.accessToken)) { throw 'NACOS_TOKEN_EMPTY' }
        $global:nacosAccessToken = [string]$resp.accessToken
    }
    finally {
        $body = $null
        $plain = $null
    }
    W ('NACOS_OK ttl=' + [string]$resp.tokenTtl)
}

$runTag = Get-Date -Format 'HHmmss'
try { Clear-Host } catch { }
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    W ('BEGIN ' + $runTag + ' AUTH_INIT_READY')
    # Example (uncomment ONE target after setting $global:sec via paste-secret):
    # Initialize-GrafanaLokiAuth 'http://192.168.80.2:3000' 'admin' 'sec'
    # Initialize-NacosAuth 'http://192.168.80.2:8848' 'nacos' 'sec'
}
catch {
    W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name + ' ' + $_.Exception.Message)
}
W ('END ' + $runTag)
