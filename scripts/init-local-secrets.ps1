# 호환 래퍼: 비밀키 초기화는 deploy\windows\lib\common.ps1 의 Initialize-NtisSecrets / Compatibility wrapper
param([string]$ConfigPath)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\windows\lib\common.ps1')
try {
  Initialize-NtisSecrets -Config (Get-NtisConfig -ConfigPath $ConfigPath)
  exit 0
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  if ($_.Exception.Message -like 'NOT_CONFIGURED*') { exit 3 }
  exit 1
}
