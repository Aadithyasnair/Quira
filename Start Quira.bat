@echo off
:: ══════════════════════════════════════════════════════════════
::  Quira Launcher — Windows
::  Double-click this file to start Quira.
::  The venv is created automatically on first run.
:: ══════════════════════════════════════════════════════════════

set "ROOT=%~dp0"
set "ROOT=%ROOT:~0,-1%"
set "VENV=%ROOT%\venv"
set "PYTHON=%VENV%\Scripts\python.exe"
set "SERVER=%ROOT%\server.py"

:: ── Auto-setup on first run ────────────────────────────────
if not exist "%PYTHON%" (
  echo.
  echo  First run ^— setting up virtual environment...
  echo.
  python --version >nul 2>&1
  if errorlevel 1 (
    echo  [ERROR] Python not found.
    echo  Install it from https://python.org  ^(tick "Add to PATH"^)
    pause
    exit /b 1
  )
  python -m venv "%VENV%"
  if errorlevel 1 (
    echo  [ERROR] Could not create venv.
    pause
    exit /b 1
  )
  "%VENV%\Scripts\python.exe" -m pip install --upgrade pip --quiet
  echo  Setup complete!
  echo.
)

title Quira Server (port 8765)
"%PYTHON%" "%SERVER%"

if errorlevel 1 (
  echo.
  echo  Quira exited with an error. See above for details.
  pause
)
