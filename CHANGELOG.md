# Changelog

## 1.3.1

**Windows build fix**
- `Build-Windows-Portable.bat` no longer fails with *"Cannot create symbolic link : A required privilege is not held by the client"*. electron-builder's `winCodeSign` download, which needs admin rights or Developer Mode to extract, is skipped entirely (`signAndEditExecutable: false`). The exe uses the default Electron icon.
- Builds both a per-user installer (`Edge-Studio-Setup-x.y.z.exe`, no admin, choose folder, desktop/start-menu shortcuts) and a portable exe.
- Updated to Electron 45 (Electron 35 is end-of-life) and electron-builder 26. Versions are pinned and a `package-lock.json` is included. Requires Node.js 22.12+.
- The `.bat`/`.cmd`/`.ps1` files are plain ASCII with Windows line endings (`.gitattributes` keeps them that way), so the window titles and messages no longer show garbled characters. Each step checks for errors and tells you what went wrong.
- `Launch-Edge-Studio.bat` downloads the Electron runtime on first run if needed and falls back to the browser version otherwise.

**Packaged-app fixes**
- The Windows helper scripts (telemetry daemon, touch repair) are now unpacked from the app archive, so hardware control works in the installed and portable app.
- Your data is stored in `%APPDATA%\Edge Studio\data` for the installed and portable app, instead of the folder the app was started from. It can be overridden with `XENEON_DATA_DIR`. Control Center shows the real folder paths.
- Only one copy runs at a time. Launching again opens Control Center.
- If the port is busy, the app shows a clear message instead of crashing.
- Edge detection works with Windows display scaling and no longer mistakes a 5120×1440 monitor for the Edge. If no Edge is connected, the dashboard opens as a normal movable window instead of covering your main monitor.
- "Start with Windows" points at the real portable exe instead of a temporary folder.
- Tray: clicking opens Control Center, and a new *Show / hide dashboard* item was added. Closing the dashboard hides it to the tray. Quitting shuts down cleanly.

**Tests**
- New packaging tests cover archive paths, portable autostart, busy-port handling, data folder and status paths, build config, and the ASCII/CRLF script check.

## 1.3.0

**New**
- **Glance page** (new default page, added once to existing layouts): Photo Frame, Break Buddy, big clock, Countdowns, Crypto Ticker and world weather.
- **Photo Frame**: slideshow of your own pictures with fade, shuffle, pause and 10 s – 5 min intervals. Upload/delete photos in Control Center → Widgets, or drop files into `.xeneon-data/photos/`.
- **Countdowns**: days-until tiles for trips, launches and birthdays (add/delete on the strip).
- **Break Buddy**: 20-20-20 eye breaks, stretch and water reminders with snooze; finishing one logs the matching daily habit. Includes a guided breathing exercise (box, calm 4-7-8, easy).
- **Crypto Ticker**: CoinGecko prices, 24 h change and 7-day sparklines; edit coins on the tile or in Settings.
- **Screensaver**: after an idle time you choose (or tap the clock / press `S`), shows your photos with a slow Ken Burns pan or an ambient scene, with a big clock, now playing, weather and next event.
- **Page auto-rotate** when idle, **swipe** between pages, and **keyboard shortcuts** (`←`/`→`, `PgUp`/`PgDn`, `1`–`9`, `E`, `A`, `S`, `Esc`) with a slide animation between pages.
- Control Center → Settings has a new **Dashboard** card (screensaver, rotation, ticker coins); `xeneon-ctl help`, `photos` and `markets` commands.

**Fixes & clean-up**
- The 30-second background refresh no longer re-renders every tile — games, timers, canvases and half-typed inputs are no longer reset.
- Bad input (missing fields, malformed JSON, wrong file type) now returns 400/404/413 with a clear message instead of a 500.
- Photo uploads are checked by file signature, stored flat, and served with `nosniff`; static file path check tightened.
- Old saved layouts are migrated (renamed widgets mapped, unknown widgets dropped).
- Shared UI helpers (`ui-common.mjs`) replace duplicated escape/toast/API code across the dashboard, widgets and Control Center.
- `xeneon-ctl help` exits 0 and lists every command; `get`/`set` check their arguments.

