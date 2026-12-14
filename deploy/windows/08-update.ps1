<#
.SYNOPSIS
  Tag-based update of the NTIS local AI service with automatic rollback.
.DESCRIPTION
  Updates this checkout to the newest release tag (vYYYYMMDD.n) of the origin repository. Never touches models, LoRA,
  secrets, Cloudflare settings or config\local.json (they are hashed before and after; a change counts as a failure).

  Order: read-only checks (tags, GPU, optimize) -> ONE restricted Y/N (-Yes does not answer it) -> backup
  (backups\<ts>\update.json, local.json, local-gateway\.env, a snapshot of the release tooling and of 10-rollback)
  -> 06-stop -> git checkout of the tag -> npm ci -> npm test -> 07-test -Quick -> accept or roll back.

  Accept rule (deploy/lib/release.js decideUpdateOutcome): npm test passes AND every non-null boolean in test-results.json
  "checks" is true AND gatewayAuth/unauthBlocked/outputValid are true. Quality (hanzi / schema success) is recorded and
  printed; it counts against the update only when it is worse than the most recent test-results.json from before the update.

  A ZIP install (no .git) is converted into a git checkout of the same folder when git is installed (git init, remote add,
  fetch --tags, git reset --hard <tag>). Untracked and ignored files (config\local.json, local-gateway\.env, node_modules)
  stay; tracked files whose content differs from the tag are copied to backups\<ts>\zip-conflicts first. Without git the
  script prints install guidance and exits.

  Services that were running are started again after a successful update (with the watchdog if it was running).
.PARAMETER Origin
  Repository URL or path. Default: the existing "origin" of this checkout, else the public NTIS repository.
.PARAMETER Tag
  Update to this exact tag instead of the newest one.
.PARAMETER CheckOnly
  Print the plan (current tag, newest tag) and exit without changing anything.
.PARAMETER AllowDownload
  Answers the Y/N prompt automatically. FOR AUTOMATED TESTS ONLY.
.NOTES
  Exit codes: 0 updated, 10 already up to date, 2 declined, 3 GPU busy or optimize in progress, 4 update failed and rolled back OK,
  5 update failed AND rollback failed (manual recovery steps are printed), 1 other error (nothing changed).
#>
param(
  [string]$ConfigPath,
  [string]$Origin,
  [string]$Tag,
  [switch]$CheckOnly,
  [switch]$AllowDownload,
  [int]$NpmTimeoutSec = 900,
  [int]$TestTimeoutSec = 1500
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

$DefaultOrigin = 'https://github.com/sungwooan4930/ntis-research-helper.git'
$Repo = Get-RepoRoot

function Stop-Update([string]$Message, [int]$Code = 1) {
  Write-Host "[FAIL] $Message" -ForegroundColor Red
  exit $Code
}

function ConvertTo-StableJson($Obj) { return ($Obj | ConvertTo-Json -Depth 8) }

try { $cfg = Get-NtisConfig -ConfigPath $ConfigPath }
catch { Stop-Update $_.Exception.Message 1 }

# ---- git present? ----
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Host '[FAIL] git is not installed, so this folder cannot be updated. Nothing was changed.' -ForegroundColor Red
  Write-Host '  1) Install Git for Windows:  winget install --id Git.Git -e   (or https://git-scm.com/download/win)'
  Write-Host '  2) Open a NEW PowerShell window and run deploy\windows\08-update.ps1 again.'
  exit 1
}
$hasGitDir = Test-Path -LiteralPath (Join-Path $Repo '.git')

# ---- origin ----
$originUrl = $null
if ($hasGitDir) {
  $r = Invoke-NtisGit -Repo $Repo -GitArgs @('remote', 'get-url', 'origin')
  if ($r.Code -eq 0 -and $r.Out) { $originUrl = $r.Out }
}
$src = if ($Origin) { $Origin } elseif ($originUrl) { $originUrl } else { $DefaultOrigin }
Write-Host "[..] origin: $src"

