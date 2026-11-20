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
npm -v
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

echo [4] Check message event handlers:
findstr /N /I "client.on('message_create' client.on('message'" index.js
echo.

echo [5] Check old raw-store code:
findstr /N /I "getMessageById getMessageModel window.Store.Msg bdrisOnRawStoreMessage" index.js
if errorlevel 1 echo OK - no old raw-store recovery code found
echo.

echo [6] Check WhatsApp package:
npm ls whatsapp-web.js puppeteer --depth=0
echo.

echo [7] STARTING BOT WITH ERROR TRACE...
echo     Do NOT close this window.
echo     Send one test message to the bot.
echo     Then watch the lines below.
echo.
echo ==========================================
node --trace-uncaught --trace-warnings index.js
set "EXITCODE=%ERRORLEVEL%"
echo ==========================================
echo BOT PROCESS ENDED.
echo Exit code: %EXITCODE%
echo ==========================================
echo.
echo If the bot returns to this prompt by itself,
echo copy the FULL output above and send it here.
echo.
pause
endlocal
