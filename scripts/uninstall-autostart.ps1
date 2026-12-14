# Wrapper: removes ONLY the scheduled task named exactly "NTIS-AI-Local" (the old at-startup/S4U one or the new logon one),
# after a Y/N, through deploy\windows\09-autostart.ps1 -Disable. Other tasks are never touched.
# If Windows says access denied (the old S4U task was created as administrator), run this in an administrator PowerShell.
param([string]$ConfigPath, [switch]$WhatIf)
$ErrorActionPreference = 'Stop'
$target = Join-Path $PSScriptRoot '..\deploy\windows\09-autostart.ps1'
$a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $target)
if ($ConfigPath) { $a += @('-ConfigPath', $ConfigPath) }
if ($WhatIf) { $a += '-WhatIf' } else { $a += '-Disable' }
& powershell.exe @a
exit $LASTEXITCODE
