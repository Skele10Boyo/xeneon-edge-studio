# Edge Studio

A Windows 11 app for the **Corsair Xeneon Edge** (14.5" 2560×720 touchscreen) that replaces iCUE and paid marketplace widgets. No account, no cloud, no runtime npm dependencies.

## What it does

**Display control**
- Backlight, contrast, sharpness, colour presets, RGB fine-tune and colour temperature (Kelvin).
- Menu-only settings iCUE hides: overdrive, picture effect, low blue light, saturation, dynamic contrast, aspect, 180° rotate, panel volume/mute/audio source. Changed safely by driving the on-screen menu — see *Reset protection* below.
- Screen off / wake, idle dimming, and a cleaning mode that locks touch while you wipe the screen.

**Touch dashboard (2560×720) — 8 pages, 33 widgets (32 built-in + Custom Widget)**
- **Glance (new default page):** Photo Frame slideshow, Break Buddy, big clock, Countdowns, Crypto Ticker and world weather in one view.
- **PC & Display:** Display Controls, CPU & Memory, GPU, PC Health, Storage, Network, Top Processes.
- **Desk & Productivity:** Clock Face (Digital, Analog dial, Flip cards, Day %), Tasks & Daily Habits (auto-resetting daily), Stopwatch / Multi-Timer / Pomodoro, Snippets & Clipboard (one-tap copy to Windows clipboard), Agenda & Quick Reminders (local + ICS), Touch Calculator & Unit Converter, Focus Sprint & Scratchpad, Counters & Stream Tallies (synced to plain-text files in the `counters` data folder for OBS), Countdowns (days until trips, launches, birthdays), Break Buddy (20-20-20 eye breaks, stretch and water reminders that log your daily habits, plus a guided box-breathing exercise).
- **Feeds & Weather:** World Clock & Time Slider (`±12h` meeting planner with work-hours badges), Weather Forecast (Open-Meteo), Air Quality & Daylight Arc (US AQI, PM2.5, UV, sunrise/sunset arc), Live Feeds (Steam Deals, Hacker News, and custom RSS/Atom), Crypto Ticker (prices, 24 h change and 7-day sparklines from CoinGecko — no key).
- **Audio & Media:** Now Playing (with album art), Audio Mixer (speaker/mic mute & per-app sliders), Soundboard & Focus Audio (procedural rain, brown/pink noise, vinyl, drone + 8-pad soundboard + custom audio clip), Ambient Visualizer.
- **Fun & Ambient:** Photo Frame (slideshow from your own photos with shuffle, pause and interval), Interactive Ambient Art (5 touch-reactive canvas scenes + 2560×720 full-screen takeover), Desk Toys & Mini-Games (coin flip, dice roller, quick picker, reflex test, Brick Breaker with saved high scores).
- **Streaming & Smart Home:** Deck (with 4 template pages), OBS Studio, Home Assistant, Custom Widget (sandboxed HTML/JS or `.icuewidget`).
- **App & Widget Gallery + full layout editor:** Browse/search all widgets from the **Apps** button or Control Center → Widgets; add, swap, resize (`W` & `H`), reorder, remove tiles, and create/rename/delete pages — synced across dashboard and Control Center preview.
- **Screensaver:** after a chosen idle time (or tap the clock / press `S`) the dashboard shows your photos or an ambient scene with a big clock, now playing, weather and your next event. Tap to wake.
- **Hands-free:** optional page auto-rotation when idle, swipe left/right between pages, and keyboard shortcuts (`←`/`→`, `1`–`9`, `E` edit, `A` gallery, `S` screensaver, `Esc`).
- 7 themes, layouts for full width, left/right half, ribbon and portrait.
- Tapping the dashboard doesn't steal focus from your game or DAW, and the mouse cursor stays where it was.

**Presets & automation**
- Built-in presets (gaming, deep work, night, etc.) plus save-current, import/export, and auto-switching when a chosen app comes to the foreground.
- Schedule: run presets or actions at set times on chosen days, with a run log.
- Deck: touch buttons that apply presets, toggle mic/speaker mute, control media, open apps/URLs, send webhooks, switch OBS scenes, toggle Home Assistant entities, or run Windows actions (lock, Snipping Tool, Task Manager…). No shell commands.

**PC health**
- Live CPU, memory, GPU, storage, network (with ping), top processes; 0–100 health score.
- Alert thresholds you can edit, with toasts and optional Discord / Slack / ntfy webhooks.
- Health reports in HTML, Markdown or JSON.

**Integrations** (optional, set up in Control Center → Settings)
- Weather, air quality, sunrise/sunset (Open-Meteo, no key needed), world clocks, ICS calendar, custom RSS/Atom feed.
- Steam Deals, Hacker News and crypto prices (no key needed).
- Photos: upload in Control Center → Widgets or drop images into the `photos` folder inside your [data folder](#your-data).
- Home Assistant (URL + long-lived token).
- OBS Studio via obs-websocket v5 (scenes, stream/record, replay).
- Windows media session (Now Playing / transport controls) & clipboard sync.
- Start with Windows.

## Getting started

**Easiest:** download `Edge-Studio-Portable-x.y.z.exe` from the [latest release](https://github.com/Skele10Boyo/xeneon-edge-studio/releases/latest) and run it. No install or Node.js needed. The exe is unsigned, so Windows SmartScreen may ask first: click *More info → Run anyway*.

**From source:**
1. Install [Node.js 22.12 or newer](https://nodejs.org) (LTS is fine).
2. Download this repo (green *Code* button → *Download ZIP*) and extract it.
3. Double-click **`Launch-Edge-Studio.bat`**. The first run installs the desktop shell (`npm install`). The dashboard opens on the Edge and Control Center opens on your main monitor. If Electron isn't installed, it falls back to the browser version.
4. Optional: double-click **`Build-Windows-Portable.bat`** to build your own `dist\Edge-Studio-Setup-x.y.z.exe` (per-user installer) and `dist\Edge-Studio-Portable-x.y.z.exe`. You don't need admin rights or Developer Mode.

Without the display connected, the app runs in demo mode so you can explore it. If the Edge isn't detected, the dashboard opens as a normal window on your main monitor instead. Edge Studio runs in the tray. Closing the dashboard hides it, and you can quit from the tray menu. Launching it a second time just opens Control Center.

### Your data
Settings, photos and counters are stored in:
- the installed or portable app: `%APPDATA%\Edge Studio\data`
- from source (`Launch-Edge-Studio.bat` / `node server.mjs`): `.xeneon-data` in the project folder

Set `XENEON_DATA_DIR` to use a different folder, or `XENEON_PORT` to change the local port (default 47890). Control Center shows the exact paths.

### Optional setup
- **CPU temperatures, fans, AMD/Intel GPUs:** run [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) in the background. NVIDIA GPUs work without it.
- **OBS:** in OBS, *Tools → WebSocket Server Settings*, enable the server, then enter host/port/password in Settings. For live stream counters, point an OBS *Text (GDI+)* source at `counters\<name>.txt` in your data folder.
- **Home Assistant:** create a long-lived access token in your HA profile, then enter the URL, token and the entities you want.
- **Touch landing on the wrong monitor:** run `repair-win11-touch-mapping.ps1` as admin (backs up the registry first). Control Center shows its full path when touch needs fixing.

### Build troubleshooting
- *"Cannot create symbolic link : A required privilege is not held by the client"* (winCodeSign): this came from versions before 1.3.1. Download the latest code, delete the old `node_modules` folder, and run `Build-Windows-Portable.bat` again.
- *"node is not recognized"*: install Node.js, then open a new terminal or restart.

## Command line

```bash
node bin/xeneon-ctl.mjs status --json
node bin/xeneon-ctl.mjs set backlight 70
node bin/xeneon-ctl.mjs set overdrive on
node bin/xeneon-ctl.mjs kelvin 4200
node bin/xeneon-ctl.mjs preset apply competitive-gaming
node bin/xeneon-ctl.mjs blank        # screen off
node bin/xeneon-ctl.mjs health report --format html
node bin/xeneon-ctl.mjs markets refresh
node bin/xeneon-ctl.mjs help         # every command
```

## Running alongside Sonora

Edge Studio is a separate app and won't interfere with Sonora: it never changes your default audio device, uses port 47890 (not 3000) and `Ctrl+Alt+X/P/B/L` hotkeys (not `Ctrl+Shift+G`). There's an optional split layout that puts the dashboard on one half of the Edge and Sonora on the other.

## Reset protection

The Edge has no buttons, so an accidental factory reset or input switch would be hard to recover from. Edge Studio refuses reset/input-switch commands, never enters the menu page containing Reset, checks every menu sequence so that a single dropped key press can't land on Reset, and restores any setting that drifted during a menu change.

## Security

- The local server listens on `127.0.0.1` only and rejects requests from other web origins.
- Deck/schedule actions are a fixed list of safe types — no arbitrary shell commands.
- Tokens and passwords are stored locally and never sent back to the UI.
- External feed links only allow `http://` or `https://`; the calculator uses a safe recursive-descent parser (no `eval`).
- Photo uploads must be real JPG/PNG/WebP/GIF files (checked by file signature), are stored flat in one folder, and are served with `nosniff`.

## Development

```bash
npm start          # run the local server
npm test           # unit tests
npm run verify:ui  # headless UI check + 15 screenshots
```

Protocol and architecture notes: [docs/XENEON_EDGE_RESEARCH_AND_PROTOCOL.md](docs/XENEON_EDGE_RESEARCH_AND_PROTOCOL.md). Changes: [CHANGELOG.md](CHANGELOG.md).
