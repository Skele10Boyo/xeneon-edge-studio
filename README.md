# Edge Studio

A Windows 11 app for the **Corsair Xeneon Edge** (14.5" 2560×720 touchscreen) that replaces iCUE and paid marketplace widgets. No account, no cloud, no runtime npm dependencies.

![Edge Studio Glance page](docs/screenshots/cockpit-glance.png)

| Control Center | Desk widgets |
| --- | --- |
| ![Control Center](docs/screenshots/control-center.png) | ![Desk page](docs/screenshots/cockpit-desk.png) |

## What it does

**Display control**
- Backlight, contrast, sharpness, colour presets, RGB fine-tune and colour temperature (Kelvin).
- **Circadian Display Sync:** smoothly ramps white balance (Kelvin) and optional backlight between day and night levels following local sunrise/sunset.
- Menu-only settings iCUE hides: overdrive, picture effect, low blue light, saturation, dynamic contrast, aspect, 180° rotate (plus Windows 0°/90°/180°/270° orientation), panel volume/mute/audio source. Changed safely by driving the on-screen menu — see *Reset protection* below.
- Screen off / wake, idle dimming, and a cleaning mode that locks touch while you wipe the screen.

**Touch dashboard (2560×720) — 8 pages, 35 widgets (34 built-in + Custom Widget)**
- **System (default page):** Display Controls, CPU & Memory, GPU, PC Health, Storage, Network, Top Processes.
- **New PC & Display widgets:** **Thermals, Fans & Peaks** (live CPU/GPU dual thermal curve, chassis/GPU fan RPM, sensor source, session peak tracking with one-tap Reset peaks) and **Quick Controls** (one-tap speaker/mic mute, Circadian sync, polling profile, 180° flip, screen off, and Windows 11 tools).
- **Glance:** Photo Frame slideshow, Break Buddy, big clock, Countdowns, Crypto Ticker and world weather in one view.
- **Desk:** Clock Face (Digital, Analog dial, Flip cards, Day %), Tasks & Daily Habits (auto-resetting daily), Stopwatch / Multi-Timer / Pomodoro, Snippets & Clipboard (one-tap copy to Windows clipboard), Agenda & Quick Reminders (local + ICS), Touch Calculator & Unit Converter, Focus Sprint & Scratchpad, Counters & Stream Tallies (synced to plain-text files in the `counters` data folder for OBS), Countdowns (days until trips, launches, birthdays), Break Buddy (20-20-20 eye breaks, stretch and water reminders that log your daily habits, plus a guided box-breathing exercise).
- **World:** World Clock & Time Slider (`±12h` meeting planner with work-hours badges), Weather Forecast (Open-Meteo), Air Quality & Daylight Arc (US AQI, PM2.5, UV, sunrise/sunset arc), Live Feeds (Steam Deals, Hacker News, and custom RSS/Atom), Crypto Ticker (prices, 24 h change and 7-day sparklines from CoinGecko — no key).
- **Audio:** Now Playing (with album art), Audio Mixer (speaker/mic mute & per-app sliders), Soundboard & Focus Audio (procedural rain, brown/pink noise, vinyl, drone + 8-pad soundboard + custom audio clip), Ambient Visualizer.
- **Lounge:** Photo Frame (slideshow from your own photos with shuffle, pause and interval), Interactive Ambient Art (5 touch-reactive canvas scenes + 2560×720 full-screen takeover), Desk Toys & Mini-Games (coin flip, dice roller, quick picker, reflex test, Brick Breaker with saved high scores).
- **Deck / Stream & Smart Home:** Deck (with 4 template pages), OBS Studio, Home Assistant, Custom Widget (sandboxed HTML/JS or `.icuewidget`).
- **App & Widget Gallery + full layout editor:** Browse/search all 35 widgets from the **Apps** button or Control Center → Widgets; add, swap, resize (`−`, `+`, `↕`), reorder, remove tiles (tap twice to confirm), and create/rename/delete pages inline (no browser `prompt`/`confirm` popups) — synced live across dashboard and Control Center preview.
- **Lean & responsive performance:** Zero-WMI native Windows telemetry (`GetSystemTimes`, `GlobalMemoryStatusEx`, `GetDiskFreeSpaceEx`), zero-allocation mouse hook, DDC/HID anti-stampede TTL caching, in-place telemetry DOM patching that preserves `<canvas>` charts, demand-driven `requestAnimationFrame`, **Adaptive Polling** (`fast` / `balanced` / `lean` / `eco`), **Game Auto-Lean**, and sleep/lock-screen power throttling.
- **Screensaver:** after a chosen idle time (or tap the clock / press `S`) the dashboard shows your photos or an ambient scene with a big clock, now playing, weather and your next event. Tap to wake.
- **Hands-free:** optional page auto-rotation when idle, swipe left/right between pages, and keyboard shortcuts (`←`/`→`, `PgUp`/`PgDn`, `1`–`9`, `E` edit, `A` gallery, `S` screensaver, `Esc`).
- 8 themes (7 built-in + Custom), layouts for full width, left/right half, ribbon and portrait.
- Tapping the dashboard doesn't steal focus from your game or DAW, and the mouse cursor stays where it was. Tapping a text box temporarily enables keyboard focus so you can type right on the Edge.

**Presets, backup & automation**
- Built-in presets (Everyday, Competitive Gaming, Sonora Split View, Deep Work, Night, PC Health Check) plus save-current, import/export, and auto-switching when a chosen app comes to the foreground.
- **Full Studio Backup & Restore:** export/restore layouts, themes, custom presets, deck pages, schedule, tasks, counters, countdowns, and non-secret settings as JSON (secrets are never exported and local credentials stay intact on restore).
- Schedule: run presets or actions at set times on chosen days, with a run log.
- Deck: touch buttons that apply presets, toggle mic/speaker mute, control media, open apps/URLs, send webhooks, switch OBS scenes, toggle Home Assistant entities, or run Windows actions (lock, Snipping Tool, Task Manager…). No shell commands.

**PC health**
- Live CPU, memory, GPU, storage, network (with ping), top processes; 0–100 health score.
- Alert thresholds you can edit, with toasts and optional Discord / Slack / ntfy webhooks.
- Health reports in HTML, Markdown or JSON, plus live **Diagnostics** panel and JSON copy in Control Center → Settings.

**Integrations** (optional, set up in Control Center → Settings)
- Weather, air quality, sunrise/sunset (Open-Meteo, no key needed), world clocks, ICS calendar, custom RSS/Atom feed.
- Steam Deals, Hacker News and crypto prices (no key needed).
- Photos: upload in Control Center → Widgets or drop images into the `photos` folder inside your [data folder](#your-data).
- Home Assistant (URL + long-lived token).
- OBS Studio via obs-websocket v5 (scenes, stream/record, replay).
- Windows media session (Now Playing / transport controls) & clipboard sync.
- Start with Windows (starts quietly in the tray via `--hidden`).

## Getting started

**Option A — Download ready-to-run Windows builds (recommended)**
1. Open the [latest GitHub Release](https://github.com/Skele10Boyo/xeneon-edge-studio/releases/latest) and download one of:
   - **`Edge-Studio-Setup-1.4.0.exe`** — per-user installer (no admin needed, choose folder, shortcuts + clean uninstall)
   - **`Edge-Studio-Portable-1.4.0.exe`** — standalone portable app (no install needed)
   - Optional: verify downloads against **`SHA256SUMS.txt`**.
2. Because the exes are unsigned, Windows SmartScreen may ask the first time: click *More info → Run anyway*.

**Option B — Build or run from source**
1. Install [Node.js 22.12 or newer](https://nodejs.org) (LTS is fine).
2. Download this repo (green *Code* button → *Download ZIP*) and **extract the ZIP first** (do not run scripts from inside the ZIP viewer).
3. Double-click **`Build-Windows-Portable.bat`** to build your own standalone files in `dist\`:
   - `dist\Edge-Studio-Portable-1.4.0.exe`
   - `dist\Edge-Studio-Setup-1.4.0.exe`
4. Or skip building and double-click **`Launch-Edge-Studio.bat`** to run directly from source. On first run it installs the desktop shell (`npm install`). If a built `dist\win-unpacked\Edge Studio.exe` exists, it launches that so your settings folder matches.

Without the display connected, the app runs in demo mode so you can explore it. If the Edge isn't detected, the dashboard opens as a normal window on your main monitor instead. Edge Studio runs in the tray with quick menus for presets, Circadian Sync, performance profile, layout, and opening the data folder. Closing the dashboard hides it, and you can quit from the tray menu. Launching it a second time just opens Control Center.

### Your data
Settings, photos and counters are stored in:
- the installed or portable app: `%APPDATA%\Edge Studio\data`
- from source (`Launch-Edge-Studio.bat` / `node server.mjs`): `.xeneon-data` in the project folder

Set `XENEON_DATA_DIR` to use a different folder, or `XENEON_PORT` to change the local port (default `47890`). Control Center shows the exact paths.

### Optional setup
- **CPU temperatures, fans, AMD/Intel GPUs:** run [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) in the background. NVIDIA GPUs work without it.
- **OBS:** in OBS, *Tools → WebSocket Server Settings*, enable the server, then enter host/port/password in Settings. For live stream counters, point an OBS *Text (GDI+)* source at `counters\<name>.txt` in your data folder.
- **Home Assistant:** create a long-lived access token in your HA profile, then enter the URL, token and the entities you want.
- **Touch landing on the wrong monitor:** run `repair-win11-touch-mapping.ps1` as admin (backs up the registry first into `%APPDATA%\Edge Studio\backups`). Control Center shows its full path when touch needs fixing.

### Build troubleshooting
- *"Cannot create symbolic link : A required privilege is not held by the client"* (winCodeSign): this came from versions before 1.3.1. Download the latest code, delete the old `node_modules` folder, and run `Build-Windows-Portable.bat` again.
- *"node is not recognized"*: install Node.js 22.12+ LTS, then open a new terminal or restart.
- *"Extract the ZIP folder first"*: right-click the downloaded ZIP → *Extract All…*, then run the `.bat` inside the extracted folder.

## Command line

Requires Node.js 22.12+ and Edge Studio already running. On Windows you can use `xeneon-ctl.cmd` instead of `node bin/xeneon-ctl.mjs`. Set `XENEON_URL` (e.g. `http://127.0.0.1:47890`) or `XENEON_PORT` to target a different port.

```bash
node bin/xeneon-ctl.mjs status --json
node bin/xeneon-ctl.mjs set backlight 70
node bin/xeneon-ctl.mjs set overdrive on
node bin/xeneon-ctl.mjs kelvin 4200
node bin/xeneon-ctl.mjs circadian status
node bin/xeneon-ctl.mjs circadian on
node bin/xeneon-ctl.mjs preset apply competitive-gaming
node bin/xeneon-ctl.mjs blank        # screen off
node bin/xeneon-ctl.mjs diagnostics
node bin/xeneon-ctl.mjs backup export
node bin/xeneon-ctl.mjs backup restore edge-studio-backup.json
node bin/xeneon-ctl.mjs health report --format json
node bin/xeneon-ctl.mjs markets refresh
node bin/xeneon-ctl.mjs help         # every command
```

## Running alongside Sonora

[Sonora](https://github.com/Skele10Boyo/sonora) is a separate music/companion app some Xeneon Edge owners run on the same strip. Edge Studio is completely standalone and won't interfere with it: it never changes your default audio device, uses port `47890` (not `3000`), and registers `Ctrl+Alt+Shift+X/P/B/L` (not `Ctrl+Shift+G` and avoiding European `AltGr` letter shortcuts):

- `Ctrl+Alt+Shift+X` — show / hide the dashboard
- `Ctrl+Alt+Shift+P` — switch to the next preset
- `Ctrl+Alt+Shift+B` — turn the Edge screen off / back on
- `Ctrl+Alt+Shift+L` — toggle cleaning mode (touch lock)

There is also an optional split layout that places the dashboard on one half of the Edge and Sonora on the other.

## Reset protection

The Edge has no buttons, so an accidental factory reset or input switch would be hard to recover from. Edge Studio refuses reset/input-switch commands, never enters the menu page containing Reset, checks every menu sequence so that a single dropped key press can't land on Reset, and restores any setting that drifted during a menu change.

## Security

- The local server listens on `127.0.0.1` only, validates the `Host` header against DNS rebinding, and rejects state-changing requests from other web origins.
- App pages send a strict Content-Security-Policy; custom widgets run inside a `sandbox="allow-scripts"` iframe.
- Deck/schedule actions are a fixed list of safe types — no arbitrary shell commands.
- Tokens, passwords, and private calendar/webhook URLs are stored locally with crash-safe atomic writes (`.bak` fallback if a save is interrupted) and never sent back in full to the UI.
- Changing the Home Assistant URL origin or OBS host clears saved credentials unless you enter new ones; Home Assistant toggles only accept entities you configured.
- External feed links only allow `http://` / `https://` (plus `webcal://` for calendars) with capped response sizes; the calculator uses a safe recursive-descent parser (no `eval`).
- Photo uploads must be real JPG/PNG/WebP/GIF files (checked by file signature), are stored flat in one folder, and are served with `nosniff`.

## Development

```bash
npm start          # run the local server
npm test           # unit tests
npm run verify:ui  # headless UI check + 15 screenshots
```

Protocol and architecture notes: [docs/XENEON_EDGE_RESEARCH_AND_PROTOCOL.md](docs/XENEON_EDGE_RESEARCH_AND_PROTOCOL.md). Changes: [CHANGELOG.md](CHANGELOG.md).

## License

MIT — see [LICENSE](LICENSE).
