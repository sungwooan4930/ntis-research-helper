# 부팅 시 Watchdog 자동 실행 작업 등록 (관리자 필요) / Register startup task NTIS-AI-Local
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$TaskName = 'NTIS-AI-Local'
$Watchdog = Join-Path $PSScriptRoot 'watchdog.ps1'

try {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $isAdmin) {
    Write-Host '[FAIL] 관리자 권한이 필요합니다. 관리자 PowerShell에서 다시 실행하세요. / Administrator rights required; re-run elevated.' -ForegroundColor Red
    exit 1
  }
  if (-not (Test-Path $Watchdog)) { throw "watchdog.ps1 없음 / missing: $Watchdog" }

  $action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$Watchdog`"" -WorkingDirectory (Split-Path -Parent $PSScriptRoot)
  $trigger   = New-ScheduledTaskTrigger -AtStartup
  $principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U -RunLevel Limited
  $settings  = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) `
    -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew

  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  Write-Host "[OK] 작업 '$TaskName' 등록 완료 (시스템 시작 시 Watchdog 실행) / registered"
  exit 0
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
