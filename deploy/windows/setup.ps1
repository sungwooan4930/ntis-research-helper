<#
.SYNOPSIS
  One-command setup of the NTIS helper local AI service on a personal PC (00 diagnose -> 01 install -> 02 configure ->
  03 optimize -> 04 benchmark -> 07 test -> make-report). Run it through setup.cmd in the repo root (no admin, no
  system execution-policy change: the policy is bypassed for this process only).

.DESCRIPTION
  Design notes
  - Interactive steps (00, 01, 02, 03) run IN THIS CONSOLE (& script @params, exit code from $LASTEXITCODE) so the user sees
    and can answer their menus and Y/N prompts (02's pickers, 03's "apply the recommendation?" question). They are never
    wrapped in Invoke-NtisChildScript, because that wrapper redirects stdout to files and prompts would be invisible.
  - Long NON-interactive steps that start llama-server / the Gateway (04, 07) run through Invoke-NtisChildScript
    (Start-Process, polled deadline, output in temp files, shown when the step ends). Never pipe such a child to
    Out-Host: a grandchild inheriting the pipe hung a run for 2.5 hours. The step output therefore appears only when it finishes.
  - 03 asks its restricted Y/N before changing config\local.json. setup never passes -Apply, and -Yes does not answer it.
  - -Quick is passed to 03, 04 and 07 (smoke-sized runs; the report labels them as reference only).
  - All step outputs go into ONE report folder (<dataDir>\reports\<timestamp>\), passed as -ReportDir / -OutDir; make-report
    reads only that folder, so results of older runs can never be mixed into this report.
  - State: <dataDir>\state\setup.json = { runId, reportDir, quick, steps: { "<step>": { status, startedAt, finishedAt, exitCode } } }.
    Before 02 there is no local.json, so dataDir defaults to %USERPROFILE%\NTISHelper (same default as 00-diagnose); once a
    config exists its dataDir is used. If 02 changes dataDir, the state file moves there (one location at any time).
  - Finished steps (done / none) are skipped on re-run. -From <step> skips everything before <step> and re-runs <step> and later.
    -From 02 first re-runs 00 (fresh diagnostics.json) because 02 reads LoRAs/models only from it; 03 then runs again too.
    -From 00 starts a new run folder.
  - On failure the run stops and prints the exact command to resume. Exception (M6): a failed 04 or 07 continues to the report
    (after a failed 04, 07 is skipped), so the bundle is built; the step stays "failed" and setup exits with that step's code. Exit code 3 from a step = GPU in use / optimize running /
    config missing: close the other GPU program and resume. 03 exit 4 (tier NONE) is not a failure: 04 and 07 are skipped and
    the report is still built (it shows "no serviceable configuration" with the exclusion reasons).
  - Autostart (09) and the tunnel (enable-tunnel) are NOT run; the end only prints guidance.

.PARAMETER Quick
  Smoke-sized 03/04/07.
.PARAMETER From
  Resume from this step: 00, 01, 02, 03, 04, 07 or report.
.PARAMETER ConfigPath
  config\local.json (default: repo config\local.json).
.PARAMETER Yes
  Auto-accept safe prompts in 01/02/03 (restricted ones such as downloads and applying the recommendation still need a typed Y).
.PARAMETER SimulateFail
  TEST ONLY: treat this step as failed (exit 1) without running it.
#>
param(
  [switch]$Quick,
  [ValidateSet('00', '01', '02', '03', '04', '07', 'report')][string]$From,
  [string]$ConfigPath,
  [switch]$Yes,
  [ValidateSet('00', '01', '02', '03', '04', '07', 'report')][string]$SimulateFail
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'lib\common.ps1')
$repoRoot = Get-RepoRoot
$configGiven = $PSBoundParameters.ContainsKey('ConfigPath')
if (-not $ConfigPath) { $ConfigPath = Get-DefaultConfigPath }
if (-not [IO.Path]::IsPathRooted($ConfigPath)) { $ConfigPath = Join-Path (Get-Location).Path $ConfigPath }
$ConfigPath = [IO.Path]::GetFullPath($ConfigPath)

