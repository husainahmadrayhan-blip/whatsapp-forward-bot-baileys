@echo off
setlocal EnableExtensions
title WhatsApp Bot - Safe LocalAuth Session Reset

echo ============================================================
echo   SAFE WHATSAPP LOCALAUTHS SESSION RESET
echo   index.js will NOT be changed.
echo   The old session will be RENAMED, not deleted.
echo ============================================================
echo.

cd /d "%~dp0"

if not exist "..\.wwebjs_auth" (
  echo ERROR: .wwebjs_auth folder was not found one level above this tool.
  echo Put this BAT inside your bot project folder instead.
  pause
  exit /b 1
)

set "SESSION=..\ .wwebjs_auth\session-normal-whatsapp-bot-v3"
set "SESSION=..\.wwebjs_auth\session-normal-whatsapp-bot-v3"

echo [1] Please make sure the bot is STOPPED.
echo.
choice /C YN /N /M "Is the bot stopped? [Y/N]: "
if errorlevel 2 exit /b 0

if not exist "%SESSION%" (
  echo.
  echo Session folder does not exist:
  echo %SESSION%
  echo.
  echo Nothing to reset. Start the bot normally.
  pause
  exit /b 0
)

for /f "tokens=1-4 delims=/ " %%a in ("%date%") do set "D=%%a-%%b-%%c"
for /f "tokens=1-2 delims=: " %%a in ("%time%") do set "T=%%a%%b"
set "BACKUP=..\ .wwebjs_auth\session-normal-whatsapp-bot-v3.BACKUP"
set "BACKUP=..\.wwebjs_auth\session-normal-whatsapp-bot-v3.BACKUP-%D%-%T%"

echo.
echo Renaming old session to:
echo %BACKUP%
echo.

ren "%SESSION%" "session-normal-whatsapp-bot-v3.BACKUP-%D%-%T%" >nul 2>&1

if errorlevel 1 (
  echo.
  echo ERROR: Could not rename the session.
  echo Most likely another node/chrome process is still using it.
  echo Close the bot and Chrome/Chromium, then run this again.
  pause
  exit /b 1
)

echo.
echo SUCCESS: Old LocalAuth session was safely backed up.
echo.
echo Now start your normal bot with:
echo     node index.js
echo.
echo WhatsApp should show a new QR/login if a new session is required.
echo.
echo IMPORTANT: Do NOT delete the BACKUP folder yet.
echo.
pause
