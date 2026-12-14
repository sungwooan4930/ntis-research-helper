<#
.SYNOPSIS
  Lab only: create the local release tag vYYYYMMDD.n after the tests pass. Never pushes.
.DESCRIPTION
  Checks that (1) there are no changes to tracked files, (2) HEAD is not already a release tag, (3) npm test passes, then
  creates the annotated tag vYYYYMMDD.n (n = next free number for the date) LOCALLY and prints the push command.
  Pushing is a separate, deliberate step: git push origin <tag>
.PARAMETER Date
  YYYYMMDD (default: today). Mainly for tests.
.NOTES
  Exit codes: 0 tag created, 1 refused / error.
#>
param([string]$Date, [int]$NpmTimeoutSec = 900)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\deploy\windows\lib\common.ps1')
$Repo = Get-RepoRoot
function Stop-Tag([string]$m) { Write-Host "[FAIL] $m" -ForegroundColor Red; exit 1 }

if (-not (Get-Command git -ErrorAction SilentlyContinue)) { Stop-Tag 'git is not installed' }
if (-not $Date) { $Date = Get-Date -Format 'yyyyMMdd' }
$r = Invoke-NtisGit -Repo $Repo -GitArgs @('status', '--porcelain', '--untracked-files=no')
if ($r.Code -ne 0) { Stop-Tag "git status failed: $($r.Err)" }
if ($r.Out) { Stop-Tag "tracked files have uncommitted changes; commit or stash them first:`n$($r.Out)" }
$r = Invoke-NtisGit -Repo $Repo -GitArgs @('tag', '--list')
$tags = @(); if ($r.Code -eq 0 -and $r.Out) { $tags = @($r.Out -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
$r = Invoke-NtisGit -Repo $Repo -GitArgs @('tag', '--points-at', 'HEAD')
$onHead = @($r.Out -split "`n" | Where-Object { $_ -match '^v\d{8}\.\d+$' })
if ($onHead.Count -gt 0) { Stop-Tag "HEAD is already tagged $($onHead -join ', '): nothing to do" }

Write-Host '[..] npm test'
$n = Invoke-NtisNpm -WorkDir $Repo -NpmArgs 'test' -TimeoutSec $NpmTimeoutSec
if ($n.Code -ne 0) { Write-Host $n.Failed; Write-Host $n.Tail; Stop-Tag "npm test failed (exit $($n.Code)): no tag created" }
Write-Host '[OK] npm test passed'

$nt = Invoke-NtisReleaseCli -CliArgs @('next-tag') -StdIn (ConvertTo-Json -Compress -InputObject @{ tags = @($tags); date = $Date })
if ($nt.Code -ne 0) { Stop-Tag "cannot compute the tag: $($nt.Err)" }
$tag = $nt.Out.Trim()
$r = Invoke-NtisGit -Repo $Repo -GitArgs @('tag', '-a', $tag, '-m', "NTIS local AI release $tag")
if ($r.Code -ne 0) { Stop-Tag "git tag failed: $($r.Err)" }
Write-Host "[OK] local tag created: $tag"
Write-Host 'Not pushed. When you are satisfied, push it yourself:'
Write-Host "  git push origin $tag"
exit 0
