@echo off
setlocal
cd /d "%~dp0"
echo Installing combined Node dependencies...
call npm install
if errorlevel 1 ( echo npm install failed & pause & exit /b 1 )
echo.
echo Installing V153 React parser Python dependencies...
py -3 -m pip install -r "%~dp0V153-Engine\react-parser\requirements.txt"
if errorlevel 1 (
  python -m pip install -r "%~dp0V153-Engine\react-parser\requirements.txt"
  if errorlevel 1 ( echo Python dependency install failed & pause & exit /b 1 )
)
echo.
echo Combined dependencies installed successfully.
pause

 echo.
echo Preparing V153 React parser exactly like its local launcher...
call "%~dp0INSTALL-REACT-FAST.bat"
if errorlevel 1 exit /b 1
