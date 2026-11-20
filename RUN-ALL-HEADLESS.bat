@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title BDRIS V155 - ONE CLICK HEADLESS START

set "ROOT=%~dp0"
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "HOST=127.0.0.1"
set "REACT_PORT=62529"
set "MAKE_PORT=3000"
set "ORIGINAL_PORT=3001"
set "BRIDGE_PORT=8791"
set "DASHBOARD_PORT=8792"
set "TAILSCALE_REVIEW_HTTPS_PORT=10000"

echo ==========================================================
echo  BDRIS V155 - ONE CLICK START (NO VISIBLE BROWSER)
echo ==========================================================
echo  V5 Main Bot       : WhatsApp / Baileys (single login)
echo  V153 Engine      : pre-attached after WhatsApp connects; Playwright Chromium prewarmed
 echo Make Server      : http://127.0.0.1:3000
 echo Original Make    : http://127.0.0.1:3001
 echo React Parser     : http://127.0.0.1:62529/index.html?v=337
 echo Browser mode     : HEADLESS - no Chrome window will open
 echo.

for %%F in (index.js package.json Make-Server\package.json Make-Original-Server\package.json V153-Engine\package.json V153-Engine\react-parser\server.py) do (
  if not exist "%ROOT%%%F" (echo [ERROR] Missing required file: %%F & goto :failed)
)

REM Never kill an unknown process or silently switch to another port.
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ports=@(3000,3001,62529,8787,8791,8792); $bad=@(); foreach($p in $ports){$x=Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue; if($x){$ids=($x|Select-Object -ExpandProperty OwningProcess -Unique)-join ','; $bad+=('Port '+$p+' occupied by PID '+$ids)}}; if($bad.Count){$bad|ForEach-Object{Write-Host $_ -ForegroundColor Red}; exit 2}; Write-Host 'All fixed ports are available.' -ForegroundColor Green"
if errorlevel 1 goto :failed

REM Install only missing dependencies; preserve existing auth/session folders.
if not exist "node_modules\@whiskeysockets\baileys\package.json" (
  echo [V5] Installing Main Bot dependencies...
  call npm install --no-audit --no-fund
  if errorlevel 1 goto :failed
)

pushd "%ROOT%V153-Engine"
if not exist "node_modules\playwright-core\package.json" (
  echo [V153] Installing Engine dependencies...
  call npm install --no-audit --no-fund
  if errorlevel 1 (popd & goto :failed)
)
echo [V153] Checking Engine architecture and IPC tests...
call npm run test:v155
if errorlevel 1 (popd & goto :failed)
echo [V153] Ensuring matching headless Chromium runtime is installed...
call npx --yes playwright@1.56.1 install chromium
if errorlevel 1 (popd & goto :failed)
echo [V153] Verifying Playwright Chromium headless launch...
node -e "(async()=>{const {chromium}=require('playwright-core');const b=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});console.log('[HEADLESS CHECK] Playwright '+b.version());await b.close()})().catch(e=>{console.error(e);process.exit(1)})"
if errorlevel 1 (popd & goto :failed)
popd

if not exist "V153-Engine\react-parser\dist\index.html" (
  echo [REACT] Building React Parser UI...
  pushd "%ROOT%V153-Engine\react-parser"
  if not exist "node_modules\vite\bin\vite.js" (
    call npm install --no-audit --no-fund
    if errorlevel 1 (popd & goto :failed)
  )
  call npm run build
  if errorlevel 1 (popd & goto :failed)
  popd
)

for %%D in (Make-Server Make-Original-Server) do (
  if not exist "%%D\node_modules\puppeteer\package.json" (
    echo [%%D] Installing server dependencies...
    pushd "%ROOT%%%D"
    call npm install --no-audit --no-fund
    if errorlevel 1 (popd & goto :failed)
    popd
  )
)

REM Both Make services own separate Puppeteer caches. Install and smoke-test
REM each Chromium in HEADLESS mode now, so neither server waits for a missing
REM browser binary when its first PDF/BDRIS request arrives.
for %%D in (Make-Server Make-Original-Server) do (
  echo [%%D] Installing its private headless Chromium runtime...
  pushd "%ROOT%%%D"
  set "PUPPETEER_CACHE_DIR=%ROOT%%%D\.cache\puppeteer"
  call npx --no-install puppeteer browsers install chrome
  if errorlevel 1 (popd & goto :failed)
  echo [%%D] Verifying Chromium launches without a visible window...
  node -e "(async()=>{const p=require('puppeteer');const b=await p.launch({headless:true,args:['--no-sandbox','--disable-setuid-sandbox','--disable-dev-shm-usage']});console.log('[HEADLESS CHECK] '+await b.version());await b.close()})().catch(e=>{console.error(e);process.exit(1)})"
  if errorlevel 1 (popd & goto :failed)
  popd
)

