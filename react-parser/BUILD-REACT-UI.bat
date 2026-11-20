@echo off
setlocal
cd /d "%~dp0"
echo [V153] Installing React build dependencies...
call npm ci
if errorlevel 1 (
  echo.
  echo npm ci failed. Check internet access and Node.js/npm installation.
  pause
  exit /b 1
)
echo.
echo [V153] Building updated React UI...
call npm run build
if errorlevel 1 (
  echo.
  echo React build failed.
  pause
  exit /b 1
)
echo.
echo Updated React UI build completed successfully.
pause
