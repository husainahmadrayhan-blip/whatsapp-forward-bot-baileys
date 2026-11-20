@echo off
setlocal
cd /d "%~dp0"
echo [1/2] Installing React parser build dependencies...
call npm ci --no-audit --no-fund
if errorlevel 1 (
  echo Dependency installation failed. Check internet and Node.js version.
  pause
  exit /b 1
)
echo [2/2] Building updated React UI...
call npm run build
if errorlevel 1 (
  echo React build failed. See the error above.
  pause
  exit /b 1
)
echo React UI build completed. The updated UI is now in dist\.
pause
