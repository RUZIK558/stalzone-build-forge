@echo off
chcp 65001 >nul
set "NODE="
if exist "%LOCALAPPDATA%\9router-runtime\node.exe" set "NODE=%LOCALAPPDATA%\9router-runtime\node.exe"
if not defined NODE if exist "%~dp0node.exe" set "NODE=%~dp0node.exe"
if not defined NODE for /f "delims=" %%i in ('where node 2^>nul') do set "NODE=%%i"
if not defined NODE (
  echo Node.js not found. Install 9Router or Node.js, then run this script again.
  pause
  exit /b 1
)
"%NODE%" "%~dp0setup-9router.js" %*
echo.
pause
