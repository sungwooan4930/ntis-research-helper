# 로컬 AI 서버 시작 (llama-server -> Gateway [-> Watchdog]) / Start local AI stack (idempotent)
# 종료 코드: 0 성공(또는 점검 모드로 중지 유지), 1 실패, 3 설정 없음 또는 GPU 양보(다른 프로그램이 GPU 사용 중)
param(
  [string]$ConfigPath,
  [switch]$NoWatchdog,
  [int]$LlamaWaitSec = 180,
  [int]$MutexWaitSec = 60
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

function ConvertTo-ArgString([string[]]$Args_) {
  ($Args_ | ForEach-Object { if ($_ -match '[\s"]' -or $_ -eq '') { '"' + ($_ -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"' } else { $_ } }) -join ' '
}

try {
  $cfg = Get-NtisConfig -ConfigPath $ConfigPath
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  if ($_.Exception.Message -like 'NOT_CONFIGURED*') { exit 3 }
  exit 1
}

try {
  $RunDir = Get-RunDir $cfg
  $LogDir = Get-LogDir $cfg
  New-Item -ItemType Directory -Force -Path $RunDir, $LogDir | Out-Null

  if (Test-Path (Get-MaintenanceFlag $cfg)) {
    Write-Host '[SKIP] maintenance.flag 있음: 중지 상태 유지 / maintenance mode, staying stopped (deploy\windows\06-stop.ps1 -Resume 로 해제)'
    exit 0
  }

  $LlamaHealth = "http://127.0.0.1:$($cfg.servicePorts.llama)/health"
  $GwHealth = "http://127.0.0.1:$($cfg.servicePorts.gateway)/health"

  Initialize-NtisSecrets -Config $cfg

  # 동시 실행 방지: 이름 있는 뮤텍스. 다른 05-start가 진행 중이면 MutexWaitSec까지 대기.
  $mutex = New-Object System.Threading.Mutex($false, 'Global\NTISHelper-start')
  $held = $false
  try {
    try { $held = $mutex.WaitOne([TimeSpan]::FromSeconds($MutexWaitSec)) }
    catch [System.Threading.AbandonedMutexException] { $held = $true }
    if (-not $held) {
      $other = Get-ServiceProcess -Role llama -Config $cfg
      if ($other) { Write-Host '[SKIP] 다른 05-start가 시작 진행 중 / another start in progress'; exit 0 }
      throw "다른 05-start가 ${MutexWaitSec}초 넘게 진행 중 / another start still running"
    }

  # 1) llama-server
  $llama = Get-ServiceProcess -Role llama -Config $cfg
  if ($llama) {
    Write-Host "[SKIP] llama-server 이미 실행 중 (PID $($llama.Id)) / already running"
  } else {
    $gpu = Test-GpuAvailable -Config $cfg
    if (-not $gpu.ok) {
      $why = if ($gpu.reason -eq 'FOREIGN_LLAMA') { '다른 llama-server(개인 채팅 서버 등)가 실행 중' } else { "GPU 여유 메모리 부족 ($($gpu.freeVramMib) MiB < $($cfg.effective.minFreeVramMib) MiB)" }
      Write-Host "[YIELD] GPU 양보 ($($gpu.reason)): $why / GPU in use, not starting" -ForegroundColor Yellow
      Write-Host '개인 채팅 서버(또는 GPU를 쓰는 프로그램)를 먼저 종료하세요.' -ForegroundColor Yellow
      exit 3
    }
    $launch = Get-LlamaLaunch -Config $cfg
    Write-Host '[..] llama-server 시작 / starting'
    $p = Start-Process -FilePath $launch.exe -ArgumentList (ConvertTo-ArgString $launch.args) -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput (Join-Path $LogDir 'llama-server.out.log') `
      -RedirectStandardError (Join-Path $LogDir 'llama-server.err.log')
    Set-Content -Path (Join-Path $RunDir 'llama.pid') -Value $p.Id -Encoding ascii
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $healthy = $false
    while ($sw.Elapsed.TotalSeconds -lt $LlamaWaitSec) {
      if (Test-Url $LlamaHealth) { $healthy = $true; break }
      if ($p.HasExited) { throw "llama-server 즉시 종료 (exit $($p.ExitCode)) / exited early: llama-server.err.log 확인" }
      Start-Sleep -Seconds 2
    }
    if (-not $healthy) { throw "llama-server /health ${LlamaWaitSec}초 내 응답 없음 / not healthy" }
  }
  if (-not (Wait-Url $LlamaHealth $LlamaWaitSec)) { throw "llama-server /health ${LlamaWaitSec}초 내 응답 없음 / not healthy" }
  Write-Host '[OK] llama-server /health 200'

  # 2) Gateway
  $gw = Get-ServiceProcess -Role gateway -Config $cfg
  if ($gw -and (Test-Url $GwHealth)) {
    Write-Host "[SKIP] Gateway 이미 실행 중 (PID $($gw.Id)) / already running"
  } else {
    if ($gw) { Stop-Process -Id $gw.Id -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1 }
    $node = (Get-Command node -ErrorAction Stop).Source
    Write-Host '[..] Gateway 시작 / starting'
    # 키 단일 출처: secretsDir의 두 키 파일. Gateway는 환경변수로 받는다(dotenv는 기존 환경변수를 덮어쓰지 않음).
    Initialize-NtisSecrets -Config $cfg | Out-Null
    $env:LLAMA_API_KEY = (Get-Content -Raw (Join-Path $cfg.secretsDir 'llama-api-key.txt')).Trim()
    $env:GATEWAY_API_KEY = (Get-Content -Raw (Join-Path $cfg.secretsDir 'gateway-api-key.txt')).Trim()
    $env:LLAMA_BASE_URL = 'http://127.0.0.1:{0}/v1' -f [int]$cfg.servicePorts.llama
    $env:PORT = [string][int]$cfg.servicePorts.gateway
    try {
      $g = Start-Process -FilePath $node -ArgumentList @('local-gateway/server.js') -WorkingDirectory (Get-RepoRoot) `
        -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $LogDir 'gateway.out.log') `
        -RedirectStandardError (Join-Path $LogDir 'gateway.err.log')
    } finally {
      foreach ($n in 'LLAMA_API_KEY', 'GATEWAY_API_KEY', 'LLAMA_BASE_URL', 'PORT') { Remove-Item "Env:$n" -ErrorAction SilentlyContinue }
    }
    Set-Content -Path (Join-Path $RunDir 'gateway.pid') -Value $g.Id -Encoding ascii
    if (-not (Wait-Url $GwHealth 30)) { throw 'Gateway /health 응답 없음 / not healthy (gateway.err.log 확인)' }
    Write-Host "[OK] Gateway /health 200 (PID $($g.Id))"
  }

  # 3) Watchdog (watchdog.ps1이 자신을 -NoWatchdog로 부르므로 재귀하지 않음)
  if (-not $NoWatchdog) {
    $wdPidFile = Join-Path $RunDir 'watchdog.pid'
    $wdAlive = $false
    if (Test-Path $wdPidFile) {
      $wid = 0
      if ([int]::TryParse(("$(Get-Content $wdPidFile | Select-Object -First 1)").Trim(), [ref]$wid)) {
        $c = Get-CimInstance Win32_Process -Filter "ProcessId=$wid" -ErrorAction SilentlyContinue
        $wdAlive = [bool]($c -and $c.CommandLine -match 'watchdog\.ps1')
      }
    }
    if ($wdAlive) {
      Write-Host '[SKIP] watchdog 이미 실행 중 / already running'
    } else {
      $wd = Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -PassThru -ArgumentList (ConvertTo-ArgString @(
          '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (Join-Path $PSScriptRoot 'watchdog.ps1'), '-ConfigPath', $cfg.ConfigPath))
      Set-Content -Path $wdPidFile -Value $wd.Id -Encoding ascii
      Write-Host "[OK] watchdog 시작 (PID $($wd.Id)) / started"
    }
  }
  } finally {
    if ($held) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
  }
  exit 0
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