$Steps = @('00', '01', '02', '03', '04', '07', 'report')
$Done = @('done', 'none', 'skipped-none')
$script:State = $null
$script:StatePath = $null

function Get-NowIso { return (Get-Date).ToUniversalTime().ToString('o') }

# dataDir without node: config's dataDir if a config exists, else %USERPROFILE%\NTISHelper (the 00-diagnose default).
function Get-DataDirNoNode {
  $d = $null
  if (Test-Path -LiteralPath $ConfigPath) {
    try {
      $c = (Get-Content -Raw -LiteralPath $ConfigPath -Encoding UTF8) -replace ('^\s*' + [char]0xFEFF), '' | ConvertFrom-Json
      $p = $c.PSObject.Properties['dataDir']
      if ($p -and $p.Value) { $d = [Environment]::ExpandEnvironmentVariables([string]$p.Value) }
    } catch { $d = $null }
  }
  if (-not $d) { $d = Join-Path $env:USERPROFILE 'NTISHelper' }
  return $d
}
function Get-StatePathNow { return (Join-Path (Join-Path (Get-DataDirNoNode) 'state') 'setup.json') }

function Save-State {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $script:StatePath) | Out-Null
  Write-Utf8NoBom $script:StatePath ($script:State | ConvertTo-Json -Depth 6)
}
function New-State {
  $ts = Get-Date -Format 'yyyyMMdd-HHmmss'
  return [pscustomobject]@{
    schema     = 1
    runId      = $ts
    reportDir  = (Join-Path (Join-Path (Get-DataDirNoNode) 'reports') $ts)
    quick      = [bool]$Quick
    startedAt  = (Get-NowIso)
    steps      = [pscustomobject]@{}
  }
}
function Get-StepRec([string]$Name) {
  $p = $script:State.steps.PSObject.Properties[$Name]
  if ($p) { return $p.Value }
  return $null
}
function Set-StepRec([string]$Name, [string]$Status, $Exit, [string]$Started) {
  $rec = [pscustomobject]@{ status = $Status; startedAt = $Started; finishedAt = $(if ($Status -eq 'running') { $null } else { Get-NowIso }); exitCode = $Exit }
  # Not Add-Member: PowerShell 5.1 refuses -NotePropertyName values "01" and "02" (it tries to read them as enum numbers).
  $existingProp = $script:State.steps.PSObject.Properties[$Name]
  if ($existingProp) { $existingProp.Value = $rec }
  else { $script:State.steps.PSObject.Properties.Add((New-Object System.Management.Automation.PSNoteProperty($Name, $rec))) }
  Save-State
}

function Get-ResumeCommand([string]$Step) {
  $c = 'powershell -NoProfile -ExecutionPolicy Bypass -File "{0}" -From {1}' -f $PSCommandPath, $Step
  if ($Quick) { $c += ' -Quick' }
  if ($Yes) { $c += ' -Yes' }
  if ($configGiven) { $c += ' -ConfigPath "{0}"' -f $ConfigPath }
  return $c
}

function Stop-Setup([string]$Step, [int]$Code, [string]$Why, [switch]$ReportBuilt) {
  Write-Host ''
  Write-Host ("[STOP] step {0}: {1} (exit {2})" -f $Step, $Why, $Code) -ForegroundColor Red
  Write-Host 'Fix the problem shown above, then resume from this step with:' -ForegroundColor Yellow
  Write-Host ('  ' + (Get-ResumeCommand $Step))
  if (Test-Path -LiteralPath (Join-Path $repoRoot 'setup.cmd')) { Write-Host ('  (or from the repo root: .\setup.cmd -From {0})' -f $Step) }
  if (-not $ReportBuilt -and $Step -ne 'report' -and $Step -ne '00' -and $Step -ne '01' -and $Step -ne '02') {
    Write-Host 'To build a report from the results collected so far:'
    Write-Host ('  ' + (Get-ResumeCommand 'report'))
  }
  if ($script:ServicesNote) { Write-Host $script:ServicesNote -ForegroundColor Yellow }
  Write-Host ('State file: {0}' -f $script:StatePath)
  if ($Code -le 0) { $Code = 1 }
  exit $Code
}

