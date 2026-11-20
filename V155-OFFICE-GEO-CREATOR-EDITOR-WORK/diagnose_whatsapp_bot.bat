@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

set "OUT=whatsapp-diagnosis-%date:~-4%%date:~3,2%%date:~0,2%-%time:~0,2%%time:~3,2%%time:~6,2%.txt"
set "OUT=%OUT: =0%"

echo ========================================== > "%OUT%"
echo WhatsApp Bot Diagnostic >> "%OUT%"
echo Started: %date% %time% >> "%OUT%"
echo Folder: %CD% >> "%OUT%"
echo ========================================== >> "%OUT%"

echo.
echo [1/8] Checking Node.js...
node -v >> "%OUT%" 2>&1
npm -v >> "%OUT%" 2>&1

echo [2/8] Checking whatsapp-web.js version...
echo --- npm list whatsapp-web.js --- >> "%OUT%"
npm list whatsapp-web.js --depth=0 >> "%OUT%" 2>&1

echo [3/8] Checking index.js...
if not exist "index.js" (
  echo ERROR: index.js not found >> "%OUT%"
  echo ERROR: index.js not found
  goto DONE
)
for /f %%A in ('find /c /v "" ^< index.js') do echo index.js lines: %%A >> "%OUT%"

echo --- initialize count --- >> "%OUT%"
findstr /n /c:"client.initialize()" index.js >> "%OUT%" 2>&1

echo --- message listeners --- >> "%OUT%"
findstr /n /i /c:"client.on('message'" /c:"client.on(\"message\"" /c:"client.on('message_create'" /c:"client.on(\"message_create\"" index.js >> "%OUT%" 2>&1

echo --- ready/disconnected listeners --- >> "%OUT%"
findstr /n /i /c:"client.on('ready'" /c:"client.on('disconnected'" /c:"client.on('change_state'" /c:"client.on('authenticated'" index.js >> "%OUT%" 2>&1

echo [4/8] Checking LocalAuth/session folders...
if exist ".wwebjs_auth" (
  echo .wwebjs_auth EXISTS >> "%OUT%"
  dir /b ".wwebjs_auth" >> "%OUT%" 2>&1
) else echo .wwebjs_auth NOT FOUND >> "%OUT%"
if exist ".wwebjs_cache" echo .wwebjs_cache EXISTS >> "%OUT%"

echo [5/8] Checking package files...
if exist package.json type package.json >> "%OUT%" 2>&1

echo [6/8] Checking Chrome/Chromium processes...
tasklist /FI "IMAGENAME eq chrome.exe" >> "%OUT%" 2>&1
tasklist /FI "IMAGENAME eq chromium.exe" >> "%OUT%" 2>&1

echo [7/8] Starting bot and capturing runtime output.
echo NOTE: This diagnostic run will start node index.js. >> "%OUT%"
echo NOTE: Send ONE test message such as /make while it is running. >> "%OUT%"
echo NOTE: After testing, press CTRL+C in this window. >> "%OUT%"
echo --- BOT RUNTIME START --- >> "%OUT%"

echo.
echo ==========================================
echo DIAGNOSTIC BOT IS STARTING
echo Send ONE /make message now.
echo Then press CTRL+C after 20-30 seconds.
echo Log: %OUT%
echo ==========================================
echo.

node index.js >> "%OUT%" 2>&1

:DONE
echo --- BOT RUNTIME END --- >> "%OUT%"
echo [8/8] Final process check >> "%OUT%"
tasklist /FI "IMAGENAME eq node.exe" >> "%OUT%" 2>&1

echo.
echo ==========================================
echo DIAGNOSTIC COMPLETE
echo Log file: %OUT%
echo ==========================================
echo.
start "" notepad "%OUT%"
pause
