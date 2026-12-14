<#
.SYNOPSIS
  Build a release ZIP of a tag with `git archive` (tracked files only), then scan its contents for secrets.
.DESCRIPTION
  git archive --format=zip <tag>  ->  <dataDir>\packages\ntis-helper-<tag>.partial
  The archive is extracted to a temporary folder under the data dir and scanned (deploy/lib/secret-scan.js): API key
  patterns (gsk_, sk-or-, sk-, hf_, ghp_, JWT, labelled 32+ character secrets), any .env file (not .env.example), .gguf
  files, config\local.json and node_modules\. The temporary folder is always deleted.
  Clean: the partial file becomes ntis-helper-<tag>.zip. Not clean: the partial file is deleted, findings are printed as
  file:line:kind (never the secret) and the script exits 4.
  A RELEASE-TAG.txt (the tag name) is added to the ZIP so a ZIP install can tell its version to 08-update.
.PARAMETER Tag
  Release tag to package (default: the newest vYYYYMMDD.n tag of the repository).
.PARAMETER Repo
  Repository to archive from (a normal or bare repository; default: this checkout).
.PARAMETER OutDir
  Output folder (default: <dataDir>\packages).
.NOTES
  Exit codes: 0 ZIP written, 1 error, 4 secrets found (no ZIP).
#>
param(
  [string]$Tag,
  [string]$Repo,
  [string]$ConfigPath,
  [string]$OutDir
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

function Stop-Package([string]$Message, [int]$Code = 1) { Write-Host "[FAIL] $Message" -ForegroundColor Red; exit $Code }

if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Stop-Package 'git is not installed' }
if (-not $Repo) { $Repo = Get-RepoRoot }
if (-not (Test-Path -LiteralPath $Repo)) { Stop-Package "repository not found: $Repo" }

$dataDir = Join-Path $env:USERPROFILE 'NTISHelper'
try { $dataDir = (Get-NtisConfig -ConfigPath $ConfigPath).dataDir } catch { Write-Host "[INFO] no usable config ($($_.Exception.Message)); using $dataDir" }
if (-not $OutDir) { $OutDir = Join-Path $dataDir 'packages' }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$r = Invoke-NtisGit -Repo $Repo -GitArgs @('tag', '--list')
if ($r.Code -ne 0) { Stop-Package "cannot list tags in ${Repo}: $($r.Err)" }
$tags = @($r.Out -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
if (-not $Tag) {
  $p = Invoke-NtisReleaseCli -CliArgs @('plan') -StdIn (ConvertTo-Json -Compress -InputObject @{ tags = @($tags); currentTag = $null })
  if ($p.Code -ne 0) { Stop-Package "release-cli failed: $($p.Err)" }
  $Tag = ($p.Out | ConvertFrom-Json).latestTag
  if (-not $Tag) { Stop-Package "no release tag (vYYYYMMDD.n) in $Repo" }
}
if ($Tag -notmatch '^v\d{8}\.\d+$') { Stop-Package "tag must look like v20261214.1 (got '$Tag')" }
$r = Invoke-NtisGit -Repo $Repo -GitArgs @('rev-parse', '--verify', '--quiet', "refs/tags/$Tag^{commit}")
if ($r.Code -ne 0) { Stop-Package "tag $Tag not found in $Repo" }
Write-Host "[..] packaging $Tag ($($r.Out.Substring(0, 8)))"

$partial = Join-Path $OutDir "ntis-helper-$Tag.partial"
$final = Join-Path $OutDir "ntis-helper-$Tag.zip"
$work = Join-Path (Join-Path $dataDir 'tmp') ('pkgscan-' + [Guid]::NewGuid().ToString('N'))
$tagDir = Join-Path $work 'tagfile'
$extract = Join-Path $work 'extract'
try {
  New-Item -ItemType Directory -Force -Path $tagDir, $extract | Out-Null
  $tagFile = Join-Path $tagDir 'RELEASE-TAG.txt'
  Write-Utf8NoBom $tagFile "$Tag`n"
  Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue
  $r = Invoke-NtisGit -Repo $Repo -GitArgs @('archive', '--format=zip', "--add-file=$tagFile", '-o', $partial, $Tag) -TimeoutSec 300
  if ($r.Code -ne 0) { throw "git archive failed: $($r.Err)" }

  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($partial, $extract)
  $s = Invoke-NtisReleaseCli -CliArgs @('scan', '--root', $extract)
  if ($s.Code -eq 0) {
    Move-Item -LiteralPath $partial -Destination $final -Force
    $sz = [Math]::Round((Get-Item -LiteralPath $final).Length / 1KB)
    Write-Host "[OK] secret scan clean. Package: $final ($sz KB, sha256 $(Get-NtisFileSha256 -Path $final))"
    exit 0
  }
  Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue
  if ($s.Code -ne 4) { throw "secret scan failed to run (exit $($s.Code)): $($s.Err)" }
  Write-Host "[FAIL] secret scan found problems in $Tag; no ZIP was written:" -ForegroundColor Red
  $found = ConvertFrom-Json -InputObject $s.Out
  foreach ($f in $found) { Write-Host ("  {0}:{1}  {2}" -f $f.file, $f.line, $f.kind) -ForegroundColor Red }
  exit 4
} catch {
  Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue
  Stop-Package $_.Exception.Message 1
} finally {
  if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}
