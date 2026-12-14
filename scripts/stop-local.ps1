# 로컬 AI 서버 중지 (점검 모드) / Stop local AI stack (maintenance mode)
# -Resume : maintenance.flag 삭제 후 start-local.ps1 실행 / remove flag and start
param([switch]$Resume)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$FlagFile = 'C:\LocalLLM\maintenance.flag'
$PidFile  = 'C:\LocalLLM\run\gateway.pid'

try {
  if ($Resume) {
    if (Test-Path $FlagFile) { Remove-Item $FlagFile -Force; Write-Host '[OK] maintenance.flag 삭제 / removed' }
    else { Write-Host '[SKIP] maintenance.flag 없음 / not present' }
    & (Join-Path $PSScriptRoot 'start-local.ps1')
    exit $LASTEXITCODE
  }

  New-Item -ItemType Directory -Force -Path (Split-Path $FlagFile) | Out-Null
  Set-Content -Path $FlagFile -Value (Get-Date -Format 'o') -Encoding ascii
  Write-Host '[OK] maintenance.flag 생성 (Watchdog 재시작 안 함) / created'

  # Gateway: 기록된 PID로만 종료 (node 이름으로 종료 금지)
  $stopped = $false
  if (Test-Path $PidFile) {
    $raw = (Get-Content $PidFile | Select-Object -First 1)
    $id = 0
    if ([int]::TryParse("$raw".Trim(), [ref]$id)) {
      $p = Get-Process -Id $id -ErrorAction SilentlyContinue
      if ($p -and $p.ProcessName -eq 'node') { Stop-Process -Id $id -Force; $stopped = $true }
    }
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
  }
  if ($stopped) { Write-Host '[OK] Gateway 종료 / stopped' } else { Write-Host '[SKIP] Gateway 실행 중 아님 / not running' }

  $ll = @(Get-Process llama-server -ErrorAction SilentlyContinue)
  if ($ll.Count -gt 0) {
    $ll | Stop-Process -Force
    Write-Host '[OK] llama-server 종료 / stopped'
  } else { Write-Host '[SKIP] llama-server 실행 중 아님 / not running' }
  # 런처 powershell(숨김)은 자식이 종료되면 함께 끝난다.
  exit 0
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
