@echo off
setlocal
cd /d "%~dp0"
title Remote React Parser - Tailscale Port 10000
echo Remote React Parser will listen on port 10000.
set /p REACT_PARSER_API_TOKEN=Enter the SAME private API token configured on the Bot PC: 
if "%REACT_PARSER_API_TOKEN%"=="" (echo ERROR: API token is required.& pause & exit /b 1)
set "DEPLOY_MODE=1"
set "HOST=0.0.0.0"
set "PORT=10000"
set "PYTHONUTF8=1"
where py >nul 2>nul
if not errorlevel 1 (py -3 server.py) else (python server.py)
pause
