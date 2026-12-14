# 로컬 AI Watchdog: 30초마다 상태 확인, 필요 시 start-local.ps1 / Health watchdog loop
param([int]$IntervalSec = 30, [int]$MaxIterations = 0)   # MaxIterations 0 = 무한 / infinite
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib-local.ps1')

$LogDir   = 'C:\LocalLLM\logs'
$FlagFile = 'C:\LocalLLM\maintenance.flag'
$GaveUp   = Join-Path $LogDir 'watchdog-gaveup.flag'
$WdLog    = Join-Path $LogDir 'watchdog.log'
$Start    = Join-Path $PSScriptRoot 'start-local.ps1'
$MaxFail  = 5
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

function Write-Log([string]$m) {
  $line = "{0} {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m
  Add-Content -Path $WdLog -Value $line -Encoding UTF8
  Write-Host $line
}
# 'absent' (프로세스 없음) | 'ok' | 'loading' (503) | 'unhealthy' (프로세스는 있으나 200/503 아님, 예: 무응답)
function Get-LlamaState {
  if (-not (Get-Process llama-server -ErrorAction SilentlyContinue)) { return 'absent' }
  try {
    $r = Invoke-WebRequest -Uri 'http://127.0.0.1:9931/health' -UseBasicParsing -TimeoutSec 5
    if ($r.StatusCode -eq 200) { return 'ok' }
    return 'unhealthy'
  } catch {
    $resp = $_.Exception.Response
    if ($resp -and [int]$resp.StatusCode -eq 503) { return 'loading' }
    return 'unhealthy'
  }
}
function Test-GatewayOk {
  if (-not (Get-GatewayProcess)) { return $false }
  try { return ((Invoke-WebRequest -Uri 'http://127.0.0.1:8081/health' -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) } catch { return $false }
}
function Invoke-Restart([string]$Reason) {
  Write-Log "비정상 감지 ($Reason): start-local 실행 / unhealthy, restarting"
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Start | Out-Null
  if ($LASTEXITCODE -eq 0) { $script:fails = 0; Write-Log '복구 성공 / recovered' }
  else {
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
  # 먹통(hung) llama-server 강제 종료. 이름으로 종료(이 PC의 유일한 llama-server).
  Stop-Process -Name llama-server -Force -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 3
}

$HangLimit      = 3            # 연속 비정상 체크 횟수 (약 90초)
$LoadingMaxMin  = 10           # 503(loading) 허용 최대 시간
$fails = 0
$hang = 0
$loadingSince = $null
$gaveUpLogged = $false
$iter = 0
Write-Log "watchdog 시작 / started (interval ${IntervalSec}s)"
while ($true) {
  $iter++
  try {
    if (Test-Path $GaveUp) {
      if (-not $gaveUpLogged) { Write-Log 'watchdog-gaveup.flag 존재: 시도 중단 / gave up, idle'; $gaveUpLogged = $true }
    } elseif (Test-Path $FlagFile) {
      # 점검 모드: 대기만 (카운터 초기화)
      $hang = 0; $loadingSince = $null
    } else {
      $state = Get-LlamaState
      switch ($state) {
        'ok' {
          $hang = 0; $loadingSince = $null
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
            Write-Log 'llama-server 먹통: 종료 후 재시작 / hung, killing by name'
            Stop-Llama; $hang = 0
            Invoke-Restart 'hung'
          }
        }
        default {   # absent
          $hang = 0; $loadingSince = $null
          Invoke-Restart 'llama absent'
        }
      }
    }
  } catch { Write-Log "예외 / error: $($_.Exception.Message)" }
  if ($MaxIterations -gt 0 -and $iter -ge $MaxIterations) { break }
  Start-Sleep -Seconds $IntervalSec
}
exit 0
