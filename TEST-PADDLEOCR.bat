@echo off
setlocal
cd /d "%~dp0"
if not exist "paddle-env\Scripts\python.exe" (
 echo Run SETUP-PADDLEOCR.bat first.
 pause
 exit /b 1
)
if "%~1"=="" (
 echo Drag a certificate image onto TEST-PADDLEOCR.bat
 pause
 exit /b 1
)
"paddle-env\Scripts\python.exe" test_paddle_image.py "%~1"
pause
