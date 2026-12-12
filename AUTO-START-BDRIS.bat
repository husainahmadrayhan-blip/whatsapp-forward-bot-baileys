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
cd /d "%~dp0"
if not exist "%~dp0logs" mkdir "%~dp0logs" >nul 2>&1
echo [%date% %time%] Legacy startup redirected to unified npm run dev.>>"%~dp0logs\windows-autostart.log"
call npm run dev
exit /b %ERRORLEVEL%
