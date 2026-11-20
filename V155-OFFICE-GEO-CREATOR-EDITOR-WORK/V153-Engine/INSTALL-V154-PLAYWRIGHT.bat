@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title V155 MULTI-USER PLAYWRIGHT INSTALLER

echo ==========================================================
echo V155 - ISOLATED V153 + PLAYWRIGHT - BDRIS
echo ==========================================================
echo [1/4] Installing V153 Engine dependencies...
call npm ci
if errorlevel 1 goto :failed

echo [2/4] Installing Playwright Chromium browser...
call npx playwright install chromium
if errorlevel 1 goto :failed

echo [3/4] Running V155 syntax and 8+ user queue tests...
call npm run test:v155
if errorlevel 1 goto :failed

echo [4/4] Checking browser runtime package...
node -e "const p=require('playwright-core'); console.log('Playwright Chromium API ready:', !!p.chromium)"
if errorlevel 1 goto :failed

echo.
echo [SUCCESS] V155 worker dependencies and multi-user regression tests passed.
echo Start the main project with RUN-ALL-WINDOWS.bat.
pause
exit /b 0
:failed
echo.
echo [FAILED] Installation or validation failed. Read the error above.
pause
exit /b 1
