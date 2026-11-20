@echo off
setlocal EnableExtensions
title BDRIS Full Bot + React Parser Auto Start
cd /d "%~dp0"

set "TASK_BOT=BDRIS Full Bot Auto Start"
set "TASK_PARSER=V153 React Parser Tailscale AutoStart"
set "MAIN_BAT=%~dp0RUN-ALL-WINDOWS.bat"
set "MONITOR=%~dp0START-REACT-PARSER-MONITOR.ps1"
set "PARSER_DIR="

if /I "%~1"=="--run-bot" goto RUN_BOT

echo ==================================================
echo BDRIS BOT + REACT PARSER AUTO START INSTALLER
echo ==================================================
if not exist "%MAIN_BAT%" (
  echo ERROR: RUN-ALL-WINDOWS.bat not found beside this BAT.
  pause
  exit /b 1
)

REM Find the bundled React Parser folder without changing Make Server.
for %%D in ("%~dp0react-parser" "%~dp0groq_json_work\react-parser" "%~dp0V153-BIRTHPLACE-TO-PERMANENT-FIX2\groq_json_work\react-parser") do (
  if exist "%%~D\server.py" set "PARSER_DIR=%%~D"
)
if not defined PARSER_DIR (
  echo ERROR: React Parser folder containing server.py was not found.
  echo Place react-parser beside this BAT, or edit PARSER_DIR in this file.
  pause
  exit /b 1
)
if not exist "%MONITOR%" (
  echo ERROR: START-REACT-PARSER-MONITOR.ps1 must be beside this BAT.
  pause
  exit /b 1
)

echo Parser directory: "%PARSER_DIR%"
echo Local Parser Port: 50315
echo Tailscale Funnel: 8443
echo Make Server Port 3000 will not be changed.
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $u=[Security.Principal.WindowsIdentity]::GetCurrent().Name; $m='%MONITOR%'; $p='%PARSER_DIR%'; $a=New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "'+$m+'" -ParserDir "'+$p+'" -Port 50315 -FunnelPort 8443'); $t=New-ScheduledTaskTrigger -AtLogOn -User $u; $s=New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew; Register-ScheduledTask -TaskName '%TASK_PARSER%' -Action $a -Trigger $t -Settings $s -Description 'Monitor local React Parser and Tailscale Funnel 8443.' -Force | Out-Null; $b=New-ScheduledTaskAction -Execute 'cmd.exe' -Argument ('/d /c ""%~f0" --run-bot"'); Register-ScheduledTask -TaskName '%TASK_BOT%' -Action $b -Trigger $t -Settings $s -Description 'Starts BDRIS bot at Windows logon.' -Force | Out-Null; Start-ScheduledTask -TaskName '%TASK_PARSER%'; Start-ScheduledTask -TaskName '%TASK_BOT%'; Write-Output 'TASKS_INSTALLED'"
if errorlevel 1 (
  echo ERROR: Could not register startup tasks. Run as Administrator.
  pause
  exit /b 1
)
echo.
echo SUCCESS: Parser monitor and Bot startup tasks installed.
echo Parser log: "%PARSER_DIR%\logs\auto-start.log"
echo Bot task: %TASK_BOT%
echo Parser task: %TASK_PARSER%
pause
exit /b 0

:RUN_BOT
:BOT_LOOP
call "%MAIN_BAT%"
set "BOT_EXIT=%ERRORLEVEL%"
echo [%date% %time%] Bot exited with code %BOT_EXIT%. Retry in 15 seconds.
timeout /t 15 /nobreak >nul
goto BOT_LOOP
