@echo off
rem Turn the local AI service ON (clears maintenance mode, then 05-start: llama-server, Gateway, watchdog). Takes 1-3 min.
rem Double-click friendly: the window stays open at the end. Pass /nopause when calling from a terminal or script.
rem Bypasses the PowerShell execution policy for THIS process only; no system or user setting is changed.
set "NTIS_PAUSE=1"
if /i "%~1"=="/nopause" set "NTIS_PAUSE="
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy\windows\06-stop.ps1" -Resume
set "NTIS_CODE=%ERRORLEVEL%"
if defined NTIS_PAUSE pause
exit /b %NTIS_CODE%
