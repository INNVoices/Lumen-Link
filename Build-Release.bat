@echo off
setlocal EnableExtensions
set "ROOT=%~dp0"
for %%I in ("%ROOT%.") do set "ROOT=%%~fI"
pushd "%ROOT%" >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Cannot enter repository root: "%ROOT%"
  exit /b 1
)

where node.exe >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22.12 or newer is required.
  popd
  exit /b 1
)
where npm.cmd >nul 2>nul
if errorlevel 1 (
  echo [ERROR] npm.cmd was not found. Install Node.js 22.12 or newer.
  popd
  exit /b 1
)
where git.exe >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Git for Windows is required to stamp the exact source commit.
  popd
  exit /b 1
)
where powershell.exe >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Windows PowerShell 5.1 is required.
  popd
  exit /b 1
)

node.exe -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)"
if errorlevel 1 (
  echo [ERROR] Node.js 22.12 or newer is required.
  popd
  exit /b 1
)

echo.
echo ================================================
echo   LUMEN LINK - FULL WINDOWS RELEASE BUILDER
echo ================================================
echo.
echo Source: "%ROOT%"
echo.
powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%ROOT%\scripts\native\build-release.ps1" -RepoRoot "%ROOT%"
set "RESULT=%ERRORLEVEL%"
popd

if not "%RESULT%"=="0" (
  echo.
  echo [FAILED] Release build did not complete. Exit code: %RESULT%
  exit /b %RESULT%
)
echo.
echo [SUCCESS] Installer EXE and unpacked Chrome extension were built and verified.
exit /b 0
