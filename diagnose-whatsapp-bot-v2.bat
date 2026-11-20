@echo off
setlocal
set "PROJECT=%~1"
if "%PROJECT%"=="" set "PROJECT=C:\projacts\whatsapp-forward-bot"
set "OUT=%PROJECT%\bot-diagnosis.txt"
echo Starting diagnostic for: %PROJECT%
echo Writing report to: %OUT%
>"%OUT%" echo WhatsApp Bot Diagnostic Report
>>"%OUT%" echo Date: %date% %time%
>>"%OUT%" echo Project: %PROJECT%
>>"%OUT%" echo ================================================
>>"%OUT%" echo [NODE]
>>"%OUT%" node -v 2^>^&1
>>"%OUT%" npm -v 2^>^&1
>>"%OUT%" where node 2^>^&1
>>"%OUT%" where npm 2^>^&1
>>"%OUT%" echo [PROCESSES]
>>"%OUT%" tasklist /FI "IMAGENAME eq node.exe" 2^>^&1
>>"%OUT%" tasklist /FI "IMAGENAME eq chrome.exe" 2^>^&1
>>"%OUT%" echo [PORTS]
>>"%OUT%" netstat -ano | findstr ":3000 :8787" 2^>^&1
>>"%OUT%" echo [PROJECT FILES]
>>"%OUT%" dir /a "%PROJECT%" 2^>^&1
>>"%OUT%" echo [REQUIRED FILE CHECK]
if exist "%PROJECT%\index.js" (echo FOUND index.js & >>"%OUT%" echo FOUND index.js) else (echo MISSING index.js & >>"%OUT%" echo MISSING index.js)
if exist "%PROJECT%\package.json" (echo FOUND package.json & >>"%OUT%" echo FOUND package.json) else (echo MISSING package.json & >>"%OUT%" echo MISSING package.json)
if exist "%PROJECT%\config.js" (echo FOUND config.js & >>"%OUT%" echo FOUND config.js) else (echo MISSING config.js & >>"%OUT%" echo MISSING config.js)
if exist "%PROJECT%\message_classifier.js" (echo FOUND message_classifier.js & >>"%OUT%" echo FOUND message_classifier.js) else (echo MISSING message_classifier.js & >>"%OUT%" echo MISSING message_classifier.js)
if exist "%PROJECT%\data\message_pattern_library.json" (echo FOUND data library & >>"%OUT%" echo FOUND data library) else (echo MISSING data library & >>"%OUT%" echo MISSING data library)
if exist "%PROJECT%\.wwebjs_auth" (echo FOUND .wwebjs_auth & >>"%OUT%" echo FOUND .wwebjs_auth) else (echo NO .wwebjs_auth & >>"%OUT%" echo NO .wwebjs_auth)
if exist "%PROJECT%\.wwebjs_cache" (echo FOUND .wwebjs_cache & >>"%OUT%" echo FOUND .wwebjs_cache) else (echo NO .wwebjs_cache & >>"%OUT%" echo NO .wwebjs_cache)
>>"%OUT%" echo [PACKAGE AND SYNTAX]
if exist "%PROJECT%\package.json" type "%PROJECT%\package.json" >>"%OUT%" 2^>^&1
pushd "%PROJECT%" >nul 2>&1
npm list whatsapp-web.js puppeteer puppeteer-core --depth=0 >>"%OUT%" 2^>^&1
node --check index.js >>"%OUT%" 2^>^&1
popd >nul 2>&1
>>"%OUT%" echo [HEALTH]
curl -sS --max-time 10 http://127.0.0.1:3000/api/health >>"%OUT%" 2^>^&1
curl -sS --max-time 10 http://127.0.0.1:8787 >>"%OUT%" 2^>^&1
echo.
echo Diagnostic complete.
echo Report saved: %OUT%
echo Send bot-diagnosis.txt to ChatGPT.
pause
