# 공용 함수 (dot-source 전용) / Shared helpers, dot-sourced by start/stop/watchdog
$script:GatewayPidFile = 'C:\LocalLLM\run\gateway.pid'

# PID 파일의 프로세스가 살아있고 CommandLine에 local-gateway\server.js 가 있을 때만 반환.
# 그 외(없음/죽음/PID 재사용으로 다른 node)는 stale 로 보고 PID 파일을 지우고 $null.
function Get-GatewayProcess {
  if (-not (Test-Path $script:GatewayPidFile)) { return $null }
  $raw = Get-Content $script:GatewayPidFile -ErrorAction SilentlyContinue | Select-Object -First 1
  $id = 0
  $proc = $null
  if ([int]::TryParse("$raw".Trim(), [ref]$id) -and $id -gt 0) {
    $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
    if ($cim -and $cim.Name -eq 'node.exe' -and $cim.CommandLine -match 'local-gateway[\\/]server\.js') {
      $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    }
  }
  if (-not $proc) { Remove-Item $script:GatewayPidFile -Force -ErrorAction SilentlyContinue }
  return $proc
}
