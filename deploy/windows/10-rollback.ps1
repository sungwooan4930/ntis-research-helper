<#
.SYNOPSIS
  Roll the NTIS local AI service back to the version recorded by 08-update (backups\<ts>\update.json).
.DESCRIPTION
  Stops the services, restores the recorded commit (git reset --hard), puts back the previous node_modules (or runs npm ci),
  restores local.json and local-gateway\.env from the backup ONLY if they differ from it (the current copy is kept in
  backups\<ts>\pre-rollback first), and starts the services again when they were running before the update.
  Backups are never deleted. A ZIP install that 08-update converted to git is un-converted: the saved files are restored
  and the new .git folder is renamed to .git.rolledback-<ts> (not deleted).

  Without -To the newest backup that has an update.json and is not already rolled back is used.
  Without -Auto a restricted Y/N is asked (-Yes does not exist; -AllowDownload is for automated tests only).
  08-update runs a pre-update copy of this script (the new version never rolls itself back); it needs only the recorded
  update.json, not the repo's node CLI, until the old files are restored.
.NOTES
  Exit codes: 0 rolled back, 1 failure, 2 declined / nothing to roll back.
#>
param(
  [string]$ConfigPath,
  [switch]$Auto,
  [string]$To,
  [switch]$AllowDownload,
  [int]$NpmTimeoutSec = 900
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

$Repo = Get-RepoRoot
if (-not $ConfigPath) { $ConfigPath = Get-DefaultConfigPath }

function Stop-Rollback([string]$Message, [int]$Code = 1) {
  Write-Host "[FAIL] $Message" -ForegroundColor Red
  exit $Code
}

# data dir straight from the config file (no node needed): <dataDir>\backups holds the records
$dataDir = Join-Path $env:USERPROFILE 'NTISHelper'
try {
  $raw = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($raw.PSObject.Properties['dataDir'] -and $raw.dataDir) { $dataDir = [string]$raw.dataDir }
} catch { Stop-Rollback "cannot read $ConfigPath : $($_.Exception.Message)" 1 }
$backupRoot = Join-Path $dataDir 'backups'

$recPath = $null
if ($To) {
  $recPath = Join-Path (Join-Path $backupRoot $To) 'update.json'
  if (-not (Test-Path -LiteralPath $recPath)) { Stop-Rollback "no update record at $recPath" 1 }
} else {
  if (Test-Path -LiteralPath $backupRoot) {
    foreach ($d in (Get-ChildItem -LiteralPath $backupRoot -Directory | Sort-Object Name -Descending)) {
      $p = Join-Path $d.FullName 'update.json'
      if (-not (Test-Path -LiteralPath $p)) { continue }
      try { $st = (Get-Content -LiteralPath $p -Raw -Encoding UTF8 | ConvertFrom-Json).status } catch { continue }
      if ($st -ne 'rolledback') { $recPath = $p; break }
    }
  }
  if (-not $recPath) { Write-Host '[SKIP] no update backup to roll back to'; exit 2 }
}
$rec = Get-Content -LiteralPath $recPath -Raw -Encoding UTF8 | ConvertFrom-Json
$backupDir = Split-Path -Parent $recPath
$ts = Split-Path -Leaf $backupDir
$cfg = $rec.config
$cfg | Add-Member -NotePropertyName ConfigPath -NotePropertyValue $ConfigPath -Force

# user files that 08-update saved before the checkout overwrote them (untracked/ignored files the tag now tracks, or ZIP files)
function Restore-UserConflicts {
  foreach ($d in 'user-conflicts', 'zip-conflicts') {
    $zc = Join-Path $backupDir $d
    if (-not (Test-Path -LiteralPath $zc)) { continue }
    $n = 0
    Get-ChildItem -LiteralPath $zc -Recurse -File | ForEach-Object {
      $rel = $_.FullName.Substring($zc.Length).TrimStart('\', '/')
      $dst = Join-Path $Repo $rel
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst) | Out-Null
      Copy-Item -LiteralPath $_.FullName -Destination $dst -Force
      $n++
    }
    Write-Host "[OK] $n saved user file(s) restored ($d)"
  }
}

function Save-RecordFile { Write-Utf8NoBom $recPath ($rec | ConvertTo-Json -Depth 8) }
function Set-RecField([string]$Name, $Value) {
  if ($rec.PSObject.Properties[$Name]) { $rec.$Name = $Value } else { $rec | Add-Member -NotePropertyName $Name -NotePropertyValue $Value }
}

$fromLabel = if ($rec.fromTag) { $rec.fromTag } elseif ($rec.fromCommit) { 'commit ' + ([string]$rec.fromCommit).Substring(0, 8) } else { 'the pre-ZIP-conversion state' }
if (-not $Auto) {
  $q = "Roll back to $fromLabel using backup $ts (restores the previous code, and local.json/.env only if they differ from the backup)?"
  if (-not (Confirm-Ntis -Question $q -Kind restricted -AllowDownload:$AllowDownload)) { Write-Host '[SKIP] declined, nothing changed'; exit 2 }
}

# what runs right now (a manual rollback restores this too, not only what ran before the update)
$runningNow = [ordered]@{
  llama    = [bool](Get-ServiceProcess -Role llama -Config $cfg)
  gateway  = [bool](Get-ServiceProcess -Role gateway -Config $cfg)
  watchdog = [bool](Get-ServiceProcess -Role watchdog -Config $cfg)
}

try {
  # 1) stop (watchdog first so it cannot restart what we stop)
  foreach ($role in 'watchdog', 'gateway', 'llama') {
    $sp = Stop-NtisRole -Role $role -Config $cfg
    if ($sp) { Write-Host "[OK] $role stopped (PID $sp)" } else { Write-Host "[SKIP] $role not running" }
  }

  # 2) code
  if ($rec.fromCommit) {
    if ($rec.fromBranch) {
      $r = Invoke-NtisGit -Repo $Repo -GitArgs @('checkout', '-f', [string]$rec.fromBranch) -TimeoutSec 300
      if ($r.Code -ne 0) { Write-Host "[WARN] could not switch back to branch $($rec.fromBranch): $($r.Err)" -ForegroundColor Yellow }
    }
    $r = Invoke-NtisGit -Repo $Repo -GitArgs @('reset', '--hard', [string]$rec.fromCommit) -TimeoutSec 300
    if ($r.Code -ne 0) { throw "git reset --hard failed: $($r.Err)" }
    $r = Invoke-NtisGit -Repo $Repo -GitArgs @('rev-parse', 'HEAD')
    if ($r.Out -ne [string]$rec.fromCommit) { throw "HEAD is $($r.Out), expected $($rec.fromCommit)" }
    Write-Host "[OK] code restored to $fromLabel"
    Restore-UserConflicts
  } elseif ($rec.zipConverted) {
    # files that the conversion ADDED are removed only when they still match the tag blob (never user-edited ones)
    if ($rec.PSObject.Properties['addedByConversion'] -and $rec.addedByConversion) {
      $paths = @(); $blobs = @()
      foreach ($p in $rec.addedByConversion.PSObject.Properties) { if (Test-Path -LiteralPath (Join-Path $Repo $p.Name) -PathType Leaf) { $paths += $p.Name; $blobs += [string]$p.Value } }
      $removed = 0
      if ($paths.Count -gt 0) {
        $hh = Invoke-NtisGit -Repo $Repo -GitArgs @('hash-object', '--stdin-paths') -StdIn (($paths -join "`n") + "`n") -TimeoutSec 300
        $hashes = @($hh.Out -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
        if ($hh.Code -eq 0 -and $hashes.Count -eq $paths.Count) {
          for ($i = 0; $i -lt $paths.Count; $i++) { if ($hashes[$i] -eq $blobs[$i]) { Remove-Item -LiteralPath (Join-Path $Repo $paths[$i]) -Force; $removed++ } }
        } else { Write-Host '[WARN] could not hash the added files: they are left in place' -ForegroundColor Yellow }
      }
      Write-Host "[OK] $removed file(s) added by the conversion removed (unchanged ones only)"
    }
    Restore-UserConflicts
    $g = Join-Path $Repo '.git'
    if (Test-Path -LiteralPath $g) { Move-Item -LiteralPath $g -Destination (Join-Path $Repo ".git.rolledback-$ts") -Force; Write-Host "[OK] .git renamed to .git.rolledback-$ts" }
  } else {
    throw 'the record has neither a commit nor a ZIP conversion: nothing to restore'
  }

  # 3) node_modules
  $nm = Join-Path $Repo 'node_modules'
  $nmBak = if ($rec.nodeModulesBackup) { [string]$rec.nodeModulesBackup } else { $null }
  if ($nmBak -and (Test-Path -LiteralPath $nmBak) -and -not $rec.nodeModulesMoved) {
    # the move into the parking folder did not finish: node_modules is SPLIT between the two folders. Nothing is deleted or merged
    # by guesswork; npm ci rebuilds a correct tree and the parked remainder is left in place and recorded.
    Write-Host "[WARN] node_modules is SPLIT: the earlier move to $nmBak did not complete (part of it is in each place). Rebuilding with npm ci; the parked remainder stays at $nmBak (delete it by hand when you like)." -ForegroundColor Yellow
    Set-RecField 'nodeModulesLeftover' $nmBak
    Write-Host '[..] npm ci'
    $n = Invoke-NtisNpm -WorkDir $Repo -NpmArgs 'ci' -TimeoutSec $NpmTimeoutSec
    if ($n.Code -ne 0) { Write-Host $n.Tail; throw "npm ci failed (exit $($n.Code)); node_modules is split between $nm and $nmBak, fix the network and run this script again" }
    Write-Host '[OK] npm ci'
  } elseif ($nmBak -and (Test-Path -LiteralPath $nmBak)) {
    if (Test-Path -LiteralPath $nm) { Remove-Item -LiteralPath $nm -Recurse -Force }
    Move-NtisDirectory -From $nmBak -To $nm
    Write-Host '[OK] previous node_modules put back (no download needed)'
  } elseif (-not $rec.nodeModulesMoved -and $rec.status -in @('started', 'failed') -and (Test-Path -LiteralPath $nm)) {
    Write-Host '[SKIP] node_modules was never replaced'
  } else {
    Write-Host '[..] npm ci'
    $n = Invoke-NtisNpm -WorkDir $Repo -NpmArgs 'ci' -TimeoutSec $NpmTimeoutSec
    if ($n.Code -ne 0) { Write-Host $n.Tail; throw "npm ci failed (exit $($n.Code))" }
    Write-Host '[OK] npm ci'
  }

  # 4) config files: only when they differ from the backup; the current copy is kept first
  foreach ($prop in $rec.files.PSObject.Properties) {
    $name = $prop.Name; $f = $prop.Value
    if (-not $f.existed) { continue }
    $bak = Join-Path $backupDir $name
    if (-not (Test-Path -LiteralPath $bak)) { Write-Host "[WARN] backup copy of $name is missing, left as is" -ForegroundColor Yellow; continue }
    $nowHash = Get-NtisFileSha256 -Path $f.path
    if ($nowHash -eq (Get-NtisFileSha256 -Path $bak)) { Write-Host "[SKIP] $name unchanged"; continue }
    if ($nowHash) {
      $pre = Join-Path $backupDir 'pre-rollback'
      New-Item -ItemType Directory -Force -Path $pre | Out-Null
      Copy-Item -LiteralPath $f.path -Destination (Join-Path $pre $name) -Force
    }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $f.path) | Out-Null
    Copy-Item -LiteralPath $bak -Destination $f.path -Force
    Write-Host "[OK] $name restored from backup (previous copy kept in pre-rollback)"
  }

  # 5) start again what was running (with the restored, old scripts)
  $wr = $rec.wasRunning
  $wantWatchdog = [bool]($wr.watchdog -or $runningNow.watchdog)
  $any = ($wr.llama -or $wr.gateway -or $wr.watchdog -or $runningNow.llama -or $runningNow.gateway -or $runningNow.watchdog)
  if ($any -and -not $rec.maintenanceFlagExisted -and -not (Test-Path -LiteralPath (Get-MaintenanceFlag $cfg))) {
    $sa = @('-ConfigPath', $ConfigPath)
    if (-not $wantWatchdog) { $sa += '-NoWatchdog' }
    Write-Host '[..] starting services again (05-start)'
    $sc = Invoke-NtisChildScript -Script (Join-Path $Repo 'deploy\windows\05-start.ps1') -ScriptArgs $sa -TimeoutSec 600
    if ($sc -eq 3) { Write-Host '[WARN] GPU is in use by another program: the service stays stopped.' -ForegroundColor Yellow }
    elseif ($sc -ne 0) { throw "05-start failed (exit $sc)" }
  } else {
    Write-Host '[SKIP] services were not running (before the update or now): not starting them'
  }

  Set-RecField 'status' 'rolledback'
  Set-RecField 'rolledBackAt' ((Get-Date).ToUniversalTime().ToString('o'))
  Save-RecordFile
  Write-Host "[OK] rolled back to $fromLabel (backup $ts kept)"
  exit 0
} catch {
  Write-Host "[FAIL] rollback: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "[FAIL] The services are STOPPED and the code may be in a mixed state. To recover by hand: fix the cause above and run this script again (10-rollback.ps1 -To $ts), then deploy\windows\05-start.ps1." -ForegroundColor Red
  if (Test-Path -LiteralPath (Join-Path $backupDir 'tracked-changes.patch')) { Write-Host "[INFO] your local changes to tracked files are in $backupDir\tracked-changes.patch: reapply with  git apply `"$backupDir\tracked-changes.patch`"" }
  try { Set-RecField 'rollbackError' $_.Exception.Message; Save-RecordFile } catch { }
  exit 1
}
