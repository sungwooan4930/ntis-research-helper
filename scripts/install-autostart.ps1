# Wrapper (kept for old habits): the startup task is now a LOGON task made by deploy\windows\09-autostart.ps1.
# No administrator needed. -WhatIf shows the definition without registering anything.
param([string]$ConfigPath, [switch]$WhatIf)
$ErrorActionPreference = 'Stop'
$target = Join-Path $PSScriptRoot '..\deploy\windows\09-autostart.ps1'
Write-Host '[INFO] scripts\install-autostart.ps1 now calls deploy\windows\09-autostart.ps1 -Enable (logon task, no administrator).'
Write-Host '[INFO] An OLD at-startup (S4U) task named NTIS-AI-Local, if you registered one earlier, should be removed with scripts\uninstall-autostart.ps1.'
$a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $target)
if ($ConfigPath) { $a += @('-ConfigPath', $ConfigPath) }
if ($WhatIf) { $a += '-WhatIf' } else { $a += '-Enable' }
& powershell.exe @a
exit $LASTEXITCODE
