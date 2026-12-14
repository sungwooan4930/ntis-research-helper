<#
.SYNOPSIS
  Start the NTIS local AI service when you log on (Task Scheduler task "NTIS-AI-Local"). No administrator needed.
.DESCRIPTION
  -Enable   register the task (restricted Y/N; -Yes does not exist).
  -Disable  remove the task named exactly "NTIS-AI-Local" and nothing else (restricted Y/N).
  -WhatIf   print the task definition and the current state; registers or removes nothing (no prompt).

  Task: trigger = logon of the current user (30 s delay), principal = current user, LogonType Interactive, RunLevel Limited.
  Action: powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File <repo>\deploy\windows\05-start.ps1 -ConfigPath <config>
  05-start starts llama-server, the Gateway AND the watchdog (also when the GPU is busy at logon, so the watchdog can
  retry every 5 minutes); there is no second task for the watchdog.

  The old scripts\install-autostart.ps1 registered a task with the same name using an at-startup trigger and an S4U
  principal (administrator). If such a task exists, -Enable replaces it after the Y/N; if Windows refuses (it needs
  elevation then), run scripts\uninstall-autostart.ps1 as administrator and try again.
.PARAMETER AllowDownload
  Answers the Y/N prompt automatically. FOR AUTOMATED TESTS ONLY: refused unless the environment variable NTIS_TEST_MODE=1.
.NOTES
  Exit codes: 0 done (or nothing to do), 1 error, 2 declined.
#>
param(
  [string]$ConfigPath,
  [switch]$Enable,
  [switch]$Disable,
  [switch]$WhatIf,
  [switch]$AllowDownload
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

if (-not (Test-NtisTestOnlySwitch -AllowDownload:$AllowDownload -ScriptName '09-autostart.ps1')) { exit 1 }

$TaskName = 'NTIS-AI-Local'
$Repo = Get-RepoRoot

if ($Enable -and $Disable) { Write-Host '[FAIL] use either -Enable or -Disable' -ForegroundColor Red; exit 1 }
if (-not ($Enable -or $Disable -or $WhatIf)) {
  Write-Host 'usage: 09-autostart.ps1 -Enable | -Disable | -WhatIf   [-ConfigPath <path>]'
  Write-Host '  -WhatIf shows the task definition and registers nothing.'
  exit 1
}

try { $cfg = Get-NtisConfig -ConfigPath $ConfigPath }
catch { Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red; exit 1 }
$cfgAbs = [IO.Path]::GetFullPath($cfg.ConfigPath)
$start = Join-Path $Repo 'deploy\windows\05-start.ps1'
$user = "$env:USERDOMAIN\$env:USERNAME"
$arg = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$start`" -ConfigPath `"$cfgAbs`""

$existing = $null
try { $existing = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue } catch { }
$oldStyle = $false
if ($existing) {
  try { $oldStyle = ([string]$existing.Principal.LogonType -eq 'S4U') -or (@($existing.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' }).Count -gt 0) } catch { }
}

function Write-Definition {
  Write-Host "Task name : $TaskName"
  Write-Host "Trigger   : at log on of $user (delay 30 s)"
  Write-Host "Principal : $user, LogonType Interactive, RunLevel Limited (no administrator)"
  Write-Host "Action    : powershell.exe $arg"
  Write-Host "Workdir   : $Repo"
  Write-Host 'Settings  : start when available, allowed on battery, one instance, 1 hour limit'
  Write-Host ('Existing  : ' + $(if (-not $existing) { 'no task with this name' } elseif ($oldStyle) { 'an OLD at-startup/S4U task with this name (-Enable replaces it)' } else { "registered ($($existing.State))" }))
}

if ($WhatIf) {
  Write-Host '[WhatIf] nothing will be registered or removed. Task definition:'
  Write-Definition
  exit 0
}

try {
  if ($Disable) {
    if (-not $existing) { Write-Host "[SKIP] task '$TaskName' is not registered"; exit 0 }
    if (-not (Confirm-Ntis -Question "Remove the scheduled task '$TaskName' (only this one task)?" -Kind restricted -AllowDownload:$AllowDownload)) { Write-Host '[SKIP] declined'; exit 2 }
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "[OK] task '$TaskName' removed"
    exit 0
  }

  # -Enable
  if (-not (Test-Path -LiteralPath $start)) { throw "05-start.ps1 not found: $start" }
  Write-Definition
  $q = if ($oldStyle) { "Replace the OLD startup task '$TaskName' by a logon task that runs 05-start.ps1?" } elseif ($existing) { "Re-register the logon task '$TaskName' with the definition above?" } else { "Register the logon task '$TaskName' with the definition above?" }
  if (-not (Confirm-Ntis -Question $q -Kind restricted -AllowDownload:$AllowDownload)) { Write-Host '[SKIP] declined, nothing registered'; exit 2 }

  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $arg -WorkingDirectory $Repo
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
  try { $trigger.Delay = 'PT30S' } catch { }
  $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Hours 1) -MultipleInstances IgnoreNew
  try {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  } catch {
    if ($oldStyle) {
      Write-Host '[FAIL] Windows refused to replace the old task (it needs administrator rights). Run scripts\uninstall-autostart.ps1 in an administrator PowerShell, then run -Enable again.' -ForegroundColor Red
      exit 1
    }
    throw
  }
  Write-Host "[OK] task '$TaskName' registered: runs 05-start.ps1 (llama-server, Gateway and watchdog) at your next log on"
  exit 0
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
