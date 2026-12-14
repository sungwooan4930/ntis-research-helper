# 로컬 AI 서버 시작 (llama-server -> Gateway) / Start local AI stack (idempotent)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot   = Split-Path -Parent $PSScriptRoot
$LogDir     = 'C:\LocalLLM\logs'
$RunDir     = 'C:\LocalLLM\run'
$PidFile    = Join-Path $RunDir 'gateway.pid'
$Launcher   = 'C:\LocalLLM\scripts\qwen4-server.ps1'
$LlamaHealth = 'http://127.0.0.1:9931/health'
$GwHealth    = 'http://127.0.0.1:8081/health'
$WaitSec     = 180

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
function Get-GatewayPid {
  if (-not (Test-Path $PidFile)) { return $null }
  $raw = (Get-Content $PidFile -ErrorAction SilentlyContinue | Select-Object -First 1)
  $id = 0
  if (-not [int]::TryParse("$raw".Trim(), [ref]$id)) { return $null }
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -eq 'node') { return $id }
  return $null
}

try {
  New-Item -ItemType Directory -Force -Path $LogDir, $RunDir | Out-Null

  # 1) llama-server
  if (Get-Process llama-server -ErrorAction SilentlyContinue) {
    Write-Host '[SKIP] llama-server 이미 실행 중 / already running'
  } else {
    if (-not (Test-Path $Launcher)) { throw "런처 없음 / launcher missing: $Launcher" }
    Write-Host '[..] llama-server 시작 / starting'
    Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden `
      -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $Launcher, '-NoBrowser') `
      -RedirectStandardOutput (Join-Path $LogDir 'llama-server.out.log') `
      -RedirectStandardError  (Join-Path $LogDir 'llama-server.err.log') | Out-Null
  }
  if (-not (Wait-Url $LlamaHealth $WaitSec)) { throw "llama-server /health ${WaitSec}초 내 응답 없음 / not healthy" }
  Write-Host '[OK] llama-server /health 200'

  # 2) Gateway
  $gwPid = Get-GatewayPid
  if ($gwPid -and (Test-Url $GwHealth)) {
    Write-Host "[SKIP] Gateway 이미 실행 중 (PID $gwPid) / already running"
  } else {
    if ($gwPid) { Stop-Process -Id $gwPid -Force -ErrorAction SilentlyContinue; Start-Sleep -Seconds 1 }
    if (-not (Test-Path (Join-Path $RepoRoot 'local-gateway\.env'))) { throw 'local-gateway/.env 없음: init-local-secrets.ps1 먼저 실행 / run init-local-secrets.ps1 first' }
    $node = (Get-Command node -ErrorAction Stop).Source
    Write-Host '[..] Gateway 시작 / starting'
    $p = Start-Process -FilePath $node -ArgumentList @('local-gateway/server.js') -WorkingDirectory $RepoRoot `
      -WindowStyle Hidden -PassThru `
      -RedirectStandardOutput (Join-Path $LogDir 'gateway.out.log') `
      -RedirectStandardError  (Join-Path $LogDir 'gateway.err.log')
    Set-Content -Path $PidFile -Value $p.Id -Encoding ascii
    if (-not (Wait-Url $GwHealth 30)) { throw 'Gateway /health 응답 없음 / not healthy (gateway.err.log 확인)' }
    Write-Host "[OK] Gateway /health 200 (PID $($p.Id))"
  }
  exit 0
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
