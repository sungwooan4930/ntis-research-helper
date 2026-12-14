# 호환 래퍼: deploy\windows\05-start.ps1 로 위임 / Compatibility wrapper (no logic here)
param([string]$ConfigPath, [switch]$NoWatchdog)
$p = @{}
if ($ConfigPath) { $p.ConfigPath = $ConfigPath }
if ($NoWatchdog) { $p.NoWatchdog = $true }
& (Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\windows\05-start.ps1') @p
exit $LASTEXITCODE
