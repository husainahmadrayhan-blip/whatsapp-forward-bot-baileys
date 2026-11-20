@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0Make-Server"
if errorlevel 1 (echo ERROR: Cannot open Make-Server folder.& pause& exit /b 1)
if not exist "package.json" (echo ERROR: Make-Server\package.json not found.& pause& exit /b 1)
set "PORT=3000"
echo Checking whether Make Server is already running on port 3000...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try{$r=Invoke-RestMethod 'http://127.0.0.1:3000/api/health' -TimeoutSec 2; if($r.ok){Write-Host 'Make Server is already healthy on port 3000.' -ForegroundColor Green; exit 0}}catch{}; exit 1"
if not errorlevel 1 (echo http://127.0.0.1:3000 is ready.& exit /b 0)
if not exist "node_modules\puppeteer\package.json" (
  echo Installing Make Server dependencies. First install can take several minutes...
  call npm install --no-audit --no-fund
  if errorlevel 1 (echo ERROR: npm install failed.& pause& exit /b 1)
)
echo Starting Make Server in a separate window. This launcher will not wait forever.
start "MAKE SERVER 3000" /D "%~dp0Make-Server" "%ComSpec%" /K "set PORT=3000&& npm start"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ok=$false; for($i=0;$i-lt 40;$i++){try{$r=Invoke-RestMethod 'http://127.0.0.1:3000/api/health' -TimeoutSec 2; if($r.ok){$ok=$true;break}}catch{}; Start-Sleep -Milliseconds 1500}; if($ok){Write-Host 'Make Server is healthy on port 3000.' -ForegroundColor Green; exit 0}; Write-Host 'Make Server did not become healthy within 60 seconds. Read the MAKE SERVER 3000 window for the exact error.' -ForegroundColor Red; exit 1"
if errorlevel 1 (pause& exit /b 1)
echo Ready: http://127.0.0.1:3000
