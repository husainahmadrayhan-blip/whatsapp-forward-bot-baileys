@echo off
setlocal
echo ==========================================
echo CLEAN INSTALL - WhatsApp Forward Bot
echo ==========================================
echo.
echo Removing old node_modules and package-lock.json...
if exist node_modules rmdir /s /q node_modules
if exist package-lock.json del /f /q package-lock.json
echo.
echo Installing pinned dependencies...
call npm install
if errorlevel 1 (
  echo.
  echo npm install FAILED
  pause
  exit /b 1
)
echo.
echo Checking installed versions...
npm list whatsapp-web.js puppeteer puppeteer-core
echo.
echo Expected:
echo   whatsapp-web.js 1.34.6
echo   puppeteer 24.38.0
echo   puppeteer-core 24.38.0
echo.
pause
