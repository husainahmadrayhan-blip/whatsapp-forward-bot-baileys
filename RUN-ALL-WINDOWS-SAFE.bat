@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title BDRIS V155 - Main Bot + Isolated Services
echo ==========================================
echo V155 SAFE START - existing WhatsApp auth preserved
 echo ==========================================
if not exist "index.js" (echo ERROR: index.js missing & pause & exit /b 1)
set "INSTALL_ROOT_DEPS="
if not exist "node_modules\@whiskeysockets\baileys\package.json" set "INSTALL_ROOT_DEPS=1"
if not exist "node_modules\pino\package.json" set "INSTALL_ROOT_DEPS=1"
if not exist "node_modules\sharp\package.json" set "INSTALL_ROOT_DEPS=1"
if not exist "node_modules\dotenv\package.json" set "INSTALL_ROOT_DEPS=1"
if defined INSTALL_ROOT_DEPS (
  echo [V5.6] Installing Main Bot dependencies...
  call npm install --no-audit --no-fund
  if errorlevel 1 (pause & exit /b 1)
)
if not exist "Make-Server\index.js" (echo ERROR: Make-Server missing & pause & exit /b 1)
if not exist "Make-Original-Server\index.js" (echo ERROR: Make-Original-Server missing & pause & exit /b 1)
if not exist "V153-Engine\package.json" (echo ERROR: V153 Engine package missing & pause & exit /b 1)
echo [V153] Checking isolated Engine and Playwright worker dependencies...
pushd "%~dp0V153-Engine"
set "INSTALL_V153_DEPS="
if not exist "node_modules\playwright-core\package.json" set "INSTALL_V153_DEPS=1"
if not exist "node_modules\@whiskeysockets\baileys\package.json" set "INSTALL_V153_DEPS=1"
if not exist "node_modules\dotenv\package.json" set "INSTALL_V153_DEPS=1"
if defined INSTALL_V153_DEPS (
  call npm install --no-audit --no-fund
  if errorlevel 1 (popd & pause & exit /b 1)
)
call npx playwright install chromium
if errorlevel 1 (popd & pause & exit /b 1)
call npm run test:v155
if errorlevel 1 (popd & pause & exit /b 1)
popd
echo [CHECK] Checking whether ports are already occupied...
if exist "PRECHECK-COMBINED-PORTS.ps1" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0PRECHECK-COMBINED-PORTS.ps1"
  if errorlevel 1 (echo ERROR: Port conflict. Close previous Bot windows safely. & pause & exit /b 1)
)
if not exist "V153-Engine\react-parser\dist\index.html" (
  echo [REACT] Build missing. Installing/building React parser UI...
  pushd "%~dp0V153-Engine\react-parser"
  if not exist "node_modules\vite\bin\vite.js" (
    call npm install --no-audit --no-fund
    if errorlevel 1 (popd & pause & exit /b 1)
  )
  call npm run build
  if errorlevel 1 (popd & pause & exit /b 1)
  popd
)
echo [REACT] Starting fixed React Parser server on port 62529...
where py >nul 2>nul
if not errorlevel 1 (
  start "V153 REACT PARSER 62529" /D "%~dp0V153-Engine\react-parser" "%ComSpec%" /K "set HOST=127.0.0.1&& set PORT=62529&& set NO_BROWSER=1&& set PYTHONUTF8=1&& py -3 server.py"
) else (
  where python >nul 2>nul
  if errorlevel 1 (echo ERROR: Python 3 was not found. & pause & exit /b 1)
  start "V153 REACT PARSER 62529" /D "%~dp0V153-Engine\react-parser" "%ComSpec%" /K "set HOST=127.0.0.1&& set PORT=62529&& set NO_BROWSER=1&& set PYTHONUTF8=1&& python server.py"
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ok=$false; for($i=0;$i -lt 20;$i++){try{$r=Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:62529/api/health' -TimeoutSec 2; if($r.StatusCode -eq 200){$ok=$true;break}}catch{}; Start-Sleep -Milliseconds 750}; if(-not $ok){Write-Host 'React Parser did not become healthy on 62529.' -ForegroundColor Red; exit 1}; Write-Host 'React Parser 62529 is healthy.' -ForegroundColor Green"
if errorlevel 1 (pause & exit /b 1)
set "INSTALL_MAKE_DEPS="
if not exist "Make-Server\node_modules\express\package.json" set "INSTALL_MAKE_DEPS=1"
if not exist "Make-Server\node_modules\puppeteer\package.json" set "INSTALL_MAKE_DEPS=1"
if defined INSTALL_MAKE_DEPS (
  echo [MAKE] Installing Make Server dependencies...
  pushd "%~dp0Make-Server"
  call npm install --no-audit --no-fund
  if errorlevel 1 (popd & pause & exit /b 1)
  popd
)
set "INSTALL_ORIGINAL_MAKE_DEPS="
if not exist "Make-Original-Server\node_modules\express\package.json" set "INSTALL_ORIGINAL_MAKE_DEPS=1"
if not exist "Make-Original-Server\node_modules\puppeteer\package.json" set "INSTALL_ORIGINAL_MAKE_DEPS=1"
if defined INSTALL_ORIGINAL_MAKE_DEPS (
  echo [MAKE ORIGINAL] Installing Original Make Server dependencies...
  pushd "%~dp0Make-Original-Server"
  call npm install --no-audit --no-fund
  if errorlevel 1 (popd & pause & exit /b 1)
  popd
)
echo [MAKE] Starting Make Server in separate window...
start "BDRIS MAKE SERVER 3000" /D "%~dp0Make-Server" "%ComSpec%" /K "set PORT=3000&& npm start"
timeout /t 2 /nobreak >nul
echo [MAKE] Starting Original Make Server in separate window...
start "BDRIS ORIGINAL MAKE 3001" /D "%~dp0Make-Original-Server" "%ComSpec%" /K "set PORT=3001&& npm start"
timeout /t 2 /nobreak >nul
set "BDRIS_AUTOFILL_URL=http://127.0.0.1:3000"
set "BDRIS_ORIGINAL_URL=http://127.0.0.1:3001"
echo [BOT] Starting V5.6 Main Bot. V153 Engine and Playwright run in isolated child processes.
echo [BOT] V153 uses the one master Baileys socket over IPC; no second WhatsApp login.
node index.js
set "EXIT_CODE=%ERRORLEVEL%"
echo.
echo [BOT] Process exited with code %EXIT_CODE%.
echo [BOT] Auth folder was NOT reset or deleted.
pause
exit /b %EXIT_CODE%
