# 호환 래퍼: deploy\windows\06-stop.ps1 로 위임 / Compatibility wrapper (no logic here)
param([string]$ConfigPath, [switch]$Resume)
$p = @{}
if ($ConfigPath) { $p.ConfigPath = $ConfigPath }
if ($Resume) { $p.Resume = $true }
& (Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\windows\06-stop.ps1') @p
exit $LASTEXITCODE
