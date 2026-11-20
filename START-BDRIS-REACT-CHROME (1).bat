@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title BDRIS Auto Start + React Dashboard

REM Start the existing project launcher without changing bot/server logic.
if not exist "%~dp0RUN-ALL-WINDOWS.bat" (
  echo ERROR: RUN-ALL-WINDOWS.bat was not found in this folder.
  pause
  exit /b 1
)

call "%~dp0RUN-ALL-WINDOWS.bat"

REM Wait for the React parser endpoint used by this project.
echo.
echo Waiting for React Dashboard at http://127.0.0.1:10058 ...
set "READY="
for /L %%I in (1,1,60) do (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $r=Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:10058/api/health'; if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 500) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
  if not errorlevel 1 (set "READY=1" & goto :OPEN_BROWSER)
  timeout /t 2 /nobreak >nul
)

:OPEN_BROWSER
if not defined READY (
  echo React endpoint did not respond within 120 seconds.
  echo The bot may still be starting. Open the dashboard manually when ready:
  echo http://127.0.0.1:10058/index.html?v=337
  exit /b 0
)

set "URL=http://127.0.0.1:10058/index.html?v=337"
set "CHROME="
for %%P in ("%ProgramFiles%\Google\Chrome\Application\chrome.exe" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" "%LocalAppData%\Google\Chrome\Application\chrome.exe") do (
  if exist "%%~P" set "CHROME=%%~P"
)

if defined CHROME (
  REM These flags suppress Chrome's hang monitor/session restore bubble where supported.
  start "React Dashboard" "%CHROME%" --disable-hang-monitor --disable-session-crashed-bubble --no-first-run "%URL%"
) else (
  start "" "%URL%"
)
exit /b 0
