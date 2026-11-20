@echo off
setlocal EnableExtensions EnableDelayedExpansion
title WhatsApp Bot - Full Diagnostic

echo.
echo ================================================
echo     WHATSAPP BOT FULL DIAGNOSTIC
echo ================================================
echo.

REM Find project folder
set "PROJECT="
if exist "C:\projacts\whatsapp-forward-bot\index.js" set "PROJECT=C:\projacts\whatsapp-forward-bot"
if not defined PROJECT if exist "%~dp0index.js" set "PROJECT=%~dp0"
if not defined PROJECT (
  echo Project folder not found automatically.
  echo.
  set /p PROJECT=Paste your project folder path and press ENTER: 
)

if not exist "%PROJECT%\index.js" (
  echo.
  echo ERROR: index.js was not found:
  echo %PROJECT%
  echo.
  pause
  exit /b 1
)

cd /d "%PROJECT%"

set "LOG=%PROJECT%\DIAGNOSIS.txt"

echo Creating diagnostic report...
(
echo ==================================================
echo WHATSAPP BOT DIAGNOSTIC REPORT
echo Date: %date% %time%
echo Project: %PROJECT%
echo ==================================================
echo.
echo [NODE VERSION]
node -v 2^>^&1
echo.
echo [NPM VERSION]
npm -v 2^>^&1
echo.
echo [WHATSAPP-WEB.JS VERSION]
npm list whatsapp-web.js --depth=0 2^>^&1
echo.
echo [PACKAGE.JSON]
type package.json 2^>^&1
echo.
echo [INDEX.JS CHECK]
echo Lines:
find /c /v "" ^< index.js
echo.
echo initialize calls:
findstr /n /i "client.initialize()" index.js 2^>^&1
echo.
echo message listeners:
findstr /n /i "client.on('message' client.on(\"message\" client.on('message_create' client.on(\"message_create\"" index.js 2^>^&1
echo.
echo lifecycle listeners:
findstr /n /i "client.on('ready' client.on('authenticated' client.on('change_state' client.on('disconnected' client.on('auth_failure'" index.js 2^>^&1
echo.
echo [ENVIRONMENT]
if exist .env (
  echo .env EXISTS
) else (
  echo .env NOT FOUND
)
echo.
echo [LOCAL AUTH]
if exist .wwebjs_auth (
  echo .wwebjs_auth EXISTS
  dir /a /b .wwebjs_auth 2^>^&1
) else echo .wwebjs_auth NOT FOUND
echo.
echo [CACHE]
if exist .wwebjs_cache (
  echo .wwebjs_cache EXISTS
  dir /a /b .wwebjs_cache 2^>^&1
) else echo .wwebjs_cache NOT FOUND
echo.
echo [NODE PROCESSES BEFORE START]
tasklist /FI "IMAGENAME eq node.exe" 2^>^&1
echo.
echo [CHROME PROCESSES BEFORE START]
tasklist /FI "IMAGENAME eq chrome.exe" 2^>^&1
echo.
echo ==================================================
echo RUNTIME LOG START
echo ==================================================
echo.
) > "%LOG%"

echo.
echo Diagnostic report created:
echo %LOG%
echo.
echo Now the bot will start.
echo -----------------------------------------------
echo SEND ONE TEST MESSAGE: /make
echo Wait about 30 seconds.
echo Then press CTRL+C.
echo -----------------------------------------------
echo.

node index.js >> "%LOG%" 2>&1

echo.
echo Bot stopped.
echo.
echo ================================================== >> "%LOG%"
echo RUNTIME LOG END: %date% %time% >> "%LOG%"
echo ================================================== >> "%LOG%"
echo. >> "%LOG%"
echo [NODE PROCESSES AFTER STOP] >> "%LOG%"
tasklist /FI "IMAGENAME eq node.exe" >> "%LOG%" 2>&1

echo.
echo Report saved:
echo %LOG%
echo.
echo Opening report...
start "" notepad.exe "%LOG%"
pause
