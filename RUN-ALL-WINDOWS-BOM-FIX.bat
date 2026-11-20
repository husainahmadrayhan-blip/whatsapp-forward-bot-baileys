@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title BDRIS V153 - FIXED PORT STARTUP

REM Fixed ports. This launcher NEVER searches for a free port.
set "HOST=127.0.0.1"
set "REACT_PORT=62529"
set "MAKE_PORT=3000"
set "MAKE_ORIGINAL_PORT=3001"
set "BRIDGE_PORT=8791"
set "DASHBOARD_PORT=8792"
set "TAILSCALE_REVIEW_HTTPS_PORT=10000"
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"

echo ==========================================================
echo  BDRIS V153 - PERMANENT FIXED PORT STARTUP
echo ==========================================================
echo React Dashboard : http://127.0.0.1:%REACT_PORT%/index.html?v=337
echo Review Funnel   : HTTPS port %TAILSCALE_REVIEW_HTTPS_PORT% (managed by Bot)
echo Make Server     : %MAKE_PORT%
echo Original Make   : %MAKE_ORIGINAL_PORT%
echo Extension Bridge: %BRIDGE_PORT%
echo Dashboard API   : %DASHBOARD_PORT%
echo.

for %%F in (index.js Make-Server\index.js Make-Original-Server\index.js V153-Engine\react-parser\server.py) do (
  if not exist "%~dp0%%F" (
    echo [ERROR] Required file missing: %%F
    pause
    exit /b 1
  )
)

echo [CHECK] Checking fixed ports. React port 62529 will be reused only if the expected version is already healthy.
set "REACT_MODE="
for /f "usebackq delims=" %%M in (`powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0PRECHECK-FIXED-PORTS.ps1"`) do set "REACT_MODE=%%M"
if /I not "%REACT_MODE%"=="REUSE" if /I not "%REACT_MODE%"=="START" (
  echo.
  echo [STOP] A fixed port is occupied by an unexpected service. No process was killed and no alternate port will be selected.
  echo Inspect ports with: netstat -ano ^| findstr ":62529"
  pause
  exit /b 2
)
echo [CHECK] React fixed port mode: %REACT_MODE%

if not exist "%~dp0node_modules\@whiskeysockets\baileys\package.json" (
  echo [BOT] Installing root dependencies from package-lock...
  call npm ci
  if errorlevel 1 goto :failed
)

if /I "%REACT_MODE%"=="START" (
  pushd "%~dp0V153-Engine\react-parser"
  if not exist "node_modules\vite\bin\vite.js" (
    echo [REACT] Installing React dependencies...
    call npm ci
    if errorlevel 1 (popd & goto :failed)
  )
  echo [REACT] Building current React UI...
  call npm run build
  if errorlevel 1 (popd & goto :failed)
  if not exist "dist\index.html" (popd & echo [ERROR] dist\index.html missing. & goto :failed)
  popd
  echo [REACT] Starting Dashboard on fixed port %REACT_PORT%...
  start "V153 REACT DASHBOARD 62529" /D "%~dp0V153-Engine\react-parser" "%ComSpec%" /K "set HOST=127.0.0.1&& set PORT=62529&& set NO_BROWSER=1&& set PYTHONUTF8=1&& py -3 server.py"
  timeout /t 3 /nobreak >nul
) else (
  echo [REACT] Expected React server is already healthy on fixed port 62529. Reusing it; no duplicate server started.
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ok=$false; for($i=0;$i -lt 20;$i++){try{$r=Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:62529/api/health' -TimeoutSec 2; if($r.StatusCode -eq 200){$ok=$true;break}}catch{}; Start-Sleep -Milliseconds 750}; if(-not $ok){Write-Host 'React server did not become healthy on 62529.' -ForegroundColor Red; exit 1}"
if errorlevel 1 goto :failed

echo [MAKE] Starting Make Server on fixed port 3000...
start "NORMAL MAKE SERVER 3000" /D "%~dp0Make-Server" "%ComSpec%" /K "set PORT=3000&& npm start"
timeout /t 2 /nobreak >nul
echo [MAKE] Starting Original Make Server on fixed port 3001...
start "ORIGINAL MAKE SERVER 3001" /D "%~dp0Make-Original-Server" "%ComSpec%" /K "set PORT=3001&& npm start"
timeout /t 2 /nobreak >nul

echo [BOT] Starting WhatsApp Bot with fixed bridge ports...
start "WHATSAPP FORWARD BOT" /D "%~dp0" "%ComSpec%" /K "set BDRIS_AUTOFILL_URL=http://127.0.0.1:3000&& set BDRIS_ORIGINAL_URL=http://127.0.0.1:3001&& set BRIDGE_PORT=8791&& set DASHBOARD_PORT=8792&& set TAILSCALE_REVIEW_HTTPS_PORT=10000&& node index.js"

echo.
echo [SUCCESS] All launch commands sent with fixed ports.
echo React local: http://127.0.0.1:62529/index.html?v=337
echo Public Dashboard Funnel (if enabled): https://YOUR-TAILSCALE-DNS.ts.net:10001/index.html?v=337
echo Public Review Link (Bot token): https://YOUR-TAILSCALE-DNS.ts.net:10000/?review=TOKEN
echo Keep this launcher window open. Do not run another copy simultaneously.
timeout /t 5 /nobreak >nul
exit /b 0

:failed
echo.
echo [ERROR] Startup stopped. No alternate port will be selected.
echo Read the error above, fix it, then run this BAT again.
pause
exit /b 1
