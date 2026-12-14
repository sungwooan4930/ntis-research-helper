# 로컬 AI Watchdog: 30초마다 상태 확인, 필요 시 05-start.ps1 / Health watchdog loop
# GPU 양보(05-start 종료 코드 3): 실패로 세지 않고 YieldRetrySec(기본 300초) 간격으로만 재시도한다.
param(
  [string]$ConfigPath,
  [int]$IntervalSec = 30,
  [int]$MaxIterations = 0,     # 0 = 무한 / infinite
  [int]$YieldRetrySec = 300    # GPU 양보 중 재시도 간격 (테스트용 조정 가능)
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

try {
  $cfg = Get-NtisConfig -ConfigPath $ConfigPath
} catch {
  $fb = Join-Path $env:TEMP 'ntis-watchdog-error.log'
  Add-Content -Path $fb -Value ('{0} watchdog 설정 오류 / config error: {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $_.Exception.Message) -Encoding UTF8
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  if ($_.Exception.Message -like 'NOT_CONFIGURED*') { exit 3 }
  exit 1
}
$FlagFile = Get-MaintenanceFlag $cfg
$GaveUp = Get-GaveUpFlag $cfg
$Start = Join-Path $PSScriptRoot '05-start.ps1'
$LlamaUrl = "http://127.0.0.1:$($cfg.servicePorts.llama)/health"
$GwUrl = "http://127.0.0.1:$($cfg.servicePorts.gateway)/health"
$MaxFail = 5
$RestartDeadlineSec = 900   # one 05-start run (model load) must finish within 15 minutes
New-Item -ItemType Directory -Force -Path (Get-LogDir $cfg), (Get-RunDir $cfg) | Out-Null

function Write-Log([string]$m) { Write-NtisLog -Config $cfg -Message $m -File 'watchdog.log' }

# 'absent' (우리 llama 프로세스 없음) | 'ok' | 'loading' (503) | 'unhealthy' (프로세스는 있으나 200/503 아님, 예: 무응답)
function Get-LlamaState {
  if (-not (Get-ServiceProcess -Role llama -Config $cfg)) { return 'absent' }
  try {
    $r = Invoke-WebRequest -Uri $LlamaUrl -UseBasicParsing -TimeoutSec 5
    if ($r.StatusCode -eq 200) { return 'ok' }
    return 'unhealthy'
  } catch {
    $resp = $_.Exception.Response
    if ($resp -and [int]$resp.StatusCode -eq 503) { return 'loading' }
    return 'unhealthy'
  }
}
function Test-GatewayOk {
  if (-not (Get-ServiceProcess -Role gateway -Config $cfg)) { return $false }
  try { return ((Invoke-WebRequest -Uri $GwUrl -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) } catch { return $false }
}
function Invoke-Restart([string]$Reason) {
  Write-Log "비정상 감지 ($Reason): 05-start 실행 / unhealthy, restarting"
  # no pipe: 05-start leaves llama-server/Gateway running, which would keep an inherited pipe open forever (Task 8 hang)
  $code = Invoke-NtisChildScript -Script $Start -ScriptArgs @('-ConfigPath', $cfg.ConfigPath, '-NoWatchdog') -TimeoutSec $RestartDeadlineSec
  if ($code -eq 0) { $script:fails = 0; $script:yieldUntil = $null; Write-Log '복구 성공 / recovered' }
  elseif ($code -eq 3) {
    # GPU 양보: 실패 카운트 제외, 재시도 간격만 늘림
    # LOW_VRAM names free / required MiB and the overrides.minFreeVramMib setting (I4); the chat-server hint is for FOREIGN_LLAMA only
    $why = 'GPU in use or optimize running'
    $hint = $null
    try { $g = Test-GpuAvailable -Config $cfg; if (-not $g.ok) { $why = Format-NtisGpuReason -Gpu $g -Config $cfg; $hint = $g.message } } catch { }
    $script:yieldUntil = (Get-Date).AddSeconds($YieldRetrySec)
    Write-Log "GPU yield ($why): retry in ${YieldRetrySec}s"
    if ($hint) { Write-Log $hint }
  } else {
    $script:fails++
    Write-Log "복구 실패 $($script:fails)/$MaxFail / restart failed"
    if ($script:fails -ge $MaxFail) {
      Set-Content -Path $GaveUp -Value (Get-Date -Format 'o') -Encoding ascii
      Write-Log '연속 실패 한도: gaveup.flag 기록, 중단 / giving up'
      $script:gaveUpLogged = $true
    }
  }
}
function Stop-Llama {
  # 먹통(hung) llama-server 강제 종료: PID 파일 + CommandLine 검증된 우리 프로세스만.
  $p = Get-ServiceProcess -Role llama -Config $cfg
  if ($p) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 3
}

$HangLimit = 3            # 연속 비정상 체크 횟수 (약 90초)
$LoadingMaxMin = 10       # 503(loading) 허용 최대 시간
$fails = 0
$hang = 0
$loadingSince = $null
$gaveUpLogged = $false
$yieldUntil = $null
$optimizeLogged = $false
$iter = 0
# 단일 실행 보장: 다른 살아있는 watchdog.ps1이 있으면 종료
$wdPidFile = Join-Path (Get-RunDir $cfg) 'watchdog.pid'
if (Test-Path $wdPidFile) {
  $oid = 0
  if ([int]::TryParse(("$(Get-Content $wdPidFile | Select-Object -First 1)").Trim(), [ref]$oid) -and $oid -ne $PID) {
    $oc = Get-CimInstance Win32_Process -Filter "ProcessId=$oid" -ErrorAction SilentlyContinue
    if ($oc -and $oc.CommandLine -match 'watchdog\.ps1') {
      Write-Log "다른 watchdog 이미 실행 중 (PID $oid): 종료 / another watchdog is running, exiting"
      exit 0
    }
  }
}
Set-Content -Path $wdPidFile -Value $PID -Encoding ascii
Write-Log "watchdog 시작 / started (interval ${IntervalSec}s, yield retry ${YieldRetrySec}s)"
while ($true) {
  $iter++
  try {
    if ($gaveUpLogged -and -not (Test-Path $GaveUp)) {
      # gaveup.flag 삭제됨: 카운터 리셋하고 재개
      $fails = 0; $gaveUpLogged = $false; $hang = 0; $loadingSince = $null; $yieldUntil = $null
      Write-Log 'watchdog-gaveup.flag 삭제 확인: 카운터 리셋, 재개 / flag removed, counters reset'
    }
    if (Test-Path $GaveUp) {
      if (-not $gaveUpLogged) { Write-Log 'watchdog-gaveup.flag 존재: 시도 중단 / gave up, idle'; $gaveUpLogged = $true }
    } elseif (Test-Path $FlagFile) {
      # 점검 모드: 대기만 (카운터 초기화)
      $hang = 0; $loadingSince = $null; $yieldUntil = $null
    } elseif ((Test-Path -LiteralPath (Get-OptimizeMarkerPath $cfg)) -and (Test-OptimizeActive -Config $cfg)) {
      # M4: 03-optimize owns llama.pid / gateway.pid for its candidates: no health check, no hung-kill, no restart while it runs
      $hang = 0; $loadingSince = $null; $yieldUntil = $null
      if (-not $optimizeLogged) { Write-Log 'optimize in progress (03-optimize): watchdog idle until it finishes'; $optimizeLogged = $true }
    } else {
      if ($optimizeLogged) { Write-Log 'optimize finished: watchdog resumes'; $optimizeLogged = $false }
      $state = Get-LlamaState
      switch ($state) {
        'ok' {
          $hang = 0; $loadingSince = $null; $yieldUntil = $null
          if (-not (Test-GatewayOk)) { Invoke-Restart 'gateway' } else { $fails = 0 }
        }
        'loading' {
          $hang = 0
          if (-not $loadingSince) { $loadingSince = Get-Date }
          $mins = ((Get-Date) - $loadingSince).TotalMinutes
          if ($mins -lt $LoadingMaxMin) {
            Write-Log ('llama-server 모델 로딩 중: 대기 / loading, waiting ({0:N1} min)' -f $mins)
          } else {
            Write-Log "로딩 ${LoadingMaxMin}분 초과: 먹통으로 간주, 종료 후 재시작 / loading too long, killing"
            Stop-Llama; $loadingSince = $null
            Invoke-Restart 'loading-timeout'
          }
        }
        'unhealthy' {
          $loadingSince = $null
          $hang++
          Write-Log "llama-server /health 비정상 $hang/$HangLimit / unhealthy"
          if ($hang -ge $HangLimit) {
            Write-Log 'llama-server 먹통: 종료 후 재시작 / hung, killing by pid'
            Stop-Llama; $hang = 0
            Invoke-Restart 'hung'
          }
        }
        default {   # absent
          $hang = 0; $loadingSince = $null
          if ($yieldUntil -and (Get-Date) -lt $yieldUntil) {
            # GPU 양보 중: 재시도 시각 전까지 대기
          } else {
            Invoke-Restart 'llama absent'
          }
        }
      }
    }
  } catch { Write-Log "예외 / error: $($_.Exception.Message)" }
  if ($MaxIterations -gt 0 -and $iter -ge $MaxIterations) { break }
  Start-Sleep -Seconds $IntervalSec
}
exit 0
