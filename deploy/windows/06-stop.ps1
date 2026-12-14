# 로컬 AI 서버 중지 (점검 모드) / Stop local AI stack (maintenance mode)
# -Resume : maintenance.flag 삭제 후 05-start.ps1 실행 / remove flag and start
# 프로세스는 PID 파일 + CommandLine 검증으로만 종료한다(이름으로 종료 금지). Watchdog도 PID 파일 + CommandLine 검증으로 먼저 종료한다(-Resume 시 05-start가 다시 시작).
param([string]$ConfigPath, [switch]$Resume)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

try {
  $cfg = Get-NtisConfig -ConfigPath $ConfigPath
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  if ($_.Exception.Message -like 'NOT_CONFIGURED*') { exit 3 }
  exit 1
}

try {
  $FlagFile = Get-MaintenanceFlag $cfg
  $RunDir = Get-RunDir $cfg

  if ($Resume) {
    if (Test-Path $FlagFile) { Remove-Item $FlagFile -Force; Write-Host '[OK] maintenance.flag 삭제 / removed' }
    else { Write-Host '[SKIP] maintenance.flag 없음 / not present' }
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot '05-start.ps1') -ConfigPath $cfg.ConfigPath
    exit $LASTEXITCODE
  }

  New-Item -ItemType Directory -Force -Path $RunDir | Out-Null
  Set-Content -Path $FlagFile -Value (Get-Date -Format 'o') -Encoding ascii
  Write-Host '[OK] maintenance.flag 생성 (Watchdog 재시작 안 함) / created'

  # watchdog first (PID file + CommandLine check), so it cannot restart what we stop next; then gateway, llama
  foreach ($role in 'watchdog', 'gateway', 'llama') {
    $stoppedPid = Stop-NtisRole -Role $role -Config $cfg
    if ($stoppedPid) { Write-Host "[OK] $role 종료 (PID $stoppedPid) / stopped" }
    else { Write-Host "[SKIP] $role 실행 중 아님 / not running" }
  }
  exit 0
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
