@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo The project Python runtime is missing. See README.md.
  pause
  exit /b 1
)
".venv\Scripts\python.exe" -B -X utf8 "scripts\open-finance.py" %*
if errorlevel 1 pause
