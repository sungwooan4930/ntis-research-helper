# 로컬 AI 비밀키 초기화 / Initialize local secrets (idempotent, never prints key values)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot   = Split-Path -Parent $PSScriptRoot
$SecretsDir = 'C:\LocalLLM\secrets'
$LlamaKey   = Join-Path $SecretsDir 'llama-api-key.txt'
$EnvFile    = Join-Path $RepoRoot 'local-gateway\.env'
$EnvExample = Join-Path $RepoRoot 'local-gateway\.env.example'

function New-RandomKey {
  $b = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($b) } finally { $rng.Dispose() }
  [Convert]::ToBase64String($b).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}
function Write-Utf8NoBom([string]$Path, [string]$Text) {
  [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding($false)))
}

try {
  if (-not (Test-Path $EnvExample)) { throw ".env.example 없음 / missing: $EnvExample" }
  New-Item -ItemType Directory -Force -Path $SecretsDir | Out-Null
  & icacls $SecretsDir /inheritance:r /grant:r "${env:USERNAME}:(OI)(CI)F" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'icacls 실패 / icacls failed' }
  Write-Host "[OK] secrets 폴더 권한: 현재 사용자 전용 / folder restricted to current user"

  $llamaValue = $null
  if (Test-Path $LlamaKey) {
    Write-Host '[SKIP] llama-api-key.txt 이미 있음(덮어쓰지 않음) / already exists'
  } else {
    $llamaValue = New-RandomKey
    Write-Utf8NoBom $LlamaKey $llamaValue
    Write-Host '[OK] llama-api-key.txt 생성 / created'
  }

  if (Test-Path $EnvFile) {
    Write-Host '[SKIP] local-gateway/.env 이미 있음(덮어쓰지 않음) / already exists'
  } else {
    if (-not $llamaValue) { $llamaValue = (Get-Content -Raw $LlamaKey).Trim() }
    $gatewayValue = New-RandomKey
    $lines = foreach ($l in (Get-Content $EnvExample)) {
      if     ($l -match '^LLAMA_API_KEY=')    { "LLAMA_API_KEY=$llamaValue" }
      elseif ($l -match '^GATEWAY_API_KEY=')  { "GATEWAY_API_KEY=$gatewayValue" }
      elseif ($l -match '^LLAMA_BASE_URL=')   { 'LLAMA_BASE_URL=http://127.0.0.1:9931/v1' }
      else { $l }
    }
    Write-Utf8NoBom $EnvFile (($lines -join "`r`n") + "`r`n")
    Write-Host '[OK] local-gateway/.env 생성 / created'
  }
  exit 0
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