# In-console step: prompts stay visible. Returns the script's exit code.
function Invoke-InConsole([string]$Script, [hashtable]$Params) {
  $global:LASTEXITCODE = 0
  try {
    $out = & $Script @Params
    foreach ($o in @($out)) { if ($null -ne $o) { Write-Host ([string]$o) } }
  } catch {
    Write-Host ("[FAIL] {0}" -f $_.Exception.Message) -ForegroundColor Red
    return 1
  }
  $c = $global:LASTEXITCODE
  if ($null -eq $c) { return 0 }
  return [int]$c
}

# Long non-interactive step that starts services: Invoke-NtisChildScript (file-redirected output, polled deadline).
# A timed-out or failed 04/07 can leave the llama-server / Gateway it started: stop them (06-stop checks PID + CommandLine,
# never names). Skipped when the stack was already running before the step (not ours) and on exit 3 (GPU yield: nothing started).
$script:ServicesNote = $null
function Stop-StepServices([bool]$WasRunning, [bool]$FlagExisted, $Cfg) {
  if ($WasRunning) { $script:ServicesNote = 'The service stack was already running before this step, so it was left running.'; return }
  $manual = ('powershell -NoProfile -ExecutionPolicy Bypass -File "{0}" -ConfigPath "{1}"' -f (Join-Path $PSScriptRoot '06-stop.ps1'), $ConfigPath)
  $sc = $null
  try {
    if ($Cfg) { $sc = [int](@(Invoke-NtisStop -Config $Cfg -FlagExisted $FlagExisted)[-1]) }
    else { $sc = [int](@(Invoke-NtisChildScript -Script (Join-Path $PSScriptRoot '06-stop.ps1') -ScriptArgs @('-ConfigPath', $ConfigPath) -TimeoutSec 120)[-1]) }
  } catch { $sc = -9 }
  if ($sc -eq 0) { $script:ServicesNote = 'Services started by this step were stopped (06-stop).' }
  else { $script:ServicesNote = ('Could not stop the services automatically (06-stop exit {0}). Stop them manually with: {1}' -f $sc, $manual) }
}

function Invoke-Wrapped([string]$Script, [string[]]$ScriptArgs, [int]$TimeoutSec) {
  $cfg = $null; $wasRunning = $false; $flagExisted = $false
  try {
    $cfg = Get-NtisConfig -ConfigPath $ConfigPath
    $wasRunning = [bool](Test-NtisStackRunning -Config $cfg)
    $flagExisted = Test-Path -LiteralPath (Get-MaintenanceFlag $cfg)
  } catch { $cfg = $null }
  Write-Host ("[RUN] {0} (output is shown when it finishes; can take a long time, limit {1} min)" -f (Split-Path -Leaf $Script), [int]($TimeoutSec / 60))
  $code = 1
  # TEST ONLY: NTIS_SETUP_WRAP_TIMEOUT_SEC shortens the limit to exercise the timeout cleanup
  if ($env:NTIS_SETUP_WRAP_TIMEOUT_SEC -match '^\d+$') { $TimeoutSec = [int]$env:NTIS_SETUP_WRAP_TIMEOUT_SEC }
  try {
    $r = @(Invoke-NtisChildScript -Script $Script -ScriptArgs $ScriptArgs -TimeoutSec $TimeoutSec)
    $code = [int]$r[-1]
  } catch {
    Write-Host ("[FAIL] {0}" -f $_.Exception.Message) -ForegroundColor Red
    $code = 1
  }
  if ($code -ne 0 -and $code -ne 3) { Stop-StepServices $wasRunning $flagExisted $cfg }
  return $code
}

function Get-LoraStatus {
  try {
    $r = Invoke-NtisCli -CliArgs @('lora-status', '--config', $ConfigPath)
    if ($r.Code -eq 0) { return ($r.Out | ConvertFrom-Json) }
  } catch { }
  return $null
}
function Get-SetupText([string]$Key) {
  try {
    $r = Invoke-NtisCli -CliArgs @('setup-text', $Key)
    if ($r.Code -eq 0) { return $r.Out.TrimEnd() }
  } catch { }
  return $null
}