REM React Parser is an HTTP service only. NO_BROWSER=1 prevents Python webbrowser launch.
echo [REACT] Starting local parser service without opening a browser...
where py >nul 2>nul
if not errorlevel 1 (
  start "V153 REACT API 62529" /min /D "%ROOT%V153-Engine\react-parser" "%ComSpec%" /c "set HOST=127.0.0.1&& set PORT=62529&& set NO_BROWSER=1&& set PYTHONUTF8=1&& py -3 server.py"
) else (
  where python >nul 2>nul
  if errorlevel 1 (echo [ERROR] Python 3 is required for the React Parser API. & goto :failed)
  start "V153 REACT API 62529" /min /D "%ROOT%V153-Engine\react-parser" "%ComSpec%" /c "set HOST=127.0.0.1&& set PORT=62529&& set NO_BROWSER=1&& set PYTHONUTF8=1&& python server.py"
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ok=$false; for($i=0;$i-lt 30;$i++){try{$r=Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:62529/api/health' -TimeoutSec 2; if($r.StatusCode -eq 200){$ok=$true;break}}catch{}; Start-Sleep -Milliseconds 700}; if(-not $ok){Write-Host 'React Parser API did not become healthy on 62529.' -ForegroundColor Red; exit 1}; Write-Host 'React Parser API is healthy (browser not opened).' -ForegroundColor Green"
if errorlevel 1 goto :failed

if not exist "Make-Server\node_modules\express\package.json" goto :failed
if not exist "Make-Original-Server\node_modules\express\package.json" goto :failed

echo [MAKE] Starting Make Server :3000...
start "BDRIS MAKE SERVER 3000" /min /D "%ROOT%Make-Server" "%ComSpec%" /c "set PORT=3000&& npm start"
echo [MAKE] Starting Original Make Server :3001...
start "BDRIS ORIGINAL MAKE 3001" /min /D "%ROOT%Make-Original-Server" "%ComSpec%" /c "set PORT=3001&& npm start"

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$targets=@(@{name='Make Server';url='http://127.0.0.1:3000/api/health'},@{name='Original Make';url='http://127.0.0.1:3001/api/health'}); foreach($t in $targets){$ok=$false; for($i=0;$i-lt 90;$i++){try{$r=Invoke-RestMethod $t.url -TimeoutSec 2; if($r.ok -and $r.browserReady -eq $true){$ok=$true;break}}catch{}; Start-Sleep -Milliseconds 1000}; if(-not $ok){Write-Host ($t.name+' API/HEADLESS Chromium warmup failed: '+$t.url) -ForegroundColor Red; exit 1}; Write-Host ($t.name+' API + headless Chromium are ready before Bot startup.') -ForegroundColor Green}"
if errorlevel 1 goto :failed

REM Main Bot owns the only Baileys session. It attaches V153 over IPC on the first BDRIS command.
echo [V5] Starting Main Bot; V153 will attach automatically when first BDRIS command arrives...
start "BDRIS V5 MAIN BOT" /D "%ROOT%" "%ComSpec%" /k "set BDRIS_AUTOFILL_URL=http://127.0.0.1:3000&& set BDRIS_ORIGINAL_URL=http://127.0.0.1:3001&& set BRIDGE_PORT=8791&& set DASHBOARD_PORT=8792&& set TAILSCALE_REVIEW_HTTPS_PORT=10000&& set V153_EMBEDDED=1&& node index.js"

echo.
echo ==========================================================
echo  STARTUP COMMANDS SENT
 echo  Make Server + Original Make + React API started.
 echo  V5 Main Bot is in its own console window.
 echo  V153 Engine + Playwright Chromium prewarm after WhatsApp connects, before BDRIS commands.
 echo  No visible Chrome/Browser window is required or opened.
 echo  Make + Original Make Chromium are running headless and health-checked before Bot startup.
 echo  V153 Playwright Chromium is launched headless and connected before V153 READY.
 echo  Existing WhatsApp auth/session was not reset or deleted.
echo ==========================================================
echo React URL (open manually only if you want the dashboard):
echo http://127.0.0.1:62529/index.html?v=337
echo.
echo Keep the service windows running. Do not launch a second copy.
pause
exit /b 0

:failed
echo.
echo [STARTUP FAILED] Read the error above. No fallback ports were selected.
echo Existing WhatsApp auth/session folders were left untouched.
pause
exit /b 1
