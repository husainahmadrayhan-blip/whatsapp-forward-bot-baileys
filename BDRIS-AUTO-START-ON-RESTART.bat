@echo off
setlocal EnableExtensions
 title BDRIS Auto Start Installer
cd /d "%~dp0"
set "TASK_NAME=BDRIS Full Bot Auto Start"
set "MAIN_BAT=%~dp0RUN-ALL-WINDOWS.bat"
set "LOG_DIR=%~dp0logs"
set "LOG_FILE=%~dp0logs\autostart.log"
set "DASH_URL=http://127.0.0.1:10058/index.html?v=337"

if /I "%~1"=="--run" goto RUN

if not exist "%MAIN_BAT%" (
  echo ERROR: RUN-ALL-WINDOWS.bat not found beside this file.
  pause
  exit /b 1
)
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%" >nul 2>&1

echo Installing automatic startup task for the current Windows user...
schtasks /Create /TN "%TASK_NAME%" /SC ONLOGON /TR "\"%ComSpec%\" /d /c \"\"%~f0\" --run\"" /RL HIGHEST /F
if errorlevel 1 (
  echo Could not register task. Right-click this BAT and choose Run as administrator.
  pause
  exit /b 1
)
echo.
echo Startup task installed. Starting the project now...
start "" /min "%ComSpec%" /d /c ""%~f0" --run"
echo Windows restart/login-er por Bot, React Build, Server ebong Chrome auto start hobe.
timeout /t 5 >nul
exit /b 0

:RUN
cd /d "%~dp0"
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%" >nul 2>&1
call :LOG "===== STARTUP RUN BEGIN ====="
sc start WlanSvc >nul 2>&1

:WAIT_NET
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Resolve-DnsName google.com -ErrorAction Stop | Out-Null; if (Test-NetConnection 1.1.1.1 -Port 443 -InformationLevel Quiet -WarningAction SilentlyContinue) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if errorlevel 1 (
  call :LOG "Internet not ready; retrying in 10 seconds"
  timeout /t 10 /nobreak >nul
  goto WAIT_NET
)
call :LOG "Internet ready; launching project once"
call "%MAIN_BAT%"
call :LOG "RUN-ALL-WINDOWS.bat returned; waiting for React health"

set "READY="
for /L %%I in (1,1,90) do (
  powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $r=Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 'http://127.0.0.1:10058/api/health'; if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 500) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
  if not errorlevel 1 (set "READY=1" & goto OPEN_DASH)
  timeout /t 2 /nobreak >nul
)
call :LOG "React health endpoint not ready within 180 seconds"
exit /b 2

:OPEN_DASH
call :LOG "React ready; opening dashboard"
set "CHROME="
for %%P in ("%ProgramFiles%\Google\Chrome\Application\chrome.exe" "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" "%LocalAppData%\Google\Chrome\Application\chrome.exe") do if exist "%%~P" set "CHROME=%%~P"
if defined CHROME (
  start "React Dashboard" "%CHROME%" --no-first-run --disable-hang-monitor --disable-session-crashed-bubble "%DASH_URL%"
) else (
  start "" "%DASH_URL%"
)
call :LOG "Dashboard open command sent"
exit /b 0

:LOG
echo [%date% %time%] %~1
>>"%LOG_FILE%" echo [%date% %time%] %~1
exit /b 0