# ---- remote tags (read-only: ls-remote changes nothing) ----
$ls = Invoke-NtisGit -Repo $null -GitArgs @('ls-remote', '--tags', $src) -TimeoutSec 90
if ($ls.Code -ne 0) { Stop-Update "cannot read tags from $src (git exit $($ls.Code)): $($ls.Err)" 1 }
$remoteTags = @($ls.Out -split "`n" | ForEach-Object { if ($_ -match 'refs/tags/(\S+?)(\^\{\})?\s*$') { $Matches[1] } } | Sort-Object -Unique)

# ---- current version ----
$curCommit = $null; $curTag = $null; $curBranch = $null; $dirtyCount = 0
if ($hasGitDir) {
  $r = Invoke-NtisGit -Repo $Repo -GitArgs @('rev-parse', 'HEAD')
  if ($r.Code -ne 0) { Stop-Update "this checkout has no commit yet: $($r.Err)" 1 }
  $curCommit = $r.Out
  $r = Invoke-NtisGit -Repo $Repo -GitArgs @('symbolic-ref', '-q', '--short', 'HEAD')
  if ($r.Code -eq 0 -and $r.Out) { $curBranch = $r.Out }
  $r = Invoke-NtisGit -Repo $Repo -GitArgs @('tag', '--points-at', 'HEAD')
  $here = @(); if ($r.Code -eq 0 -and $r.Out) { $here = @($r.Out -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
  if ($here.Count -gt 0) {
    $p = Invoke-NtisReleaseCli -CliArgs @('plan') -StdIn (ConvertTo-Json -Compress -InputObject @{ tags = $here; currentTag = $null })
    if ($p.Code -eq 0) { $curTag = ($p.Out | ConvertFrom-Json).latestTag }
  }
  $r = Invoke-NtisGit -Repo $Repo -GitArgs @('status', '--porcelain', '--untracked-files=no')
  if ($r.Code -eq 0 -and $r.Out) { $dirtyCount = @($r.Out -split "`n" | Where-Object { $_.Trim() }).Count }
} else {
  $rt = Join-Path $Repo 'RELEASE-TAG.txt'   # written into packages by make-package.ps1
  if (Test-Path -LiteralPath $rt) {
    $t = ("$(Get-Content -LiteralPath $rt -TotalCount 1)").Trim()
    if ($t -match '^v\d{8}\.\d+$') { $curTag = $t }
  }
}

# ---- plan ----
$p = Invoke-NtisReleaseCli -CliArgs @('plan') -StdIn (ConvertTo-Json -Compress -InputObject @{ tags = @($remoteTags); currentTag = $curTag })
if ($p.Code -ne 0) { Stop-Update "release-cli plan failed: $($p.Err)" 1 }
$plan = $p.Out | ConvertFrom-Json
$target = $plan.latestTag
$planName = $plan.plan
if ($Tag) {
  if ($Tag -notmatch '^v\d{8}\.\d+$') { Stop-Update "-Tag must look like v20261214.1 (got '$Tag')" 1 }
  if ($remoteTags -notcontains $Tag) { Stop-Update "tag $Tag does not exist at $src" 1 }
  $target = $Tag
  $planName = if ($curTag -eq $Tag) { 'UP_TO_DATE' } else { 'UPDATE' }
}
$curLabel = if ($curTag) { $curTag } elseif ($curCommit) { 'untagged commit ' + $curCommit.Substring(0, 8) } else { 'ZIP install (version unknown)' }
Write-Host "[..] current: $curLabel"
Write-Host "[..] newest : $(if ($target) { $target } else { '(none)' })"
if ($planName -eq 'NO_TAGS') { Stop-Update "no release tags (vYYYYMMDD.n) found at $src. Nothing to update." 1 }
if ($planName -eq 'UP_TO_DATE') { Write-Host '[OK] already up to date / nothing to do'; exit 10 }
if ($CheckOnly) { Write-Host "[OK] update available: $curLabel -> $target (-CheckOnly: nothing changed)"; exit 0 }

# ---- GPU / optimize (before any change) ----
if (Test-Path -LiteralPath (Get-OptimizeMarkerPath $cfg)) {
  if (Test-OptimizeActive -Config $cfg) {
    Write-Host '[YIELD] 03-optimize is running: finish or stop it first, then update again. Nothing was changed.' -ForegroundColor Yellow
    exit 3
  }
}
$was = [ordered]@{
  llama    = [bool](Get-ServiceProcess -Role llama -Config $cfg)
  gateway  = [bool](Get-ServiceProcess -Role gateway -Config $cfg)
  watchdog = [bool](Get-ServiceProcess -Role watchdog -Config $cfg)
}
if (-not $was.llama) {
  $gpu = Test-GpuAvailable -Config $cfg
  if (-not $gpu.ok) { Write-GpuYieldMessage -Gpu $gpu -Config $cfg; Write-Host 'Nothing was changed.'; exit 3 }
}

# ---- the one Y/N ----
$extra = ''
if (-not $hasGitDir) { $extra = ' This ZIP folder will become a git checkout (your files are kept; differing tracked files are saved first).' }
if ($dirtyCount -gt 0) { $extra += " $dirtyCount locally modified tracked file(s) will be saved as a patch and discarded." }
$question = "Update from $curLabel to ${target}?$extra Models, LoRA, secrets, Cloudflare and local.json are not touched; on failure it rolls back automatically."
if (-not (Confirm-Ntis -Question $question -Kind restricted -AllowDownload:$AllowDownload)) { Write-Host '[SKIP] declined, nothing changed'; exit 2 }

# ---------------- from here on: changes, with automatic rollback ----------------
$ts = Get-Date -Format 'yyyyMMdd-HHmmss'
$backupRoot = Join-Path $cfg.dataDir 'backups'
$backupDir = Join-Path $backupRoot $ts
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
$recordPath = Join-Path $backupDir 'update.json'

$flagExisted = Test-Path -LiteralPath (Get-MaintenanceFlag $cfg)
$localJson = $cfg.ConfigPath
$gwEnv = Join-Path $Repo 'local-gateway\.env'
$files = [ordered]@{}
foreach ($f in @(@{ name = 'local.json'; path = $localJson }, @{ name = 'gateway.env'; path = $gwEnv })) {
  $h = Get-NtisFileSha256 -Path $f.path
  if ($h) { Copy-Item -LiteralPath $f.path -Destination (Join-Path $backupDir $f.name) -Force }
  $files[$f.name] = [ordered]@{ path = $f.path; existed = [bool]$h; sha256 = $h }
}
$secretHashes = [ordered]@{}
if (Test-Path -LiteralPath $cfg.secretsDir) {
  Get-ChildItem -LiteralPath $cfg.secretsDir -File -ErrorAction SilentlyContinue | ForEach-Object { $secretHashes[$_.Name] = Get-NtisFileSha256 -Path $_.FullName }
}
# Snapshot of the tooling that judges and undoes this update: the NEW version is never trusted to roll itself back.
$snapRoot = Join-Path $backupDir 'tools'
New-Item -ItemType Directory -Force -Path (Join-Path $snapRoot 'deploy\lib'), (Join-Path $snapRoot 'windows\lib') | Out-Null
foreach ($f in 'release-cli.js') { Copy-Item -LiteralPath (Join-Path $Repo "deploy\$f") -Destination (Join-Path $snapRoot "deploy\$f") -Force }
foreach ($f in 'release.js', 'secret-scan.js', 'redact.js') { Copy-Item -LiteralPath (Join-Path $Repo "deploy\lib\$f") -Destination (Join-Path $snapRoot "deploy\lib\$f") -Force }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'lib\common.ps1') -Destination (Join-Path $snapRoot 'windows\lib\common.ps1') -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot '10-rollback.ps1') -Destination (Join-Path $snapRoot 'windows\10-rollback.ps1') -Force
$snapCli = Join-Path $snapRoot 'deploy\release-cli.js'
$snapRollback = Join-Path $snapRoot 'windows\10-rollback.ps1'

