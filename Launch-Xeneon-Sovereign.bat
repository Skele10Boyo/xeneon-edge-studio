@echo off
title Xeneon Sovereign — Launcher
cd /d "%~dp0"
if exist "node_modules\.bin\electron.cmd" (
  start "" "node_modules\.bin\electron.cmd" .
) else (
  echo Starting Xeneon Sovereign local server (run Build-Windows-Portable.bat for Electron desktop app)...
  start "" http://127.0.0.1:47890/control
  node server.mjs
)
