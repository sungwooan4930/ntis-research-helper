<#
.SYNOPSIS
  Hardware / install diagnosis for the NTIS helper local AI service.
  Pure PowerShell 5.1, works before Node is installed.
.DESCRIPTION
  Writes diagnostics.json (full local paths; localOnly=true, redact before sharing)
  to -OutDir, or <dataDir>\reports\<yyyyMMdd-HHmmss>\ (dataDir from config\local.json
  if present, else %USERPROFILE%\NTISHelper).
  Reads no file contents except hashing LoRA files. Records no environment variables.
#>
param(
  [string]$OutDir,
  [string]$ConfigPath,
  [string[]]$SearchPaths = @(),
  [int]$MaxSearchSeconds = 300,
  [int]$MaxDepth = 4
)

$ErrorActionPreference = 'Continue'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $ConfigPath) { $ConfigPath = Join-Path $repoRoot 'config\local.json' }
$startedAt = Get-Date
$ts = $startedAt.ToString('yyyyMMdd-HHmmss')


# ---- output dir ----
$dataDir = $null
if (Test-Path -LiteralPath $ConfigPath) {
  try {
    $cfg = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($cfg.dataDir) { $dataDir = [Environment]::ExpandEnvironmentVariables([string]$cfg.dataDir) }
  } catch { $dataDir = $null }
}
if (-not $dataDir) { $dataDir = Join-Path $env:USERPROFILE 'NTISHelper' }
if (-not $OutDir) { $OutDir = Join-Path (Join-Path $dataDir 'reports') $ts }

function Invoke-Capture {
  # Run an exe with a timeout; returns @{ ok; exitCode; text; reason }
  param([string]$File, [string]$ArgString, [int]$TimeoutSec = 10)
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
      try { $p.Kill() } catch {}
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

function Get-ToolVersion([string]$name, [string]$verArg) {
  $c = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $c) { return [ordered]@{ found = $false; version = $null; path = $null; reason = "$name not found on PATH" } }
  $x = Invoke-Capture -File $c.Source -ArgString $verArg -TimeoutSec 15
  if ($x.ok -and $x.text) {
    return [ordered]@{ found = $true; version = ($x.text -split "`r?`n")[0].Trim(); path = $c.Source; reason = $null }
  }
  return [ordered]@{ found = $true; version = $null; path = $c.Source; reason = $x.reason }
}

$diag = [ordered]@{
  schema      = 1
  localOnly   = $true
  note        = 'Contains full local paths. Redact (home -> ~) before sharing outside this PC.'
  generatedAt = $startedAt.ToString('o')
  scriptVersion = 1
}

# ---- OS ----
try {
  $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
  $diag.os = [ordered]@{
    caption = $os.Caption; version = $os.Version; build = $os.BuildNumber; architecture = $os.OSArchitecture
  }
  $diag.ram = [ordered]@{
    totalGB = [math]::Round($os.TotalVisibleMemorySize / 1MB, 2)
    freeGB  = [math]::Round($os.FreePhysicalMemory / 1MB, 2)
  }
} catch {
  $diag.os = [ordered]@{ error = $_.Exception.Message }
  $diag.ram = [ordered]@{ error = $_.Exception.Message }
}

# ---- CPU ----
try {
  $cpus = @(Get-CimInstance Win32_Processor -ErrorAction Stop)
  $diag.cpu = @($cpus | ForEach-Object {
    [ordered]@{ name = $_.Name.Trim(); cores = $_.NumberOfCores; logicalProcessors = $_.NumberOfLogicalProcessors; maxClockMHz = $_.MaxClockSpeed }
  })
} catch { $diag.cpu = [ordered]@{ error = $_.Exception.Message } }

# ---- memory modules ----
try {
  $diag.memoryModules = @(Get-CimInstance Win32_PhysicalMemory -ErrorAction Stop | ForEach-Object {
    [ordered]@{ capacityGB = [math]::Round($_.Capacity / 1GB, 1); speedMHz = $_.Speed; configuredSpeedMHz = $_.ConfiguredClockSpeed; manufacturer = ([string]$_.Manufacturer).Trim() }
  })
} catch { $diag.memoryModules = [ordered]@{ error = $_.Exception.Message } }

