# 로컬 AI Watchdog: 30초마다 상태 확인, 필요 시 start-local.ps1 / Health watchdog loop
param([int]$IntervalSec = 30, [int]$MaxIterations = 0)   # MaxIterations 0 = 무한 / infinite
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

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
# 'ok' | 'loading' | 'down'
function Get-LlamaState {
  if (-not (Get-Process llama-server -ErrorAction SilentlyContinue)) { return 'down' }
  try {
    $r = Invoke-WebRequest -Uri 'http://127.0.0.1:9931/health' -UseBasicParsing -TimeoutSec 5
    if ($r.StatusCode -eq 200) { return 'ok' }
    return 'down'
  } catch {
    $resp = $_.Exception.Response
    if ($resp -and [int]$resp.StatusCode -eq 503) { return 'loading' }
    return 'down'
  }
}
function Test-GatewayOk {
  $f = 'C:\LocalLLM\run\gateway.pid'
  if (-not (Test-Path $f)) { return $false }
  $id = 0
  if (-not [int]::TryParse(("$(Get-Content $f | Select-Object -First 1)").Trim(), [ref]$id)) { return $false }
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue
  if (-not $p -or $p.ProcessName -ne 'node') { return $false }
  try { return ((Invoke-WebRequest -Uri 'http://127.0.0.1:8081/health' -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) } catch { return $false }
}

$fails = 0
$iter = 0
Write-Log "watchdog 시작 / started (interval ${IntervalSec}s)"
while ($true) {
  $iter++
  try {
    if (Test-Path $GaveUp) {
      Write-Log 'watchdog-gaveup.flag 존재: 시도 중단 / gave up earlier, idle'
    } elseif (Test-Path $FlagFile) {
      # 점검 모드: 대기만
    } else {
      $state = Get-LlamaState
      if ($state -eq 'loading') {
        Write-Log 'llama-server 모델 로딩 중: 대기 / loading, waiting'
      } elseif ($state -eq 'down' -or -not (Test-GatewayOk)) {
        Write-Log "비정상 감지 (llama=$state): start-local 실행 / unhealthy, restarting"
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Start | Out-Null
        if ($LASTEXITCODE -eq 0) { $fails = 0; Write-Log '복구 성공 / recovered' }
        else {
          $fails++
          Write-Log "복구 실패 $fails/$MaxFail / restart failed"
          if ($fails -ge $MaxFail) {
            Set-Content -Path $GaveUp -Value (Get-Date -Format 'o') -Encoding ascii
            Write-Log '연속 실패 한도: gaveup.flag 기록, 중단 / giving up'
          }
        }
      } else { $fails = 0 }
    }
  } catch { Write-Log "예외 / error: $($_.Exception.Message)" }
  if ($MaxIterations -gt 0 -and $iter -ge $MaxIterations) { break }
  Start-Sleep -Seconds $IntervalSec
}
exit 0
