<#
.SYNOPSIS
  Build migration-report.md and the redacted bundle ZIP to bring back to the lab.
.DESCRIPTION
  Calls `node deploy\cli.js report` (deploy\lib\report.js), which
    - writes <ReportDir>\migration-report.md (only values that were actually read; "missing" = not-run marker),
    - stages ONLY redacted *.json / *.md copies (diagnostics.json becomes diagnostics.redacted.json) and refuses
      (exit 6, no ZIP) if any staged file still holds a home path, a long token or the exact content of a secrets file.
  This script then zips the staged files with Compress-Archive into <reports>\<ReportDir leaf>-bundle.zip.
  Never included: raw diagnostics.json, *.log, key/secret files, config files.
.PARAMETER ReportDir
  A report folder (e.g. one setup run). Only this folder is read. Without it, a NEW <dataDir>\reports\<timestamp>\ folder
  is created and the newest result of each kind across <dataDir>\reports\* is used.
.PARAMETER ConfigPath
  config\local.json (default: repo config\local.json).
  Exit codes: 0 done, 1 failure, 3 config missing, 6 bundle refused (secret or home path survived redaction).
#>
param(
  [string]$ReportDir,
  [string]$ConfigPath
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

if (-not $ConfigPath) { $ConfigPath = Get-DefaultConfigPath }
if (-not [IO.Path]::IsPathRooted($ConfigPath)) { $ConfigPath = Join-Path (Get-Location).Path $ConfigPath }
if ($ReportDir -and -not [IO.Path]::IsPathRooted($ReportDir)) { $ReportDir = Join-Path (Get-Location).Path $ReportDir }

$stage = Join-Path ([IO.Path]::GetTempPath()) ('ntis-bundle-' + [Guid]::NewGuid().ToString('N'))
try {
  $cliArgs = @('report', '--config', $ConfigPath, '--stage-dir', $stage)
  if ($ReportDir) { $cliArgs += @('--report-dir', $ReportDir) }
  $r = Invoke-NtisCli -CliArgs $cliArgs
  if ($r.Code -eq 6) {
    Write-Host "[REFUSED] bundle not created: $($r.Err)" -ForegroundColor Red
    Write-Host 'A secret or a home path survived redaction in a staged file. Nothing was zipped.' -ForegroundColor Red
    exit 6
  }
  if ($r.Code -eq 3) { Write-Host "[FAIL] config missing: $($r.Err)" -ForegroundColor Red; exit 3 }
  if ($r.Code -ne 0) { Write-Host "[FAIL] report failed (exit $($r.Code)): $($r.Err)" -ForegroundColor Red; exit 1 }
  $info = $r.Out | ConvertFrom-Json

  $dir = [IO.Path]::GetFullPath([string]$info.reportDir).TrimEnd('\')
  $zip = Join-Path (Split-Path -Parent $dir) ([string]$info.bundleName)
  if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
  Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force

  # verify what actually went in: flat json/md only, never the raw diagnostics
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $za = [System.IO.Compression.ZipFile]::OpenRead($zip)
  try { $names = @($za.Entries | ForEach-Object { $_.FullName }) } finally { $za.Dispose() }
  $bad = @($names | Where-Object { $_ -notmatch '^[^\\/]+\.(json|md)$' -or $_ -ieq 'diagnostics.json' })
  if ($bad.Count -gt 0) {
    Remove-Item -LiteralPath $zip -Force
    Write-Host "[REFUSED] unexpected ZIP entries, bundle deleted: $($bad -join ', ')" -ForegroundColor Red
    exit 6
  }
  Write-Host "[OK] report: $($info.reportFile)"
  Write-Host "[OK] bundle: $zip"
  foreach ($n in $names) { Write-Host "       $n" }
  exit 0
} catch {
  Write-Host "[FAIL] make-report: $($_.Exception.Message)" -ForegroundColor Red
  exit 1
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
}
