@echo off
setlocal EnableExtensions
title GPT-Agent Production Setup
cd /d "%~dp0"

echo.
echo ============================================
echo   GPT-Agent - Production Setup
echo ============================================
echo.
echo This installs dependencies, checks and builds the current checkout.
echo No branch switching, commits or pushes are performed.
echo.

set "POWERSHELL_EXE=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%POWERSHELL_EXE%" (
  echo ERROR: Windows PowerShell 5.1 was not found.
  set "RESULT=1"
  goto finish
)

if not exist "%~dp0scripts\production-setup.ps1" (
  echo ERROR: This local repository is outdated.
  echo Restore scripts\production-setup.ps1 from the GPT-Agent source.
  set "RESULT=1"
  goto finish
)

"%POWERSHELL_EXE%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\production-setup.ps1"
set "RESULT=%ERRORLEVEL%"

if "%RESULT%"=="0" (
  echo.
  echo SUCCESS: GPT-Agent production setup completed.
) else (
  echo.
  echo ERROR: GPT-Agent production setup failed. Review the error above.
  echo This window will remain open.
)

:finish
echo.
if not "%RESULT%"=="0" if /i not "%~1"=="--no-pause" pause
exit /b %RESULT%
