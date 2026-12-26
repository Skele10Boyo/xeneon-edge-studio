# Changelog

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
