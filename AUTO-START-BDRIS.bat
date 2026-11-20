@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title BDRIS Windows Auto Start Installer
set "TASK_NAME=BDRIS-V153-AutoStart"
set "RUNNER=%~dp0AUTO-START-BDRIS.bat"

if /I "%~1"=="--run" goto RUN
if /I "%~1"=="--uninstall" goto UNINSTALL

if not exist "%~dp0RUN-ALL-WINDOWS.bat" (
  echo [ERROR] RUN-ALL-WINDOWS.bat not found beside this installer.
  pause
  exit /b 1
)

net session >nul 2>&1
if errorlevel 1 (
  echo [INFO] Administrator permission is required once to register the startup task.
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b 0
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
 "$ErrorActionPreference='Stop'; $taskName='%TASK_NAME%'; $runner='%RUNNER%'; $user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name; $action=New-ScheduledTaskAction -Execute 'cmd.exe' -Argument ('/d /c ""'+$runner+'" --run"'); $trigger=New-ScheduledTaskTrigger -AtLogOn -User $user; $settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero); $principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest; Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Starts BDRIS V153 after Windows user sign-in. Uses fixed ports and waits for network.' -Force | Out-Null; Write-Host 'TASK_CREATED'"
if errorlevel 1 (
  echo [ERROR] Could not register the Windows startup task.
  pause
  exit /b 1
)
echo.
echo [OK] Auto Start installed. It will run after this Windows user signs in.
echo [INFO] Starting it now...
schtasks /Run /TN "%TASK_NAME%" >nul 2>&1
echo.
echo To remove Auto Start, run this file with --uninstall.
pause
exit /b 0

:UNINSTALL
net session >nul 2>&1
if errorlevel 1 (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -ArgumentList '--uninstall' -Verb RunAs"
  exit /b 0
)
schtasks /Delete /TN "%TASK_NAME%" /F
echo [OK] Auto Start task removed. Running Bot processes are not stopped.
pause
exit /b 0

:RUN
set "LOG_DIR=%~dp0logs"
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%" >nul 2>&1
set "LOG=%LOG_DIR%\windows-autostart.log"
cd /d "%~dp0"
echo [%date% %time%] Auto-start triggered.>>"%LOG%"

REM Start Tailscale service if installed. It is safe if already running.
sc.exe start Tailscale >>"%LOG%" 2>&1

:WAIT_NET
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { if (Test-NetConnection '1.1.1.1' -Port 443 -InformationLevel Quiet -WarningAction SilentlyContinue) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if errorlevel 1 (
  echo [%date% %time%] Internet not ready; retrying in 15 seconds.>>"%LOG%"
  timeout /t 15 /nobreak >nul
  goto WAIT_NET
)
echo [%date% %time%] Internet ready. Starting fixed-port launcher.>>"%LOG%"
call "%~dp0RUN-ALL-WINDOWS.bat" >>"%LOG%" 2>&1
set "RC=%ERRORLEVEL%"
echo [%date% %time%] RUN-ALL-WINDOWS exit code: %RC%.>>"%LOG%"
if not "%RC%"=="0" (
  echo [%date% %time%] Startup failed; retrying in 60 seconds.>>"%LOG%"
  timeout /t 60 /nobreak >nul
  goto WAIT_NET
)
echo [%date% %time%] Startup commands sent. Child service windows remain running.>>"%LOG%"
exit /b 0
