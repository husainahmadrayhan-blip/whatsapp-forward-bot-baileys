@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title BDRIS PC Boot Auto Start Setup
chcp 65001 >nul

echo ======================================================
echo  BDRIS V337 / V153 - PC BOOT AUTO START
echo ======================================================
echo.
echo This setup does NOT create a Windows username/password.
echo It registers the Bot to start at the current Windows user's logon.
echo If Windows already opens the desktop without asking you to sign in,
echo the Bot will start automatically after the desktop session loads.
echo.
if not exist "%~dp0INSTALL-AUTO-START.bat" (
  echo [ERROR] INSTALL-AUTO-START.bat is missing.
  pause
  exit /b 1
)
if not exist "%~dp0AUTO-START-BDRIS.bat" (
  echo [ERROR] AUTO-START-BDRIS.bat is missing.
  pause
  exit /b 1
)
if not exist "%~dp0RUN-ALL-WINDOWS.bat" (
  echo [ERROR] RUN-ALL-WINDOWS.bat is missing.
  pause
  exit /b 1
)

echo [1/2] Registering Windows auto-start task...
call "%~dp0INSTALL-AUTO-START.bat"
if errorlevel 1 (
  echo.
  echo [ERROR] Auto-start task installation failed.
  pause
  exit /b 1
)
echo.
echo [2/2] Setup request completed.
echo Check Task Scheduler for: BDRIS-V153-AutoStart
echo Startup log: logs\windows-autostart.log
echo.
echo IMPORTANT:
echo - If this PC already skips the Windows sign-in screen, no further Windows setting is needed.
echo - If Windows shows a sign-in screen, enable automatic sign-in manually using netplwiz.
echo - Do not store your password in a BAT file or share it.
echo - The PC must be powered on and connected to the Internet.
pause
