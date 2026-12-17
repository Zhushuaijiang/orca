$ErrorActionPreference = 'Stop'

# Guarded serial replay template for DFHIS `/LIS/saveJianYanBg` (ToDesk PowerShell 5.1):
#   - Requires Seata orphan locks already cleared and verified = 0!
#   - Enforces session anti-reentry guard ($global:lisReplayAttempted)
#   - Blocks inpatient (`menZhenZyBz == 2`) unless $allowInpatientReplay = $true after fee baseline check
#   - Performs pre-replay 3-way zero-report check + post-replay report/detail/application state verification
#   - Stops immediately (`break`) if any single case fails verification

$targetLabels = @('C1')
$allowInpatientReplay = $false

function W([string]$s) {
    if ($s.Length -gt 93) { $s = $s.Substring(0, 92) + '~' }
    Write-Output $s
}

function Split-SqdIds([string]$csv) {
    return @(@($csv -split ',') | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' })
}

function Query-HisReports([string]$field, [string]$val, [int]$needMx) {
    $q = @{ isNeedBaoGaoMx = $needMx; pageIndex = 1; pageSize = 100 }
    $q[$field] = $val
    $body = $q | ConvertTo-Json -Compress
    $uri = $global:hisGatewayBase.TrimEnd('/') + '/df-sapi/LIS/getJianYanBg'
    $resp = Invoke-RestMethod -Uri $uri -Method Post -Headers $global:hisAuthHeaders -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($body)) -TimeoutSec 60
    if ([string]$resp.returnCode -ne '1') { throw 'REPORT_READBACK_FAILED' }
    $items = @()
    if ($null -ne $resp.returnData -and $null -ne $resp.returnData.list) {
        $items = @($resp.returnData.list | Where-Object { $null -ne $_ -and [string]$_.jianYanZt -eq '1' -and [string]::IsNullOrWhiteSpace([string]$_.quXiaoSj) })
    }
    return $items
}

function Query-SqdById([string]$sqdId) {
    $uri = $global:hisGatewayBase.TrimEnd('/') + '/lc-shenqingdanzx/jianYanSqd/getById?jianYanSqdId=' + [uri]::EscapeDataString($sqdId)
    $resp = Invoke-RestMethod -Uri $uri -Method Post -Headers $global:hisAuthHeaders -TimeoutSec 30
    if ([string]$resp.returnCode -ne '1' -or $null -eq $resp.returnData) { throw 'SQD_READBACK_FAILED' }
    return $resp.returnData
}

$runTag = Get-Date -Format 'HHmmss'
Clear-Host
try {
    W ('BEGIN ' + $runTag + ' LIS_SAFE_REPLAY')
    if ($null -eq $global:lisReplayAttempted) { $global:lisReplayAttempted = @{} }
    $allCases = @($global:lisReplayCases)
    if ($allCases.Count -eq 0) { throw 'EMPTY_REPLAY_CASES_RUN_TRIAGE_FIRST' }

    foreach ($lbl in $targetLabels) {
        $hit = @($allCases | Where-Object { [string]$_.Label -ceq $lbl })
        if ($hit.Count -ne 1) { W ('STOP ' + $lbl + ' CASE_NOT_UNIQUE'); break }
        $c = $hit[0]
        if ([string]$c.Status -ne 'MISSING') { W ('STOP ' + $lbl + ' STATUS_NOT_MISSING=' + $c.Status); break }
        if ($global:lisReplayAttempted.ContainsKey($lbl)) { W ('STOP ' + $lbl + ' ALREADY_ATTEMPTED'); break }
        if ([string]$c.Type -eq '2' -and (-not $allowInpatientReplay)) {
            W ('STOP ' + $lbl + ' INPATIENT_GATE_LOCKED_CHECK_FEE_FIRST')
            break
        }

        $dto = $c.Dto
        $json = [string]$c.Json
        $ids = @($c.Ids)
        if ($ids.Count -eq 0 -or [int]$c.DetailCount -le 0) { W ('STOP ' + $lbl + ' INVALID_PAYLOAD'); break }

        $pre1 = @(Query-HisReports 'baoGaoDanId' ([string]$dto.baoGaoDanId) 0)
        $pre2 = @(Query-HisReports 'shenQingDId' ([string]$dto.jianYanSqdId) 0)
        $preLikeHits = 0
        foreach ($idv in $ids) {
            $lk = @(Query-HisReports 'shenQingDIdLike' $idv 0 | Where-Object { (Split-SqdIds ([string]$_.shenQingDId)) -contains $idv })
            $preLikeHits += $lk.Count
        }
        if ($pre1.Count -ne 0 -or $pre2.Count -ne 0 -or $preLikeHits -ne 0) {
            W ('STOP ' + $lbl + ' REPORT_ALREADY_EXISTS_ABORT')
            break
        }

        $global:lisReplayAttempted[$lbl] = (Get-Date -Format 'o')
        $saveUri = $global:hisGatewayBase.TrimEnd('/') + '/df-sapi/LIS/saveJianYanBg'
        $saveResp = Invoke-RestMethod -Uri $saveUri -Method Post -Headers $global:hisAuthHeaders -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 90
        $rc = [string]$saveResp.returnCode
        if ($rc -ne '1') {
            W ('FAIL ' + $lbl + ' SAVE_RC=' + $rc)
            break
        }

        $postBg = @(Query-HisReports 'baoGaoDanId' ([string]$dto.baoGaoDanId) 1)
        if ($postBg.Count -ne 1) { W ('FAIL ' + $lbl + ' POST_BG_COUNT=' + $postBg.Count); break }
        $actualMx = @($postBg[0].list | Where-Object { $null -ne $_ }).Count
        if ($actualMx -ne [int]$c.DetailCount) {
            W ('FAIL ' + $lbl + ' DETAIL_MISMATCH=' + $actualMx + '/' + $c.DetailCount)
            break
        }
        $revOk = 0
        foreach ($idv in $ids) {
            $sqdObj = Query-SqdById $idv
            if ([string]$sqdObj.shenHeBz -eq '1') { $revOk++ }
        }
        if ($revOk -ne $ids.Count) {
            W ('FAIL ' + $lbl + ' SQD_SHENHE=' + $revOk + '/' + $ids.Count)
            break
        }
        $c.Status = 'VERIFIED'
        W ('VERIFIED ' + $lbl + ' type=' + $c.Type + ' sqd=' + $revOk + '/' + $ids.Count + ' mx=' + $actualMx)
    }
}
catch {
    W ('ERR L' + $_.InvocationInfo.ScriptLineNumber + ' ' + $_.Exception.GetType().Name + ' ' + $_.Exception.Message)
}
W ('END ' + $runTag)