function Invoke-Step([string]$Name) {
  $runDir = [string]$script:State.reportDir
  New-Item -ItemType Directory -Force -Path $runDir | Out-Null
  $quickLong = [bool]$Quick
  switch ($Name) {
    '00' { return (Invoke-InConsole (Join-Path $PSScriptRoot '00-diagnose.ps1') @{ OutDir = $runDir; ConfigPath = $ConfigPath }) }
    '01' {
      $p = @{ ConfigPath = $ConfigPath }
      if ($Yes) { $p.Yes = $true }
      return (Invoke-InConsole (Join-Path $PSScriptRoot '01-install.ps1') $p)
    }
    '02' {
      $p = @{ ConfigPath = $ConfigPath }
      $diag = Join-Path $runDir 'diagnostics.json'
      if (Test-Path -LiteralPath $diag) { $p.DiagnosticsPath = $diag }
      if ($Yes) { $p.Yes = $true }
      return (Invoke-InConsole (Join-Path $PSScriptRoot '02-configure.ps1') $p)
    }
    '03' {
      # NEVER -Apply: 03 asks its own restricted Y/N before it touches the config.
      $p = @{ ConfigPath = $ConfigPath; ReportDir = $runDir }
      if ($Quick) { $p.Quick = $true }
      if ($Yes) { $p.Yes = $true }
      return (Invoke-InConsole (Join-Path $PSScriptRoot '03-optimize.ps1') $p)
    }
    '04' {
      $a = @('-ConfigPath', $ConfigPath, '-ReportDir', $runDir)
      if ($Quick) { $a += '-Quick' }
      $t = if ($quickLong) { 2400 } else { 7200 }
      return (Invoke-Wrapped (Join-Path $PSScriptRoot '04-benchmark.ps1') $a $t)
    }
    '07' {
      $a = @('-ConfigPath', $ConfigPath, '-ReportDir', $runDir, '-NoPrompt')   # 07 runs in a hidden child: it must never prompt
      if ($Quick) { $a += '-Quick' }
      $ls = Get-LoraStatus
      if ($ls -and [int]$ls.count -gt 0) { $a += '-WithLoraGate' }
      $t = if ($quickLong) { 3600 } else { 10800 }
      return (Invoke-Wrapped (Join-Path $PSScriptRoot '07-test.ps1') $a $t)
    }
    'report' { return (Invoke-InConsole (Join-Path $PSScriptRoot 'make-report.ps1') @{ ConfigPath = $ConfigPath; ReportDir = $runDir }) }
  }
}

# ------------------------------------------------------------------ main
Write-Host '== NTIS helper: setup =='
$script:StatePath = Get-StatePathNow
$existing = $null
if (Test-Path -LiteralPath $script:StatePath) {
  try { $existing = (Get-Content -Raw -LiteralPath $script:StatePath -Encoding UTF8) -replace ('^\s*' + [char]0xFEFF), '' | ConvertFrom-Json } catch { $existing = $null }
}
if ($existing -and $From -ne '00' -and $existing.PSObject.Properties['steps'] -and $existing.PSObject.Properties['reportDir']) {
  $script:State = $existing
  Write-Host ("Resuming run {0}" -f $script:State.runId)
} else {
  $script:State = New-State
  Write-Host ("New run {0}" -f $script:State.runId)
}
Write-Host ("Config    : {0}" -f $ConfigPath)
Write-Host ("State     : {0}" -f $script:StatePath)
Write-Host ("Report dir: {0}" -f $script:State.reportDir)
if ($Quick) { Write-Host 'Mode      : -Quick (smoke-sized runs; results are reference only)' -ForegroundColor Yellow }
Save-State

