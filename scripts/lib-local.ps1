# 호환 shim (dot-source 전용): 공용 함수는 deploy\windows\lib\common.ps1 로 이동 / helpers moved
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'deploy\windows\lib\common.ps1')
