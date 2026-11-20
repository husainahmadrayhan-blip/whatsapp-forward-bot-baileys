@echo off
cd /d "%~dp0"
echo Pulling local Ollama model qwen2.5:3b ...
ollama pull qwen2.5:3b
if errorlevel 1 (
  echo Ollama model download failed. Check Ollama installation.
  pause
  exit /b 1
)
echo Local model is ready.
pause
