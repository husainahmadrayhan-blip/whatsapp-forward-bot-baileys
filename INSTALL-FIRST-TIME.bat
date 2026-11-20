@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [1/3] Bot dependencies...
call npm install
if errorlevel 1 goto :fail
echo [2/3] Embedded React dependencies...
cd /d "%~dp0react-parser"
call npm install
if errorlevel 1 goto :fail
echo [3/3] Building React without login...
call npm run build
if errorlevel 1 goto :fail
cd /d "%~dp0"
echo.
echo READY. Now run RUN-BOT.bat
pause
exit /b 0
:fail
echo.
echo INSTALL/BUILD FAILED. Send this CMD screen.
pause
exit /b 1
