@echo off
setlocal
set PROJECT=%~1
if "%PROJECT%"=="" set PROJECT=C:\projacts\whatsapp-forward-bot
set OUT=%PROJECT%\bot-diagnosis.txt
echo Starting diagnostic for: %PROJECT%
echo Writing report to: %OUT%
echo WhatsApp Bot Diagnostic Report > "%OUT%"
echo Date: %date% %time% >> "%OUT%"
echo Project: %PROJECT% >> "%OUT%"
echo ==== NODE ==== >> "%OUT%"
node -v >> "%OUT%" 2>&1
npm -v >> "%OUT%" 2>&1
where node >> "%OUT%" 2>&1
where npm >> "%OUT%" 2>&1
echo ==== PROCESSES ==== >> "%OUT%"
tasklist /FI "IMAGENAME eq node.exe" >> "%OUT%" 2>&1
tasklist /FI "IMAGENAME eq chrome.exe" >> "%OUT%" 2>&1
echo ==== PORTS ==== >> "%OUT%"
netstat -ano >> "%OUT%" 2>&1
echo ==== PROJECT DIRECTORY ==== >> "%OUT%"
dir /a "%PROJECT%" >> "%OUT%" 2>&1
echo ==== INDEX ==== >> "%OUT%"
dir "%PROJECT%\index.js" >> "%OUT%" 2>&1
echo ==== PACKAGE ==== >> "%OUT%"
dir "%PROJECT%\package.json" >> "%OUT%" 2>&1
type "%PROJECT%\package.json" >> "%OUT%" 2>&1
echo ==== CONFIG ==== >> "%OUT%"
dir "%PROJECT%\config.js" >> "%OUT%" 2>&1
echo ==== CLASSIFIER ==== >> "%OUT%"
dir "%PROJECT%\message_classifier.js" >> "%OUT%" 2>&1
echo ==== PATTERN LIBRARY ==== >> "%OUT%"
dir "%PROJECT%\data\message_pattern_library.json" >> "%OUT%" 2>&1
echo ==== AUTH SESSION ==== >> "%OUT%"
dir /a "%PROJECT%\.wwebjs_auth" >> "%OUT%" 2>&1
echo ==== CACHE ==== >> "%OUT%"
dir /a "%PROJECT%\.wwebjs_cache" >> "%OUT%" 2>&1
echo ==== DEPENDENCIES ==== >> "%OUT%"
cd /d "%PROJECT%"
npm list whatsapp-web.js puppeteer puppeteer-core --depth=0 >> "%OUT%" 2>&1
echo ==== SYNTAX ==== >> "%OUT%"
node --check index.js >> "%OUT%" 2>&1
echo ==== HEALTH 3000 ==== >> "%OUT%"
curl -sS --max-time 10 http://127.0.0.1:3000/api/health >> "%OUT%" 2>&1
echo ==== HEALTH 8787 ==== >> "%OUT%"
curl -sS --max-time 10 http://127.0.0.1:8787 >> "%OUT%" 2>&1
echo Diagnostic complete.
echo Report saved: %OUT%
echo Send bot-diagnosis.txt to ChatGPT.
pause
