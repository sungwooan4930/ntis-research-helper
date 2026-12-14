<#
.SYNOPSIS
  Integration, security and quality test of the local AI service (test-results.json) with an optional LoRA quality gate.
.DESCRIPTION
  Runs scripts\e2e-local.js suite against the running service: normal 3 functions (evaluation, review, keywords), Gateway
  without key / wrong key -> 401, unknown path -> 404, "model" field -> 400, oversized input -> 413, prompt injection,
  abort -> /slots idle, log leak check, plus a quality run (evaluation + review on 30 synthetic proposals; -Quick: 6)
  that counts schema successes, Han-character (hanzi) responses and revised-text length.
  Ports, keys (secretsDir) and log paths come from config\local.json. Proposal text, responses and keys are never
  written to the results or logs: only numbers and codes.

  Cloud fallback scenarios (Gateway/llama killed, Groq/OpenRouter fallback, paid model) run only with -IncludeCloud;
  without it they are recorded as skipped, not passed. Test servers run with cloud providers disabled, so proposal text
  never leaves this PC in a default run.

  Stack lifecycle: if the service is not running, this script starts it with 05-start.ps1 -NoWatchdog, records
  "ownStack": true, and stops it again at the end with 06-stop.ps1 (only what it started). A service that was already
  running is reused and left running; the abort->/slots scenario and every kill scenario need a stack this script
  started and are recorded as skipped otherwise. While 03-optimize is running, or another program holds the GPU, it exits 3.

  test-results.json (the evidence to bring back; the tunnel gate reads checks.gatewayAuth, checks.unauthBlocked,
  checks.outputValid):
    schemaVersion 1; startedAt, finishedAt (ISO 8601); configProfile; llamaBuild (integer or null); modelFile (file name only)
    mode quick|full; includeCloud; ownStack
    passed   true only when gatewayAuth, unauthBlocked and outputValid are true AND no executed check is false
    checks   every value is measured: true / false, or null = not executed (listed in skipped[] with the reason)
      gatewayAuth        a real evaluation request with the configured Gateway key returned 200
      unauthBlocked      no key -> 401 AND wrong key -> 401
      outputValid        3 functions: 200, X-AI-Provider local, schema valid, request id present (hanzi is NOT part of it: see quality / qualityOk)
      pathsNotFound      unknown paths -> 404 (with and without key)
      modelFieldRejected "model" in the request body -> 400
      inputTooLong413    server and Gateway input limits -> 413
      injectionSafe      injection documents -> normal JSON, no system prompt lines
      adminStatusAuth    admin status API: no token 401 / token 200
      abortReleasesSlot  abort -> llama /slots idle (null unless this script started the stack)
      logNoLeak          0 proposal-text snippets in logs and test-server output
      qualityOk          evaluation and review each: schema success >= 29/30 ratio AND 0 hanzi
      cloudFallback      -IncludeCloud only (null otherwise)
    skipped[]   { check, reason }
    scenarios[] { key, name, status pass|fail|unverified|skipped, evidence (numbers and codes only) }
    quality     { quick, cases, evaluation{...revisedChars...}, review{...}, gate{ evaluation, review: {schemaOk,total,hanzi} }, combined (pooled, informational) }
                A failing -Quick result is a 6-sample smoke check (6/6 required), not a statistical verdict.
    loraGate    only with -WithLoraGate: { keep, reasons[], withLora{evaluation,review}, without{...}, quick, authoritative, applied? } | { skipped } | { inconclusive }
    error       only when the service could not be reached (checks gatewayAuth/unauthBlocked/outputValid = false)

  LoRA gate (-WithLoraGate): keep the service LoRA only if "30-case schema success >= 29/30 AND 0 hanzi AND not worse
  than without the LoRA on both measures", judged PER TASK (evaluation and review each, then ANDed; counts scale with
  the case count). The quality set runs with the configured LoRA (inside the normal run) and again with llama-server
  restarted through 05-start.ps1 -NoLora. Both runs are verified through the llama-server CommandLine (with: contains
  --lora and the configured file; without: no --lora) and the old llama must be gone before the baseline start;
  otherwise loraGate is recorded as skipped with the reason.
  -Quick gives an indicative verdict only (loraGate.quick=true, authoritative=false): no removal prompt, and
  -ApplyLoraGate refuses with -Quick. Run -WithLoraGate without -Quick (30 cases per task) for a decision. With no serviceLoras
  configured it records loraGate { skipped: 'no service LoRA' }. If keep=false it offers to remove the LoRA from
  local.json (restricted prompt: -Yes never answers it; -ApplyLoraGate is the scripted opt-in); the write goes through
  Save-NtisConfigFile (validated, backed up, atomic). Needs a stack this script started (it has to restart llama-server).
