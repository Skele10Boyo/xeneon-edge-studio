@echo off
setlocal
title Edge Studio - Build Windows app
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 22 LTS or newer from https://nodejs.org and run this again.
  goto :fail
)
for /f "delims=" %%v in ('node -p "process.versions.node"') do set "NODEVER=%%v"
echo Using Node.js %NODEVER%

echo.
echo [1/2] Installing build tools (Electron and electron-builder)...
call npm install --no-audit --no-fund
if errorlevel 1 goto :fail

echo.
echo [2/2] Building the installer and the portable app...
call npm run dist:win
if errorlevel 1 goto :fail

echo.
echo Done. Your files are in the "dist" folder:
dir /b "dist\*.exe"
start "" "%~dp0dist"
goto :end

:fail
echo.
echo Build failed. Scroll up to the first error message.
echo You can still run Edge Studio without building: double-click Launch-Edge-Studio.bat.

:end
echo.
pause
endlocal
