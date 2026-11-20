@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title BDRIS V155 - MULTI-USER FIXED PORT STARTUP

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
echo Playwright Engine: V155 isolated V153 + Playwright workers
echo Playwright API   : %BRIDGE_PORT%
echo Dashboard API   : %DASHBOARD_PORT%
echo Live Logs Page  : http://127.0.0.1:%DASHBOARD_PORT%/logs
echo Live Log Window : SHOW-LIVE-LOGS.bat
echo.

for %%F in (index.js Make-Server\index.js Make-Original-Server\index.js V153-Engine\react-parser\server.py) do (
  if not exist "%~dp0%%F" (
    echo [ERROR] Required file missing: %%F
    pause
    exit /b 1
  )
)

echo [CHECK] Checking fixed ports. No automatic port switching is allowed.
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ports=@(3000,3001,8791,8792); $bad=@(); foreach($p in $ports){$c=Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue; if($c){$owners=($c|Select-Object -ExpandProperty OwningProcess -Unique)-join ','; $bad+=('Port '+$p+' is already occupied by PID '+$owners)}}; $healthy=$false; try{$h=Invoke-RestMethod 'http://127.0.0.1:62529/api/health' -TimeoutSec 2; $healthy=($h.ok -eq $true)}catch{}; if($healthy){Write-Host 'Existing React Dashboard on 62529 is healthy; it will be reused.' -ForegroundColor Green} else {$c=Get-NetTCPConnection -State Listen -LocalPort 62529 -ErrorAction SilentlyContinue; if($c){$owners=($c|Select-Object -ExpandProperty OwningProcess -Unique)-join ','; $bad+=('Port 62529 is occupied by PID '+$owners+' but health check failed')}}; if($bad.Count){$bad|ForEach-Object{Write-Host ('[PORT CONFLICT] '+$_) -ForegroundColor Red}; exit 2}; Write-Host 'Required fixed ports are ready.' -ForegroundColor Green"
if errorlevel 1 (
  echo.
  echo [STOP] A fixed port is already in use. No service was started.
  echo Close the older instance or inspect it with: netstat -ano ^| findstr ":62529"
  pause
  exit /b 2
)

if not exist "%~dp0node_modules\@whiskeysockets\baileys\package.json" (
  echo [BOT] Installing root dependencies from package-lock...
  call npm ci
  if errorlevel 1 goto :failed
)

