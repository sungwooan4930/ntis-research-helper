# 서비스 상태 한눈에 보기: 아무것도 시작·종료하지 않음(죽은 프로세스의 남은 PID 파일만 Get-ServiceProcess가 정리) / Service status, starts or stops nothing
# 종료 코드: 0 켜짐(Gateway /health 200), 2 꺼짐 또는 응답 없음, 3 설정 없음
param([string]$ConfigPath)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

try {
  $cfg = Get-NtisConfig -ConfigPath $ConfigPath
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  if ($_.Exception.Message -like 'NOT_CONFIGURED*') { exit 3 }
  exit 1
}

$gwUrl = "http://127.0.0.1:$($cfg.servicePorts.gateway)/health"
$healthy = $false
try { $healthy = ((Invoke-WebRequest -Uri $gwUrl -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200) } catch { $healthy = $false }
$maint = Test-Path -LiteralPath (Get-MaintenanceFlag $cfg)
$gaveUp = Test-Path -LiteralPath (Get-GaveUpFlag $cfg)
$alive = @{}
foreach ($role in 'llama', 'gateway', 'watchdog') { $alive[$role] = [bool](Get-ServiceProcess -Role $role -Config $cfg) }

Write-Host ''
if ($healthy) {
  Write-Host '  NTIS AI 서비스: 켜짐 (정상 응답)' -ForegroundColor Green
} elseif ($maint) {
  Write-Host '  NTIS AI 서비스: 꺼짐 (끄기로 멈춘 상태)' -ForegroundColor Yellow
} elseif ($alive['llama'] -or $alive['gateway']) {
  Write-Host '  NTIS AI 서비스: 준비 중 또는 응답 없음 (모델 적재에 1~3분 걸립니다. 잠시 뒤 다시 확인하세요)' -ForegroundColor Yellow
} else {
  Write-Host '  NTIS AI 서비스: 꺼짐' -ForegroundColor Yellow
}
$mark = { param($b) if ($b) { '실행 중' } else { '없음' } }
Write-Host ('  - AI 모델(llama-server): {0}' -f (& $mark $alive['llama']))
Write-Host ('  - Gateway: {0}' -f (& $mark $alive['gateway']))
Write-Host ('  - 감시 프로그램(watchdog): {0}' -f (& $mark $alive['watchdog']))
if ($maint) { Write-Host '  - 점검 모드: 켜짐 (다시 켜려면 ntis-on.cmd)' }
if ($gaveUp) {
  Write-Host ('  - 경고: 감시 프로그램이 복구를 포기했습니다. 로그({0})를 확인한 뒤 ntis-on.cmd로 켜고, 성공하면 watchdog-gaveup.flag를 지우세요.' -f (Get-LogDir $cfg)) -ForegroundColor Red
}
if (-not $healthy -and -not $maint -and -not $alive['llama'] -and -not $alive['gateway'] -and $alive['watchdog']) {
  Write-Host '  - 감시 프로그램이 GPU가 빌 때까지 기다리는 중일 수 있습니다(게임·개인 AI 채팅 등이 GPU 사용). watchdog.log 참고.'
}
Write-Host ''
if ($healthy) { exit 0 } else { exit 2 }
