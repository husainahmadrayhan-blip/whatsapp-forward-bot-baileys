@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "LOGFILE=%~dp0logs\dev-live.log"
echo ==========================================================
echo  CENTRAL LIVE LOGS - All DEV child processes
echo ==========================================================
echo Log file: %LOGFILE%
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -NoExit -Command "$f=$env:LOGFILE; while(-not (Test-Path -LiteralPath $f)){Start-Sleep -Seconds 1}; Get-Content -LiteralPath $f -Tail 100 -Wait"
