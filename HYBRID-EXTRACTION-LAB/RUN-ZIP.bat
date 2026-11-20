@echo off
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (
  echo Run INSTALL.bat first.
  pause
  exit /b 1
)
if not exist samples\format-samples.zip (
  echo Put your ZIP file here: samples\format-samples.zip
  pause
  exit /b 1
)
.venv\Scripts\python.exe main.py --mode hybrid --zip samples\format-samples.zip
pause
