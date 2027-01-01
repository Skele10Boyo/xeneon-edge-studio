@echo off
setlocal
title Edge Studio - Build Windows app
cd /d "%~dp0"

echo "%~dp0" | findstr /i "\AppData\Local\Temp\" >nul
if not errorlevel 1 goto :inzip

where node >nul 2>nul
if errorlevel 1 goto :nonode
for /f "delims=" %%v in ('node -p "process.versions.node"') do set "NODEVER=%%v"
echo Using Node.js %NODEVER%
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)"
if errorlevel 1 goto :oldnode

echo.
echo [1/2] Installing build tools (Electron and electron-builder)...
call npm ci --no-audit --no-fund
if not errorlevel 1 goto :build
echo npm ci failed; trying npm install...
call npm install --no-audit --no-fund
if errorlevel 1 goto :fail

:build
echo.
echo [2/2] Building the installer and the portable app...
call npm run dist:win
if errorlevel 1 goto :fail

echo.
echo Done. Your files are in the "dist" folder:
dir /b "dist\*.exe"
start "" "%~dp0dist"
goto :end

:inzip
echo Extract the ZIP folder first before running this script.
goto :end

:nonode
echo Node.js was not found. Install Node.js 22.12 LTS or newer from https://nodejs.org and run this again.
goto :end

:oldnode
echo Edge Studio needs Node.js 22.12 or newer (found %NODEVER%). Install the LTS from https://nodejs.org and run this again.
goto :end

:fail
echo.
echo Build failed. Scroll up to the first error message.
echo You can still run Edge Studio without building: double-click Launch-Edge-Studio.bat.

:end
echo.
pause
endlocal
