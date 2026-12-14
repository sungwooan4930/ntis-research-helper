<#
.SYNOPSIS
  Create or update config\local.json for the NTIS helper local AI service, using the diagnostics report.
.DESCRIPTION
  Reads diagnostics.json (from 00-diagnose; run automatically if none exists), lets you pick the model and
  llama-server, checks that the llama-server supports the flags this service needs, optionally offers the
  official llama.cpp release download, writes the config (existing file is backed up and merged: keys you
  edited by hand are kept), then creates secrets and local-gateway\.env (only if missing).

  Existing llama.cpp / model files are never modified or overwritten. A downloaded llama.cpp is extracted to
  <dataDir>\llama.cpp\b<build>\ only. LoRAs are never auto-selected; only the approved Korean-fix LoRA
  (see deploy\lib\lora-policy.js) can be added, and only if you ask for it.

  Prompts: -Yes accepts only the safe prompts (defaults). Downloads ALWAYS need an explicit Y typed by the
  user. -AllowDownload auto-accepts the download prompt and is for automated tests only.
  Scripted selection: -ModelIndex, -LlamaServerIndex, -LlamaServerPath, -ModelPath, -Profile, -NoLora, -LoraIndex.
  Exit codes: 0 done, 1 error, 2 stopped (llama-server not usable and download declined).