# baseline = most recent test-results.json from BEFORE this update
$baselineFile = $null
$rep = Join-Path $cfg.dataDir 'reports'
if (Test-Path -LiteralPath $rep) {
  $b = Get-ChildItem -LiteralPath $rep -Recurse -Filter 'test-results.json' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($b) { $baselineFile = Join-Path $backupDir 'baseline-test-results.json'; Copy-Item -LiteralPath $b.FullName -Destination $baselineFile -Force }
}

$rec = [ordered]@{
  schemaVersion       = 1
  startedAt           = (Get-Date).ToUniversalTime().ToString('o')
  status              = 'started'
  repo                = $Repo
  configPath          = $cfg.ConfigPath
  origin              = $src
  fromCommit          = $curCommit
  fromTag             = $curTag
  fromBranch          = $curBranch
  toTag               = $target
  toCommit            = $null
  zipConverted        = (-not $hasGitDir)
  createdGit          = $false
  wasRunning          = $was
  maintenanceFlagExisted = $flagExisted
  nodeModulesMoved    = $false
  nodeModulesBackup   = $null
  files               = $files
  secretsSha256       = $secretHashes
  config              = $cfg
}
function Save-Record { Write-Utf8NoBom $recordPath (ConvertTo-StableJson $rec) }
Save-Record
Write-Host "[OK] backup: $backupDir (update.json, local.json, gateway .env, tooling snapshot)"