$fromIdx = 0
if ($From) { $fromIdx = [array]::IndexOf($Steps, $From) }
# -From 02 lists LoRAs/models from this run's diagnostics.json. Files copied since then (the Korean LoRA) are not in it,
# so the diagnosis is re-run first (about 1-2 minutes) and 02 gets the fresh file.
if ($From -eq '02') {
  Write-Host ''
  Write-Host '== step 00 (re-run for -From 02) ==' -ForegroundColor Cyan
  Write-Host '[INFO] re-running 00 (diagnosis, about 1-2 minutes) so that files copied since the last run, e.g. the Korean LoRA, are found by 02.'
  New-Item -ItemType Directory -Force -Path ([string]$script:State.reportDir) | Out-Null
  $started0 = Get-NowIso
  Set-StepRec '00' 'running' $null $started0
  $code0 = Invoke-Step '00'
  if ($code0 -eq 0) { Set-StepRec '00' 'done' 0 $started0; Write-Host '[OK] step 00 done (fresh diagnostics.json)' -ForegroundColor Green }
  else { Set-StepRec '00' 'failed' $code0 $started0; Stop-Setup '00' $code0 'failed' }
}
$ran = 0
# M6: a failed 04 or 07 does not stop the run before the report: the evidence bundle is what the lab needs, also (especially)
# for a failure. The step stays marked failed and setup still exits non-zero with the resume command. After a failed 04 the
# 07 step is not run (it would start the same stack again for up to 3 hours; -From 04 re-runs 04 and then 07).
$script:Deferred = $null
for ($i = $fromIdx; $i -lt $Steps.Count; $i++) {
  $name = $Steps[$i]
  $rec = Get-StepRec $name
  # N1: once an earlier step ran again in this invocation (e.g. a plain re-run after a failed 04/07), the old report is out of
  # date, so the report step is rebuilt instead of being skipped as already done.
  if (-not $From -and $rec -and ($Done -contains [string]$rec.status) -and -not ($name -eq 'report' -and $ran -gt 0)) {
    Write-Host ("[SKIP] step {0}: already {1} (use -From {0} to run it again)" -f $name, $rec.status)
    continue
  }
  # tier NONE (03 exit 4): there is no configuration to benchmark or test
  if (($name -eq '04' -or $name -eq '07') -and $name -ne $From) {
    $r3 = Get-StepRec '03'
    if ($r3 -and [string]$r3.status -eq 'none') {
      Write-Host ("[SKIP] step {0}: no serviceable configuration (03 found tier NONE); the report will say so" -f $name) -ForegroundColor Yellow
      Set-StepRec $name 'skipped-none' $null (Get-NowIso)
      continue
    }
  }
  if ($name -eq '07' -and $script:Deferred -and $script:Deferred.Step -eq '04') {
    Write-Host '[SKIP] step 07: not run because 04 failed (resume with -From 04 to run 04 and 07 again); building the report now' -ForegroundColor Yellow
    Set-StepRec '07' 'skipped-after-04-failure' $null (Get-NowIso)
    continue
  }
  $started = Get-NowIso
  Write-Host ''
  Write-Host ("== step {0} ==" -f $name) -ForegroundColor Cyan
  Set-StepRec $name 'running' $null $started
  $ran++
  if ($SimulateFail -and $SimulateFail -eq $name) {
    Write-Host ("[SIMULATED] -SimulateFail {0}: not running the step, treating it as failed" -f $name) -ForegroundColor Yellow
    $code = 1
  } else {
    $code = Invoke-Step $name
  }

  if ($code -eq 0) {
    Set-StepRec $name 'done' 0 $started
    Write-Host ("[OK] step {0} done" -f $name) -ForegroundColor Green
  } elseif ($name -eq '03' -and $code -eq 4) {
    Set-StepRec $name 'none' 4 $started
    Write-Host '[NONE] 03 found no serviceable configuration. 04 and 07 are skipped; the report will show the exclusion reasons. To try another model: 03-optimize.ps1 -ModelPath <gguf>, or after changing the config run: .\setup.cmd -From 03' -ForegroundColor Yellow
  } elseif ($code -eq 3) {
    Set-StepRec $name 'yield' 3 $started
    Write-Host '[YIELD] exit 3: the GPU is in use (another llama-server / personal chat server / low free VRAM), another optimize run is active, or the config is missing.' -ForegroundColor Yellow
    Write-Host 'Close the program using the GPU (nothing was stopped for you), then resume.' -ForegroundColor Yellow
    Stop-Setup $name 3 'GPU yield or optimize in progress or config missing'
  } elseif (($name -eq '04' -or $name -eq '07') -and -not $script:Deferred) {
    Set-StepRec $name 'failed' $code $started
    $script:Deferred = @{ Step = $name; Code = $code }
    Write-Host ("[FAIL] step {0} failed (exit {1}). Continuing to the report so the evidence bundle is still built; setup will end with an error." -f $name, $code) -ForegroundColor Red
    if ($script:ServicesNote) { Write-Host $script:ServicesNote -ForegroundColor Yellow }
  } else {
    Set-StepRec $name 'failed' $code $started
    if ($script:Deferred) { Write-Host ("[FAIL] step {0} had failed earlier (exit {1})." -f $script:Deferred.Step, $script:Deferred.Code) -ForegroundColor Red }
    Stop-Setup $name $code 'failed'
  }

  if ($name -eq '02') {
    if (-not (Test-Path -LiteralPath $ConfigPath)) {
      Set-StepRec $name 'failed' 2 $started
      Stop-Setup '02' 2 'no config was written'
    }
    # one state location: move it if the new config puts dataDir elsewhere
    $newPath = Get-StatePathNow
    if ($newPath -ne $script:StatePath) {
      $old = $script:StatePath
      $script:StatePath = $newPath
      Save-State
      Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue
      Write-Host ("State file moved to {0}" -f $newPath)
    }
    $ls = Get-LoraStatus
    if (-not $ls) {
      Write-Host '[WARN] could not check Korean LoRA status (lora-status failed); check serviceLoras in the config yourself.' -ForegroundColor Yellow
    } elseif (-not [bool]$ls.koreanConfigured) {
      Write-Host ''
      if ($ls.PSObject.Properties['message'] -and $ls.message) { Write-Host $ls.message -ForegroundColor Yellow }
      else { Write-Host '[WARN] No Korean LoRA is configured: answers may contain hanzi and the 07 quality check will likely fail. See START-HERE.md, section "Korean LoRA preparation" (copy the LoRA, then run: .\setup.cmd -From 02; 00 is re-run automatically so the new file is found).' -ForegroundColor Yellow }
      Write-Host ''
      if (-not (Confirm-Ntis -Question 'Continue without Korean LoRA? 07 quality check will likely fail.' -Kind safe -Yes:$Yes)) {
        Set-StepRec '02' 'lora-pending' 0 $started
        Stop-Setup '02' 2 'stopped at your request: prepare the Korean LoRA, then resume'
      }
    }
  }
}

