# 바탕화면에 NTIS AI 켜기 / 끄기 / 상태 바로가기를 만든다 (선택). 묻고 나서만 만든다.
# 만드는 것: 바탕화면의 "NTIS AI 켜기.lnk", "NTIS AI 끄기.lnk", "NTIS AI 상태.lnk" 세 개뿐 (같은 이름이 있으면 새로 덮어씀).
# 시스템 설정·레지스트리·자동 시작은 건드리지 않는다. 지우려면 바탕화면에서 세 바로가기를 삭제하면 된다.
# 종료 코드: 0 만듦, 2 사용자가 N, 1 실패
param([switch]$Yes)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'lib\common.ps1')

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$desktop = [Environment]::GetFolderPath('Desktop')
$items = @(
  @{ Name = 'NTIS AI 켜기'; Cmd = 'ntis-on.cmd'; Desc = 'NTIS 과제 도우미 로컬 AI 서비스 켜기' },
  @{ Name = 'NTIS AI 끄기'; Cmd = 'ntis-off.cmd'; Desc = 'NTIS 과제 도우미 로컬 AI 서비스 끄기 (다른 작업 전에)' },
  @{ Name = 'NTIS AI 상태'; Cmd = 'ntis-status.cmd'; Desc = 'NTIS 과제 도우미 로컬 AI 서비스 상태 보기' }
)
foreach ($it in $items) {
  if (-not (Test-Path -LiteralPath (Join-Path $repoRoot $it.Cmd))) { Write-Host "[FAIL] $($it.Cmd) not found in $repoRoot" -ForegroundColor Red; exit 1 }
}

Write-Host "바탕화면($desktop)에 바로가기 3개를 만듭니다: $(($items | ForEach-Object { $_.Name }) -join ', ')"
if (-not (Confirm-Ntis -Question 'Create the desktop shortcuts?' -Yes:$Yes)) { Write-Host '[SKIP] Not created.'; exit 2 }

try {
  $shell = New-Object -ComObject WScript.Shell
  foreach ($it in $items) {
    $lnk = Join-Path $desktop ($it.Name + '.lnk')
    $s = $shell.CreateShortcut($lnk)
    $s.TargetPath = Join-Path $repoRoot $it.Cmd
    $s.WorkingDirectory = $repoRoot
    $s.Description = $it.Desc
    $s.Save()
    Write-Host "[OK] $lnk"
  }
} catch {
  Write-Host "[FAIL] $($_.Exception.Message)" -ForegroundColor Red
  exit 1
}
exit 0