function Test-UserFilesUnchanged {
  $bad = @()
  foreach ($k in $files.Keys) {
    $now = Get-NtisFileSha256 -Path $files[$k].path
    if ($files[$k].existed -and $now -ne $files[$k].sha256) { $bad += $k }
  }
  foreach ($n in $secretHashes.Keys) {
    if ((Get-NtisFileSha256 -Path (Join-Path $cfg.secretsDir $n)) -ne $secretHashes[$n]) { $bad += "secrets\$n" }
  }
  return $bad
}

$reasons = @()
$testsFile = $null
$npmOk = $false
$updated = $false
try {
  # 1) stop what is running (06-stop: watchdog first). Flag handling mirrors 07-test: a stop for the update does not leave maintenance mode behind.
  if ($was.llama -or $was.gateway -or $was.watchdog) {
    Write-Host '[..] stopping services'
    $c = Invoke-NtisStop -Config $cfg -FlagExisted $flagExisted
    if ($c -ne 0) { throw "06-stop failed (exit $c)" }
  }

  # 2) keep the old node_modules aside (rollback needs no network)
  $nm = Join-Path $Repo 'node_modules'
  if (Test-Path -LiteralPath $nm) {
    $nmBak = Join-Path $backupDir "node_modules.old"   # outside the repo: node --test would crawl a sibling folder inside it
    Move-Item -LiteralPath $nm -Destination $nmBak -Force
    $rec.nodeModulesMoved = $true
    $rec.nodeModulesBackup = $nmBak
    Save-Record
  }

  # 3) get the tag
  if (-not $hasGitDir) {
    Write-Host '[..] converting ZIP install to a git checkout'
    $rec.createdGit = $true; Save-Record
    $r = Invoke-NtisGit -Repo $Repo -GitArgs @('init'); if ($r.Code -ne 0) { throw "git init failed: $($r.Err)" }
    $r = Invoke-NtisGit -Repo $Repo -GitArgs @('remote', 'add', 'origin', $src); if ($r.Code -ne 0) { throw "git remote add failed: $($r.Err)" }
    $r = Invoke-NtisGit -Repo $Repo -GitArgs @('fetch', '--tags', '--force', 'origin') -TimeoutSec 600; if ($r.Code -ne 0) { throw "git fetch failed: $($r.Err)" }
    $r = Invoke-NtisGit -Repo $Repo -GitArgs @('rev-parse', "refs/tags/$target^{commit}"); if ($r.Code -ne 0) { throw "tag $target not found after fetch" }
    $toCommit = $r.Out
    # tracked files whose content differs from the tag are saved before they are overwritten
    $tree = Invoke-NtisGit -Repo $Repo -GitArgs @('ls-tree', '-r', $toCommit)
    $paths = @(); $blobs = @()
    foreach ($line in ($tree.Out -split "`n")) { if ($line -match '^\d+ blob ([0-9a-f]+)\t(.+)$') { $blobs += $Matches[1]; $paths += $Matches[2] } }
    $existing = @(); $existingBlobs = @()
    for ($i = 0; $i -lt $paths.Count; $i++) { if (Test-Path -LiteralPath (Join-Path $Repo $paths[$i]) -PathType Leaf) { $existing += $paths[$i]; $existingBlobs += $blobs[$i] } }
    $saved = 0
    if ($existing.Count -gt 0) {
      $hh = Invoke-NtisGit -Repo $Repo -GitArgs @('hash-object', '--no-filters', '--stdin-paths') -StdIn (($existing -join "`n") + "`n") -TimeoutSec 300
      $hashes = @($hh.Out -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
      if ($hh.Code -ne 0 -or $hashes.Count -ne $existing.Count) { throw 'could not hash existing files for the conflict backup' }
      for ($i = 0; $i -lt $existing.Count; $i++) {
        if ($hashes[$i] -ne $existingBlobs[$i]) {
          $dst = Join-Path (Join-Path $backupDir 'zip-conflicts') $existing[$i]
          New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dst) | Out-Null
          Copy-Item -LiteralPath (Join-Path $Repo $existing[$i]) -Destination $dst -Force
          $saved++
        }
      }
    }
    Write-Host "[OK] $saved tracked file(s) differing from $target saved to backups\$ts\zip-conflicts"
    $r = Invoke-NtisGit -Repo $Repo -GitArgs @('reset', '--hard', $toCommit) -TimeoutSec 300; if ($r.Code -ne 0) { throw "git reset --hard failed: $($r.Err)" }
  } else {
    if ($dirtyCount -gt 0) {
      $patch = Invoke-NtisGit -Repo $Repo -GitArgs @('diff', 'HEAD', '--binary') -TimeoutSec 120
      Write-Utf8NoBom (Join-Path $backupDir 'tracked-changes.patch') ($patch.Out + "`n")
      Write-Host "[OK] $dirtyCount modified tracked file(s) saved as backups\$ts\tracked-changes.patch"
    }
    Write-Host '[..] git fetch --tags'
    $r = Invoke-NtisGit -Repo $Repo -GitArgs @('fetch', '--tags', '--force', $src) -TimeoutSec 600; if ($r.Code -ne 0) { throw "git fetch failed: $($r.Err)" }
    $r = Invoke-NtisGit -Repo $Repo -GitArgs @('rev-parse', "refs/tags/$target^{commit}"); if ($r.Code -ne 0) { throw "tag $target not found after fetch" }
    $toCommit = $r.Out
    $r = Invoke-NtisGit -Repo $Repo -GitArgs @('checkout', '-f', '--detach', $toCommit) -TimeoutSec 300; if ($r.Code -ne 0) { throw "git checkout failed: $($r.Err)" }
  }
  $r = Invoke-NtisGit -Repo $Repo -GitArgs @('rev-parse', 'HEAD')
  if ($r.Out -ne $toCommit) { throw "HEAD is $($r.Out), expected $toCommit" }
  $rec.toCommit = $toCommit; Save-Record
  Write-Host "[OK] checked out $target ($($toCommit.Substring(0, 8)))"

  $bad = @(Test-UserFilesUnchanged)
  if ($bad.Count -gt 0) { throw "protected file(s) changed by the checkout: $($bad -join ', ')" }

  # 4) npm ci, npm test
  Write-Host '[..] npm ci'
  $n = Invoke-NtisNpm -WorkDir $Repo -NpmArgs 'ci' -TimeoutSec $NpmTimeoutSec
  if ($n.Code -ne 0) { Write-Host $n.Tail; throw "npm ci failed (exit $($n.Code)$(if ($n.TimedOut) { ', timed out' }))" }
  Write-Host '[OK] npm ci'
  Write-Host '[..] npm test'
  $n = Invoke-NtisNpm -WorkDir $Repo -NpmArgs 'test' -TimeoutSec $NpmTimeoutSec
  $npmOk = ($n.Code -eq 0)
  if ($npmOk) { Write-Host '[OK] npm test' } else { Write-Host $n.Tail; Write-Host "[FAIL] npm test (exit $($n.Code)$(if ($n.TimedOut) { ', timed out' }))" -ForegroundColor Red }

  # 5) the new version must still accept this PC's config
  try { [void](Get-NtisConfig -ConfigPath $cfg.ConfigPath) } catch { $reasons += "the new version rejects this PC's local.json: $($_.Exception.Message)" }

  # 6) 07-test -Quick (skipped when npm test already failed)
  if ($npmOk -and $reasons.Count -eq 0) {
    $testDir = Join-Path $backupDir 'post-update-test'
    Write-Host '[..] 07-test -Quick (about 5-10 minutes)'
    $tc = Invoke-NtisChildScript -Script (Join-Path $PSScriptRoot '07-test.ps1') -ScriptArgs @('-ConfigPath', $cfg.ConfigPath, '-Quick', '-ReportDir', $testDir) -TimeoutSec $TestTimeoutSec
    $tf = Join-Path $testDir 'test-results.json'
    if (Test-Path -LiteralPath $tf) { $testsFile = $tf }
    Write-Host "[..] 07-test exit $tc"
    # a stack 07-test started itself is stopped by it; make sure nothing of ours is left before judging
    $left = $false
    foreach ($role in 'watchdog', 'gateway', 'llama') { if (Get-ServiceProcess -Role $role -Config $cfg) { $left = $true } }
    if ($left -and -not ($was.llama -or $was.gateway)) { [void](Invoke-NtisStop -Config $cfg -FlagExisted $flagExisted) }
  }

  # 7) decide with the OLD tooling snapshot
  $oa = @('outcome')
  if ($npmOk) { $oa += '--npm-ok' }
  if ($testsFile) { $oa += @('--tests', $testsFile) }
  if ($baselineFile) { $oa += @('--baseline', $baselineFile) }
  $d = Invoke-NtisReleaseCli -CliArgs $oa -Script $snapCli
  $verdict = $null
  try { $verdict = $d.Out | ConvertFrom-Json } catch { }
  if ($null -eq $verdict) { $reasons += "decision tool failed: $($d.Err)" }
  else { $reasons += @($verdict.reasons) }
  if ($testsFile) {
    try {
      $tj = Get-Content -LiteralPath $testsFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($tj.PSObject.Properties['quality'] -and $tj.quality -and $tj.quality.PSObject.Properties['gate']) {
        $g = $tj.quality.gate
        Write-Host ('[INFO] quality (recorded): evaluation schema {0}/{1} hanzi {2}; review schema {3}/{4} hanzi {5}' -f $g.evaluation.schemaOk, $g.evaluation.total, $g.evaluation.hanzi, $g.review.schemaOk, $g.review.total, $g.review.hanzi)
      }
    } catch { }
  }

  if ($reasons.Count -eq 0) {
    # 8) restore the pre-update state with the new version
    if (($was.llama -or $was.gateway -or $was.watchdog) -and -not $flagExisted) {
      $sa = @('-ConfigPath', $cfg.ConfigPath)
      if (-not $was.watchdog) { $sa += '-NoWatchdog' }
      Write-Host '[..] starting services again (05-start)'
      $sc = Invoke-NtisChildScript -Script (Join-Path $PSScriptRoot '05-start.ps1') -ScriptArgs $sa -TimeoutSec 600
      if ($sc -eq 3) { Write-Host '[WARN] GPU is in use by another program: the service stays stopped (the watchdog retries when it was running).' -ForegroundColor Yellow }
      elseif ($sc -ne 0) { $reasons += "05-start after the update failed (exit $sc)" }
    }
    $bad = @(Test-UserFilesUnchanged)
    if ($bad.Count -gt 0) { $reasons += "protected file(s) changed: $($bad -join ', ')" }
  }
  if ($reasons.Count -eq 0) { $updated = $true }
} catch {
  $reasons += $_.Exception.Message
}

