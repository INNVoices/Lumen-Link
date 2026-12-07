@echo off
setlocal EnableExtensions
cd /d "%~dp0"

if not exist "%~dp0scripts\gpt-agent-launcher.ps1" (
  echo ERROR: GPT-Agent launcher script is missing.
  pause
  exit /b 1
)

powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\gpt-agent-launcher.ps1" %*
exit /b %ERRORLEVEL%
