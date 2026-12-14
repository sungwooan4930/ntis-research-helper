# 로컬 AI 서버 중지 (점검 모드) / Stop local AI stack (maintenance mode)
# -Resume : maintenance.flag 삭제 후 05-start.ps1 실행 / remove flag and start
# 프로세스는 PID 파일 + CommandLine 검증으로만 종료한다(이름으로 종료 금지). Watchdog은 점검 모드 동안 대기만 한다.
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

  foreach ($role in 'gateway', 'llama') {
    $proc = Get-ServiceProcess -Role $role -Config $cfg
    if ($proc) {
      Stop-Process -Id $proc.Id -Force
      try { $proc.WaitForExit(15000) | Out-Null } catch { }
      Write-Host "[OK] $role 종료 (PID $($proc.Id)) / stopped"
    } else { Write-Host "[SKIP] $role 실행 중 아님 / not running" }
    Remove-Item (Join-Path $RunDir "$role.pid") -Force -ErrorAction SilentlyContinue
  }
  exit 0
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
