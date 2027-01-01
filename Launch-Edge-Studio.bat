@echo off
setlocal
title Edge Studio
cd /d "%~dp0"

echo "%~dp0" | findstr /i "\AppData\Local\Temp\" >nul
if not errorlevel 1 goto :inzip

if defined XENEON_PORT (set "PORT=%XENEON_PORT%") else (set "PORT=47890")

if not exist "dist\win-unpacked\Edge Studio.exe" goto :source
echo Starting built Edge Studio app (data folder: %APPDATA%\Edge Studio\data)...
start "" "dist\win-unpacked\Edge Studio.exe"
goto :eof

:source
where node >nul 2>nul
if errorlevel 1 goto :nonode
for /f "delims=" %%v in ('node -p "process.versions.node"') do set "NODEVER=%%v"
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=12)?0:1)"
if errorlevel 1 goto :oldnode

if exist "node_modules\electron\install.js" goto :checkbin
echo Installing Edge Studio desktop runtime (first run)...
call npm install --no-audit --no-fund
if errorlevel 1 goto :server

:checkbin
if exist "node_modules\electron\dist\electron.exe" goto :runapp
echo Downloading the Electron runtime (one time only^)...
node "node_modules\electron\install.js"
if errorlevel 1 goto :server

:runapp
echo Using data folder: %~dp0.xeneon-data
start "" "node_modules\electron\dist\electron.exe" .
goto :eof

:server
echo Could not start the desktop shell. Starting the browser version instead.
echo Keep this window open while you use it; close it to stop.
echo Using data folder: %~dp0.xeneon-data
echo.
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:%PORT%/control'"
node server.mjs
if errorlevel 1 pause
goto :eof

:inzip
echo Extract the ZIP folder first before running this script.
pause
goto :eof

:nonode
echo Node.js was not found. Install Node.js 22.12 LTS or newer from https://nodejs.org and run this again.
pause
goto :eof

:oldnode
echo Edge Studio needs Node.js 22.12 or newer (found %NODEVER%). Install the LTS from https://nodejs.org and run this again.
pause
endlocal
