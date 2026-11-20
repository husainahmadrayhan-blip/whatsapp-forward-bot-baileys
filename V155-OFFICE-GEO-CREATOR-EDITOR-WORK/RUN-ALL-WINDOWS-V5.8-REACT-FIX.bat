@echo off
setlocal
cd /d "%~dp0"

echo ==========================================
echo  V5.6 MASTER + V153 BDRIS + MAKE SERVERS
echo ==========================================
echo.

if not exist "%~dp0index.js" ( echo ERROR: index.js missing & pause & exit /b 1 )
if not exist "%~dp0Make-Server\index.js" ( echo ERROR: Make-Server missing & pause & exit /b 1 )
if not exist "%~dp0Make-Original-Server\index.js" ( echo ERROR: Make-Original-Server missing & pause & exit /b 1 )
if not exist "%~dp0V153-Engine\node_modules\playwright-core\package.json" (
  echo [V153] Installing isolated Engine/Playwright dependencies...
  pushd "%~dp0V153-Engine"
  call npm install --no-audit --no-fund
  if errorlevel 1 ( popd & pause & exit /b 1 )
  call npx playwright install chromium
  if errorlevel 1 ( popd & pause & exit /b 1 )
  popd
)
pushd "%~dp0V153-Engine"
call npm run test:v155
if errorlevel 1 ( popd & pause & exit /b 1 )
popd

REM React parser needs the same npm build used by its original RUN-LOCAL-WINDOWS.bat.
if not exist "%~dp0V153-Engine\react-parser\dist\index.html" (
  echo [REACT] Build missing. Running fast one-time React setup...
  call "%~dp0INSTALL-REACT-FAST.bat"
  if errorlevel 1 ( echo React setup failed. Nothing was started. & pause & exit /b 1 )
)

if exist "%~dp0PRECHECK-COMBINED-PORTS.ps1" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0PRECHECK-COMBINED-PORTS.ps1"
  if errorlevel 1 ( echo Port precheck failed. Nothing was started. & pause & exit /b 1 )
)

REM Start the embedded React/Public Review server exactly from its own folder.
REM Keep the CMD window open so any Python traceback remains visible.
where py >nul 2>nul
if not errorlevel 1 (
  start "V153 REACT - PUBLIC REVIEW" /D "%~dp0V153-Engine\react-parser" "%ComSpec%" /K "py -3 server.py"
) else (
  where python >nul 2>nul
  if errorlevel 1 (
    echo ERROR: Python 3 was not found. React/Public Review was not started.
    pause
    exit /b 1
  )
  start "V153 REACT - PUBLIC REVIEW" /D "%~dp0V153-Engine\react-parser" "%ComSpec%" /K "python server.py"
)
echo [REACT] Launch command sent. Waiting for fixed port 62529...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ok=$false; for($i=0;$i -lt 20;$i++){try{$r=Invoke-WebRequest -UseBasicParsing 'http://127.0.0.1:62529/api/health' -TimeoutSec 2; if($r.StatusCode -eq 200){$ok=$true;break}}catch{}; Start-Sleep -Milliseconds 750}; if(-not $ok){Write-Host 'React Parser did not become healthy on 62529.' -ForegroundColor Red; exit 1}; Write-Host 'React Parser 62529 is healthy.' -ForegroundColor Green"
if errorlevel 1 ( echo React Parser health check failed. & pause & exit /b 1 )

start "NORMAL MAKE SERVER :3000" /D "%~dp0Make-Server" "%ComSpec%" /K "set PORT=3000&& npm start"
timeout /t 2 /nobreak >nul
start "ORIGINAL MAKE SERVER :3001" /D "%~dp0Make-Original-Server" "%ComSpec%" /K "set PORT=3001&& npm start"
timeout /t 2 /nobreak >nul
start "WHATSAPP FORWARD BOT" /D "%~dp0" "%ComSpec%" /K "set BDRIS_AUTOFILL_URL=http://127.0.0.1:3000&& set BDRIS_ORIGINAL_URL=http://127.0.0.1:3001&& node index.js"

echo.
echo NORMAL  /make          - port 3000
echo ORIGINAL /make Original - port 3001
echo V5.6 master Bot started with existing auth_info_baileys.
 echo V153 Engine is a separate process using the V5.6 master Baileys socket over IPC; no second login.
timeout /t 3 /nobreak >nul
exit /b 0
