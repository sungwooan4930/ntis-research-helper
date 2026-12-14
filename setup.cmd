@echo off
rem NTIS helper one-command setup. Bypasses the PowerShell execution policy for THIS process only
rem (a fresh Windows 11 uses Restricted); no system or user setting is changed. Arguments pass through,
rem e.g.  setup.cmd -Quick   or   setup.cmd -From 04
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy\windows\setup.ps1" %*
exit /b %ERRORLEVEL%
