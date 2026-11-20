@echo off
setlocal EnableExtensions EnableDelayedExpansion

set "OUT=%~dp0bot-diagnosis.txt"
set "PROJECT=%~1"
if "%PROJECT%"=="" set "PROJECT=C:\rtyu\cleaned"

>"%OUT%" echo WhatsApp Bot Diagnostic Report
>>"%OUT%" echo Date: %date% %time%
>>"%OUT%" echo Project: %PROJECT%
>>"%OUT%" echo ============================================================

call :section "CURRENT LOCATION"
>>"%OUT%" cd
>>"%OUT%" echo Script folder: %~dp0

call :section "NODE AND NPM"
>>"%OUT%" node -v 2^>^&1
>>"%OUT%" npm -v 2^>^&1
>>"%OUT%" where node 2^>^&1
>>"%OUT%" where npm 2^>^&1

call :section "RUNNING PROCESSES"
>>"%OUT%" tasklist /FI "IMAGENAME eq node.exe" 2^>^&1
>>"%OUT%" tasklist /FI "IMAGENAME eq chrome.exe" 2^>^&1

call :section "PORTS"
>>"%OUT%" netstat -ano | findstr ":3000 :8787" 2^>^&1

call :section "PROJECT FILES"
if exist "%PROJECT%" (
  >>"%OUT%" dir /a "%PROJECT%" 2^>^&1
  >>"%OUT%" echo --- required files ---
  for %%F in (index.js package.json config.js message_classifier.js message_pattern_library.json) do (
    if exist "%PROJECT%\%%F" (>>"%OUT%" echo FOUND %%F) else (>>"%OUT%" echo MISSING %%F)
  )
  if exist "%PROJECT%\data\message_pattern_library.json" (>>"%OUT%" echo FOUND data\message_pattern_library.json) else (>>"%OUT%" echo MISSING data\message_pattern_library.json)
  if exist "%PROJECT%\.wwebjs_auth" (>>"%OUT%" echo FOUND .wwebjs_auth) else (>>"%OUT%" echo NO .wwebjs_auth)
  if exist "%PROJECT%\.wwebjs_cache" (>>"%OUT%" echo FOUND .wwebjs_cache) else (>>"%OUT%" echo NO .wwebjs_cache)
) else (
  >>"%OUT%" echo PROJECT FOLDER NOT FOUND
)

call :section "PACKAGE.JSON MAIN AND DEPENDENCIES"
if exist "%PROJECT%\package.json" (
  >>"%OUT%" type "%PROJECT%\package.json"
  >>"%OUT%" echo --- npm list ---
  pushd "%PROJECT%"
  >>"%OUT%" npm list whatsapp-web.js puppeteer puppeteer-core --depth=0 2^>^&1
  >>"%OUT%" echo --- syntax check ---
  >>"%OUT%" node --check index.js 2^>^&1
  popd
) else (>>"%OUT%" echo package.json NOT FOUND)

call :section "ALL BOT COPIES FOUND"
for %%D in (C:\rtyu C:\projacts "%~dp0") do (
  if exist "%%~D" >>"%OUT%" dir /s /b "%%~D\index*.js" "%%~D\bot-index*.js" 2^>nul
)

call :section "AUTH SESSION FILES"
for %%D in (C:\rtyu C:\projacts "%~dp0") do (
  if exist "%%~D" >>"%OUT%" dir /s /b "%%~D\.wwebjs_auth" "%%~D\.wwebjs_cache" 2^>nul
)

call :section "HEALTH CHECKS"
>>"%OUT%" curl -sS --max-time 10 http://127.0.0.1:3000/api/health 2^>^&1
>>"%OUT%" curl -sS --max-time 10 http://127.0.0.1:8787 2^>^&1

echo.
echo Diagnostic complete.
echo Report saved to:
echo %OUT%
echo.
echo Send bot-diagnosis.txt to ChatGPT.
pause
exit /b 0

:section
>>"%OUT%" echo.
>>"%OUT%" echo ===== %~1 =====
exit /b 0
