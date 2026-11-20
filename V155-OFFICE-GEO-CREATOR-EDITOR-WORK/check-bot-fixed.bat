@echo off
setlocal
title WhatsApp Bot Diagnostic

echo ==========================================
echo   WHATSAPP BOT DIAGNOSTIC CHECK
echo ==========================================
echo.

echo [1] Current folder:
cd
echo.

echo [2] Node / NPM:
where node
node -v
where npm
call npm -v
echo.

echo [3] index.js file:
if exist index.js (
    echo OK - index.js found
    for %%F in (index.js) do echo Size: %%~zF bytes
    for %%F in (index.js) do echo Modified: %%~tF
) else (
    echo ERROR - index.js NOT FOUND
)
echo.

echo [4] Message event handlers:
findstr /N /I /C:"client.on('message_create'" /C:"client.on('message'" index.js
echo.

echo [5] Old raw-store code:
findstr /N /I /C:"getMessageById" /C:"getMessageModel" /C:"window.Store.Msg" /C:"bdrisOnRawStoreMessage" index.js
if errorlevel 1 echo OK - no old raw-store recovery code found
echo.

echo [6] WhatsApp packages:
call npm ls whatsapp-web.js puppeteer --depth=0
echo.

echo [7] Starting bot with error trace...
echo Send ONE test message to the bot after it says READY/CONNECTED.
echo Do NOT close this window.
echo.
echo ==========================================
node --trace-uncaught --trace-warnings index.js
set "EXITCODE=%ERRORLEVEL%"
echo ==========================================
echo BOT PROCESS ENDED.
echo Exit code: %EXITCODE%
echo ==========================================
echo.
echo Copy ALL output from this window and send it here.
pause
endlocal
