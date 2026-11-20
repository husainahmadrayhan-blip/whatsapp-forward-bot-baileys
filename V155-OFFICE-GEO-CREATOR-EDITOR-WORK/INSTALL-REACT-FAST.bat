@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0V153-Engine\react-parser"
echo ==========================================
echo  V153 REACT PARSER - FAST INSTALL / BUILD
echo ==========================================
echo.
where node >nul 2>nul || (echo ERROR: Node.js 20+ not found.& pause & exit /b 1)
where npm >nul 2>nul || (echo ERROR: npm not found.& pause & exit /b 1)

where py >nul 2>nul
if not errorlevel 1 (
  set "PYRUN=py -3"
) else (
  where python >nul 2>nul || (echo ERROR: Python 3 not found.& pause & exit /b 1)
  set "PYRUN=python"
)

echo [1/3] Python dependency...
%PYRUN% -m pip install -r requirements.txt
if errorlevel 1 goto :fail

echo [2/3] React dependency...
if exist "node_modules\vite\bin\vite.js" (
  echo node_modules already ready - skipping npm install.
) else (
  if exist package-lock.json (call npm ci) else (call npm install)
  if errorlevel 1 goto :fail
)

echo [3/3] React production build...
call npm run build
if errorlevel 1 goto :fail
if not exist "dist\index.html" (
  echo ERROR: dist\index.html was not created.
  goto :fail
)

echo.
echo READY: React Parser dependencies and dist are prepared.
echo Now run RUN-ALL-WINDOWS.bat
pause
exit /b 0
:fail
echo.
echo REACT INSTALL/BUILD FAILED. Send this window output.
pause
exit /b 1
