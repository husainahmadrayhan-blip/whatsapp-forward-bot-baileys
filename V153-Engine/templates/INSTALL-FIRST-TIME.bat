@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [1/4] V153 Engine + Playwright dependencies...
call npm ci
if errorlevel 1 goto :fail
call npx playwright install chromium
if errorlevel 1 goto :fail
echo [2/4] Embedded React dependencies...
cd /d "%~dp0react-parser"
call npm ci
if errorlevel 1 goto :fail
echo [3/4] Building React...
call npm run build
if errorlevel 1 goto :fail
echo [4/4] V155 syntax and queue regression checks...
cd /d "%~dp0"
call npm run test:v155
if errorlevel 1 goto :fail
echo.
echo READY. Run the root RUN-ALL-WINDOWS.bat.
pause
exit /b 0
:fail
echo.
echo INSTALL/BUILD FAILED. Send this CMD screen.
pause
exit /b 1
