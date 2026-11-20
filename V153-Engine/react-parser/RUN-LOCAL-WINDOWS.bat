@echo off
setlocal EnableExtensions
chcp 65001 >nul
cd /d "%~dp0"
title V153 React Dashboard - Fixed Port 62529
set "HOST=127.0.0.1"
set "PORT=62529"
set "NO_BROWSER=1"
set "PYTHONUTF8=1"
set "PYTHONIOENCODING=utf-8"
set "V153_LOCAL_GLINER=1"
set "V153_GLINER_THREADS=4"
set "HF_HOME=%~dp0models\hf-cache"
where py >nul 2>nul
if errorlevel 1 (
 echo Python Launcher (py) not found. Install Python 3.10+.
 pause
 exit /b 1
)
if not exist "dist\index.html" (
 echo React dist missing. Run npm ci and npm run build first.
 pause
 exit /b 1
)
echo Starting React Dashboard at http://127.0.0.1:62529/index.html?v=337
echo This BAT will NOT choose another port.
if exist ".venv-gliner\Scripts\python.exe" (
  ".venv-gliner\Scripts\python.exe" server.py
) else (
  echo Local GLiNER environment missing. Starting with existing Rules only.
  set "V153_LOCAL_GLINER=0"
  py -3 server.py
)
if errorlevel 1 (
 echo.
 echo Dashboard failed. Check whether port 62529 is already in use:
 echo netstat -ano ^| findstr :62529
 pause
 exit /b 1
)


