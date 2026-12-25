@echo off
title Xeneon Sovereign — Build Windows Portable
cd /d "%~dp0"
echo Installing Electron 35 devDependencies (zero node-gyp addons)...
call npm install
echo Building Windows 11 Portable + NSIS Installer...
call npm run dist:win
pause