.PARAMETER Quick
  6 quality cases instead of 30.
.PARAMETER WithLoraGate
  Add the LoRA quality gate (roughly doubles the quality run time).
.PARAMETER IncludeCloud
  Also run the cloud fallback scenarios (kills and restarts the stack this script started).
.PARAMETER ApplyLoraGate
  Remove the LoRA from local.json without asking when the gate says keep=false.
.PARAMETER NoPrompt
  Never ask a Y/N (setup runs 07 through a child process where a prompt would be invisible and wait out the timeout). A keep=false verdict is only recorded and printed with the guidance to run 07-test.ps1 -WithLoraGate directly.
.PARAMETER Yes
  Accepted for wrapper compatibility. It does NOT remove the LoRA.
.PARAMETER MaxMinutes
  Hard time cap for the WHOLE run, no-LoRA baseline included (default: 18 with -Quick, else 90). On hitting it the partial results are written with "truncated": true and
  passed=false.
.PARAMETER ReportDir
  Output folder (default: a NEW <dataDir>\reports\<timestamp>\).
.NOTES
  Exit codes: 0 passed, 1 failure or passed=false, 3 config missing / GPU yield / optimize in progress.
#>
param(
  [string]$ConfigPath,
  [switch]$Quick,
  [switch]$WithLoraGate,
  [switch]$IncludeCloud,
  [switch]$ApplyLoraGate,
  [switch]$NoPrompt,
  [switch]$Yes,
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

if ($ApplyLoraGate -and $Quick) {
  Write-Host '[FAIL] -ApplyLoraGate refuses to run with -Quick: a quick gate is indicative only (6 cases per task). Run 07-test -WithLoraGate -ApplyLoraGate (no -Quick).' -ForegroundColor Red
  exit 2
}

function Invoke-NodeScript {
  param([string[]]$NodeArgs)
  $node = (Get-Command node -ErrorAction Stop).Source
  & $node @NodeArgs | Out-Host
  return $LASTEXITCODE
}

$outDir = $null
$exitCode = 1
$startedAt = Get-Date
$t0 = $startedAt
$cap = if ($MaxMinutes -gt 0) { $MaxMinutes } elseif ($Quick) { 18 } else { 90 }   # whole-run budget (suite gets all of it, the no-LoRA set gets what is left)
$withLoraVerified = $false
$own = $false
$flagExisted = $false
try {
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
    if ($sc -ne 0) { Write-Host "[WARN] 05-start.ps1 failed (exit $sc): the results will record the service as unreachable" -ForegroundColor Yellow }
    elseif (-not (Test-NtisStackRunning -Config $cfg)) {
      if ($flagExisted) { Write-Host '[WARN] maintenance.flag exists, service not started (run deploy\windows\06-stop.ps1 -Resume first)' -ForegroundColor Yellow }
      else { Write-Host '[WARN] service did not become healthy after 05-start.ps1' -ForegroundColor Yellow }
    } else {
      Write-Host '[OK] started the service for this run (it will be stopped at the end)'
      if ($WithLoraGate -and @($cfg.serviceLoras).Count -gt 0) {
        $cl0 = Get-ServiceLlamaCommandLine -Config $cfg
        $withLoraVerified = [bool]($cl0 -and $cl0 -match '--lora' -and $cl0.IndexOf([string]@($cfg.serviceLoras)[0], [StringComparison]::OrdinalIgnoreCase) -ge 0)
      }
    }
  }

  $outDir = if ($ReportDir) { $ReportDir } else { Join-Path (Join-Path $cfg.dataDir 'reports') (Get-Date -Format 'yyyyMMdd-HHmmss') }
  New-Item -ItemType Directory -Force -Path $outDir | Out-Null
  $outFile = Join-Path $outDir 'test-results.json'
  $build = Get-LlamaBuildNumber -Config $cfg
  $js = Join-Path (Get-RepoRoot) 'scripts\e2e-local.js'
  $cli = Join-Path (Get-RepoRoot) 'deploy\cli.js'

  $na = @($js, 'suite', '--config', $cfg.ConfigPath, '--out', $outFile)
  if ($Quick) { $na += '--quick' }
  $na += @('--max-minutes', "$cap")
  if ($IncludeCloud) { $na += '--include-cloud' }
  if ($own) { $na += '--own-stack' }
  if ($null -ne $build) { $na += @('--llama-build', "$build") }
  Write-Host "[..] test suite running (results: $outFile)"
  $nodeCode = Invoke-NodeScript -NodeArgs $na

  # ---- LoRA gate ----
  if ($WithLoraGate -and (Test-Path -LiteralPath $outFile)) {
    $loras = @($cfg.serviceLoras)
    $res = Get-Content -Raw -Encoding UTF8 -LiteralPath $outFile | ConvertFrom-Json
    $hasQuality = ($res.PSObject.Properties['quality'] -and $res.quality -and $res.quality.PSObject.Properties['gate'])
    $skipReason = $null
    if ($loras.Count -eq 0) { $skipReason = 'no service LoRA' }
    elseif (-not $own) { $skipReason = 'service was already running: the gate must restart llama-server without the LoRA, which is only done on a stack this script started' }
    elseif (-not $withLoraVerified) { $skipReason = 'with-LoRA run not verified: the llama-server CommandLine did not contain --lora and the configured LoRA' }
    elseif ($res.PSObject.Properties['truncated'] -and $res.truncated) { $skipReason = 'with-LoRA run truncated' }
    elseif (-not $hasQuality) { $skipReason = 'the quality run with the LoRA produced no data' }
    elseif (($cap - ((Get-Date) - $t0).TotalMinutes) -lt 2) { $skipReason = "time cap (-MaxMinutes $cap) reached before the no-LoRA baseline" }

    $quickFlag = @(); if ($Quick) { $quickFlag = @('--quick') }
    if (-not $skipReason) {
      Write-Host '[..] LoRA gate: restarting llama-server WITHOUT the LoRA (config unchanged)'
      $stopCode = Invoke-NtisStop -Config $cfg -FlagExisted $flagExisted
      if ($stopCode -ne 0 -or (Get-ServiceProcess -Role llama -Config $cfg)) {
        $skipReason = "could not stop llama-server before the no-LoRA baseline (06-stop exit $stopCode)"
      } else {
        $sc2 = Invoke-NtisStart -Config $cfg -NoLora
        $cl = Get-ServiceLlamaCommandLine -Config $cfg
        if ($sc2 -ne 0 -or -not (Test-NtisStackRunning -Config $cfg)) { $skipReason = "could not start llama-server without the LoRA (05-start exit $sc2)" }
        elseif (-not $cl -or $cl -match '--lora') { $skipReason = 'no-LoRA baseline not verified: the new llama-server CommandLine is missing or still contains --lora' }
      }
    }
    $withoutFile = Join-Path $outDir 'quality-without-lora.json'
    if (-not $skipReason) {
      $left = [Math]::Max(1, [int][Math]::Floor($cap - ((Get-Date) - $t0).TotalMinutes))
      $qa = @($js, 'qualityset', '--config', $cfg.ConfigPath, '--out', $withoutFile, '--max-minutes', "$left") + $quickFlag
      if ($null -ne $build) { $qa += @('--llama-build', "$build") }
      $q2 = Invoke-NodeScript -NodeArgs $qa
      if ($q2 -ne 0 -or -not (Test-Path -LiteralPath $withoutFile)) { $skipReason = "the quality set without the LoRA did not complete (node exit $q2)" }
      else {
        $wo = Get-Content -Raw -Encoding UTF8 -LiteralPath $withoutFile | ConvertFrom-Json
        if ($wo.quality.PSObject.Properties['truncated'] -and $wo.quality.truncated) { $skipReason = 'the quality set without the LoRA was cut off by the time cap' }
      }
    }
    # the no-LoRA stack must not stay up while we prompt / edit the config
    if ($own) { [void](Invoke-NtisStop -Config $cfg -FlagExisted $flagExisted) }

    if ($skipReason) {
      [void](Invoke-NodeScript -NodeArgs @($cli, 'lora-gate', '--result', $outFile, '--skipped', $skipReason))
      Write-Host "[GATE] skipped: $skipReason" -ForegroundColor Yellow
    } else {
      [void](Invoke-NodeScript -NodeArgs (@($cli, 'lora-gate', '--result', $outFile, '--without', $withoutFile) + $quickFlag))
      $gate = (Get-Content -Raw -Encoding UTF8 -LiteralPath $outFile | ConvertFrom-Json).loraGate
      if ($gate.PSObject.Properties['inconclusive']) {
        Write-Host "[GATE] inconclusive: $($gate.inconclusive)" -ForegroundColor Yellow
      } elseif ($gate.keep) {
        Write-Host ('[GATE] keep: the service LoRA stays in local.json' + $(if ($Quick) { ' (quick gate is indicative only)' } else { '' }))
      } else {
        Write-Host ('[GATE] LoRA would be dropped: ' + (@($gate.reasons) -join '; ')) -ForegroundColor Yellow
      }
      if ($Quick) {
        Write-Host '[GATE] quick gate is indicative only; run 07-test -WithLoraGate (no -Quick) for a decision' -ForegroundColor Yellow
      } elseif (-not $gate.PSObject.Properties['inconclusive'] -and -not $gate.keep) {
        $apply = $false
        if ($ApplyLoraGate) { Write-Host 'Remove the service LoRA from local.json? [auto: Y (-ApplyLoraGate)]'; $apply = $true }
        elseif ($NoPrompt) {
          Write-Host '[GATE] -NoPrompt: not asking. To act on this verdict (remove the service LoRA from local.json), run 07-test.ps1 -WithLoraGate directly and answer its Y/N.' -ForegroundColor Yellow
        }
        else { $apply = Confirm-Ntis -Question 'Remove the service LoRA from local.json now?' -Kind restricted }
        if ($apply) {
          $j = Get-Content -Raw -Encoding UTF8 -LiteralPath $cfg.ConfigPath | ConvertFrom-Json
          $j.serviceLoras = @()
          $bk = Save-NtisConfigFile -ConfigPath $cfg.ConfigPath -Text ($j | ConvertTo-Json -Depth 10) -BackupRoot (Join-Path $cfg.dataDir 'backups')
          Write-Host "[OK] serviceLoras emptied in local.json (backup: $bk). Restart the service to apply."
        }
        [void](Invoke-NodeScript -NodeArgs @($cli, 'lora-gate', '--result', $outFile, '--applied', $(if ($apply) { 'true' } else { 'false' })))
      }
    }
  }

  $passed = $false
  if (Test-Path -LiteralPath $outFile) {
    $res = Get-Content -Raw -Encoding UTF8 -LiteralPath $outFile | ConvertFrom-Json
    $passed = [bool]$res.passed
    $c = $res.checks
    Write-Host ('[RESULT] passed={0} gatewayAuth={1} unauthBlocked={2} outputValid={3} qualityOk={4}' -f $res.passed, $c.gatewayAuth, $c.unauthBlocked, $c.outputValid, $c.qualityOk)
    foreach ($s in @($res.skipped)) { Write-Host "[SKIPPED] $($s.check): $($s.reason)" }
    Write-Host "[OK] test-results.json: $outFile"
  } else {
    Write-Host "[FAIL] no test-results.json (node exit $nodeCode)" -ForegroundColor Red
    [void](Write-NtisFailureResult -Config $cfg -ReportDir $outDir -FileName 'test-results.json' -StartedAt $startedAt -Reason "test suite did not produce results (node exit $nodeCode)" -Extra @{ checks = [ordered]@{ gatewayAuth = $false; unauthBlocked = $false; outputValid = $false } })
  }
  if ($passed) { $exitCode = 0 }
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  $exitCode = 1
  [void](Write-NtisFailureResult -Config $cfg -ReportDir $(if ($outDir) { $outDir } else { $ReportDir }) -FileName 'test-results.json' -StartedAt $startedAt -Reason $_.Exception.Message -Extra @{ checks = [ordered]@{ gatewayAuth = $false; unauthBlocked = $false; outputValid = $false } })
} finally {
  if ($own) {
    Write-Host '[..] stopping the service this run started'
    [void](Invoke-NtisStop -Config $cfg -FlagExisted $flagExisted)
  }
}
exit $exitCode