# ---- page file ----
try {
  $diag.pageFile = @(Get-CimInstance Win32_PageFileUsage -ErrorAction Stop | ForEach-Object {
    [ordered]@{ path = $_.Name; allocatedMB = $_.AllocatedBaseSize; currentUsageMB = $_.CurrentUsage; peakUsageMB = $_.PeakUsage }
  })
} catch { $diag.pageFile = [ordered]@{ error = $_.Exception.Message } }

# ---- disks ----
$fixedRoots = @()
try {
  $disks = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' -ErrorAction Stop)
  $diag.disks = @($disks | ForEach-Object {
    [ordered]@{ drive = $_.DeviceID; volumeName = $_.VolumeName; fileSystem = $_.FileSystem
                sizeGB = [math]::Round($_.Size / 1GB, 1); freeGB = [math]::Round($_.FreeSpace / 1GB, 1) }
  })
  $fixedRoots = @($disks | ForEach-Object { $_.DeviceID + '\' })
} catch { $diag.disks = [ordered]@{ error = $_.Exception.Message } }

# ---- GPU ----
$gpu = [ordered]@{ available = $false; name = $null; vramTotalMiB = $null; vramFreeMiB = $null; driverVersion = $null; driverCudaVersion = $null; reason = $null }
$smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $smi) {
  $gpu.reason = 'nvidia-smi not found on PATH (NVIDIA driver missing or not installed)'
} else {
  $q = Invoke-Capture -File $smi.Source -ArgString '--query-gpu=name,memory.total,memory.free,driver_version --format=csv,noheader,nounits' -TimeoutSec 20
  if ($q.ok -and $q.exitCode -eq 0 -and $q.text) {
    $gpus = @()
    foreach ($line in ($q.text -split "`r?`n")) {
      $f = @($line -split ',' | ForEach-Object { $_.Trim() })
      if ($f.Count -lt 4) { continue }
      $tot = 0; $free = 0
      $okT = [int]::TryParse($f[1], [ref]$tot)
      $okF = [int]::TryParse($f[2], [ref]$free)
      $gpus += [ordered]@{ name = $f[0]; vramTotalMiB = $(if ($okT) { $tot } else { $null }); vramFreeMiB = $(if ($okF) { $free } else { $null }); driverVersion = $f[3] }
    }
    if ($gpus.Count -gt 0) {
      $gpu.available = $true
      $gpu.name = $gpus[0].name
      $gpu.vramTotalMiB = $gpus[0].vramTotalMiB
      $gpu.vramFreeMiB = $gpus[0].vramFreeMiB
      $gpu.driverVersion = $gpus[0].driverVersion
      $gpu.all = $gpus
    } else { $gpu.reason = "unexpected nvidia-smi output: $($q.text)" }
  } else {
    $gpu.reason = if ($q.reason) { $q.reason } else { "nvidia-smi query failed (exit $($q.exitCode)): $($q.text)" }
  }
  $h = Invoke-Capture -File $smi.Source -ArgString '' -TimeoutSec 20
  # Header formats: 'CUDA Version: 13.0' (older drivers) and 'CUDA UMD Version: 13.5' (newer drivers).
  if ($h.ok -and $h.text -match 'CUDA(?:\s+[A-Za-z]+)?\s+Version\s*:\s*([0-9]+\.[0-9]+)') { $gpu.driverCudaVersion = $Matches[1] }
}
if (-not $gpu.available) {
  # Fallback: name and driver only (no VRAM info; Win32 AdapterRAM is unreliable above 4 GB).
  try {
    $vc = @(Get-CimInstance Win32_VideoController -ErrorAction Stop | ForEach-Object { [ordered]@{ name = $_.Name; driverVersion = $_.DriverVersion } })
    $gpu.fallbackAdapters = $vc
  } catch { $gpu.fallbackError = $_.Exception.Message }
}
$diag.gpu = $gpu

# ---- tools ----
$diag.tools = [ordered]@{
  node   = Get-ToolVersion 'node' '--version'
  git    = Get-ToolVersion 'git' '--version'
  winget = Get-ToolVersion 'winget' '--version'
}

# ---- file search (bounded) ----
$skipRe = '^(?i)(Windows|Program Files.*|ProgramData|\$WinREAgent|Recovery|\$Recycle\.Bin|System Volume Information|node_modules|\.git)$'
$deadline = (Get-Date).AddSeconds($MaxSearchSeconds)
$searchSw = [System.Diagnostics.Stopwatch]::StartNew()
$truncated = $false
$skippedReparse = New-Object System.Collections.ArrayList
$skippedReparseCount = 0
$tempRe = '(?i)\\AppData\\Local\\Temp(\\|$)'
$visited = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
$ggufFiles = New-Object System.Collections.ArrayList
$llamaFiles = New-Object System.Collections.ArrayList

$roots = New-Object System.Collections.ArrayList
foreach ($p in $SearchPaths) { if ($p -and (Test-Path -LiteralPath $p)) { [void]$roots.Add(@{ path = $p; depth = $MaxDepth + 2 }) } }
if ($env:USERPROFILE) { [void]$roots.Add(@{ path = $env:USERPROFILE; depth = $MaxDepth + 2 }) }
foreach ($r in $fixedRoots) { [void]$roots.Add(@{ path = $r; depth = $MaxDepth }) }

foreach ($root in $roots) {
  if ($truncated) { break }
  $queue = New-Object 'System.Collections.Generic.Queue[object]'
  $queue.Enqueue(@{ path = $root.path; d = 0 })
  while ($queue.Count -gt 0) {
    if ((Get-Date) -gt $deadline) { $truncated = $true; break }
    $item = $queue.Dequeue()
    $dir = $item.path
    $key = $dir.TrimEnd('\')
    if (-not $visited.Add($key)) { continue }
    $files = @(Get-ChildItem -LiteralPath $dir -File -Force -ErrorAction SilentlyContinue |
      Where-Object { $_.Extension -ieq '.gguf' -or $_.Name -ieq 'llama-server.exe' })
    foreach ($fi in $files) {
      if ($fi.Name -ieq 'llama-server.exe') { [void]$llamaFiles.Add($fi) } else { [void]$ggufFiles.Add($fi) }
    }
    if ($item.d -lt $root.depth) {
      $allSubs = @(Get-ChildItem -LiteralPath $dir -Directory -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notmatch $skipRe -and $_.FullName -notmatch $tempRe })
      $subs = @()
      foreach ($sd in $allSubs) {
        if ($sd.Attributes -band [IO.FileAttributes]::ReparsePoint) {
          $skippedReparseCount++
          if ($skippedReparse.Count -lt 20) { [void]$skippedReparse.Add($sd.FullName) }
        } else { $subs += $sd }
      }
      foreach ($s in $subs) { $queue.Enqueue(@{ path = $s.FullName; d = $item.d + 1 }) }
    }
  }
}
$searchSw.Stop()

$models = @(); $loras = @(); $smallGguf = @()
$loraCap = 2GB
$hashBudget = [System.Diagnostics.Stopwatch]::StartNew()
$hashBudgetSec = 120

function Test-GgufAdapter([string]$path) {
  # Reads at most the first 64 KB looking for general.type = adapter in the GGUF header.
  try {
    $fs = [System.IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
    try {
      $buf = New-Object byte[] 65536
      $n = $fs.Read($buf, 0, $buf.Length)
    } finally { $fs.Dispose() }
    if ($n -lt 8) { return $false }
    $txt = [System.Text.Encoding]::ASCII.GetString($buf, 0, $n)
    return ($txt.Contains('general.type') -and $txt.Contains('adapter'))
  } catch { return $false }
}

foreach ($f in $ggufFiles) {
  $isLora = ($f.Name -match '(?i)lora|adapter')
  if (-not $isLora -and $f.Length -lt 1GB) { $isLora = Test-GgufAdapter $f.FullName }
  $rec = [ordered]@{
    name = $f.Name; path = $f.FullName; sizeBytes = $f.Length; sizeGB = [math]::Round($f.Length / 1GB, 3)
    modified = $f.LastWriteTime.ToString('o')
  }
  if ($isLora) {
    $rec.kind = 'lora'
    if ($f.Length -gt $loraCap) { $rec.sha256 = $null; $rec.sha256Skipped = 'larger than 2 GB cap' }
    elseif ($hashBudget.Elapsed.TotalSeconds -gt $hashBudgetSec) { $rec.sha256 = $null; $rec.sha256Skipped = 'total hashing time budget (120 s) exhausted' }
    else {
      try { $rec.sha256 = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256 -ErrorAction Stop).Hash.ToLower() }
      catch { $rec.sha256 = $null; $rec.sha256Skipped = $_.Exception.Message }
    }
    $loras += $rec
  } elseif ($f.Length -lt 1GB) { $rec.kind = 'small-gguf'; $smallGguf += $rec }
  else { $rec.kind = 'model'; $models += $rec }
}

$servers = @()
foreach ($f in $llamaFiles) {
  $v = Invoke-Capture -File $f.FullName -ArgString '--version' -TimeoutSec 10
  $verLine = $null
  if ($v.ok -and $v.text) {
    $m = [regex]::Match($v.text, '(?im)^\s*version:.*$')
    $verLine = if ($m.Success) { $m.Value.Trim() } else { ($v.text -split "`r?`n")[0].Trim() }
  }
  $servers += [ordered]@{
    name = $f.Name; path = $f.FullName; sizeBytes = $f.Length; modified = $f.LastWriteTime.ToString('o')
    version = $verLine; versionError = $v.reason
  }
}

$diag.search = [ordered]@{
  roots = @($roots | ForEach-Object { $_.path })
  maxDepth = $MaxDepth
  maxSearchSeconds = $MaxSearchSeconds
  elapsedSeconds = [math]::Round($searchSw.Elapsed.TotalSeconds, 1)
  truncated = $truncated
  skippedReparsePointCount = $skippedReparseCount
  skippedReparsePoints = @($skippedReparse)
  skippedNote = 'Reparse-point dirs (OneDrive, junctions) are not followed; pass them via -SearchPaths if models live there.'
}
$diag.models = $models
$diag.loras = $loras
$diag.smallGguf = $smallGguf
$diag.llamaServers = $servers

# ---- write ----
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$outFile = Join-Path $OutDir 'diagnostics.json'
$json = ConvertTo-Json -InputObject $diag -Depth 8
[System.IO.File]::WriteAllText($outFile, $json, (New-Object System.Text.UTF8Encoding($false)))

# ---- console summary ----
Write-Host ''
Write-Host '=== NTIS diagnosis summary ==='
if ($diag.os.caption) { Write-Host ("OS      : {0} (build {1})" -f $diag.os.caption, $diag.os.build) }
if ($diag.cpu -and $diag.cpu[0].name) { Write-Host ("CPU     : {0}" -f $diag.cpu[0].name) }
if ($diag.ram.totalGB) { Write-Host ("RAM     : {0} GB total, {1} GB free" -f $diag.ram.totalGB, $diag.ram.freeGB) }
if ($gpu.available) { Write-Host ("GPU     : {0}, {1} MiB total / {2} MiB free, driver {3}, CUDA {4}" -f $gpu.name, $gpu.vramTotalMiB, $gpu.vramFreeMiB, $gpu.driverVersion, $gpu.driverCudaVersion) }
else { Write-Host ("GPU     : not detected ({0})" -f $gpu.reason) }
foreach ($t in 'node', 'git', 'winget') {
  $x = $diag.tools[$t]
  if ($x.found) { Write-Host ("{0,-8}: {1}" -f $t, $x.version) } else { Write-Host ("{0,-8}: not installed" -f $t) }
}
Write-Host ("Models  : {0}   LoRAs: {1}   small-gguf: {2}   llama-server: {3}" -f $models.Count, $loras.Count, $smallGguf.Count, $servers.Count)
foreach ($s in $servers) { Write-Host ("  llama-server {0} -> {1}" -f $s.path, $s.version) }
Write-Host ("Search  : {0}s{1}" -f $diag.search.elapsedSeconds, $(if ($truncated) { ' (TRUNCATED - use -SearchPaths or raise -MaxSearchSeconds)' } else { '' }))
Write-Host ("Output  : {0}" -f $outFile)
exit 0
