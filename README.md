# Edge Studio

A Windows 11 app for the **Corsair Xeneon Edge** (14.5" 2560×720 touchscreen) that replaces iCUE and paid marketplace widgets. No account, no cloud, no runtime npm dependencies.

## What it does

**Display control**
- Backlight, contrast, sharpness, colour presets, RGB fine-tune and colour temperature (Kelvin).
- Menu-only settings iCUE hides: overdrive, picture effect, low blue light, saturation, dynamic contrast, aspect, 180° rotate, panel volume/mute/audio source. Changed safely by driving the on-screen menu — see *Reset protection* below.
- Screen off / wake, idle dimming, and a cleaning mode that locks touch while you wipe the screen.

**Touch dashboard (2560×720)**
- 18 widgets: Display Controls, CPU & Memory, GPU, PC Health, Storage, Network, Top Processes, Audio Mixer, Now Playing (with album art), Ambient Visualizer, Deck, OBS Studio, Home Assistant, Weather & World Clocks, Clock & Date, Calendar (ICS), Focus Timer & Notes, Custom Widget.
- Multiple pages, editable grid, 7 themes, layouts for full width, left/right half, ribbon and portrait.
- Tapping the dashboard doesn't steal focus from your game or DAW, and the mouse cursor stays where it was.
- Custom widgets: drop in your own HTML/JS file (runs sandboxed).

**Presets & automation**
- Built-in presets (gaming, deep work, night, etc.) plus save-current, import/export, and auto-switching when a chosen app comes to the foreground.
- Schedule: run presets or actions at set times on chosen days, with a run log.
- Deck: touch buttons that apply presets, toggle mic/speaker mute, control media, open apps/URLs, send webhooks, switch OBS scenes, toggle Home Assistant entities, or run Windows actions (lock, Snipping Tool, Task Manager…). No shell commands.

**PC health**
- Live CPU, memory, GPU, storage, network (with ping), top processes; 0–100 health score.
- Alert thresholds you can edit, with toasts and optional Discord / Slack / ntfy webhooks.
- Health reports in HTML, Markdown or JSON.

**Integrations** (all optional, set up in Control Center → Settings)
- Weather (Open-Meteo, no key needed), world clocks, ICS calendar.
- Home Assistant (URL + long-lived token).
- OBS Studio via obs-websocket v5 (scenes, stream/record).
- Windows media session (Now Playing / transport controls).
- Start with Windows.

## Getting started

1. Install [Node.js 22+](https://nodejs.org).
2. Double-click **`Launch-Edge-Studio.bat`**. The dashboard opens on the Edge; Control Center opens on your main monitor.
3. Optional: run **`Build-Windows-Portable.bat`** to build a portable `.exe` and installer.

Without the display connected, the app runs in demo mode so you can explore it.

### Optional setup
- **CPU temperatures, fans, AMD/Intel GPUs:** run [LibreHardwareMonitor](https://github.com/LibreHardwareMonitor/LibreHardwareMonitor) in the background. NVIDIA GPUs work without it.
- **OBS:** in OBS, *Tools → WebSocket Server Settings*, enable the server, then enter host/port/password in Settings.
- **Home Assistant:** create a long-lived access token in your HA profile, then enter the URL, token and the entities you want.
- **Touch landing on the wrong monitor:** run `src/native/repair-win11-touch-mapping.ps1` as admin (backs up the registry first).

## Command line

```bash
node bin/xeneon-ctl.mjs status --json
node bin/xeneon-ctl.mjs set backlight 70
node bin/xeneon-ctl.mjs set overdrive on
node bin/xeneon-ctl.mjs kelvin 4200
node bin/xeneon-ctl.mjs preset apply competitive-gaming
node bin/xeneon-ctl.mjs blank        # screen off
node bin/xeneon-ctl.mjs health report --format html
```

## Running alongside Sonora

Edge Studio is a separate app and won't interfere with Sonora: it never changes your default audio device, uses port 47890 (not 3000) and `Ctrl+Alt+X/P/B/L` hotkeys (not `Ctrl+Shift+G`). There's an optional split layout that puts the dashboard on one half of the Edge and Sonora on the other.

## Reset protection

The Edge has no buttons, so an accidental factory reset or input switch would be hard to recover from. Edge Studio refuses reset/input-switch commands, never enters the menu page containing Reset, checks every menu sequence so that a single dropped key press can't land on Reset, and restores any setting that drifted during a menu change.

## Security

- The local server listens on `127.0.0.1` only and rejects requests from other web origins.
- Deck/schedule actions are a fixed list of safe types — no arbitrary shell commands.
- Tokens and passwords are stored locally and never sent back to the UI.

## Development

```bash
npm start          # run the local server
npm test           # unit tests
npm run verify:ui  # headless UI check + screenshots
```

Protocol and architecture notes: [docs/XENEON_EDGE_RESEARCH_AND_PROTOCOL.md](docs/XENEON_EDGE_RESEARCH_AND_PROTOCOL.md). Changes: [CHANGELOG.md](CHANGELOG.md).
