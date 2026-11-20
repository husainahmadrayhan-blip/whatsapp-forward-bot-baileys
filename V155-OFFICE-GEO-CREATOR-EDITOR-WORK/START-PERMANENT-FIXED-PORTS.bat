@echo off
setlocal
cd /d "%~dp0"
if not exist "RUN-ALL-WINDOWS.bat" (
 echo RUN-ALL-WINDOWS.bat missing. Keep this file in the project root.
 pause
 exit /b 1
)
call "%~dp0RUN-ALL-WINDOWS.bat"
exit /b %ERRORLEVEL%