Write-Host ''
if ($ran -eq 0) {
  Write-Host '[DONE] every step was already completed. Use -From <step> to run one again.'
}
$zip = Join-Path (Split-Path -Parent ([string]$script:State.reportDir).TrimEnd('\')) ((Split-Path -Leaf ([string]$script:State.reportDir).TrimEnd('\')) + '-bundle.zip')
$reportRec = Get-StepRec 'report'
if ($script:Deferred) {
  if ($reportRec -and [string]$reportRec.status -eq 'done') {
    Write-Host ("[REPORT] built despite the failed step {0}: bring it to the lab together with the error above." -f $script:Deferred.Step) -ForegroundColor Yellow
    Write-Host ("Report: {0}" -f (Join-Path ([string]$script:State.reportDir) 'migration-report.md'))
    if (Test-Path -LiteralPath $zip) { Write-Host ("Bundle: {0}" -f $zip) }
  }
  Stop-Setup $script:Deferred.Step $script:Deferred.Code 'failed (the report was built anyway)' -ReportBuilt
}
if ($reportRec -and [string]$reportRec.status -eq 'done' -and (Test-Path -LiteralPath $zip)) {
  Write-Host '[DONE] setup finished.' -ForegroundColor Green
  Write-Host ("Report: {0}" -f (Join-Path ([string]$script:State.reportDir) 'migration-report.md'))
  Write-Host ("Bundle: {0}" -f $zip)
  $t = Get-SetupText 'next-steps'
  Write-Host ''
  if ($t) { Write-Host $t }
  else {
    Write-Host 'Next steps (guidance only, nothing is run for you):'
    Write-Host '  1. Bring the bundle ZIP above back to the lab (it holds no keys and no full paths).'
    Write-Host '  2. Autostart: deploy\windows\09-autostart.ps1.'
    Write-Host '  3. Tunnel: run deploy\windows\enable-tunnel.ps1 only after the lab approves.'
  }
}
exit 0
