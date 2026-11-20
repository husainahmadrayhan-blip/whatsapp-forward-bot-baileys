@echo off
chcp 65001 >nul
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0INSTALL-CHROME-PROFILE-NAME.ps1"
echo.
pause
