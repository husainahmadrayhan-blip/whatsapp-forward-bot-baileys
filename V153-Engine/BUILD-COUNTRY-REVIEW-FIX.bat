@echo off
setlocal
cd /d "%~dp0"
echo [1/2] Installing React Parser dependencies...
call npm ci
if errorlevel 1 (
  echo ERROR: npm ci failed. Check internet/npm registry and try again.
  pause
  exit /b 1
)
echo [2/2] Building updated React Parser...
call npm run build
if errorlevel 1 (
  echo ERROR: React Parser build failed.
  pause
  exit /b 1
)
echo SUCCESS: dist folder updated. Restart V337 Bot/React Parser.
pause
