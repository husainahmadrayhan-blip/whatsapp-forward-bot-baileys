@echo off
setlocal EnableExtensions
cd /d "%~dp0"
set "OCR_ENV=%~dp0ocr-env"
set "OCR_PY=%OCR_ENV%\Scripts\python.exe"
if not exist "%OCR_PY%" (
  echo [1/4] Creating Python 3.11 RapidOCR environment...
  py -3.11 --version >nul 2>&1
  if errorlevel 1 (
    echo ERROR: Python 3.11 not installed. Install Python 3.11 x64 with the Python launcher and rerun.
    pause
    exit /b 1
  )
  py -3.11 -m venv "%OCR_ENV%"
  if errorlevel 1 goto failed
)
echo [2/4] Installing RapidOCR (ONNXRuntime) and Pillow...
"%OCR_PY%" -m pip install --upgrade pip
if errorlevel 1 goto failed
"%OCR_PY%" -m pip install rapidocr-onnxruntime opencv-python pillow
if errorlevel 1 goto failed
echo [3/4] Checking imports...
"%OCR_PY%" -c "import rapidocr_onnxruntime; from rapidocr_onnxruntime import RapidOCR; print('RapidOCR version:', rapidocr_onnxruntime.__version__)"
if errorlevel 1 goto failed
echo [4/4] Testing engine initialization (first run downloads ONNX models)...
"%OCR_PY%" -c "from rapidocr_onnxruntime import RapidOCR; RapidOCR(); print('RAPIDOCR READY')"
if errorlevel 1 goto failed
echo.
echo SUCCESS: RapidOCR installed and engine initialized.
pause
exit /b 0
:failed
echo ERROR: RapidOCR setup failed. See error above.
pause
exit /b 1