pushd "%~dp0V153-Engine"
set "INSTALL_ENGINE_DEPS="
if not exist "node_modules\playwright-core\package.json" set "INSTALL_ENGINE_DEPS=1"
if not exist "node_modules\@whiskeysockets\baileys\package.json" set "INSTALL_ENGINE_DEPS=1"
if defined INSTALL_ENGINE_DEPS (
  echo [PLAYWRIGHT] Installing V153 Engine dependencies and synchronizing package-lock...
  REM Install/repair Engine dependencies; the V155 worker processes use the existing Playwright runtime.
  REM npm ci intentionally rejects an out-of-sync package.json/package-lock.json pair.
  call npm install --no-audit --no-fund
  if errorlevel 1 (popd & goto :failed)
)
echo [PLAYWRIGHT] Ensuring Chromium browser is installed...
call npx playwright install chromium
if errorlevel 1 (popd & goto :failed)
echo [PLAYWRIGHT] Running V155 syntax and multi-user regression tests...
call npm run test:v155
if errorlevel 1 (popd & goto :failed)
popd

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

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ok=$false; try{$h=Invoke-RestMethod 'http://127.0.0.1:62529/api/health' -TimeoutSec 2; $ok=($h.ok -eq $true)}catch{}; if($ok){Write-Host '[REACT] Reusing healthy Dashboard on 62529.' -ForegroundColor Green} else {Write-Host '[REACT] Starting Dashboard on fixed port 62529...'; Start-Process -FilePath $env:ComSpec -WorkingDirectory '%~dp0V153-Engine\react-parser' -ArgumentList '/K','set HOST=127.0.0.1&& set PORT=62529&& set NO_BROWSER=1&& set PYTHONUTF8=1&& py -3 server.py'; Start-Sleep -Seconds 3}"

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ok=$false; for($i=0;$i -lt 20;$i++){try{$r=Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:62529/api/health' -TimeoutSec 2; if($r.StatusCode -eq 200){$ok=$true;break}}catch{}; Start-Sleep -Milliseconds 750}; if(-not $ok){Write-Host 'React server did not become healthy on 62529.' -ForegroundColor Red; exit 1}"
if errorlevel 1 goto :failed

echo [MAKE] Checking Make Server dependencies...
if not exist "%~dp0Make-Server\node_modules\puppeteer\package.json" (
  pushd "%~dp0Make-Server"
  call npm install --no-audit --no-fund
  if errorlevel 1 (popd & goto :failed)
  popd
)
echo [MAKE] Starting Make Server on fixed port 3000...
start "NORMAL MAKE SERVER 3000" /D "%~dp0Make-Server" "%ComSpec%" /K "set PORT=3000&& npm start"
echo [MAKE] Waiting for Make Server health (max 60 seconds)...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ok=$false; for($i=0;$i -lt 40;$i++){try{$r=Invoke-RestMethod 'http://127.0.0.1:3000/api/health' -TimeoutSec 2; if($r.ok){$ok=$true;break}}catch{}; Start-Sleep -Milliseconds 1500}; if(-not $ok){Write-Host 'Make Server 3000 did not become healthy. Read its own window.' -ForegroundColor Red; exit 1}; Write-Host 'Make Server 3000 is healthy.' -ForegroundColor Green"
if errorlevel 1 goto :failed

echo [MAKE] Checking Original Make Server dependencies...
if not exist "%~dp0Make-Original-Server\node_modules\puppeteer\package.json" (
  pushd "%~dp0Make-Original-Server"
  call npm install --no-audit --no-fund
  if errorlevel 1 (popd & goto :failed)
  popd
)
echo [MAKE] Starting Original Make Server on fixed port 3001...
start "ORIGINAL MAKE SERVER 3001" /D "%~dp0Make-Original-Server" "%ComSpec%" /K "set PORT=3001&& npm start"
echo [MAKE] Waiting for Original Make Server health (max 60 seconds)...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ok=$false; for($i=0;$i -lt 40;$i++){try{$r=Invoke-RestMethod 'http://127.0.0.1:3001/api/health' -TimeoutSec 2; if($r.ok){$ok=$true;break}}catch{}; Start-Sleep -Milliseconds 1500}; if(-not $ok){Write-Host 'Original Make Server 3001 did not become healthy. Read its own window.' -ForegroundColor Red; exit 1}; Write-Host 'Original Make Server 3001 is healthy.' -ForegroundColor Green"
if errorlevel 1 goto :failed

echo [BOT] Starting WhatsApp Bot with fixed local API ports...
start "WHATSAPP FORWARD BOT" /D "%~dp0" "%ComSpec%" /K "set BDRIS_AUTOFILL_URL=http://127.0.0.1:3000&& set BDRIS_ORIGINAL_URL=http://127.0.0.1:3001&& set BRIDGE_PORT=8791&& set DASHBOARD_PORT=8792&& set TAILSCALE_REVIEW_HTTPS_PORT=10000&& node index.js"
timeout /t 2 /nobreak >nul
start "V154 LIVE LOGS" /D "%~dp0" "%ComSpec%" /K ""%~dp0SHOW-LIVE-LOGS.bat""

echo.
echo [SUCCESS] React, V153/Playwright workers, 8+ session queue and both Make Servers passed startup checks.
echo [BOT] WhatsApp Bot launch command sent; check its own window for QR/connection status.
echo React local: http://127.0.0.1:62529/index.html?v=337
echo Live Logs page: http://127.0.0.1:8792/logs
echo Log file: V153-Engine\logs\v154-runtime.log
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
