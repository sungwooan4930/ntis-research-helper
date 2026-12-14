<#
.SYNOPSIS
  Find the best llama-server settings for THIS PC by measuring candidates (context x KV type, then ub / n-cpu-moe / slots).
.DESCRIPTION
  Each candidate: start llama-server directly with the candidate arguments (local.json is NOT edited per candidate),
  wait for /health (max 10 min), start the Gateway with the same key injection as 05-start, send ONE evaluation and
  ONE review request (synthetic proposals in test/fixtures/proposals), sample RAM / pagefile / VRAM once per interval
  during the window, then stop both by PID. Results are appended to <dataDir>\state\optimize-<runid>.json after every
  candidate (atomic write), so an interrupted run continues with -Resume.

  Exclusion: load failure/OOM, available RAM < 2048 MiB in >= 50% of samples, pagefile growth > 512 MiB,
  invalid JSON / non-200 (evaluation or review). A Gateway 413 is a context finding (context-too-small-for-review).
  Page-in speed alone is never a reason (Engram lazy mmap).
  Selection: tier is decided by the per-request context the Gateway reports (/health nCtx), not by -c.
  16K tier first (lowest review latency), else 8K, else NONE (no recommendation).

  Needs the service stopped first (06-stop.ps1): it refuses to run beside a running service or watchdog, and refuses
  to start (exit 3) while another program holds the GPU. It never stops processes it did not start.
.PARAMETER Quick
  Stage 1 with q8_0 KV only, no stage 2.
.PARAMETER MaxMinutes
  Soft budget, checked between candidates (partial results are kept, "truncated": true). A candidate in progress is
  only aborted at MaxMinutes + 15.
.PARAMETER Resume
  Continue the latest unfinished run (same -ModelPath family) and skip candidates already measured.
.PARAMETER ModelPath
  Run the same procedure for another GGUF (e.g. a smaller model when tier is NONE). Separate run id (suffixed with the
  model name); never applied automatically.
.PARAMETER ReportDir
  Folder for recommended-config.json (default: a NEW <dataDir>\reports\<timestamp>\ folder; never an existing bundle).
.PARAMETER Apply
  Explicit opt-in for scripted use: write the recommended overrides into local.json (backup first) without asking.
  Without it the question is asked as a restricted prompt that -Yes does not answer.
.PARAMETER Yes
  Accepted for wrapper compatibility. It does NOT apply the setting.
.NOTES
  Exit codes: 0 done (recommendation written), 1 failure, 3 config missing or GPU yield, 4 finished but no candidate passed (NONE).