if ($updated) {
  if ($rec.nodeModulesBackup -and (Test-Path -LiteralPath $rec.nodeModulesBackup)) {
    try { Remove-Item -LiteralPath $rec.nodeModulesBackup -Recurse -Force } catch { Write-Host "[WARN] could not remove $($rec.nodeModulesBackup): $($_.Exception.Message)" -ForegroundColor Yellow }
  }
  $rec.status = 'updated'; $rec.nodeModulesBackup = $null; $rec.finishedAt = (Get-Date).ToUniversalTime().ToString('o'); Save-Record
  Write-Host "[OK] updated: $curLabel -> $target"
  Write-Host ('[OK] local.json unchanged: sha256 {0}...; gateway .env and {1} secret file(s) unchanged' -f ($(if ($files['local.json'].sha256) { $files['local.json'].sha256.Substring(0, 12) } else { 'n/a (none)' })), $secretHashes.Count)
  Write-Host "[OK] rollback is available: deploy\windows\10-rollback.ps1 -To $ts"
  exit 0
}

# ---------------- failure: automatic rollback ----------------
Write-Host '[FAIL] update rejected:' -ForegroundColor Red
foreach ($x in $reasons) { Write-Host "  - $x" -ForegroundColor Red }
$rec.status = 'failed'; $rec.failureReasons = @($reasons); Save-Record
Write-Host '[..] rolling back automatically'
$env:NTIS_REPO_ROOT = $Repo
$rc = -9
try { $rc = Invoke-NtisChildScript -Script $snapRollback -ScriptArgs @('-Auto', '-To', $ts, '-ConfigPath', $cfg.ConfigPath) -TimeoutSec 1800 }
finally { Remove-Item Env:\NTIS_REPO_ROOT -ErrorAction SilentlyContinue }
if ($rc -eq 0) {
  Write-Host "[OK] rolled back to $curLabel. Backup kept: $backupDir" -ForegroundColor Yellow
  exit 4
}
Write-Host "[FAIL] rollback failed (exit $rc). The service may be stopped or in a mixed state. Manual recovery:" -ForegroundColor Red
Write-Host "  1) cd `"$Repo`""
if ($curCommit) { Write-Host "  2) git checkout -f $(if ($curBranch) { $curBranch } else { '--detach' }) ; git reset --hard $curCommit" }
else { Write-Host "  2) restore the files in $backupDir\zip-conflicts over the repo folder; rename .git to .git.old" }
Write-Host "  3) copy $backupDir\local.json back to $localJson  (and $backupDir\gateway.env to $gwEnv) if they differ"
if ($rec.nodeModulesBackup) { Write-Host "  4) delete node_modules, rename $($rec.nodeModulesBackup) to node_modules  (or run: npm ci)" } else { Write-Host '  4) npm ci' }
Write-Host '  5) deploy\windows\05-start.ps1'
Write-Host "  Details: $recordPath"
exit 5