#>
param(
  [string]$ConfigPath,
  [string]$DiagnosticsPath,
  [string]$DataDir,
  [switch]$Yes,
  [switch]$AllowDownload,
  [int]$ModelIndex = 0,
  [string]$ModelPath,
  [int]$LlamaServerIndex = 0,
  [string]$LlamaServerPath,
  [string]$Profile,
  [switch]$NoLora,
  [int[]]$LoraIndex = @(),
  [int]$TargetBuild = 13171
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')
$repoRoot = Get-RepoRoot
if (-not $ConfigPath) { $ConfigPath = Get-DefaultConfigPath }
$ConfigPath = [System.IO.Path]::GetFullPath($ConfigPath)
$ts = Get-Date -Format 'yyyyMMdd-HHmmss'

function Get-Prop($Obj, [string]$Name) {
  if ($null -eq $Obj) { return $null }
  $p = $Obj.PSObject.Properties[$Name]
  if ($null -eq $p) { return $null }
  return $p.Value
}
function Stop-Configure([string]$Msg, [int]$Code = 1) {
  Write-Host "[FAIL] $Msg" -ForegroundColor Red
  exit $Code
}

# ---------------------------------------------------------------- existing config
$existing = $null
if (Test-Path -LiteralPath $ConfigPath) {
  try { $existing = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json }
  catch { Stop-Configure "Existing config is not valid JSON: $ConfigPath ($($_.Exception.Message)). Fix or move it, then run again." }
}

$dataDirRaw = $DataDir
if (-not $dataDirRaw) { $dataDirRaw = Get-Prop $existing 'dataDir' }
if (-not $dataDirRaw) { $dataDirRaw = '%USERPROFILE%\NTISHelper' }
$dataDirFull = [Environment]::ExpandEnvironmentVariables([string]$dataDirRaw)
Write-Host '== NTIS helper: configure =='
Write-Host "Config : $ConfigPath"
Write-Host "DataDir: $dataDirFull"

# ---------------------------------------------------------------- diagnostics
if (-not $DiagnosticsPath) {
  $reports = Join-Path $dataDirFull 'reports'
  if (Test-Path -LiteralPath $reports) {
    $latest = Get-ChildItem -LiteralPath $reports -Directory -ErrorAction SilentlyContinue |
      ForEach-Object { Join-Path $_.FullName 'diagnostics.json' } |
      Where-Object { Test-Path -LiteralPath $_ } |
      ForEach-Object { Get-Item -LiteralPath $_ } |
      Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($latest) { $DiagnosticsPath = $latest.FullName }
  }
  if (-not $DiagnosticsPath) {
    Write-Host '[INFO] No diagnostics report found; running 00-diagnose.ps1 first (may take a few minutes).'
    $outDir = Join-Path (Join-Path $dataDirFull 'reports') $ts
    & (Join-Path $PSScriptRoot '00-diagnose.ps1') -OutDir $outDir -ConfigPath $ConfigPath
    $DiagnosticsPath = Join-Path $outDir 'diagnostics.json'
  }
}
if (-not (Test-Path -LiteralPath $DiagnosticsPath)) { Stop-Configure "diagnostics.json not found: $DiagnosticsPath" }
Write-Host "Diagnostics: $DiagnosticsPath"
$diag = Get-Content -LiteralPath $DiagnosticsPath -Raw -Encoding UTF8 | ConvertFrom-Json

$gpu = Get-Prop $diag 'gpu'
$vramMiB = Get-Prop $gpu 'vramTotalMiB'
$driverCuda = Get-Prop $gpu 'driverCudaVersion'

# ---------------------------------------------------------------- model
$models = @()
foreach ($m in @(Get-Prop $diag 'models')) {
  if ($null -eq $m) { continue }
  if ((Get-Prop $m 'kind') -ne 'model') { continue }   # never LoRA / small-gguf
  $p = [string](Get-Prop $m 'path')
  if (-not $p) { continue }
  if ($p -match '-(\d{5})-of-\d{5}\.gguf$' -and $Matches[1] -ne '00001') { continue }   # only the first split part
  $models += [pscustomobject]@{ path = $p; name = [string](Get-Prop $m 'name'); sizeGB = (Get-Prop $m 'sizeGB'); pref = [int]($p -notmatch 'Qwen4-35B-A3B') }
}
$models = @($models | Sort-Object pref, path)
if ($ModelPath) {
  if (-not (Test-Path -LiteralPath $ModelPath)) { Stop-Configure "-ModelPath not found: $ModelPath" }
  $models = @([pscustomobject]@{ path = $ModelPath; name = (Split-Path $ModelPath -Leaf); sizeGB = $null; pref = 0 })
}
$existingModel = Get-Prop $existing 'modelPath'
if ($existingModel -and -not ($models | Where-Object { $_.path -ieq $existingModel }) -and (Test-Path -LiteralPath $existingModel) -and -not $ModelPath) {
  $models = @([pscustomobject]@{ path = $existingModel; name = (Split-Path $existingModel -Leaf); sizeGB = $null; pref = 0 }) + $models
}
if ($models.Count -eq 0) {
  Stop-Configure 'No model (.gguf >= 1 GB) found in diagnostics. Put the model on this PC and re-run 00-diagnose.ps1, or pass -ModelPath <first .gguf part>.'
}
Write-Host ''
Write-Host 'Model candidates:'
$defModel = 1
for ($i = 0; $i -lt $models.Count; $i++) {
  $sz = ''
  if ($null -ne $models[$i].sizeGB) { $sz = ' ({0} GB)' -f $models[$i].sizeGB }
  Write-Host ('  {0}) {1}{2}' -f ($i + 1), $models[$i].path, $sz)
  if ($existingModel -and $models[$i].path -ieq $existingModel) { $defModel = $i + 1 }
}
$mi = Read-NtisChoice -Question 'Select model' -Max $models.Count -Preset $ModelIndex -Default $defModel -Yes:$Yes
$modelSel = $models[$mi - 1].path
if ($modelSel -match '^(.*)-00001-of-(\d{5})\.gguf$') {
  $pre = $Matches[1]; $n = [int]$Matches[2]
  for ($k = 2; $k -le $n; $k++) {
    $part = '{0}-{1:00000}-of-{2}.gguf' -f $pre, $k, $Matches[2]
    if (-not (Test-Path -LiteralPath $part)) { Stop-Configure "Split model part missing: $part" }
  }
}
Write-Host "[OK] model: $modelSel"

# ---------------------------------------------------------------- llama-server candidates
function Get-BuildHint([string]$Text) {
  if ($Text -match '\(build\s+(\d+)') { return [int]$Matches[1] }
  return -1
}
$existingLlama = Get-Prop $existing 'llamaServerPath'
$servers = New-Object System.Collections.ArrayList
$seen = @{}
function Add-Server([string]$Path, [string]$Version) {
  if (-not $Path) { return }
  $key = $Path.ToLowerInvariant()
  if ($seen.ContainsKey($key)) { return }
  if (-not (Test-Path -LiteralPath $Path)) { return }
  if (-not $Version) {
    $v = Invoke-ExeCapture -File $Path -ArgString '--version' -TimeoutSec 20
    if ($v.ok) { $Version = $v.text } else { $Version = '' }
  }
  $seen[$key] = $true
  [void]$servers.Add([pscustomobject]@{ path = $Path; version = $Version; build = (Get-BuildHint $Version) })
}
if ($LlamaServerPath) {
  if (-not (Test-Path -LiteralPath $LlamaServerPath)) { Stop-Configure "-LlamaServerPath not found: $LlamaServerPath" }
  Add-Server $LlamaServerPath $null
} else {
  foreach ($s in @(Get-Prop $diag 'llamaServers')) {
    if ($null -ne $s) { Add-Server ([string](Get-Prop $s 'path')) ([string](Get-Prop $s 'version')) }
  }
  if ($existingLlama) { Add-Server ([string]$existingLlama) $null }
  $dl = Join-Path $dataDirFull 'llama.cpp'
  if (Test-Path -LiteralPath $dl) {
    foreach ($f in @(Get-ChildItem -LiteralPath $dl -Filter 'llama-server.exe' -Recurse -Depth 2 -ErrorAction SilentlyContinue)) { Add-Server $f.FullName $null }
  }
}
$sorted = @($servers | Sort-Object -Property @{ Expression = 'build'; Descending = $true }, path)
$selServer = $null
$serverFromDownload = $false
if ($sorted.Count -gt 0) {
  Write-Host ''
  Write-Host 'llama-server candidates:'
  $defSrv = 1
  for ($i = 0; $i -lt $sorted.Count; $i++) {
    $vt = ''
    if ($sorted[$i].version) { $vt = '  [' + (($sorted[$i].version -split "`r?`n")[0]) + ']' }
    Write-Host ('  {0}) {1}{2}' -f ($i + 1), $sorted[$i].path, $vt)
    if ($existingLlama -and $sorted[$i].path -ieq $existingLlama) { $defSrv = $i + 1 }
  }
  $si = Read-NtisChoice -Question 'Select llama-server' -Max $sorted.Count -Preset $LlamaServerIndex -Default $defSrv -Yes:$Yes
  $selServer = $sorted[$si - 1].path
} else {
  Write-Host '[WARN] No llama-server.exe found on this PC.'
}

# ---------------------------------------------------------------- capability check
function Test-LlamaCapability([string]$Exe) {
  $ver = Invoke-ExeCapture -File $Exe -ArgString '--version' -TimeoutSec 30
  $help = Invoke-ExeCapture -File $Exe -ArgString '--help' -TimeoutSec 60
  $vt = ''; $ht = ''
  if ($ver.ok) { $vt = $ver.text }
  if ($help.ok) { $ht = $help.text }
  $payload = @{ help = $ht; version = $vt; driverCuda = $driverCuda } | ConvertTo-Json -Compress
  $r = Invoke-NtisCli -CliArgs @('llama-check') -StdIn $payload
  if ($r.Code -ne 0 -and $r.Code -ne 5) { throw "llama-check failed (exit $($r.Code)): $($r.Err)" }
  $d = $r.Out | ConvertFrom-Json
  $ran = ($ver.ok -or $help.ok)
  return [pscustomobject]@{ ok = [bool]$d.ok; build = $d.build; minBuild = $d.minBuild; missing = @($d.missing); cudaAsset = $d.cudaAsset; ran = $ran }
}

function Resolve-LlamaAssets([int]$Build, [string]$CudaAsset) {
  # Returns @{ main=@{name;url;size;digest}; cudart=@{...} } or throws. GitHub API read-only GET first,
  # then (cuda-12.4 / 13.5 only) a URL built from the known naming pattern, verified with HEAD.
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $tag = "b$Build"
  $base = "https://github.com/ggml-org/llama.cpp/releases/download/$tag"
  $relPrefix = 'https://github.com/ggml-org/llama.cpp/releases/download/'
  $assets = $null
  try {
    $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/ggml-org/llama.cpp/releases/tags/$tag" -Headers @{ 'User-Agent' = 'ntis-deploy' } -TimeoutSec 30
    $assets = @($rel.assets)
  } catch { Write-Host "[WARN] GitHub API lookup failed: $($_.Exception.Message)" }
  $ver = $null
  if ($assets) {
    if ($CudaAsset -eq 'cuda-12.4') { $ver = '12.4' }
    else {
      $vs = @($assets | ForEach-Object { if ($_.name -match "^llama-$tag-bin-win-cuda-(13\.\d+)-x64\.zip$") { $Matches[1] } } | Sort-Object { [version]$_ } -Descending)
      if ($vs.Count -gt 0) { $ver = $vs[0] }
    }
    if ($ver) {
      $mainName = "llama-$tag-bin-win-cuda-$ver-x64.zip"
      $rtName = "cudart-llama-bin-win-cuda-$ver-x64.zip"
      $a = $assets | Where-Object { $_.name -eq $mainName } | Select-Object -First 1
      $b = $assets | Where-Object { $_.name -eq $rtName } | Select-Object -First 1
      if ($a -and $b) {
        foreach ($x in @($a, $b)) {
          if (-not ([string]$x.browser_download_url).StartsWith($relPrefix, [StringComparison]::Ordinal)) { throw "Unexpected download URL (not $relPrefix): $($x.browser_download_url)" }
        }
        return @{
          main   = @{ name = $mainName; url = $a.browser_download_url; size = [int64]$a.size; digest = (Get-Prop $a 'digest') }
          cudart = @{ name = $rtName; url = $b.browser_download_url; size = [int64]$b.size; digest = (Get-Prop $b 'digest') }
        }
      }
    }
  }
  $ver = if ($CudaAsset -eq 'cuda-12.4') { '12.4' } else { '13.5' }
  $mainName = "llama-$tag-bin-win-cuda-$ver-x64.zip"
  $rtName = "cudart-llama-bin-win-cuda-$ver-x64.zip"
  $out = @{}
  foreach ($pair in @(@('main', $mainName), @('cudart', $rtName))) {
    $u = "$base/$($pair[1])"
    $len = 0
    try {
      $h = Invoke-WebRequest -Uri $u -Method Head -UseBasicParsing -TimeoutSec 30
      [void][int64]::TryParse([string]$h.Headers['Content-Length'], [ref]$len)
    } catch { throw "Cannot confirm release asset $($pair[1]) (HEAD $u failed: $($_.Exception.Message))" }
    $out[$pair[0]] = @{ name = $pair[1]; url = $u; size = [int64]$len; digest = $null }
  }
  return $out
}

function Install-LlamaRelease([int]$Build, [string]$CudaAsset) {
  $target = Join-Path (Join-Path $dataDirFull 'llama.cpp') "b$Build"
  $exe = Join-Path $target 'llama-server.exe'
  if ((Test-Path -LiteralPath $exe) -and (Test-Path -LiteralPath (Join-Path $target '.ntis-complete'))) { Write-Host "[SKIP] already extracted: $target"; return $exe }
  $assets = Resolve-LlamaAssets -Build $Build -CudaAsset $CudaAsset
  $totalMB = [math]::Round(($assets.main.size + $assets.cudart.size) / 1MB)
  Write-Host ''
  Write-Host "Official llama.cpp release b$Build ($CudaAsset), from GitHub ggml-org/llama.cpp:"
  Write-Host ("  {0}  ({1} MB)" -f $assets.main.name, [math]::Round($assets.main.size / 1MB))
  Write-Host ("  {0}  ({1} MB)" -f $assets.cudart.name, [math]::Round($assets.cudart.size / 1MB))
  Write-Host "  Extracts to: $target  (your existing llama.cpp is not touched)"
  if (-not (Confirm-Ntis -Question "Download about $totalMB MB now?" -Kind restricted -Yes:$Yes -AllowDownload:$AllowDownload)) { return $null }
  $unverified = @($assets.main, $assets.cudart | Where-Object { -not ($_.digest -and ([string]$_.digest) -match '^sha256:[0-9a-fA-F]{64}$') })
  if ($unverified.Count -gt 0) {
    # Never auto-accepted: neither -Yes nor -AllowDownload applies here.
    if (-not (Confirm-Ntis -Question 'This download cannot be verified (no published SHA-256). Continue?' -Kind restricted)) { return $null }
  }
  $dlDir = Join-Path $dataDirFull 'downloads'
  New-Item -ItemType Directory -Force -Path $dlDir | Out-Null
  $zips = @()
  $old = $ProgressPreference; $ProgressPreference = 'SilentlyContinue'
  try {
    foreach ($k in @('main', 'cudart')) {
      $a = $assets[$k]
      $zip = Join-Path $dlDir $a.name
      Write-Host "Downloading $($a.name) ..."
      Invoke-WebRequest -Uri $a.url -OutFile $zip -UseBasicParsing
      if ($a.digest -and ([string]$a.digest) -match '^sha256:([0-9a-fA-F]{64})$') {
        $want = $Matches[1].ToLowerInvariant()
        $got = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($got -ne $want) { Remove-Item -LiteralPath $zip -Force; throw "SHA256 mismatch for $($a.name); file deleted. Try again." }
        Write-Host '[OK] sha256 verified'
      } else { Write-Host '[WARN] not verified (confirmed by user)' }
      $zips += $zip
    }
  } finally { $ProgressPreference = $old }
  [void](Install-ZipSet -Zips $zips -Target $target -TempRoot (Join-Path (Join-Path $dataDirFull 'llama.cpp') '.tmp'))
  if (-not (Test-Path -LiteralPath $exe)) { throw "llama-server.exe not found after extracting into $target" }
  return $exe
}

if ($selServer) {
  $cap = Test-LlamaCapability $selServer
} else {
  $cap = [pscustomobject]@{ ok = $false; build = $null; minBuild = $TargetBuild; missing = @(); cudaAsset = (& {
        $r = Invoke-NtisCli -CliArgs @('llama-check') -StdIn (@{ help = ''; version = ''; driverCuda = $driverCuda } | ConvertTo-Json -Compress)
        ($r.Out | ConvertFrom-Json).cudaAsset }); ran = $false }
}
if ($cap.ok) {
  Write-Host "[OK] llama-server supports all required flags (build $($cap.build)): no download needed."
} else {
  Write-Host ''
  if ($selServer -and -not $cap.ran) { Write-Host "[WARN] could not run: $selServer" }
  elseif ($selServer) {
    $why = @()
    if ($null -eq $cap.build) { $why += 'build number unknown' } elseif ($cap.build -lt $cap.minBuild) { $why += "build $($cap.build) < $($cap.minBuild)" }
    if ($cap.missing.Count -gt 0) { $why += ('missing flags: ' + ($cap.missing -join ', ')) }
    Write-Host ("[WARN] selected llama-server is not usable ({0})" -f ($why -join '; '))
  }
  if (-not $cap.cudaAsset) {
    Stop-Configure ("No supported official CUDA build for this PC (driver CUDA version: {0}; needs >= 12.4). Update the NVIDIA driver, then run again." -f $driverCuda)
  }
  $newExe = Install-LlamaRelease -Build $TargetBuild -CudaAsset $cap.cudaAsset
  if (-not $newExe) {
    Write-Host '[STOP] Download declined. Nothing was written. To use a different llama-server, run again with -LlamaServerPath <path>.'
    exit 2
  }
  $cap2 = Test-LlamaCapability $newExe
  if (-not $cap2.ok) { Stop-Configure "Downloaded llama-server still fails the capability check (missing: $($cap2.missing -join ', '); build: $($cap2.build))." }
  $selServer = $newExe
  Write-Host "[OK] using downloaded llama-server: $selServer"
}

# ---------------------------------------------------------------- profile
$profDir = Join-Path $repoRoot 'config\profiles'
$profiles = @(Get-ChildItem -LiteralPath $profDir -Filter '*.json' | ForEach-Object { $_.BaseName } | Sort-Object)
$suggest = 'personal-rtx3070-8g'
if ($null -ne $vramMiB -and [double]$vramMiB -ge 11 * 1024) { $suggest = 'lab-rtx3060-12g' }
$defProf = $suggest
$existingProf = Get-Prop $existing 'profile'
if ($existingProf -and ($profiles -contains $existingProf)) { $defProf = $existingProf }
if ($Profile) {
  if ($profiles -notcontains $Profile) { Stop-Configure "Unknown -Profile '$Profile'. Available: $($profiles -join ', ')" }
  $profSel = $Profile
} else {
  Write-Host ''
  Write-Host ("Profiles (GPU VRAM: {0} MiB; suggested: {1}):" -f $vramMiB, $suggest)
  $dp = 1
  for ($i = 0; $i -lt $profiles.Count; $i++) {
    Write-Host ('  {0}) {1}' -f ($i + 1), $profiles[$i])
    if ($profiles[$i] -eq $defProf) { $dp = $i + 1 }
  }
  $pi = Read-NtisChoice -Question 'Select profile' -Max $profiles.Count -Default $dp -Yes:$Yes
  $profSel = $profiles[$pi - 1]
}
Write-Host "[OK] profile: $profSel"

# ---------------------------------------------------------------- service LoRA (default: none)
$koreanHash = $null
$nodeExe = (Get-Command node -ErrorAction Stop).Source
$kr = Invoke-ExeCapture -File $nodeExe -ArgString ('-e "process.stdout.write(require(process.argv[1]).KOREAN_LORA_SHA256)" "' + (Join-Path $repoRoot 'deploy\lib\lora-policy.js') + '"') -TimeoutSec 20
if ($kr.ok -and $kr.exitCode -eq 0) { $koreanHash = $kr.text.Trim().ToLowerInvariant() }
if (-not $koreanHash) { Stop-Configure 'Could not read the approved LoRA hash from deploy\lib\lora-policy.js' }

$serviceLoras = @()
$existingLoras = Get-Prop $existing 'serviceLoras'
if ($null -ne $existingLoras) { $serviceLoras = @($existingLoras) }
if (-not $NoLora) {
  $tmp = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\')
  $loras = @(@(Get-Prop $diag 'loras') | Where-Object { $null -ne $_ } | Where-Object { -not ([string](Get-Prop $_ 'path')).StartsWith($tmp, [StringComparison]::OrdinalIgnoreCase) } |
      Sort-Object { [string](Get-Prop $_ 'path') } -Unique)
  if ($loras.Count -gt 0) {
    Write-Host ''
    Write-Host 'Detected LoRA files (never used unless you choose; default is NO LoRA):'
    for ($i = 0; $i -lt $loras.Count; $i++) {
      $h = [string](Get-Prop $loras[$i] 'sha256')
      $tag = 'not approved by policy'
      if ($h -and $h.ToLowerInvariant() -eq $koreanHash) { $tag = 'approved Korean-fix LoRA' }
      Write-Host ('  {0}) {1}  [{2}]' -f ($i + 1), (Get-Prop $loras[$i] 'path'), $tag)
    }
    $picks = @($LoraIndex)
    if ($picks.Count -eq 0 -and -not $Yes) {
      $ans = Read-Host 'Use for service? Enter number(s) separated by commas (default N = none)'
      foreach ($t in (("$ans") -split '[,\s]+')) { $n = 0; if ([int]::TryParse($t, [ref]$n)) { $picks += $n } }
    }
    if ($picks.Count -gt 0) {
      $serviceLoras = @()
      foreach ($n in $picks) {
        if ($n -lt 1 -or $n -gt $loras.Count) { Write-Host "[WARN] LoRA number $n ignored (out of range)"; continue }
        $l = $loras[$n - 1]
        $h = [string](Get-Prop $l 'sha256')
        if ($h -and $h.ToLowerInvariant() -eq $koreanHash) { $serviceLoras += [string](Get-Prop $l 'path'); Write-Host "[OK] LoRA added: $(Get-Prop $l 'path')" }
        else { Write-Host "[REJECTED] $(Get-Prop $l 'path'): sha256 is not the approved Korean-fix LoRA; policy rejects it, not added." }
      }
    }
  }
} else {
  $serviceLoras = @()
}
Write-Host ("[OK] service LoRAs: {0}" -f $(if ($serviceLoras.Count -eq 0) { 'none' } else { $serviceLoras -join '; ' }))

# ---------------------------------------------------------------- merge + write
$merged = [ordered]@{}
if ($existing) { foreach ($p in $existing.PSObject.Properties) { $merged[$p.Name] = $p.Value } }
$merged['version'] = 1
if (-not $merged.Contains('dataDir') -or $DataDir) { $merged['dataDir'] = $dataDirRaw }
$merged['profile'] = $profSel
$merged['llamaServerPath'] = $selServer
$merged['modelPath'] = $modelSel
if (-not $merged.Contains('servicePorts')) { $merged['servicePorts'] = [ordered]@{ llama = 9931; gateway = 8081 } }
$merged['serviceLoras'] = @($serviceLoras)
if (-not $merged.Contains('overrides')) { $merged['overrides'] = [ordered]@{} }

$newJson = ($merged | ConvertTo-Json -Depth 8)
$oldCompact = $null
if ($existing) { $o2 = [ordered]@{}; foreach ($p in $existing.PSObject.Properties) { $o2[$p.Name] = $p.Value }; $oldCompact = ($o2 | ConvertTo-Json -Depth 8 -Compress) }
$newCompact = ($merged | ConvertTo-Json -Depth 8 -Compress)

Write-Host ''
if ($existing -and $oldCompact -eq $newCompact) {
  Write-Host '[SKIP] config unchanged (same answers): no write, no backup.'
} else {
  if (-not (Confirm-Ntis -Question "Write config to $ConfigPath ?" -Kind safe -Yes:$Yes)) { Write-Host '[STOP] Not written.'; exit 2 }
  $cfgDir = Split-Path -Parent $ConfigPath
  New-Item -ItemType Directory -Force -Path $cfgDir | Out-Null
  $tmpPath = "$ConfigPath.new"
  Write-Utf8NoBom $tmpPath ($newJson + "`r`n")
  try { [void](Get-NtisConfig -ConfigPath $tmpPath) }
  catch { Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue; Stop-Configure "New config failed validation, nothing changed: $($_.Exception.Message)" }
  if ($existing) {
    $bdir = Join-Path (Join-Path $dataDirFull 'backups') $ts
    New-Item -ItemType Directory -Force -Path $bdir | Out-Null
    Copy-Item -LiteralPath $ConfigPath -Destination (Join-Path $bdir 'local.json') -Force
    Write-Host "[OK] backup: $(Join-Path $bdir 'local.json')"
  }
  Move-Item -LiteralPath $tmpPath -Destination $ConfigPath -Force
  Write-Host "[OK] config written: $ConfigPath"
}

# ---------------------------------------------------------------- validate, secrets, launch check
try { $cfg = Get-NtisConfig -ConfigPath $ConfigPath } catch { Stop-Configure "Config validation failed: $($_.Exception.Message)" }
Initialize-NtisSecrets -Config $cfg
try {
  $launch = Get-LlamaLaunch -Config $cfg
  Write-Host "[OK] llama-server launch arguments resolve ($(@($launch.args).Count) args, LoRA policy passed)"
} catch { Stop-Configure "Launch check failed: $($_.Exception.Message)" }

Write-Host ''
Write-Host '== Done =='
Write-Host "  model       : $modelSel"
Write-Host "  llama-server: $selServer"
Write-Host "  profile     : $profSel"
Write-Host "  secrets     : $($cfg.secretsDir)"
Write-Host 'Next: 05-start.ps1'
exit 0
