@echo off
setlocal EnableExtensions
title BDRIS Full Bot Auto Start Installer

REM Keep this BAT beside RUN-ALL-WINDOWS.bat.
REM Run once to register automatic startup at Windows logon.

set "TASK_NAME=BDRIS Full Bot Auto Start"
set "MAIN_BAT=%~dp0RUN-ALL-WINDOWS.bat"
set "THIS_BAT=%~f0"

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

set "PS_SCRIPT=%TEMP%\bdris_autostart_%RANDOM%.ps1"

> "%PS_SCRIPT%" (
    echo $ErrorActionPreference = 'Stop'
    echo $taskName = '%TASK_NAME%'
    echo $batPath = '%THIS_BAT%'
    echo $action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument ('/c ""' + $batPath + '" --run"')
    echo $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    echo $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
    echo Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings -Description 'Starts BDRIS full bot after Windows logon and retries after failures.' -Force ^| Out-Null
    echo Write-Output 'TASK_CREATED'
)

echo [1/2] Registering Windows startup task...
powershell -NoProfile -ExecutionPolicy Bypass -File "%PS_SCRIPT%"
set "PS_RESULT=%ERRORLEVEL%"
del "%PS_SCRIPT%" >nul 2>&1

if not "%PS_RESULT%"=="0" (
    echo.
    echo [ERROR] Could not create the startup task.
    echo Try running this BAT as Administrator.
    pause
    exit /b 1
)

echo.
echo [2/2] Startup task installed. Starting bot now...
call "%THIS_BAT%" --run
exit /b %ERRORLEVEL%

:RUN_BOT
if not exist "%MAIN_BAT%" (
    echo [ERROR] Missing "%MAIN_BAT%"
    exit /b 1
)

cd /d "%~dp0"
echo.
echo ===== BDRIS FULL BOT STARTING =====
echo Folder: %~dp0
echo.
call "%MAIN_BAT%"
set "BOT_EXIT=%ERRORLEVEL%"
echo.
echo [WARNING] Bot process ended with exit code %BOT_EXIT%.
echo Task Scheduler will retry according to its restart settings.
exit /b %BOT_EXIT%
