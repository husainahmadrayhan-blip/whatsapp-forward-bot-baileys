@echo off
setlocal EnableExtensions EnableDelayedExpansion
title BDRIS Full Bot Auto Start Installer

REM Keep this BAT in the same folder as RUN-ALL-WINDOWS.bat.
REM Run once as Administrator to install the scheduled task.
REM Windows must auto-logon to your account (no PIN/password prompt) for AtLogOn trigger.

set "TASK_NAME=BDRIS Full Bot Auto Start"
set "MAIN_BAT=%~dp0RUN-ALL-WINDOWS.bat"
set "THIS_BAT=%~f0"
set "LOG_DIR=%~dp0logs"
set "LOG_FILE=%~dp0logs\autostart.log"

REM OPTIONAL: Put your saved Windows Wi-Fi profile name here.
REM Leave empty to let Windows connect using its normal auto-connect setting.
set "WIFI_PROFILE="

if /I "%~1"=="--run" goto RUN_BOT

echo.
echo ===== BDRIS FULL BOT AUTO START INSTALLER =====
echo.

if not exist "%MAIN_BAT%" (
    echo [ERROR] RUN-ALL-WINDOWS.bat was not found.
    echo Keep this BAT in the same folder as RUN-ALL-WINDOWS.bat.
    echo Folder: %~dp0
    pause
    exit /b 1
)

if not exist "%LOG_DIR%" mkdir "%LOG_DIR%" >nul 2>&1

set "PS_SCRIPT=%TEMP%\bdris_autostart_%RANDOM%.ps1"
> "%PS_SCRIPT%" (
    echo $ErrorActionPreference = 'Stop'
    echo $taskName = '%TASK_NAME%'
    echo $batPath = '%THIS_BAT%'
    echo $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    echo $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument ('/d /c ""' + $batPath + '" --run"')
    echo $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    echo $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
    echo $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
    echo Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Starts BDRIS after Windows auto-logon, waits for internet, and retries if the bot exits.' -Force ^| Out-Null
    echo Write-Output 'TASK_CREATED'
)

echo [1/3] Registering automatic startup task...
powershell -NoProfile -ExecutionPolicy Bypass -File "%PS_SCRIPT%"
set "PS_RESULT=%ERRORLEVEL%"
del "%PS_SCRIPT%" >nul 2>&1

if not "%PS_RESULT%"=="0" (
    echo.
    echo [ERROR] Could not create the startup task.
    echo Right-click this BAT and choose Run as administrator.
    pause
    exit /b 1
)

echo.
echo [2/3] Task installed for Windows user logon.
echo [3/3] Starting bot and waiting for network...
call "%THIS_BAT%" --run
exit /b %ERRORLEVEL%

:RUN_BOT
if not exist "%MAIN_BAT%" exit /b 1
if not exist "%LOG_DIR%" mkdir "%LOG_DIR%" >nul 2>&1
cd /d "%~dp0"

call :LOG "===== AUTO START RUNNER STARTED ====="
call :LOG "Project folder: %~dp0"

REM Ensure Windows WLAN service is running. Windows will use saved Wi-Fi auto-connect profiles.
sc start WlanSvc >nul 2>&1

if not "%WIFI_PROFILE%"=="" (
    call :LOG "Requesting saved Wi-Fi profile: %WIFI_PROFILE%"
    netsh wlan connect name="%WIFI_PROFILE%" >> "%LOG_FILE%" 2>&1
)

:WAIT_NETWORK
call :CHECK_NETWORK
if "%NETWORK_OK%"=="1" goto NETWORK_READY

call :LOG "Internet not ready. Waiting 15 seconds and checking again..."
timeout /t 15 /nobreak >nul
goto WAIT_NETWORK

:NETWORK_READY
call :LOG "Internet connection confirmed."

:BOT_LOOP
call :LOG "Starting RUN-ALL-WINDOWS.bat..."
call "%MAIN_BAT%"
set "BOT_EXIT=%ERRORLEVEL%"
call :LOG "Bot launcher exited with code %BOT_EXIT%. Restarting after 15 seconds..."
timeout /t 15 /nobreak >nul

REM If the internet dropped, wait until it returns before restarting the bot.
call :CHECK_NETWORK
if not "%NETWORK_OK%"=="1" goto WAIT_NETWORK
goto BOT_LOOP

:CHECK_NETWORK
set "NETWORK_OK=0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Resolve-DnsName 'google.com' -ErrorAction Stop | Out-Null; $c=Test-NetConnection '1.1.1.1' -Port 443 -InformationLevel Quiet -WarningAction SilentlyContinue; if($c){exit 0}else{exit 1} } catch { exit 1 }" >nul 2>&1
if "%ERRORLEVEL%"=="0" set "NETWORK_OK=1"
exit /b 0

:LOG
echo [%date% %time%] %~1
>> "%LOG_FILE%" echo [%date% %time%] %~1
exit /b 0
