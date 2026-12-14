# 자동 실행 작업 제거 / Remove startup task NTIS-AI-Local
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$TaskName = 'NTIS-AI-Local'
try {
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $isAdmin) {
    Write-Host '[FAIL] 관리자 권한이 필요합니다. / Administrator rights required.' -ForegroundColor Red
    exit 1
  }
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "[OK] 작업 '$TaskName' 제거 / removed"
  } else {
    Write-Host "[SKIP] 작업 '$TaskName' 없음 / not registered"
  }
  exit 0
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
