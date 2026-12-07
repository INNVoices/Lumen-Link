@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title GPT-Agent Setup
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\gpt-agent-launcher.ps1" -Configure
exit /b %ERRORLEVEL%
