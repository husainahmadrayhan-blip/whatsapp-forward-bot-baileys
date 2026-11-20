@echo off
setlocal EnableExtensions EnableDelayedExpansion
title WhatsApp Bot - Conflict Diagnostic

echo ============================================================
echo   WHATSAPP BOT - OTHER CONFLICT DIAGNOSTIC
echo   This does NOT modify index.js or delete your session.
echo ============================================================
echo.

cd /d "%~dp0"
echo [1] CURRENT FOLDER
echo %CD%
echo.

echo [2] NODE / NPM VERSION
node -v
npm -v
echo.

echo [3] EXACT index.js FILE
if exist index.js (
  for %%A in (index.js) do echo Size: %%~zA bytes
  certutil -hashfile index.js SHA256
) else (
  echo ERROR: index.js not found in this folder.
)
echo.

echo [4] package.json VERSIONS
if exist package.json (
  findstr /I /C:"whatsapp-web.js" /C:"puppeteer" /C:"puppeteer-core" package.json
) else echo package.json not found.
echo.

echo [5] INSTALLED DEPENDENCY VERSIONS
call npm ls whatsapp-web.js puppeteer puppeteer-core --depth=0
echo.

echo [6] PORT 8787 PROCESS CHECK
netstat -ano | findstr ":8787"
echo.

echo [7] NODE PROCESSES
tasklist /FI "IMAGENAME eq node.exe"
echo.

echo [8] CHROME / EDGE PROCESSES
tasklist /FI "IMAGENAME eq chrome.exe"
tasklist /FI "IMAGENAME eq msedge.exe"
echo.

echo [9] LOCALAUTH SESSION
if exist ".wwebjs_auth\session-normal-whatsapp-bot-v3" (
  echo FOUND: .wwebjs_auth\session-normal-whatsapp-bot-v3
  dir /A /T:W ".wwebjs_auth\session-normal-whatsapp-bot-v3"
) else (
  echo NOT FOUND: .wwebjs_auth\session-normal-whatsapp-bot-v3
)
echo.

echo [10] IMPORTANT FILES
for %%F in (index.js package.json package-lock.json CONNECT_FIX_REPORT.md runtime-overrides.json) do (
  if exist "%%F" (
    for %%A in ("%%F") do echo FOUND %%F - %%~zA bytes
  ) else echo MISSING %%F
)
echo.

echo ============================================================
echo Diagnostic finished.
echo Please copy ALL output above and send it here.
echo This diagnostic did not delete/reset anything.
echo ============================================================
pause
