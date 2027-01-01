@echo off
setlocal
title Edge Studio
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found. Install Node.js 22 LTS or newer from https://nodejs.org and run this again.
  pause
  goto :eof
)

rem Desktop app: available once "npm install" (or Build-Windows-Portable.bat) has run
if not exist "node_modules\electron\install.js" goto :server
if not exist "node_modules\electron\dist\electron.exe" (
  echo Downloading the Electron runtime (one time only^)...
  node "node_modules\electron\install.js"
  if errorlevel 1 (
    echo Could not download Electron. Starting the browser version instead.
    echo.
    goto :server
  )
)
start "" "node_modules\electron\dist\electron.exe" .
goto :eof

:server
rem Browser version: run the local server and open the Control Center
echo Starting Edge Studio. Keep this window open while you use it; close it to stop.
echo For the desktop app with the touch dashboard on the Edge, run "npm install" once in this folder.
echo.
start "" /min powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process 'http://127.0.0.1:47890/control'"
node server.mjs
if errorlevel 1 pause
endlocal
