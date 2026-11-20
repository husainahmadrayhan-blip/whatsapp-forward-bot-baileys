@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 pause & exit /b 1
)
call npx playwright install chromium
if errorlevel 1 pause & exit /b 1
call npm run start:playwright
pause
