@echo off
chcp 65001 >nul
cd /d "%~dp0"
set PYTHONUTF8=1
set PYTHONIOENCODING=utf-8

rem Build the updated React UI before starting the Bot so the three-address
rem office JSON fix is active in the served React bundle, not only in source.
if not exist "react-parser\node_modules\vite\bin\vite.js" (
  echo [V153] React build dependencies missing. Installing...
  pushd react-parser
  call npm ci
  if errorlevel 1 (
    popd
    echo React dependency install failed. Check internet and npm.
    pause
    exit /b 1
  )
  popd
)
echo [V153] Building updated React UI...
pushd react-parser
call npm run build
if errorlevel 1 (
  popd
  echo React UI build failed. Bot will not start with an old UI bundle.
  pause
  exit /b 1
)
popd

if not exist "react-parser\dist\index.html" (
  echo React build missing.
  pause
  exit /b 1
)
npm start
pause
