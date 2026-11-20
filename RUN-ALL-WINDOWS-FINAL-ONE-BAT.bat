@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title BDRIS FULL BOT - ONE BAT

echo ================================================
echo   BDRIS FULL BOT - ALL SERVICES - ONE BAT
echo ================================================
echo.

if not exist "%~dp0index.js" (echo [ERROR] Main index.js missing.& pause & exit /b 1)
if not exist "%~dp0Make-Server\index.js" (echo [ERROR] Make-Server missing.& pause & exit /b 1)
if not exist "%~dp0Make-Original-Server\index.js" (echo [ERROR] Make-Original-Server missing.& pause & exit /b 1)
if not exist "%~dp0V153-Engine\react-parser\server.py" (echo [ERROR] React server.py missing.& pause & exit /b 1)

REM Keep V164's working Gemini configuration and persistent WhatsApp data in this same full-bot folder.
REM React server is started from THIS folder only; no old version folder/path is referenced.

if not exist "%~dp0V153-Engine\react-parser\dist\index.html" (
  echo [REACT] dist missing - building once...
  if exist "%~dp0INSTALL-REACT-FAST.bat" call "%~dp0INSTALL-REACT-FAST.bat"
  if not exist "%~dp0V153-Engine\react-parser\dist\index.html" (echo [ERROR] React build failed.& pause & exit /b 1)
)

if exist "%~dp0PRECHECK-COMBINED-PORTS.ps1" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0PRECHECK-COMBINED-PORTS.ps1"
  if errorlevel 1 (echo [ERROR] Required port precheck failed.& pause & exit /b 1)
)

where py >nul 2>nul
if not errorlevel 1 (
  start "REACT PUBLIC REVIEW" /D "%~dp0V153-Engine\react-parser" "%ComSpec%" /K "set NO_BROWSER=1&& py -3 server.py"
) else (
  where python >nul 2>nul
  if errorlevel 1 (echo [ERROR] Python 3 not found.& pause & exit /b 1)
  start "REACT PUBLIC REVIEW" /D "%~dp0V153-Engine\react-parser" "%ComSpec%" /K "set NO_BROWSER=1&& python server.py"
)

timeout /t 2 /nobreak >nul
start "MAKE SERVER 3000" /D "%~dp0Make-Server" "%ComSpec%" /K "set PORT=3000&& npm start"
timeout /t 2 /nobreak >nul
start "MAKE ORIGINAL SERVER 3001" /D "%~dp0Make-Original-Server" "%ComSpec%" /K "set PORT=3001&& npm start"
timeout /t 2 /nobreak >nul
start "WHATSAPP MAIN BOT" /D "%~dp0" "%ComSpec%" /K "set BDRIS_AUTOFILL_URL=http://127.0.0.1:3000&& set BDRIS_ORIGINAL_URL=http://127.0.0.1:3001&& node index.js"

echo.
echo [OK] Main Bot           : node index.js
echo [OK] Make Server        : 127.0.0.1:3000
echo [OK] Original Make      : 127.0.0.1:3001
echo [OK] React/Public Review: current full-bot V153-Engine\react-parser
echo [OK] WhatsApp session   : existing V164 persistent data is preserved
echo.
echo Do not run an older Bot folder at the same time.
timeout /t 4 /nobreak >nul
exit /b 0
