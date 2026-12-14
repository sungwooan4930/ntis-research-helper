<#
.SYNOPSIS
  Install dependencies for the NTIS helper local AI service (Node.js >= 18, git, npm packages).
.DESCRIPTION
  Checks node (>= 18), git and npm. Missing node/git can be installed with winget (Y/N prompt,
  default N). Then runs `npm ci` at the repo root (local-gateway uses the root node_modules; it has
  no dependencies of its own) and prints a summary.
  -Yes accepts only safe prompts (npm ci). winget installs ALWAYS need an explicit Y.
  -AllowDownload auto-accepts winget installs and is for automated tests only.
  -SkipNpmCi skips `npm ci` (tests). Exit code: 0 ready, 1 something is missing or failed.
#>
param(
  [string]$ConfigPath,
  [switch]$Yes,
  [switch]$AllowDownload,
  [switch]$SkipNpmCi
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'lib\common.ps1')
$repoRoot = Get-RepoRoot
$summary = New-Object System.Collections.ArrayList

function Add-Summary([string]$Status, [string]$Text) {
  [void]$summary.Add(('[{0}] {1}' -f $Status, $Text))
}

function Get-NodeInfo {
  $c = Get-Command node -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $c) { return @{ found = $false; ok = $false; version = $null } }
  $x = Invoke-ExeCapture -File $c.Source -ArgString '--version' -TimeoutSec 15
  $ver = $null
  if ($x.ok) { $ver = ($x.text -split "`r?`n")[0].Trim() }
  $major = 0
  if ($ver -and $ver -match '^v?(\d+)\.') { $major = [int]$Matches[1] }
  return @{ found = $true; ok = ($major -ge 18); version = $ver }
}

function Install-WithWinget([string]$Id, [string]$Label) {
  $winget = Get-Command winget -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $winget) {
    Write-Host "[WARN] winget not found. Install $Label manually, then run this script again."
    return $false
  }
  $q = "Install $Label with winget now (winget install --id $Id)? This downloads software and may ask for admin approval."
  if (-not (Confirm-Ntis -Question $q -Kind restricted -Yes:$Yes -AllowDownload:$AllowDownload)) {
    Write-Host "[SKIP] $Label not installed (declined)."
    return $false
  }
  & $winget.Source install --id $Id -e --accept-package-agreements --accept-source-agreements
  $code = $LASTEXITCODE
  Update-SessionPath
  if ($code -ne 0) { Write-Host "[WARN] winget exited with code $code" }
  return $true
}

Write-Host '== NTIS helper: install dependencies =='
Write-Host "Repo: $repoRoot"

# ---- node ----
$node = Get-NodeInfo
if (-not $node.ok) {
  if ($node.found) { Write-Host "[WARN] node $($node.version) is older than 18." } else { Write-Host '[WARN] node not found.' }
  if (Install-WithWinget -Id 'OpenJS.NodeJS.LTS' -Label 'Node.js LTS') { $node = Get-NodeInfo }
}
if ($node.ok) { Add-Summary 'OK' "node $($node.version)" }
elseif ($node.found) { Add-Summary 'FAIL' "node $($node.version) (need >= 18). If you just installed it, open a new terminal and run this script again." }
else { Add-Summary 'FAIL' 'node not found. If you just installed it, open a new terminal and run this script again.' }

# ---- git ----
$git = Get-Command git -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $git) {
  Write-Host '[WARN] git not found.'
  if (Install-WithWinget -Id 'Git.Git' -Label 'Git') { $git = Get-Command git -ErrorAction SilentlyContinue | Select-Object -First 1 }
}
if ($git) {
  $gv = Invoke-ExeCapture -File $git.Source -ArgString '--version' -TimeoutSec 15
  Add-Summary 'OK' ("git " + ($gv.text -replace '^git version\s*', ''))
} else {
  Add-Summary 'FAIL' 'git not found. If you just installed it, open a new terminal and run this script again.'
}

# ---- npm ----
$npm = Get-Command npm.cmd -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $npm) { $npm = Get-Command npm -ErrorAction SilentlyContinue | Select-Object -First 1 }
if ($npm) { Add-Summary 'OK' "npm ($($npm.Source))" } else { Add-Summary 'FAIL' 'npm not found (it ships with Node.js).' }

# ---- npm ci (repo root) ----
$ready = $node.ok -and $npm
if (-not $ready) {
  Add-Summary 'SKIP' 'npm ci (node/npm not ready)'
} elseif ($SkipNpmCi) {
  Add-Summary 'SKIP' 'npm ci (-SkipNpmCi)'
} elseif (-not (Test-Path (Join-Path $repoRoot 'package-lock.json'))) {
  Add-Summary 'FAIL' 'package-lock.json missing at repo root; cannot run npm ci'
} else {
  if (Confirm-Ntis -Question 'Run "npm ci" at the repo root (reinstalls node_modules from package-lock.json)?' -Kind safe -Yes:$Yes) {
    Push-Location $repoRoot
    try {
      & $npm.Source ci --no-audit --no-fund
      $code = $LASTEXITCODE
    } finally { Pop-Location }
    if ($code -eq 0) { Add-Summary 'OK' 'npm ci at repo root' } else { Add-Summary 'FAIL' "npm ci exited with code $code" }
  } else {
    Add-Summary 'SKIP' 'npm ci (declined)'
  }
}

# ---- local-gateway dependencies ----
# local-gateway has no package.json dependencies; it requires express/dotenv from the repo-root node_modules.
if ($node.ok) {
  $gwPkg = Join-Path $repoRoot 'local-gateway\package.json'
  $own = $false
  if (Test-Path $gwPkg) {
    try { $pj = Get-Content -Raw -Encoding UTF8 $gwPkg | ConvertFrom-Json; $own = [bool]($pj.PSObject.Properties.Name -contains 'dependencies') } catch { $own = $false }
  }
  if ($own) { Add-Summary 'WARN' 'local-gateway/package.json declares its own dependencies; run npm ci there too (not automated)' }
  $nodeExe = (Get-Command node).Source
  $gwDir = Join-Path $repoRoot 'local-gateway'
  $chk = Invoke-ExeCapture -File $nodeExe -ArgString ('-e "for (const m of [''express'',''dotenv'']) require.resolve(m, { paths: [process.argv[1]] })" "' + $gwDir + '"') -TimeoutSec 20
  if ($chk.ok -and $chk.exitCode -eq 0) { Add-Summary 'OK' 'local-gateway can resolve express and dotenv (shared root node_modules)' }
  else { Add-Summary 'FAIL' 'local-gateway cannot resolve express/dotenv; npm ci at repo root must succeed first' }
}

Write-Host ''
Write-Host '== Summary =='
$summary | ForEach-Object { Write-Host $_ }
$failed = @($summary | Where-Object { $_ -like '`[FAIL`]*' })
if ($failed.Count -gt 0) {
  Write-Host ''
  Write-Host 'Not ready. Fix the items marked FAIL, then run 01-install.ps1 again.'
  exit 1
}
Write-Host ''
Write-Host 'Ready. Next: 02-configure.ps1'
exit 0