## 1.2.0

**New desk widgets, mini-apps & feeds (28 built-in + Custom Widget across 7 pages)**
- **Tasks & Daily Habits**: checklist with pinning, clear-done, and auto-resetting daily habit counters (`Water`, `Stretch`, `Focus`).
- **Stopwatch, Timers & Pomodoro**: up to 4 concurrent countdown timers, 0.1 s lap stopwatch, and Pomodoro sprint cycle (auto-logs Focus habit).
- **Clock Face (4 styles)**: Digital, Canvas Analog dial, Flip cards, and Day % progress bar.
- **Agenda & Quick Reminders**: local timed reminders right on the strip merged with synced ICS calendar events.
- **World Clock & Time Slider**: compare time zones with `Work` / `Eve` / `Night` badges and a `±12h` meeting planner slider.
- **Air Quality & Daylight Arc**: Open-Meteo US AQI, PM2.5, PM10, UV index, and sunrise-to-sunset arc.
- **Snippets & Clipboard**: categorized one-tap copy board backed by Windows clipboard RPC (`clipboard_set`).
- **Calculator & Unit Converter**: safe pure-JS calculator keypad (no `eval`) with history tape and instant unit / DEC↔HEX converter.
- **Steam Deals & Tech News**: live Steam specials, Hacker News front page, and custom RSS/Atom feed reader (Settings + inline URL).
- **Counters & Stream Tallies**: touch counters (`Wins`, `Deaths`, `Coffee`, custom) synced to `.xeneon-data/counters/*.txt` for OBS Text (GDI+).
- **Soundboard & Focus Audio**: procedural Web Audio rain, brown/pink noise, vinyl, and drone mixer + 8-pad soundboard + custom local audio clip.
- **Desk Toys & Mini-Games**: coin flip, dice roller (`d6/2d6/d20/d100`), quick picker, reflex tester, and Brick Breaker with saved personal bests.
- **Interactive Ambient Art**: 5 touch-reactive canvas scenes (`Starfield`, `Orbs`, `Rain`, `Grid`, `Ripples`) with a 2560×720 full-screen takeover.

**App Gallery, layout editor & Control Center**
- Added searchable **Widgets & Apps** gallery modal on the dashboard (**Apps** button) and built-in widget browser in Control Center → Widgets.
- Upgraded Edit mode toolbar (`+ Add widget`, `+ New page`, `Rename`, `Delete`, `Reset layout`) and per-tile controls (swap widget, resize width/height, move left/right, remove), synced to server `uiState.gridPages`.
- Added 4 one-click **Deck template pages** (`Windows & Desk`, `Media & Display`, `OBS Broadcast`, `App Launchpad`).
- Surgical WebSocket partial updates keep canvases, games, timers, and inputs intact during live telemetry/desk updates.

## 1.1.0

**Renamed** to Edge Studio, with plain, friendly wording throughout the app.

**New**
- Control Center editors: Deck (pages, keys, actions, test), Schedule (times, days, run log), alert thresholds, and a full Settings page.
- Real integrations: Open-Meteo weather with city search, Home Assistant states/toggles, OBS Studio over obs-websocket v5, Discord/Slack/ntfy webhooks, ICS calendar refresh.
- Now Playing widget with album art and media controls (Windows media session).
- Clock & Date widget, focus timer presets (15/25/50 min).
- Speaker mute toggle, network ping, idle dimming, start with Windows.
- Presets: save current settings, import/export, delete custom presets.
- Dashboard layout saved between sessions, with a Reset layout button.

**Fixed / security**
- Removed the shell-command macro action; deck/schedule actions are now a fixed safe list.
- Replaced wildcard CORS with a same-origin check on the local API.
- Tokens and passwords are redacted from all API responses.
- Telemetry shows honest empty states (e.g. "install LibreHardwareMonitor for temperatures") instead of placeholder values.
- All dynamic text in the dashboard is HTML-escaped.

## 1.0.0
- Initial release: display control over HID + DDC/CI, menu-only settings with reset protection, touch dashboard, presets, PC health monitoring, CLI.
