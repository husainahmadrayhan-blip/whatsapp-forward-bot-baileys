@echo off
setlocal EnableExtensions
cd /d "%~dp0"
set "OCR_ENV=%~dp0paddle-env"
set "OCR_PY=%OCR_ENV%\Scripts\python.exe"
if not exist "%OCR_PY%" (
  echo [1/4] Creating Python 3.11 PaddleOCR environment...
  py -3.11 --version >nul 2>&1
  if errorlevel 1 (
    echo ERROR: Python 3.11 not installed. Install Python 3.11 x64 with the Python launcher and rerun.
    pause
    exit /b 1
  )
  py -3.11 -m venv "%OCR_ENV%"
  if errorlevel 1 goto failed
)
echo [2/4] Installing PaddlePaddle CPU and PaddleOCR 3.x...
"%OCR_PY%" -m pip install --upgrade pip
if errorlevel 1 goto failed
"%OCR_PY%" -m pip install "paddlepaddle>=3,<4" "paddleocr>=3,<4" pillow
if errorlevel 1 goto failed
echo [3/4] Checking imports...
"%OCR_PY%" -c "import paddle; from paddleocr import PaddleOCR; print('Paddle version:',paddle.__version__)"
if errorlevel 1 goto failed
echo [4/4] Testing PP-OCRv5 model initialization (first run downloads models)...
"%OCR_PY%" -c "from paddleocr import PaddleOCR; PaddleOCR(lang='en',ocr_version='PP-OCRv5',use_doc_orientation_classify=False,use_doc_unwarping=False,use_textline_orientation=False,device='cpu'); print('PADDLEOCR READY')"
if errorlevel 1 goto failed
echo.
echo SUCCESS: PaddleOCR installed and model initialized.
pause
exit /b 0
:failed
echo ERROR: PaddleOCR setup failed. See error above.
pause
exit /b 1
