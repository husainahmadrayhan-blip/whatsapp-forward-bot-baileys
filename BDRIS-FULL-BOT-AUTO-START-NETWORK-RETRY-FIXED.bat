@echo off
setlocal EnableExtensions
title BDRIS Full Bot Auto Start Installer

REM Keep this BAT beside RUN-ALL-WINDOWS.bat.
REM Run once as Administrator. It registers an AtLogOn task.
REM Windows must automatically sign in to the desktop for this trigger to run.

set "TASK_NAME=BDRIS Full Bot Auto Start"
set "MAIN_BAT=%~dp0RUN-ALL-WINDOWS.bat"
set "THIS_BAT=%~f0"
set "LOG_DIR=%~dp0logs"
set "LOG_FILE=%~dp0logs\autostart.log"

REM Optional: enter an existing saved Wi-Fi profile name between the quotes.
REM Leave blank to use Windows Wi-Fi Auto Connect.
set "WIFI_PROFILE="

if /I "%~1"=="--run" goto RUN_BOT

echo.
echo ===== BDRIS FULL BOT AUTO START INSTALLER =====
echo.

if not exist "%MAIN_BAT%" (
    echo [ERROR] RUN-ALL-WINDOWS.bat was not found.
    echo Keep this BAT in the same folder as RUN-ALL-WINDOWS.bat.
    pause
    exit /b 1
)

if not exist "%LOG_DIR%" mkdir "%LOG_DIR%" >nul 2>&1

echo [1/2] Registering Windows startup task...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $taskName='%TASK_NAME%'; $batPath='%THIS_BAT%'; $user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name; $arg='/d /c ' + [char]34 + [char]34 + $batPath + [char]34 + ' --run' + [char]34; $action=New-ScheduledTaskAction -Execute 'cmd.exe' -Argument $arg; $trigger=New-ScheduledTaskTrigger -AtLogOn -User $user; $settings=New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew; $principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest; Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Starts BDRIS after Windows logon, waits for internet, and restarts if the bot exits.' -Force | Out-Null; Write-Output 'TASK_CREATED'"

if errorlevel 1 (
    echo.
    echo [ERROR] Could not create the startup task.
    echo Right-click this BAT and choose Run as administrator.
    pause
    exit /b 1
)

echo.
echo [2/2] Task installed. Starting bot and waiting for network...
call "%THIS_BAT%" --run
exit /b %ERRORLEVEL%

:RUN_BOT
cd /d "%~dp0"
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%" >nul 2>&1
call :LOG "Legacy auto-start redirected to unified npm run dev."
call npm run dev
exit /b %ERRORLEVEL%

:CHECK_NETWORK
set "NETWORK_OK=0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Resolve-DnsName 'google.com' -ErrorAction Stop | Out-Null; if (Test-NetConnection '1.1.1.1' -Port 443 -InformationLevel Quiet -WarningAction SilentlyContinue) { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if "%ERRORLEVEL%"=="0" set "NETWORK_OK=1"
exit /b 0

:LOG
echo [%date% %time%] %~1
>> "%LOG_FILE%" echo [%date% %time%] %~1
exit /b 0
