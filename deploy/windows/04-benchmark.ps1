<#
.SYNOPSIS
  Measure this PC's local AI speed and stability (benchmark-results.json).
.DESCRIPTION
  Runs scripts\benchmark-local.js against the service llama-server (direct) and the Gateway at concurrency 1 and 2
  (-Quick: concurrency 1 only, fewer requests) with the synthetic proposals in test\fixtures\proposals.
  Gateway levels above the Gateway's concurrency (MAX_CONCURRENT_REQUESTS = llama -np slots, e.g. 1 on the personal profile)
  are not measured and are listed in skippedLevels (skipped: above-slot-limit): extra requests only queue by design.
  Then it writes
  <dataDir>\reports\<yyyyMMdd-HHmmss>\benchmark-results.json (or -ReportDir).
  Ports, keys (secretsDir) and log paths come from config\local.json. The file contains numbers only: no prompt text,
  no responses, no keys.

  Stack lifecycle: if the service is not running, this script starts it with 05-start.ps1 -NoWatchdog, records
  "ownStack": true, and stops it again at the end with 06-stop.ps1 (only what it started). A service that was already
  running is reused and left running. While 03-optimize is running, or another program holds the GPU, it exits 3.

  benchmark-results.json (the evidence to bring back; the tunnel gate reads passed and finishedAt):
    schemaVersion  1
    startedAt, finishedAt   ISO 8601
    configProfile, llamaBuild (integer or null), modelFile (file name only)
    passed         true only when ALL of criteria are measured true
    criteria       levelsCompleted  every level completed at least one request
                   jsonSuccessOk    every level JSON success rate >= 0.9
                   noOom            0 "out of memory" lines in llama-server.err.log (unreadable log = false)
    mode, quick, ownStack, fixtures, gatewayInfo (includes maxConcurrent), skippedLevels
    levels[]       { summary: { mode direct|gateway, task, concurrency, requests, completed, p50LatencyMs, p95LatencyMs,
                     perRequestTpsAvg, aggregateTps, ppTpsAvg, tgTpsAvg, jsonSuccessRate, peakVramMiB, peakLlamaRamMiB,
                     oomCount, direct: ttftP50Ms/ttftP95Ms/failures, gateway: queueP50Ms/rate429/otherFailures },
                     raw: per-request numbers }
    cancellationRecovery, totalOomInLog, summary { directTgTpsC1, directPpTpsC1, p50LatencyMsC1, p95LatencyMsC1, rate429Max }
.PARAMETER Quick
  One level per mode, minimum requests (a few minutes).
.PARAMETER MaxMinutes
  Hard time cap for the measurement (default: 15 with -Quick, else 45). On hitting it the partial results are written with "truncated": true and
  passed=false.
.PARAMETER ReportDir
  Output folder (default: a NEW <dataDir>\reports\<timestamp>\).
.NOTES
  Exit codes: 0 passed, 1 failure or passed=false, 3 config missing / GPU yield / optimize in progress.
