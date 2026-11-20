@echo off
setlocal
cd /d "%~dp0"
title BDRIS Windows Auto Start Installer
if not exist "%~dp0RUN-ALL-WINDOWS.bat" (
  echo [ERROR] RUN-ALL-WINDOWS.bat not found. Extract this ZIP into your existing BDRIS project folder.
  pause
  exit /b 1
)
if not exist "%~dp0INSTALL-AUTO-START.ps1" (
  echo [ERROR] INSTALL-AUTO-START.ps1 is missing.
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0INSTALL-AUTO-START.ps1"
if errorlevel 1 (
  echo.
  echo [ERROR] Auto Start installation failed. See the error above.
  pause
  exit /b 1
)
echo.
echo [OK] Auto Start configured for this Windows account.
echo Because Windows signs in automatically on power-on, the Bot will start after Desktop loads.
echo Check logs\windows-autostart.log after the next restart.
pause
exit /b 0
