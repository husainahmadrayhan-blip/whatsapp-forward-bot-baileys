@echo off
chcp 65001 >nul
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
setlocal
cd /d "%~dp0"
if errorlevel 1 (
  echo ERROR: Cannot open WhatsApp bot folder.
  pause
  exit /b 1
)
if not exist "index.js" (
  echo ERROR: index.js not found.
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo Installing WhatsApp Bot dependencies...
  call npm install
  if errorlevel 1 (
    echo ERROR: npm install failed for WhatsApp Bot.
    pause
    exit /b 1
  )
)
set "BDRIS_AUTOFILL_URL=http://127.0.0.1:3000"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0CLEAR-BOT-8787.ps1"
if errorlevel 1 (
  echo ERROR: Port 8787 could not be safely cleared.
  pause
  exit /b 1
)
echo Starting WhatsApp Forward Bot...
echo Existing auth/session remains in this same folder.
node index.js
if errorlevel 1 echo WhatsApp Bot stopped with an error.
pause