#>
param(
  [string]$ConfigPath,
  [switch]$Quick,
  [string]$ReportDir,
  [int]$MaxMinutes = 0
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

if ($ConfigPath -and -not [IO.Path]::IsPathRooted($ConfigPath)) { $ConfigPath = Join-Path (Get-Location).Path $ConfigPath }
if ($ReportDir -and -not [IO.Path]::IsPathRooted($ReportDir)) { $ReportDir = Join-Path (Get-Location).Path $ReportDir }

try {
  $cfg = Get-NtisConfig -ConfigPath $ConfigPath
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  if ($_.Exception.Message -like 'NOT_CONFIGURED*') { exit 3 }
  exit 1
}

$outDir = $null
$exitCode = 1
$startedAt = Get-Date
$own = $false
$flagExisted = $false
try {
  # 03-optimize owns the GPU while it runs: yield (same message as 05-start)
  if (Test-Path -LiteralPath (Get-OptimizeMarkerPath $cfg)) {
    if (Test-OptimizeActive -Config $cfg) {
      Write-Host '[SKIP] optimization in progress (03-optimize): run again when it finishes' -ForegroundColor Yellow
      exit 3
    }
  }
  $flagExisted = Test-Path -LiteralPath (Get-MaintenanceFlag $cfg)

  if (Test-NtisStackRunning -Config $cfg) {
    Write-Host '[OK] service already running: reusing it (it will be left running)'
  } else {
    $wd = Get-ServiceProcess -Role watchdog -Config $cfg
    if ($wd) { throw "watchdog is running (PID $($wd.Id)) but the service is not healthy: run deploy\windows\06-stop.ps1 first" }
    $own = $true   # from here on, whatever 05-start leaves running is ours to stop
    $sc = Invoke-NtisStart -Config $cfg
    if ($sc -eq 3) { exit 3 }
    if ($sc -ne 0) { throw "05-start.ps1 failed (exit $sc)" }
    if (-not (Test-NtisStackRunning -Config $cfg)) {
      if ($flagExisted) { throw 'service not started: maintenance.flag exists (run deploy\windows\06-stop.ps1 -Resume first, or remove it when maintenance is over)' }
      throw 'service did not become healthy after 05-start.ps1'
    }
    Write-Host '[OK] started the service for this run (it will be stopped at the end)'
  }

  $outDir = if ($ReportDir) { $ReportDir } else { Join-Path (Join-Path $cfg.dataDir 'reports') (Get-Date -Format 'yyyyMMdd-HHmmss') }
  New-Item -ItemType Directory -Force -Path $outDir | Out-Null
  $outFile = Join-Path $outDir 'benchmark-results.json'
  $build = Get-LlamaBuildNumber -Config $cfg

  $node = (Get-Command node -ErrorAction Stop).Source
  $js = Join-Path (Get-RepoRoot) 'scripts\benchmark-local.js'
  $na = @($js, 'all', '--config', $cfg.ConfigPath, '--out', $outFile, '--direct-levels', '1,2', '--gateway-levels', '1,2')
  if ($Quick) { $na += '--quick' }
  if ($MaxMinutes -gt 0) { $na += @('--max-minutes', "$MaxMinutes") }
  if ($own) { $na += '--own-stack' } else { $na += '--shared-stack' }
  if ($null -ne $build) { $na += @('--llama-build', "$build") }
  Write-Host "[..] benchmark running (results: $outFile)"
  & $node @na | Out-Host
  $nodeCode = $LASTEXITCODE

  $passed = $false
  if ($nodeCode -eq 0 -and (Test-Path -LiteralPath $outFile)) {
    $res = Get-Content -Raw -Encoding UTF8 -LiteralPath $outFile | ConvertFrom-Json
    $passed = [bool]$res.passed
    Write-Host ('[RESULT] passed={0} levelsCompleted={1} jsonSuccessOk={2} noOom={3}' -f $res.passed, $res.criteria.levelsCompleted, $res.criteria.jsonSuccessOk, $res.criteria.noOom)
  } else {
    Write-Host "[FAIL] benchmark did not produce results (node exit $nodeCode)" -ForegroundColor Red
    [void](Write-NtisFailureResult -Config $cfg -ReportDir $outDir -FileName 'benchmark-results.json' -StartedAt $startedAt -Reason "benchmark did not produce results (node exit $nodeCode)")
  }
  Write-Host "[OK] benchmark-results.json: $outFile"
  if ($passed) { $exitCode = 0 }
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  $exitCode = 1
  [void](Write-NtisFailureResult -Config $cfg -ReportDir $(if ($outDir) { $outDir } else { $ReportDir }) -FileName 'benchmark-results.json' -StartedAt $startedAt -Reason $_.Exception.Message)
} finally {
  if ($own) {
    Write-Host '[..] stopping the service this run started'
    [void](Invoke-NtisStop -Config $cfg -FlagExisted $flagExisted)
  }
}
exit $exitCode
