@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "LOGFILE=%~dp0V153-Engine\logs\v154-runtime.log"
echo ==========================================================
echo  V154 LIVE LOGS - Bot + WhatsApp + Review + Playwright
echo ==========================================================
echo Log file: %LOGFILE%
echo Waiting for Bot log file...
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -NoExit -Command "$f=$env:LOGFILE; while(-not (Test-Path -LiteralPath $f)){Start-Sleep -Seconds 1}; Get-Content -LiteralPath $f -Tail 100 -Wait"
