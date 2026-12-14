# 호환 래퍼: deploy\windows\watchdog.ps1 로 위임 / Compatibility wrapper (no logic here)
param([string]$ConfigPath, [int]$IntervalSec = 30, [int]$MaxIterations = 0, [int]$YieldRetrySec = 300)
$p = @{ IntervalSec = $IntervalSec; MaxIterations = $MaxIterations; YieldRetrySec = $YieldRetrySec }
if ($ConfigPath) { $p.ConfigPath = $ConfigPath }
& (Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\windows\watchdog.ps1') @p
exit $LASTEXITCODE
