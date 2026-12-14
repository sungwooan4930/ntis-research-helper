# 공용 함수 (dot-source 전용) / Shared helpers for deploy/windows scripts.
# PowerShell 5.1. All paths and ports come from config/local.json via the Node CLI.
$script:RepoRoot = if ($env:NTIS_REPO_ROOT) { (Resolve-Path -LiteralPath $env:NTIS_REPO_ROOT).Path } else { (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path }   # NTIS_REPO_ROOT: 10-rollback runs from a pre-update snapshot of the scripts
$script:DefaultConfigPath = Join-Path $script:RepoRoot 'config\local.json'
# UTF-8 console output (I5): node prints UTF-8 and "& node ... | Out-Host" decodes it with [Console]::OutputEncoding (the OEM code
# page by default, which garbles Korean). Child PowerShell scripts started by Invoke-NtisChildScript load this file too, so their
# redirected stdout is UTF-8 as well. Kept for the session (the scripts run in their own powershell.exe).
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
$OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$script:CliJs = Join-Path $script:RepoRoot 'deploy\cli.js'

function Get-DefaultConfigPath { return $script:DefaultConfigPath }
function Get-RepoRoot { return $script:RepoRoot }

# node deploy/cli.js <args> ; optional stdin text. Returns @{ Code; Out; Err }.
function Invoke-NtisCli {
  param([string[]]$CliArgs, [string]$StdIn = $null, [string]$Script = $script:CliJs, [int]$TimeoutSec = 0)
  $node = (Get-Command node -ErrorAction Stop).Source
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $node
  $q = @($Script) + $CliArgs | ForEach-Object { '"' + ($_ -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"' }
  $psi.Arguments = $q -join ' '
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.RedirectStandardInput = ($null -ne $StdIn)
  $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
  $psi.WorkingDirectory = $script:RepoRoot
  $p = [System.Diagnostics.Process]::Start($psi)
  if ($null -ne $StdIn) {
    $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($StdIn)
    $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $p.StandardInput.Close()
  }
  $errTask = $p.StandardError.ReadToEndAsync()
  $outTask = $p.StandardOutput.ReadToEndAsync()
  if ($TimeoutSec -gt 0) {
    if (-not $p.WaitForExit($TimeoutSec * 1000)) {
      try { $p.Kill() } catch { }   # our own child process only
      return @{ Code = -1; Out = ''; Err = "timeout after ${TimeoutSec}s" }
    }
  }
  $p.WaitForExit()
  return @{ Code = $p.ExitCode; Out = $outTask.Result; Err = $errTask.Result.Trim() }
}

# 병합된 설정(config --json). 실패 시 예외: 메시지가 'NOT_CONFIGURED'로 시작하면 종료 코드 3 취급.
function Get-NtisConfig {
  param([string]$ConfigPath)
  if (-not $ConfigPath) { $ConfigPath = $script:DefaultConfigPath }
  $r = Invoke-NtisCli -CliArgs @('config', '--json', '--config', $ConfigPath)
  if ($r.Code -ne 0) {
    if ($r.Code -eq 3) { throw "NOT_CONFIGURED: $($r.Err)" }
    throw "설정 오류 / config error (exit $($r.Code)): $($r.Err)"
  }
  $cfg = $r.Out | ConvertFrom-Json
  $cfg | Add-Member -NotePropertyName ConfigPath -NotePropertyValue $ConfigPath -Force
  return $cfg
}

# {exe, args} (llama-args --json). 실패 시 예외.
function Get-LlamaLaunch {
  param([Parameter(Mandatory)]$Config, [string]$OverrideJson, [switch]$NoLora)
  $cliArgs = @('llama-args', '--json', '--config', $Config.ConfigPath)
  if ($OverrideJson) { $cliArgs += @('--override', $OverrideJson) }
  if ($NoLora) { $cliArgs += '--no-lora' }   # LoRA quality gate baseline: launch without serviceLoras (config unchanged)
  $r = Invoke-NtisCli -CliArgs $cliArgs
  if ($r.Code -ne 0) { throw "llama-args 실패 (exit $($r.Code)): $($r.Err)" }
  return ($r.Out | ConvertFrom-Json)
}

function Get-RunDir($Config) { return (Join-Path $Config.dataDir 'run') }
function Get-LogDir($Config) { return (Join-Path $Config.dataDir 'logs') }
function Get-MaintenanceFlag($Config) { return (Join-Path $Config.dataDir 'maintenance.flag') }
function Get-GaveUpFlag($Config) { return (Join-Path (Get-LogDir $Config) 'watchdog-gaveup.flag') }

function Write-NtisLog {
  param([Parameter(Mandatory)]$Config, [Parameter(Mandatory)][string]$Message, [string]$File = 'watchdog.log')
  $dir = Get-LogDir $Config
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $line = '{0} {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Message
  Add-Content -Path (Join-Path $dir $File) -Value $line -Encoding UTF8
  Write-Host $line
}

# Normalized absolute path for comparisons ('/' vs '\', '..', '.' segments); the input unchanged when it cannot be normalized.
function ConvertTo-NtisFullPath([string]$Path) {
  if (-not $Path) { return $Path }
  try { return [IO.Path]::GetFullPath($Path) } catch { return $Path }
}

# One PID verified against the role's expected image / CommandLine. Returns the Process or $null. Never looks anything up by name.
function Get-VerifiedProcess {
  param([Parameter(Mandatory)][ValidateSet('llama', 'gateway', 'watchdog')][string]$Role, [Parameter(Mandatory)][int]$Id, [Parameter(Mandatory)]$Config)
  if ($Id -le 0) { return $null }
  $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$Id" -ErrorAction SilentlyContinue
  if (-not $cim) { return $null }
  $okProc = $false
  if ($Role -eq 'llama') {
    $okProc = ($cim.Name -eq 'llama-server.exe') -and ($cim.CommandLine -match '--api-key-file') -and
      ($cim.CommandLine -match ('--port\s+' + [int]$Config.servicePorts.llama + '(\s|$)'))
    if ($okProc -and $cim.ExecutablePath) {
      $okProc = [string]::Equals((ConvertTo-NtisFullPath $cim.ExecutablePath), (ConvertTo-NtisFullPath $Config.llamaServerPath), [StringComparison]::OrdinalIgnoreCase)
    }
  } elseif ($Role -eq 'watchdog') {
    # watchdog.ps1 started by 05-start with this same config path (a watchdog of another config is not ours to stop)
    $full = $Config.ConfigPath
    try { $full = [System.IO.Path]::GetFullPath($Config.ConfigPath) } catch { }
    $okProc = ($cim.Name -eq 'powershell.exe') -and ($cim.CommandLine -match 'watchdog\.ps1') -and
      ($cim.CommandLine.IndexOf($Config.ConfigPath, [StringComparison]::OrdinalIgnoreCase) -ge 0 -or
       $cim.CommandLine.IndexOf($full, [StringComparison]::OrdinalIgnoreCase) -ge 0)
  } else {
    $okProc = ($cim.Name -eq 'node.exe') -and ($cim.CommandLine -match 'local-gateway[\\/]server\.js')
  }
  if ($okProc) { return (Get-Process -Id $Id -ErrorAction SilentlyContinue) }
  return $null
}

# PID 파일 + CommandLine 검증. 이름으로 찾지 않는다. 검증 실패(stale/PID 재사용)면 PID 파일을 지우고 $null.
function Get-ServiceProcess {
  param([Parameter(Mandatory)][ValidateSet('llama', 'gateway', 'watchdog')][string]$Role, [Parameter(Mandatory)]$Config)
  $pidFile = Join-Path (Get-RunDir $Config) "$Role.pid"
  if (-not (Test-Path $pidFile)) { return $null }
  $raw = Get-Content $pidFile -ErrorAction SilentlyContinue | Select-Object -First 1
  $id = 0
  $proc = $null
  if ([int]::TryParse("$raw".Trim(), [ref]$id) -and $id -gt 0) { $proc = Get-VerifiedProcess -Role $Role -Id $id -Config $Config }
  if (-not $proc) { Remove-Item $pidFile -Force -ErrorAction SilentlyContinue }
  return $proc
}

# ---- optimize marker: run\optimize.owner = JSON {ownerPid, runId, llamaPid, gatewayPid} ----
function Get-OptimizeMarkerPath($Config) { return (Join-Path (Get-RunDir $Config) 'optimize.owner') }
function Read-OptimizeMarker {
  param([Parameter(Mandatory)]$Config)
  $f = Get-OptimizeMarkerPath $Config
  if (-not (Test-Path -LiteralPath $f)) { return $null }
  try { return ((Get-Content -Raw -LiteralPath $f) -replace '^\s*\uFEFF', '' | ConvertFrom-Json) } catch { return [pscustomobject]@{ ownerPid = 0; runId = $null; llamaPid = 0; gatewayPid = 0 } }
}
function Write-OptimizeMarker {
  param([Parameter(Mandatory)]$Config, [string]$RunId, [int]$LlamaPid = 0, [int]$GatewayPid = 0)
  $o = [ordered]@{ ownerPid = $PID; runId = $RunId; llamaPid = $LlamaPid; gatewayPid = $GatewayPid }
  Write-Utf8NoBom (Get-OptimizeMarkerPath $Config) ($o | ConvertTo-Json -Compress)
}
# True while the optimize PowerShell process that wrote the marker is alive.
function Test-OptimizeActive {
  param([Parameter(Mandatory)]$Config)
  $m = Read-OptimizeMarker -Config $Config
  if (-not $m) { return $false }
  $id = 0
  if (-not [int]::TryParse("$($m.ownerPid)", [ref]$id) -or $id -le 0) { return $false }
  $c = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
  return [bool]($c -and $c.CommandLine -match '03-optimize\.ps1')
}
# Stop ONLY the llama / gateway PIDs recorded in the marker (CommandLine verified), then remove the marker.
function Stop-OptimizeLeftovers {
  param([Parameter(Mandatory)]$Config)
  $m = Read-OptimizeMarker -Config $Config
  if (-not $m) { return }
  foreach ($pair in @(@('gateway', $m.gatewayPid), @('llama', $m.llamaPid))) {
    $role = $pair[0]
    $id = 0
    if (-not [int]::TryParse("$($pair[1])", [ref]$id) -or $id -le 0) { continue }
    $p = Get-VerifiedProcess -Role $role -Id $id -Config $Config
    if ($p) {
      Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
      try { $p.WaitForExit(15000) | Out-Null } catch { }
      Write-Host "[OK] stopped leftover $role (PID $id) from an interrupted optimize"
    }
    $pf = Join-Path (Get-RunDir $Config) "$role.pid"
    if (Test-Path -LiteralPath $pf) {
      $cur = "$(Get-Content $pf -ErrorAction SilentlyContinue | Select-Object -First 1)".Trim()
      if ($cur -eq "$id") { Remove-Item $pf -Force -ErrorAction SilentlyContinue }
    }
  }
  Remove-Item -LiteralPath (Get-OptimizeMarkerPath $Config) -Force -ErrorAction SilentlyContinue
}

# Stop one role by PID file + CommandLine verification (never by name). Returns the stopped PID or $null.
function Stop-NtisRole {
  param([Parameter(Mandatory)][ValidateSet('llama', 'gateway', 'watchdog')][string]$Role, [Parameter(Mandatory)]$Config, [int]$WaitMs = 15000)
  $proc = Get-ServiceProcess -Role $Role -Config $Config
  $stopped = $null
  if ($proc) {
    $stopped = [int]$proc.Id
    Stop-Process -Id $stopped -Force -ErrorAction SilentlyContinue
    try { $proc.WaitForExit($WaitMs) | Out-Null } catch { }
  }
  Remove-Item (Join-Path (Get-RunDir $Config) "$Role.pid") -Force -ErrorAction SilentlyContinue
  return $stopped
}

# Slot count of a llama-server argument list: the integer after -np (>= 1), else 0 (no explicit slots).
function Get-NtisLlamaSlots {
  param([string[]]$LlamaArgs)
  $a = @($LlamaArgs)
  for ($i = 0; $i -lt $a.Count - 1; $i++) {
    if ($a[$i] -eq '-np') { $n = 0; if ([int]::TryParse("$($a[$i + 1])", [ref]$n) -and $n -ge 1) { return $n }; return 0 }
  }
  return 0
}

# Start the Gateway with keys from secretsDir injected through the process environment (single source of keys).
# The variables are set only for the duration of Start-Process; prior PORT / LLAMA_BASE_URL values are restored,
# the two key variables are removed. Writes <role>.pid; the caller waits for /health.
function Start-NtisGateway {
  param([Parameter(Mandatory)]$Config, [string]$LogPrefix = 'gateway', [string[]]$LlamaArgs, [int]$TaskTimeoutMs = 0)
  $RunDir = Get-RunDir $Config
  $LogDir = Get-LogDir $Config
  New-Item -ItemType Directory -Force -Path $RunDir, $LogDir | Out-Null
  $node = (Get-Command node -ErrorAction Stop).Source
  Initialize-NtisSecrets -Config $Config | Out-Null
  $prevPort = [Environment]::GetEnvironmentVariable('PORT', 'Process')
  $prevBase = [Environment]::GetEnvironmentVariable('LLAMA_BASE_URL', 'Process')
  $prevKv = [Environment]::GetEnvironmentVariable('LLAMA_KV_UNIFIED', 'Process')
  $prevTo = [Environment]::GetEnvironmentVariable('GATEWAY_TASK_TIMEOUT_MS', 'Process')
  $prevMc = [Environment]::GetEnvironmentVariable('MAX_CONCURRENT_REQUESTS', 'Process')
  # Explicit -np (without --kv-unified) gives llama per-slot KV: the Gateway must not divide /props n_ctx again.
  if (-not $PSBoundParameters.ContainsKey('LlamaArgs')) { $LlamaArgs = @((Get-LlamaLaunch -Config $Config).args) }
  $kvSplit = (@($LlamaArgs) -contains '-np') -and -not (@($LlamaArgs) -contains '--kv-unified')
  # Gateway concurrency = llama slots (-np N = the effective "parallel" of the config or the optimize candidate). More requests than
  # slots would wait inside llama while their Gateway timer runs (I1). No -np (unified / auto slots): keep the Gateway default.
  $slots = Get-NtisLlamaSlots -LlamaArgs $LlamaArgs
  try {
    $env:LLAMA_API_KEY = (Get-Content -Raw (Join-Path $Config.secretsDir 'llama-api-key.txt')).Trim()
    $env:GATEWAY_API_KEY = (Get-Content -Raw (Join-Path $Config.secretsDir 'gateway-api-key.txt')).Trim()
    $env:LLAMA_BASE_URL = 'http://127.0.0.1:{0}/v1' -f [int]$Config.servicePorts.llama
    $env:PORT = [string][int]$Config.servicePorts.gateway
    if ($kvSplit) { $env:LLAMA_KV_UNIFIED = 'false' } else { Remove-Item Env:LLAMA_KV_UNIFIED -ErrorAction SilentlyContinue }
    if ($TaskTimeoutMs -gt 0) { $env:GATEWAY_TASK_TIMEOUT_MS = [string]$TaskTimeoutMs } else { Remove-Item Env:GATEWAY_TASK_TIMEOUT_MS -ErrorAction SilentlyContinue }
    if ($slots -ge 1) { $env:MAX_CONCURRENT_REQUESTS = [string]$slots } else { Remove-Item Env:MAX_CONCURRENT_REQUESTS -ErrorAction SilentlyContinue }
    $g = Start-Process -FilePath $node -ArgumentList @('local-gateway/server.js') -WorkingDirectory (Get-RepoRoot) `
      -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput (Join-Path $LogDir "$LogPrefix.out.log") `
      -RedirectStandardError (Join-Path $LogDir "$LogPrefix.err.log")
  } finally {
    foreach ($n in 'LLAMA_API_KEY', 'GATEWAY_API_KEY') { Remove-Item "Env:$n" -ErrorAction SilentlyContinue }
    if ($null -ne $prevPort) { $env:PORT = $prevPort } else { Remove-Item Env:PORT -ErrorAction SilentlyContinue }
    if ($null -ne $prevBase) { $env:LLAMA_BASE_URL = $prevBase } else { Remove-Item Env:LLAMA_BASE_URL -ErrorAction SilentlyContinue }
    if ($null -ne $prevKv) { $env:LLAMA_KV_UNIFIED = $prevKv } else { Remove-Item Env:LLAMA_KV_UNIFIED -ErrorAction SilentlyContinue }
    if ($null -ne $prevTo) { $env:GATEWAY_TASK_TIMEOUT_MS = $prevTo } else { Remove-Item Env:GATEWAY_TASK_TIMEOUT_MS -ErrorAction SilentlyContinue }
    if ($null -ne $prevMc) { $env:MAX_CONCURRENT_REQUESTS = $prevMc } else { Remove-Item Env:MAX_CONCURRENT_REQUESTS -ErrorAction SilentlyContinue }
  }
  Set-Content -Path (Join-Path $RunDir 'gateway.pid') -Value $g.Id -Encoding ascii
  return $g
}

function Get-FreeVramMib {
  $smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
  if (-not $smi) { return $null }
  try {
    $line = & $smi.Source '--query-gpu=memory.free' '--format=csv,noheader,nounits' 2>$null | Select-Object -First 1
    $v = 0
    if ([int]::TryParse("$line".Trim(), [ref]$v)) { return $v }
  } catch { }
  return $null
}

# GPU 사용 가능 여부: 다른 llama-server(우리 PID 아님) 또는 여유 VRAM 부족이면 ok=false.
# 반환: @{ ok; reason }  reason = FOREIGN_LLAMA | LOW_VRAM | $null
function Test-GpuAvailable {
  param([Parameter(Mandatory)]$Config)
  $own = Get-ServiceProcess -Role llama -Config $Config
  $servicePids = @()
  if ($own) { $servicePids = @([int]$own.Id) }
  $procs = @(Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'" -ErrorAction SilentlyContinue |
      ForEach-Object { @{ pid = [int]$_.ProcessId; name = $_.Name; commandLine = $_.CommandLine } })
  # 우리 llama가 VRAM을 쓰는 중이면 여유 VRAM 검사는 의미 없음
  $free = $null
  if (-not $own) { $free = Get-FreeVramMib }
  $payload = @{
    processes      = $procs
    servicePids    = $servicePids
    freeVramMib    = $free
    minFreeVramMib = [int]$Config.effective.minFreeVramMib
  } | ConvertTo-Json -Depth 5 -Compress
  $r = Invoke-NtisCli -CliArgs @('gpu-check') -StdIn $payload
  if ($r.Code -ne 0 -and $r.Code -ne 4) { throw "gpu-check 실패 (exit $($r.Code)): $($r.Err)" }
  $d = $r.Out | ConvertFrom-Json
  $msg = $null; if ($d.PSObject.Properties['message']) { $msg = $d.message }
  return @{ ok = [bool]$d.ok; reason = $d.reason; freeVramMib = $free; minFreeVramMib = [int]$Config.effective.minFreeVramMib; message = $msg }
}

# One-line ASCII yield reason (watchdog log, setup): LOW_VRAM names free and required MiB and the local.json override.
function Format-NtisGpuReason {
  param([Parameter(Mandatory)]$Gpu, [Parameter(Mandatory)]$Config)
  if ($Gpu.reason -eq 'LOW_VRAM') {
    $free = if ($null -ne $Gpu.freeVramMib) { "$($Gpu.freeVramMib)" } else { 'unknown' }
    return ('LOW_VRAM: free GPU memory {0} MiB < required {1} MiB (set "minFreeVramMib" under "overrides" in {2} to change the threshold)' -f $free, [int]$Config.effective.minFreeVramMib, $Config.ConfigPath)
  }
  if ($Gpu.reason -eq 'FOREIGN_LLAMA') { return 'FOREIGN_LLAMA: another llama-server (e.g. a personal chat server) is running' }
  return "$($Gpu.reason)"
}

# GPU yield (exit 3) message shared by 05-start, 03-optimize and 08-update. $Gpu = Test-GpuAvailable result.
# FOREIGN_LLAMA: close the other llama-server. LOW_VRAM: free vs required MiB and the override, never "close the chat server" (I4).
function Write-GpuYieldMessage {
  param([Parameter(Mandatory)]$Gpu, [Parameter(Mandatory)]$Config)
  Write-Host "[YIELD] GPU in use, not starting. $(Format-NtisGpuReason -Gpu $Gpu -Config $Config)" -ForegroundColor Yellow
  if ($Gpu.reason -eq 'FOREIGN_LLAMA') { Write-Host '        Close the personal chat server (or the program using the GPU) first.' -ForegroundColor Yellow }
  elseif ($Gpu.reason -eq 'LOW_VRAM') { Write-Host '        Close programs that use GPU memory. If it stays low with nothing open, lower the threshold (START-HERE troubleshooting).' -ForegroundColor Yellow }
  if ($Gpu.message) { Write-Host $Gpu.message -ForegroundColor Yellow }
}

function Test-Url([string]$Url) {
  try { return ((Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200) } catch { return $false }
}
function Wait-Url([string]$Url, [int]$Sec) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.Elapsed.TotalSeconds -lt $Sec) {
    if (Test-Url $Url) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}

function New-RandomKey {
  $b = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($b) } finally { $rng.Dispose() }
  [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}
function Write-Utf8NoBom([string]$Path, [string]$Text) {
  [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

# Validated, backed-up, atomic config write (shared by 02-configure and 03-optimize -Apply).
# Writes <ConfigPath>.new, validates it through the Node CLI, copies an existing config to <dataDir>\backups\<ts>\local.json,
# then moves the new file into place. Throws (nothing changed) if validation fails. Returns the backup path or $null.
function Save-NtisConfigFile {
  param([Parameter(Mandatory)][string]$ConfigPath, [Parameter(Mandatory)][string]$Text, [Parameter(Mandatory)][string]$BackupRoot)
  $existing = Test-Path -LiteralPath $ConfigPath
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $ConfigPath) | Out-Null
  $tmpPath = "$ConfigPath.new"
  Write-Utf8NoBom $tmpPath $Text
  try { [void](Get-NtisConfig -ConfigPath $tmpPath) }
  catch { Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue; throw "New config failed validation, nothing changed: $($_.Exception.Message)" }
  $backup = $null
  if ($existing) {
    $bdir = Join-Path $BackupRoot (Get-Date -Format 'yyyyMMdd-HHmmss')
    New-Item -ItemType Directory -Force -Path $bdir | Out-Null
    $backup = Join-Path $bdir 'local.json'
    Copy-Item -LiteralPath $ConfigPath -Destination $backup -Force
  }
  Move-Item -LiteralPath $tmpPath -Destination $ConfigPath -Force
  return $backup
}

# 비밀키 초기화 (구 init-local-secrets): 없을 때만 생성, 폴더 ACL은 현재 사용자 한정, 키 값은 출력하지 않음.
function Initialize-NtisSecrets {
  param([Parameter(Mandatory)]$Config)
  $secretsDir = $Config.secretsDir
  $llamaKey = Join-Path $secretsDir 'llama-api-key.txt'
  $envFile = Join-Path $script:RepoRoot 'local-gateway\.env'
  $envExample = Join-Path $script:RepoRoot 'local-gateway\.env.example'

  $isNew = -not (Test-Path $secretsDir)
  New-Item -ItemType Directory -Force -Path $secretsDir | Out-Null
  if ($isNew -or -not (Get-Acl $secretsDir).AreAccessRulesProtected) {
    & icacls $secretsDir /inheritance:r /grant:r "${env:USERNAME}:(OI)(CI)F" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'icacls 실패 / icacls failed' }
    Write-Host '[OK] secrets 폴더 권한: 현재 사용자 전용 / folder restricted to current user'
  }

  $llamaValue = $null
  if (Test-Path $llamaKey) {
    Write-Host '[SKIP] llama-api-key.txt 이미 있음 / already exists'
  } else {
    $llamaValue = New-RandomKey
    Write-Utf8NoBom $llamaKey $llamaValue
    Write-Host '[OK] llama-api-key.txt 생성 / created'
  }

  # gateway-api-key.txt: secretsDir is the single source for both keys (05-start passes them to the Gateway via env).
  # Seed from an existing local-gateway/.env GATEWAY_API_KEY so current clients keep working; else generate.
  $gatewayKey = Join-Path $secretsDir 'gateway-api-key.txt'
  $gatewayValue = $null
  if (Test-Path $gatewayKey) {
    Write-Host '[SKIP] gateway-api-key.txt already exists'
  } else {
    if (Test-Path $envFile) {
      foreach ($l in (Get-Content $envFile)) {
        if ($l -match '^GATEWAY_API_KEY=(.+)$' -and $Matches[1].Trim()) { $gatewayValue = $Matches[1].Trim(); break }
      }
    }
    if ($gatewayValue) { Write-Host '[OK] gateway-api-key.txt seeded from existing local-gateway/.env' }
    else { $gatewayValue = New-RandomKey; Write-Host '[OK] gateway-api-key.txt created' }
    Write-Utf8NoBom $gatewayKey $gatewayValue
  }

  if (Test-Path $envFile) {
    Write-Host '[SKIP] local-gateway/.env 이미 있음 / already exists'
  } else {
    if (-not (Test-Path $envExample)) { throw ".env.example 없음 / missing: $envExample" }
    if (-not $llamaValue) { $llamaValue = (Get-Content -Raw $llamaKey).Trim() }
    $gatewayValue = (Get-Content -Raw $gatewayKey).Trim()
    $lp = [int]$Config.servicePorts.llama
    $gp = [int]$Config.servicePorts.gateway
    $lines = foreach ($l in (Get-Content $envExample)) {
      if     ($l -match '^LLAMA_API_KEY=')   { "LLAMA_API_KEY=$llamaValue" }
      elseif ($l -match '^GATEWAY_API_KEY=') { "GATEWAY_API_KEY=$gatewayValue" }
      elseif ($l -match '^LLAMA_BASE_URL=')  { "LLAMA_BASE_URL=http://127.0.0.1:$lp/v1" }
      elseif ($l -match '^PORT=')            { "PORT=$gp" }
      else { $l }
    }
    Write-Utf8NoBom $envFile (($lines -join "`r`n") + "`r`n")
    Write-Host '[OK] local-gateway/.env 생성 / created'
  }
}

# ---- interactive helpers (used by 01-install / 02-configure) ----

# Y/N prompt, default N. Kind 'safe': -Yes auto-accepts. Kind 'restricted' (downloads, installs, admin):
# -Yes never accepts; only -AllowDownload (TEST ONLY) auto-accepts, otherwise the user must type Y.
# Non-interactive input (EOF / empty) counts as N.
function Confirm-Ntis {
  param(
    [Parameter(Mandatory)][string]$Question,
    [ValidateSet('safe', 'restricted')][string]$Kind = 'safe',
    [switch]$Yes,
    [switch]$AllowDownload
  )
  if ($Kind -eq 'safe' -and $Yes) { Write-Host "$Question [auto: Y]"; return $true }
  if ($Kind -eq 'restricted' -and $AllowDownload) { Write-Host "$Question [auto: Y (-AllowDownload, test only)]"; return $true }
  $ans = $null
  try { $ans = Read-Host "$Question [y/N]" } catch { $ans = $null }
  return (("$ans").Trim() -match '^(y|yes)$')
}

# -AllowDownload on 08-update / 09-autostart / 10-rollback auto-answers their restricted Y/N (update, autostart, rollback), which
# the Global Constraints reserve for an interactive answer. It is honoured only in an automated test run (environment variable
# NTIS_TEST_MODE=1); otherwise the script must refuse before changing anything. Returns $true when the run may continue.
function Test-NtisTestOnlySwitch {
  param([switch]$AllowDownload, [Parameter(Mandatory)][string]$ScriptName)
  if (-not $AllowDownload) { return $true }
  if ("$env:NTIS_TEST_MODE" -eq '1') { Write-Host "[TEST] -AllowDownload with NTIS_TEST_MODE=1: the Y/N is answered automatically"; return $true }
  Write-Host "[FAIL] -AllowDownload is for automated tests only (it also needs the environment variable NTIS_TEST_MODE=1). Run $ScriptName without -AllowDownload and answer the Y/N yourself. Nothing was changed." -ForegroundColor Red
  return $false
}

# Number prompt (1..Max). -Preset (>0) skips the prompt. -Default used on empty input / non-interactive.
function Read-NtisChoice {
  param([Parameter(Mandatory)][string]$Question, [Parameter(Mandatory)][int]$Max, [int]$Preset = 0, [int]$Default = 1, [switch]$Yes)
  if ($Preset -gt 0) {
    if ($Preset -gt $Max) { throw "choice $Preset out of range 1..$Max" }
    return $Preset
  }
  if ($Yes) { return $Default }
  $ans = $null
  try { $ans = Read-Host "$Question [1-$Max, default $Default]" } catch { $ans = $null }
  $n = 0
  if ([int]::TryParse(("$ans").Trim(), [ref]$n) -and $n -ge 1 -and $n -le $Max) { return $n }
  return $Default
}

# Run an exe (or .cmd/.bat) with a timeout, capturing stdout+stderr. Returns @{ ok; exitCode; text; reason }.
function Invoke-ExeCapture {
  param([Parameter(Mandatory)][string]$File, [string]$ArgString = '', [int]$TimeoutSec = 20)
  $r = @{ ok = $false; exitCode = $null; text = $null; reason = $null }
  try {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $File
    $psi.Arguments = $ArgString
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $p = [System.Diagnostics.Process]::Start($psi)
    $o = $p.StandardOutput.ReadToEndAsync()
    $e = $p.StandardError.ReadToEndAsync()
    if (-not $p.WaitForExit($TimeoutSec * 1000)) {
      try { $p.Kill() } catch { }
      $r.reason = "timeout after ${TimeoutSec}s"
      return $r
    }
    $p.WaitForExit()
    $r.exitCode = $p.ExitCode
    $r.text = (($o.Result + "`n" + $e.Result)).Trim()
    $r.ok = $true
  } catch { $r.reason = $_.Exception.Message }
  return $r
}

# Pick up PATH changes made by winget installers in this session.
function Update-SessionPath {
  $m = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $u = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($m, $u) | Where-Object { $_ }) -join ';'
}

# ---- safe zip extraction (used by 02-configure) ----

# Extract a zip into $Dest. Every entry's resolved full path must stay under $Dest (zip-slip guard);
# if any entry escapes, throws BEFORE writing anything.
function Expand-ZipSafe {
  param([Parameter(Mandatory)][string]$Zip, [Parameter(Mandatory)][string]$Dest)
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  New-Item -ItemType Directory -Force -Path $Dest | Out-Null
  $root = [System.IO.Path]::GetFullPath($Dest).TrimEnd('\') + '\'
  $za = [System.IO.Compression.ZipFile]::OpenRead($Zip)
  try {
    $plan = @()
    foreach ($e in $za.Entries) {
      $full = [System.IO.Path]::GetFullPath((Join-Path $root ($e.FullName -replace '/', '\')))
      if (-not $full.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Unsafe zip entry rejected (path escapes target): $($e.FullName)"
      }
      $plan += , @($e, $full)
    }
    foreach ($item in $plan) {
      $e = $item[0]; $full = $item[1]
      if ($e.FullName.EndsWith('/') -or $e.FullName.EndsWith('\')) { New-Item -ItemType Directory -Force -Path $full | Out-Null; continue }
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $full) | Out-Null
      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, $full, $true)
    }
  } finally { $za.Dispose() }
}

# Extract all zips into a temp folder under $TempRoot, write the completion marker, then move into $Target.
# A $Target without the marker is treated as incomplete: renamed aside (not deleted) and re-extracted.
function Install-ZipSet {
  param([Parameter(Mandatory)][string[]]$Zips, [Parameter(Mandatory)][string]$Target, [Parameter(Mandatory)][string]$TempRoot)
  $marker = '.ntis-complete'
  if (Test-Path -LiteralPath (Join-Path $Target $marker)) { return $false }
  New-Item -ItemType Directory -Force -Path $TempRoot | Out-Null
  $tmp = Join-Path $TempRoot ('extract-' + [Guid]::NewGuid().ToString('N'))
  try {
    foreach ($z in $Zips) { Expand-ZipSafe -Zip $z -Dest $tmp }
    Write-Utf8NoBom (Join-Path $tmp $marker) ((Get-Date).ToString('o'))
    if (Test-Path -LiteralPath $Target) {
      Move-Item -LiteralPath $Target -Destination ($Target + '.incomplete-' + (Get-Date -Format 'yyyyMMddHHmmss'))
    }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $Target) | Out-Null
    Move-Item -LiteralPath $tmp -Destination $Target
  } finally {
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
  }
  return $true
}

# ---- test / benchmark stack lifecycle (04-benchmark, 07-test) ----

# llama.cpp build number from `llama-server --version` ("... (build 13171, commit ...)"); $null if unknown.
function Get-LlamaBuildNumber {
  param([Parameter(Mandatory)]$Config)
  if (-not (Test-Path -LiteralPath $Config.llamaServerPath)) { return $null }
  $vr = Invoke-ExeCapture -File $Config.llamaServerPath -ArgString '--version' -TimeoutSec 60
  if ($vr.ok -and $vr.text -match '\(build\s+(\d+)') { return [int]$Matches[1] }
  return $null
}

# True when the service llama-server and Gateway (PID file + CommandLine verified) both answer /health.
function Test-NtisStackRunning {
  param([Parameter(Mandatory)]$Config)
  $l = Get-ServiceProcess -Role llama -Config $Config
  $g = Get-ServiceProcess -Role gateway -Config $Config
  if (-not $l -or -not $g) { return $false }
  return ((Test-Url ('http://127.0.0.1:{0}/health' -f [int]$Config.servicePorts.llama)) -and (Test-Url ('http://127.0.0.1:{0}/health' -f [int]$Config.servicePorts.gateway)))
}

# Run a PowerShell script in a child process, output to temp files, with a timeout. The child's long-lived grandchildren
# (llama-server, Gateway) can inherit pipe handles, so a "| Out-Host" pipe or -Wait would block until THEY exit: never wait on a pipe.
# Returns the exit code (-1 on timeout; the child is killed, its own PID only).
function Invoke-NtisChildScript {
  param([Parameter(Mandatory)][string]$Script, [string[]]$ScriptArgs, [int]$TimeoutSec = 600)
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('ntis-child-' + [Guid]::NewGuid().ToString('N'))
  $outF = "$tmp.out"; $errF = "$tmp.err"
  try {
    $a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $Script + '"')) + @($ScriptArgs | ForEach-Object { if ($_ -match '[\s"]') { '"' + $_ + '"' } else { $_ } })
    $p = Start-Process -FilePath 'powershell.exe' -ArgumentList $a -WindowStyle Hidden -PassThru -RedirectStandardOutput $outF -RedirectStandardError $errF
    $null = $p.Handle   # PS 5.1: without touching Handle, ExitCode of a -PassThru process can come back empty
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while (-not $p.HasExited -and $sw.Elapsed.TotalSeconds -lt $TimeoutSec) { Start-Sleep -Milliseconds 500 }
    $code = -1
    if ($p.HasExited) { $p.WaitForExit(); $code = $p.ExitCode; if ($null -eq $code -or "$code" -eq '') { $code = -2 } } else { try { $p.Kill() } catch { }; Write-Host "[FAIL] $(Split-Path -Leaf $Script) timed out after ${TimeoutSec}s" }
    foreach ($f in $outF, $errF) { if (Test-Path -LiteralPath $f) { Get-Content -LiteralPath $f -Encoding UTF8 | ForEach-Object { Write-Host $_ } } }
    return $code
  } finally { Remove-Item -LiteralPath $outF, $errF -Force -ErrorAction SilentlyContinue }
}

# NOTE for the pre-update snapshot of this file (backups\<ts>\tools\windows\lib\common.ps1, used by 10-rollback):
# Invoke-NtisStart and Invoke-NtisStop resolve ..\05-start.ps1 / ..\06-stop.ps1 relative to THIS file, which does not exist next to
# the snapshot. Snapshot scripts must call the repo scripts by full path (Get-RepoRoot) and stop roles with Stop-NtisRole instead.
# Run 05-start.ps1 -NoWatchdog (optionally -NoLora). Returns its exit code (0 ok, 3 GPU yield / optimize running, 1 failure, -1 timeout).
function Invoke-NtisStart {
  param([Parameter(Mandatory)]$Config, [switch]$NoLora)
  $a = @('-ConfigPath', $Config.ConfigPath, '-NoWatchdog')
  if ($NoLora) { $a += '-NoLora' }
  return (Invoke-NtisChildScript -Script (Join-Path $PSScriptRoot '..\05-start.ps1') -ScriptArgs $a -TimeoutSec 600)
}

# Run 06-stop.ps1 (stops watchdog, Gateway, llama by PID + CommandLine verification). 06-stop leaves maintenance.flag behind;
# a stack that a test started itself must not leave the machine in maintenance mode, so the flag is removed again unless
# it already existed before this run ($FlagExisted).
function Invoke-NtisStop {
  param([Parameter(Mandatory)]$Config, [bool]$FlagExisted = $false)
  $code = Invoke-NtisChildScript -Script (Join-Path $PSScriptRoot '..\06-stop.ps1') -ScriptArgs @('-ConfigPath', $Config.ConfigPath) -TimeoutSec 120
  if (-not $FlagExisted) { Remove-Item -LiteralPath (Get-MaintenanceFlag $Config) -Force -ErrorAction SilentlyContinue }
  return $code
}

# A failed run must still leave evidence: write a results JSON with passed=false and the reason (only if the file is not there yet).
# Identification fields only (no prompt text, responses or keys). $Extra = additional ordered keys (e.g. checks).
function Write-NtisFailureResult {
  param([Parameter(Mandatory)]$Config, [string]$ReportDir, [Parameter(Mandatory)][string]$FileName, [Parameter(Mandatory)][datetime]$StartedAt, [Parameter(Mandatory)][string]$Reason, [hashtable]$Extra = @{})
  try {
    if (-not $ReportDir) { $ReportDir = Join-Path (Join-Path $Config.dataDir 'reports') (Get-Date -Format 'yyyyMMdd-HHmmss') }
    New-Item -ItemType Directory -Force -Path $ReportDir | Out-Null
    $f = Join-Path $ReportDir $FileName
    if (Test-Path -LiteralPath $f) { return $f }
    $o = [ordered]@{
      schemaVersion = 1
      startedAt     = $StartedAt.ToUniversalTime().ToString('o')
      finishedAt    = (Get-Date).ToUniversalTime().ToString('o')
      configProfile = [string]$Config.profile
      llamaBuild    = (Get-LlamaBuildNumber -Config $Config)
      modelFile     = [IO.Path]::GetFileName([string]$Config.modelPath)
      passed        = $false
      error         = $Reason
    }
    foreach ($k in $Extra.Keys) { $o[$k] = $Extra[$k] }
    Write-Utf8NoBom $f ($o | ConvertTo-Json -Depth 6)
    Write-Host "[FAIL] wrote failure evidence: $f"
    return $f
  } catch { Write-Host "[WARN] could not write failure evidence: $($_.Exception.Message)" -ForegroundColor Yellow }
}

# CommandLine of the verified service llama-server (PID file + CommandLine check), or $null when it is not running.
function Get-ServiceLlamaCommandLine {
  param([Parameter(Mandatory)]$Config)
  $p = Get-ServiceProcess -Role llama -Config $Config
  if (-not $p) { return $null }
  $c = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.Id)" -ErrorAction SilentlyContinue
  if ($c) { return [string]$c.CommandLine }
  return $null
}

# ---- release / update helpers (08-update, 10-rollback, make-package, release-tag) ----

# dataDir read straight from a config file WITHOUT the node CLI (10-rollback runs from a pre-update snapshot and must work before
# the old files are back). Environment variables (%USERPROFILE%, %TEMP%, ...) are expanded like deploy/lib/config.js resolveDataDir;
# an unresolved %NAME% throws instead of yielding a relative path. Absent dataDir: %USERPROFILE%\NTISHelper.
function Get-NtisDataDirFromFile {
  param([Parameter(Mandatory)][string]$ConfigPath)
  $raw = (Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8) -replace '^\s*\uFEFF', '' | ConvertFrom-Json
  $d = '%USERPROFILE%\NTISHelper'
  if ($raw.PSObject.Properties['dataDir'] -and $raw.dataDir) { $d = [string]$raw.dataDir }
  $x = [Environment]::ExpandEnvironmentVariables($d)
  if ($x -match '%[^%]+%') { throw "cannot resolve $($Matches[0]) in dataDir: $d" }
  return $x
}

# The update record 10-rollback uses: <backupRoot>\<To>\update.json for -To, else the newest backup with an update.json whose
# status is not 'rolledback'. Returns @{ Path; Reason } (Path $null with Reason NO_RECORD_AT / NO_BACKUP when nothing is found).
function Find-NtisUpdateRecord {
  param([Parameter(Mandatory)][string]$BackupRoot, [string]$To)
  if ($To) {
    $p = Join-Path (Join-Path $BackupRoot $To) 'update.json'
    if (Test-Path -LiteralPath $p) { return @{ Path = $p; Reason = $null } }
    return @{ Path = $null; Reason = "NO_RECORD_AT $p" }
  }
  if (Test-Path -LiteralPath $BackupRoot) {
    foreach ($d in (Get-ChildItem -LiteralPath $BackupRoot -Directory | Sort-Object Name -Descending)) {
      $p = Join-Path $d.FullName 'update.json'
      if (-not (Test-Path -LiteralPath $p)) { continue }
      try { $st = (Get-Content -LiteralPath $p -Raw -Encoding UTF8 | ConvertFrom-Json).status } catch { continue }
      if ($st -ne 'rolledback') { return @{ Path = $p; Reason = $null } }
    }
  }
  return @{ Path = $null; Reason = "NO_BACKUP $BackupRoot" }
}

# Quote items into one Windows command line.
function ConvertTo-NtisArgLine {
  param([string[]]$Items)
  return (@($Items | ForEach-Object { if ($_ -eq '' -or $_ -match '[\s"]') { '"' + ($_ -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"' } else { $_ } }) -join ' ')
}

# git with a deadline and no credential prompts. $Repo = $null runs without -C (e.g. ls-remote of a URL). Returns @{ Code; Out; Err }.
function Invoke-NtisGit {
  param([string]$Repo, [Parameter(Mandatory)][string[]]$GitArgs, [int]$TimeoutSec = 120, [string]$StdIn = $null)
  $git = (Get-Command git -ErrorAction Stop).Source
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $git
  $all = @('-c', 'core.quotepath=off')
  if ($Repo) { $all += @('-C', $Repo) }
  $psi.Arguments = ConvertTo-NtisArgLine ($all + $GitArgs)
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.RedirectStandardInput = ($null -ne $StdIn)
  $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
  $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
  $psi.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'
  $p = [System.Diagnostics.Process]::Start($psi)
  if ($null -ne $StdIn) {
    $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($StdIn)
    $p.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $p.StandardInput.Close()
  }
  $errTask = $p.StandardError.ReadToEndAsync()
  $outTask = $p.StandardOutput.ReadToEndAsync()
  if (-not $p.WaitForExit($TimeoutSec * 1000)) {
    try { & taskkill.exe /F /T /PID $p.Id 2>&1 | Out-Null } catch { }   # our own child tree, by PID
    return @{ Code = -1; Out = ''; Err = "git timed out after ${TimeoutSec}s" }
  }
  $p.WaitForExit()
  return @{ Code = $p.ExitCode; Out = $outTask.Result.TrimEnd(); Err = $errTask.Result.Trim() }
}

# Run a program with a hard deadline; output goes to temp files (never an inherited pipe). On timeout the child process tree
# (our own PID) is killed. Returns @{ Code; TimedOut; Tail } where Tail = last lines of stdout+stderr.
function Invoke-NtisDeadline {
  param([Parameter(Mandatory)][string]$File, [string[]]$ArgList = @(), [int]$TimeoutSec = 300, [string]$WorkDir, [int]$TailLines = 15)
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('ntis-dl-' + [Guid]::NewGuid().ToString('N'))
  $outF = "$tmp.out"; $errF = "$tmp.err"
  try {
    $sp = @{ FilePath = $File; WindowStyle = 'Hidden'; PassThru = $true; RedirectStandardOutput = $outF; RedirectStandardError = $errF }
    if ($ArgList.Count -gt 0) { $sp.ArgumentList = (ConvertTo-NtisArgLine $ArgList) }
    if ($WorkDir) { $sp.WorkingDirectory = $WorkDir }
    $p = Start-Process @sp
    $null = $p.Handle
    $sw = [Diagnostics.Stopwatch]::StartNew()
    while (-not $p.HasExited -and $sw.Elapsed.TotalSeconds -lt $TimeoutSec) { Start-Sleep -Milliseconds 500 }
    $timedOut = -not $p.HasExited
    if ($timedOut) { try { & taskkill.exe /F /T /PID $p.Id 2>&1 | Out-Null } catch { } ; $code = -1 }
    else { $p.WaitForExit(); $code = $p.ExitCode; if ($null -eq $code -or "$code" -eq '') { $code = -2 } }
    $lines = @()
    foreach ($f in $outF, $errF) { if (Test-Path -LiteralPath $f) { $lines += @(Get-Content -LiteralPath $f -ErrorAction SilentlyContinue) } }
    $tail = @($lines | Select-Object -Last $TailLines) -join "`n"
    $failed = @($lines | Where-Object { $_ -match '^\s*not ok ' } | Select-Object -First 10) -join "`n"   # failing test names of a node --test run
    return @{ Code = $code; TimedOut = $timedOut; Tail = $tail; Failed = $failed }
  } finally { Remove-Item -LiteralPath $outF, $errF -Force -ErrorAction SilentlyContinue }
}

# npm (npm.cmd) through cmd.exe with a deadline, in $WorkDir. Returns the Invoke-NtisDeadline result.
function Invoke-NtisNpm {
  param([Parameter(Mandatory)][string]$WorkDir, [Parameter(Mandatory)][string]$NpmArgs, [int]$TimeoutSec = 900)
  return (Invoke-NtisDeadline -File 'cmd.exe' -ArgList @('/d', '/c', "npm $NpmArgs") -TimeoutSec $TimeoutSec -WorkDir $WorkDir)
}

function Get-NtisFileSha256 {
  param([Parameter(Mandatory)][string]$Path)
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $null }
  return (Get-FileHash -Algorithm SHA256 -LiteralPath $Path).Hash.ToLowerInvariant()
}

# deploy/release-cli.js (dependency-free release tooling). -Script lets 08-update use its pre-update snapshot.
function Invoke-NtisReleaseCli {
  param([Parameter(Mandatory)][string[]]$CliArgs, [string]$StdIn = $null, [string]$Script)
  if (-not $Script) { $Script = Join-Path $script:RepoRoot 'deploy\release-cli.js' }
  return (Invoke-NtisCli -CliArgs $CliArgs -StdIn $StdIn -Script $Script -TimeoutSec 120)
}

# Move a directory; a plain rename (same volume) first, robocopy /MOVE when that fails (e.g. across volumes or a locked handle).
function Move-NtisDirectory {
  param([Parameter(Mandatory)][string]$From, [Parameter(Mandatory)][string]$To)
  try { Move-Item -LiteralPath $From -Destination $To -ErrorAction Stop; return } catch { Write-Host "[INFO] rename failed ($($_.Exception.Message)); using robocopy /MOVE" }
  $r = Invoke-NtisDeadline -File 'robocopy.exe' -ArgList @($From, $To, '/MOVE', '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1') -TimeoutSec 1800
  if ($r.Code -ge 8) { throw "robocopy /MOVE failed (exit $($r.Code)): $($r.Tail)" }
  if (Test-Path -LiteralPath $From) { Remove-Item -LiteralPath $From -Recurse -Force -ErrorAction SilentlyContinue }
}