#>
param(
  [string]$ConfigPath,
  [switch]$Quick,
  [int]$MaxMinutes = 120,
  [switch]$Resume,
  [string]$ModelPath,
  [string]$ReportDir,
  [switch]$Apply,
  [switch]$Yes,
  [int]$LoadWaitSec = 600
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

$OptJs = Join-Path (Get-RepoRoot) 'deploy\lib\optimize.js'
function Invoke-Opt {
  param([string[]]$OptArgs, [string]$StdIn = $null, [int]$TimeoutSec = 0)
  return (Invoke-NtisCli -CliArgs $OptArgs -StdIn $StdIn -Script $OptJs -TimeoutSec $TimeoutSec)
}
function Get-Prop($Obj, [string]$Name) {
  $pr = $Obj.PSObject.Properties[$Name]
  if ($pr) { return $pr.Value }
  return $null
}
function ConvertTo-ArgString([string[]]$Args_) {
  ($Args_ | ForEach-Object { if ($_ -match '[\s"]' -or $_ -eq '') { '"' + ($_ -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"' } else { $_ } }) -join ' '
}

try {
  $cfg = Get-NtisConfig -ConfigPath $ConfigPath
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  if ($_.Exception.Message -like 'NOT_CONFIGURED*') { exit 3 }
  exit 1
}

$script:ExitCode = 0
$mutex = $null
$held = $false
$ownerFile = $null
$tmpCfgPath = $null
$runCfg = $cfg
$started = Get-Date
try {
  if ($MaxMinutes -lt 1) { throw 'MaxMinutes must be >= 1' }
  $HardMinutes = $MaxMinutes + 15
  $RunDir = Get-RunDir $cfg
  $LogDir = Get-LogDir $cfg
  $StateDir = Join-Path $cfg.dataDir 'state'
  New-Item -ItemType Directory -Force -Path $RunDir, $LogDir, $StateDir | Out-Null
  $ownerFile = Join-Path $RunDir 'optimize.owner'

  if (-not (Test-Path -LiteralPath $cfg.llamaServerPath)) { throw "llama-server not found: $($cfg.llamaServerPath)" }
  $modelUsed = $cfg.modelPath
  $suffix = ''
  if ($ModelPath) {
    if (-not (Test-Path -LiteralPath $ModelPath)) { throw "ModelPath not found: $ModelPath" }
    $modelUsed = (Resolve-Path -LiteralPath $ModelPath).Path
    $suffix = ([IO.Path]::GetFileNameWithoutExtension($modelUsed) -replace '[^A-Za-z0-9._-]', '_')
    if ($suffix.Length -gt 60) { $suffix = $suffix.Substring(0, 60) }
  }
  if (-not (Test-Path -LiteralPath $modelUsed)) { throw "model not found: $modelUsed" }
  $modelFile = [IO.Path]::GetFileName($modelUsed)

  # one optimize at a time (and never beside a 05-start in progress)
  $mutex = New-Object System.Threading.Mutex($false, 'Global\NTISHelper-start')
  try { $held = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $held = $true }
  if (-not $held) { throw 'another 05-start / 03-optimize is running (mutex busy)' }

  # With the mutex held, an owner marker can only be left by a killed earlier optimize: its llama/gateway are ours to clean up.
  $wd = Get-ServiceProcess -Role watchdog -Config $cfg
  if ($wd) { throw "watchdog is running (PID $($wd.Id)): run deploy\windows\06-stop.ps1 first, then 06-stop.ps1 -Resume after optimizing" }
  if (Test-Path -LiteralPath $ownerFile) {
    if (Test-OptimizeActive -Config $cfg) { throw 'another 03-optimize is running (owner marker alive)' }
    Stop-OptimizeLeftovers -Config $cfg   # only the PIDs recorded by the dead optimize, CommandLine verified
  } else {
    foreach ($role in 'gateway', 'llama') {
      $sp = Get-ServiceProcess -Role $role -Config $cfg
      if ($sp) { throw "$role is running (PID $($sp.Id)) and was not started by optimize: run deploy\windows\06-stop.ps1 first" }
    }
  }

  $gpu = Test-GpuAvailable -Config $cfg
  $freeLabel = if ($null -ne $gpu.freeVramMib) { "$($gpu.freeVramMib) MiB" } else { 'unknown (no nvidia-smi)' }
  Write-Host ("[..] free GPU memory at start: {0} (yield threshold minFreeVramMib {1} MiB)" -f $freeLabel, [int]$cfg.effective.minFreeVramMib)
  if (-not $gpu.ok) {
    Write-GpuYieldMessage -Gpu $gpu -Config $cfg
    throw 'GPU_YIELD'
  }

  # llama build (recorded in the result)
  $llamaBuild = $null
  $vr = Invoke-ExeCapture -File $cfg.llamaServerPath -ArgString '--version' -TimeoutSec 60
  if ($vr.ok -and $vr.text -match '\(build\s+(\d+)') { $llamaBuild = [int]$Matches[1] }

  $iv = Invoke-Opt -OptArgs @('interval')
  if ($iv.Code -ne 0) { throw "sampler calibration failed: $($iv.Err)" }
  $interval = ($iv.Out | ConvertFrom-Json)
  Write-Host ("[..] sampler interval {0} ms (one sample spawn costs about {1} ms)" -f $interval.intervalMs, $interval.spawnCostMs)

  $runId = (Get-Date -Format 'yyyyMMdd-HHmmss')
  if ($suffix) { $runId = "$runId-$suffix" }
  $beginArgs = @('begin', '--config', $cfg.ConfigPath, '--model-path', $modelUsed, '--state-dir', $StateDir, '--run-id', $runId, '--interval-ms', "$($interval.intervalMs)")
  if ($suffix) { $beginArgs += @('--suffix', $suffix) }
  if ($Quick) { $beginArgs += '--quick' }
  if ($null -ne $llamaBuild) { $beginArgs += @('--llama-build', "$llamaBuild") }
  if ($Resume) { $beginArgs += '--resume' }
  # I4: the free VRAM seen now goes into the state file and recommended-config.json (evidence for the minFreeVramMib threshold)
  $beginArgs += @('--free-vram-mib', $(if ($null -ne $gpu.freeVramMib) { "$($gpu.freeVramMib)" } else { 'null' }), '--min-free-vram-mib', "$([int]$cfg.effective.minFreeVramMib)")
  $b = Invoke-Opt -OptArgs $beginArgs
  if ($b.Code -ne 0) { throw "begin failed: $($b.Err)" }
  $run = $b.Out | ConvertFrom-Json
  $runId = $run.runId
  $StateFile = $run.file
  $quickRun = [bool]$run.quick
  if ($Resume -and $run.PSObject.Properties['resumeRejected'] -and $run.resumeRejected) {
    Write-Host ("[WARN] not resuming run {0}: it was measured with a different {1}. Starting a new run." -f $run.resumeRejected.runId, (@($run.resumeRejected.mismatch) -join ', ')) -ForegroundColor Yellow
  }
  if ($run.resumed) { Write-Host "[OK] resuming run $runId ($($run.measured) candidate(s) already measured)" }
  else { Write-Host "[OK] new run $runId" }
  Write-Host "     state: $StateFile"

  # another model: same config with only modelPath replaced (the CLI builds llama arguments from a config file)
  if ($ModelPath) {
    $tmpCfgPath = Join-Path $StateDir "optimize-$runId.config.json"
    $mc = Invoke-Opt -OptArgs @('model-config', '--config-file', $cfg.ConfigPath, '--model-path', $modelUsed, '--out', $tmpCfgPath)
    if ($mc.Code -ne 0) { throw "model-config failed: $($mc.Err)" }
    $runCfg = Get-NtisConfig -ConfigPath $tmpCfgPath
  }

  Write-OptimizeMarker -Config $cfg -RunId $runId
  $LlamaHealth = "http://127.0.0.1:$($cfg.servicePorts.llama)/health"
  $GwHealth = "http://127.0.0.1:$($cfg.servicePorts.gateway)/health"
  $truncated = $false
  $truncReason = $null

  function Stop-Candidate {
    [void](Stop-NtisRole -Role gateway -Config $runCfg)
    [void](Stop-NtisRole -Role llama -Config $runCfg)
    Write-OptimizeMarker -Config $cfg -RunId $runId
    Start-Sleep -Seconds 3   # let the driver release VRAM before the next load
  }

  function Save-LlamaTail([string]$CandidateId) {
    # model-loading output only (called for load failures before any request was sent)
    $errLog = Join-Path $LogDir 'optimize-llama.err.log'
    $dest = Join-Path $LogDir "optimize-$runId-$CandidateId.log"
    if (Test-Path -LiteralPath $errLog) { Get-Content -LiteralPath $errLog -Tail 40 -ErrorAction SilentlyContinue | Set-Content -LiteralPath $dest -Encoding UTF8 }
    return $dest
  }

  # One candidate -> result recorded to the state file. Returns $false when the run must stop (hard cap / GPU yield).
  function Measure-Candidate($c) {
    $cid = $c.id
    $elapsedMin = ((Get-Date) - $started).TotalMinutes
    $remainHardSec = [int](($HardMinutes - $elapsedMin) * 60)
    if ($remainHardSec -lt 60) { $script:truncReason = 'hard-cap'; return $false }

    # GPU free? (the previous llama may still be releasing VRAM)
    $g = $null
    for ($i = 0; $i -lt 10; $i++) {
      $g = Test-GpuAvailable -Config $runCfg
      if ($g.ok -or $g.reason -eq 'FOREIGN_LLAMA') { break }
      Start-Sleep -Seconds 2
    }
    if (-not $g.ok) { Write-GpuYieldMessage -Gpu $g -Config $runCfg; $script:ExitCode = 3; $script:truncReason = 'gpu-yield'; return $false }

    $ovObj = [ordered]@{ ctx = [int]$c.ctx; ctk = $c.kv; ctv = $c.kv; ub = [int]$c.ub; nCpuMoe = $c.nCpuMoe; parallel = $c.parallel }
    $ovJson = $ovObj | ConvertTo-Json -Compress
    $candJson = $c | ConvertTo-Json -Compress
    Write-Host ("[..] {0}: ctx {1} kv {2} ub {3} n-cpu-moe {4} np {5}" -f $cid, $c.ctx, $c.kv, $c.ub, $c.nCpuMoe, $c.parallel)

    $pf = Invoke-Opt -OptArgs @('pagefile') -TimeoutSec 60
    $pfBefore = 'null'
    if ($pf.Code -eq 0) { $pv = ($pf.Out | ConvertFrom-Json).pagefileUsedMib; if ($null -ne $pv) { $pfBefore = "$pv" } }

    $launch = Get-LlamaLaunch -Config $runCfg -OverrideJson $ovJson
    $outLog = Join-Path $LogDir 'optimize-llama.out.log'
    $errLog = Join-Path $LogDir 'optimize-llama.err.log'
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process -FilePath $launch.exe -ArgumentList (ConvertTo-ArgString $launch.args) -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput $outLog -RedirectStandardError $errLog
    $null = $p.Handle   # keep the handle so ExitCode is readable after exit
    Set-Content -Path (Join-Path $RunDir 'llama.pid') -Value $p.Id -Encoding ascii
    Write-OptimizeMarker -Config $cfg -RunId $runId -LlamaPid $p.Id

    $healthy = $false
    $failWhy = $null
    $hardAbort = $false
    while ($true) {
      if (Test-Url $LlamaHealth) { $healthy = $true; break }
      if ($p.HasExited) { $failWhy = "exited (code $($p.ExitCode)) before /health"; break }
      if ($sw.Elapsed.TotalSeconds -ge $LoadWaitSec) { $failWhy = "/health not ok within ${LoadWaitSec}s"; break }
      if ($sw.Elapsed.TotalSeconds -ge ($remainHardSec - 30)) { $failWhy = 'hard cap reached while loading'; $script:truncReason = 'hard-cap'; $hardAbort = $true; break }
      Start-Sleep -Seconds 2
    }
    $loadMs = [int]$sw.Elapsed.TotalMilliseconds

    if (-not $healthy) {
      $logFile = Save-LlamaTail $cid
      Stop-Candidate
      $fail = @{ candidate = $c; loadFailed = $true; aborted = $hardAbort; failReason = $failWhy; loadMs = $loadMs; diagnosticLog = (Split-Path -Leaf $logFile) } | ConvertTo-Json -Depth 6 -Compress
      [void](Invoke-Opt -OptArgs @('record', '--state', $StateFile) -StdIn $fail)
      Write-Host "     [EXCLUDED] load-failed: $failWhy (last lines: $logFile)" -ForegroundColor Yellow
      return (-not $script:truncReason)
    }

    # per-task timeout 240 s so a cold first request is measured instead of failing at the production 30/55 s limits
    $g2 = Start-NtisGateway -Config $runCfg -LogPrefix 'optimize-gateway' -LlamaArgs @($launch.args) -TaskTimeoutMs 240000
    Write-OptimizeMarker -Config $cfg -RunId $runId -LlamaPid $p.Id -GatewayPid $g2.Id
    if (-not (Wait-Url $GwHealth 30)) { Stop-Candidate; throw 'Gateway /health not ok (logs\optimize-gateway.err.log)' }

    $remainHardSec = [int](($HardMinutes - ((Get-Date) - $started).TotalMinutes) * 60)
    $m = Invoke-Opt -TimeoutSec ([Math]::Max(60, $remainHardSec)) -OptArgs @('measure', '--gateway-port', "$($cfg.servicePorts.gateway)",
      '--secrets-dir', $cfg.secretsDir, '--candidate', $candJson, '--load-ms', "$loadMs", '--pagefile-before', $pfBefore,
      '--interval-ms', "$($interval.intervalMs)", '--llama-pid', "$($p.Id)", '--request-timeout-sec', '300')
    Stop-Candidate
    if ($m.Code -eq 0) {
      $rec = Invoke-Opt -OptArgs @('record', '--state', $StateFile) -StdIn $m.Out
      $r = $m.Out | ConvertFrom-Json
      $cl = $rec.Out | ConvertFrom-Json
      $verdict = if ($cl.excluded) { 'EXCLUDED ' + ($cl.reasons -join ',') } else { 'ok' }
      Write-Host ("     load {0:N0}s  eval {1} ms (HTTP {2})  review {3} ms (HTTP {4})  perRequestCtx {5}  minRAM {6} MiB  pagefile +{7} MiB  peakVRAM {8} MiB  -> {9}" -f
        ($r.loadMs / 1000), $r.evalMs, $r.evalStatus, $r.reviewMs, $r.reviewStatus, $r.perRequestCtx, $r.minAvailRamMib, $r.pagefileGrowthMib, $r.peakVramMib, $verdict)
      return $true
    }
    # measure killed by the hard cap or crashed
    $why = if ($m.Code -eq -1) { 'hard-cap' } else { 'measure-failed' }
    $fail = @{ candidate = $c; loadFailed = $false; loadMs = $loadMs; evalStatus = $null; evalValid = $false; reviewStatus = $null; reviewValid = $false;
      aborted = $true; abortReason = $why; abortDetail = $m.Err } | ConvertTo-Json -Depth 6 -Compress
    [void](Invoke-Opt -OptArgs @('record', '--state', $StateFile) -StdIn $fail)
    Write-Host "     [EXCLUDED] measurement aborted: $why $($m.Err)" -ForegroundColor Yellow
    if ($why -eq 'hard-cap') { $script:truncReason = 'hard-cap' }
    return (-not $script:truncReason)
  }

  function Invoke-Stage([int]$Stage) {
    $planArgs = @('plan', '--config', $cfg.ConfigPath, '--state', $StateFile, '--stage', "$Stage")
    if ($quickRun) { $planArgs += '--quick' }
    $pl = Invoke-Opt -OptArgs $planArgs
    if ($pl.Code -ne 0) { throw "plan failed: $($pl.Err)" }
    $plan = $pl.Out | ConvertFrom-Json
    $list = @($plan.candidates)
    Write-Host ("[..] stage {0}: {1} candidate(s) to measure ({2} planned)" -f $Stage, $list.Count, $plan.total)
    foreach ($c in $list) {
      if (((Get-Date) - $started).TotalMinutes -ge $MaxMinutes) { $script:truncReason = 'max-minutes'; return $false }
      if (-not (Measure-Candidate $c)) { return $false }
    }
    return $true
  }

  $script:truncReason = $null
  $okRun = Invoke-Stage 1
  if ($okRun -and -not $quickRun) { $okRun = Invoke-Stage 2 }
  if ($script:truncReason) {
    $truncated = $true
    [void](Invoke-Opt -OptArgs @('truncate', '--state', $StateFile, '--reason', $script:truncReason))
    Write-Host "[WARN] stopped early ($($script:truncReason)): partial results kept. Run again with -Resume to continue." -ForegroundColor Yellow
  } else {
    [void](Invoke-Opt -OptArgs @('finish', '--state', $StateFile))
  }

  # ---- report + recommendation ----
  # a NEW folder (or -ReportDir): never drop files into another run's bundle
  $reportDir = if ($ReportDir) { $ReportDir } else { Join-Path (Join-Path $cfg.dataDir 'reports') (Get-Date -Format 'yyyyMMdd-HHmmss') }
  New-Item -ItemType Directory -Force -Path $reportDir | Out-Null
  $sel = Invoke-Opt -OptArgs @('select', '--state', $StateFile, '--out-dir', $reportDir)
  if ($sel.Code -ne 0) { throw "select failed: $($sel.Err)" }
  $recObj = $sel.Out | ConvertFrom-Json
  Copy-Item -LiteralPath $StateFile -Destination (Join-Path $reportDir (Split-Path -Leaf $StateFile)) -Force

  $st = (Get-Content -Raw -LiteralPath $StateFile | ConvertFrom-Json)
  Write-Host ''
  @($st.results) | ForEach-Object {
    [pscustomobject]@{
      candidate = $_.candidate.id; loadS = $(if (Get-Prop $_ 'loadMs') { [int]((Get-Prop $_ 'loadMs') / 1000) } else { $null })
      evalMs = Get-Prop $_ 'evalMs'; reviewMs = Get-Prop $_ 'reviewMs'; perReqCtx = Get-Prop $_ 'perRequestCtx'
      minRamMiB = Get-Prop $_ 'minAvailRamMib'; pfGrowthMiB = Get-Prop $_ 'pagefileGrowthMib'
      excluded = (@($_.classification.reasons) -join ',')
    }
  } | Format-Table -AutoSize | Out-String -Width 200 | Write-Host

  $mins = ((Get-Date) - $started).TotalMinutes
  Write-Host ("[OK] recommended-config.json: {0}  (tier {1}, wall time {2:N1} min)" -f $recObj.file, $recObj.tier, $mins)
  if ($recObj.tier -eq 'NONE') {
    Write-Host '[NONE] No candidate passed the exclusion rules: no recommendation. Try a smaller model with -ModelPath <gguf>.' -ForegroundColor Yellow
    if ($script:ExitCode -eq 0) { $script:ExitCode = 4 }
  } else {
    Write-Host ("     candidate {0}; unmet targets: {1}" -f $recObj.candidate.id, $(if (@($recObj.unmetTargets).Count) { @($recObj.unmetTargets) -join ', ' } else { 'none' }))
    if ($recObj.tier -eq '8K') { Write-Host '     tier 8K: the Gateway will lower the effective input limits (16K target not met).' -ForegroundColor Yellow }
  }

  # ---- apply (restricted: -Yes never answers it; -Apply is the explicit scripted opt-in) ----
  if ($recObj.tier -ne 'NONE' -and -not $truncated -and $script:ExitCode -eq 0) {
    if ($ModelPath) {
      Write-Host '[SKIP] -ModelPath results are never applied automatically (change modelPath in config\local.json yourself if you choose this model).'
    } else {
      $doApply = [bool]$Apply
      if (-not $doApply) { $doApply = Confirm-Ntis -Question "Apply the recommended settings to $($cfg.ConfigPath) (a backup is kept)?" -Kind restricted }
      if ($doApply) {
        $ap = Invoke-Opt -OptArgs @('apply', '--config-file', $cfg.ConfigPath, '--recommended', $recObj.file)
        if ($ap.Code -ne 0) { throw "apply failed: $($ap.Err)" }
        $bk = Save-NtisConfigFile -ConfigPath $cfg.ConfigPath -Text $ap.Out -BackupRoot (Join-Path $cfg.dataDir 'backups')
        if ($bk) { Write-Host "[OK] backup: $bk" }
        Write-Host "[OK] overrides written to $($cfg.ConfigPath). Restart the service (06-stop.ps1, then 06-stop.ps1 -Resume) to use them."
      } else {
        Write-Host '[SKIP] settings not applied.'
      }
    }
  } elseif ($truncated) {
    Write-Host '[SKIP] run is partial: not offering to apply. Continue with -Resume.'
  }
} catch {
  if ($_.Exception.Message -eq 'GPU_YIELD') { $script:ExitCode = 3 }
  else { Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red; $script:ExitCode = 1 }
} finally {
  # only what this run started: PID file + CommandLine verified
  try { [void](Stop-NtisRole -Role gateway -Config $runCfg); [void](Stop-NtisRole -Role llama -Config $runCfg) } catch { }
  if ($ownerFile -and (Test-Path -LiteralPath $ownerFile)) { Remove-Item -LiteralPath $ownerFile -Force -ErrorAction SilentlyContinue }
  if ($tmpCfgPath -and (Test-Path -LiteralPath $tmpCfgPath)) { Remove-Item -LiteralPath $tmpCfgPath -Force -ErrorAction SilentlyContinue }
  if ($mutex) { if ($held) { try { $mutex.ReleaseMutex() } catch { } }; $mutex.Dispose() }
}
exit $script:ExitCode
