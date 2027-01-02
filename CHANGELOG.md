# Changelog

## 1.4.0

Performance overhaul, anti-stampede hardware caching, Circadian Display Sync, two new PC & Display widgets, Studio Backup & Restore, live diagnostics, and Windows 11 desktop shell polish.

**Performance & native Windows daemon**
- Rebuilt `src/native/win-xeneon-daemon.ps1` telemetry collection with zero-WMI APIs (`GetSystemTimes` delta CPU, `GlobalMemoryStatusEx`, `GetDiskFreeSpaceEx`, `NetworkInterface.GetAllNetworkInterfaces()`, single-pass process enumeration with full handle disposal), `QueryFullProcessImageName` lookup, zero-allocation `WH_MOUSE_LL` hook (`Marshal.ReadInt32`/`ReadIntPtr` + `ThreadPriority.Highest`), cached HID/GDI paths with disconnect invalidation, `SafeRelease` COM RCW cleanup across Core Audio methods, native `micMuted` reporting, 30-tick LHM/OHM backoff, and cached `nvidia-smi`/disk/WinRT metadata polls.
- Added RPC latency/error/timeout tracking (`diagnostics()`), 4 MB stdout overflow guard, in-flight telemetry deduplication, and cached POSIX `statfsSync`/`ps`/GPU telemetry in `win-bridge.mjs`.
- Eliminated DDC/I2C and HID stampedes in `HardwareController` with a 2 s readable cache, 35 ms DDC spacing on Windows, targeted single-channel readbacks after writes, cached firmware version while connected, and `setRotation(degrees)` (Windows 0°/90°/180°/270° with remembered 0°/180° OSD flip).
- Switched `HealthMonitor` JSONL history writes to buffered async `fs.promises`, added `resetPeaks()`, short-circuited `ws-lite.mjs` broadcasts when 0 clients are connected, and added `ETag`/`If-None-Match` (`304`) + `Cache-Control: no-cache` for static renderer assets.

**New features & Windows 11 readiness**
- **Circadian Display Sync** (`src/core/circadian.mjs`, `/api/circadian`, Control Center → Display): smooth cosine-ramped white-balance (Kelvin) and optional backlight transitions between day and night targets using local sunrise/sunset with `±100K` / `±3%` hysteresis.
- **2 new widgets (35 total — 34 built-in + Custom Widget):** **Thermals, Fans & Peaks** (`thermals-fans`, dual CPU/GPU temperature curve, fan RPM/pct chips, sensor source badge, and session peaks with `Reset peaks`) and **Quick Controls** (`win-quick-controls`, speaker/mic mute, Circadian toggle, polling mode cycle, 180° flip, screen off, and Windows 11 system quick actions).
- **Adaptive Polling & Game Auto-Lean** (`fast` 1s / `balanced` 1.5s / `lean` 3s / `eco` 5s, plus automatic lean throttling when a game preset app is in front or when Windows suspends/locks).
- **Full Studio Backup & Restore** (`src/core/backup-bundle.mjs`, `GET /api/backup`, `POST /api/backup/restore`): portable JSON bundle exporting layouts, themes, custom presets, deck, schedule, tasks, counters, countdowns, and non-secret settings while stripping tokens/passwords and preserving local credentials on restore.
- **Live Diagnostics** (`GET /api/diagnostics`, Control Center → Settings) and new CLI commands: `xeneon-ctl circadian [status|on|off|apply]`, `xeneon-ctl diagnostics`, and `xeneon-ctl backup export | restore <file>`.
- Upgraded Electron shell (`main.cjs`): 64×64 anti-aliased rounded-squircle icon, `powerMonitor` suspend/lock/resume/unlock hooks, and dynamic tray menu with Preset radio submenu, Circadian toggle, Performance Profile submenu, and `Open data folder`.

**Renderer smoothness, UX & accessibility**
- Added surgical in-place telemetry DOM patching (`patchTelemetryTiles()`) preserving `<canvas>` identity and process table scroll positions, demand-driven `requestAnimationFrame` loop (stops when hidden, powered off, game-lean, or showing static pages), direct WS state updates eliminating `/api/status` stampedes (90 s fallback resync), `throttleAsync(..., 120)` slider throttling, CSS `contain: layout style paint` on `.tile`, `content-visibility: auto` on gallery cards, and gradient hoisting + `clientWidth`/`clientHeight` sizing in `charts.mjs`.
- Replaced all browser `prompt()` and `confirm()` calls in Cockpit and Control Center with an inline page rename form and two-tap `confirmTap` buttons; added `inert` background locking and focus capture/restore for overlays; added live WS sync in Control Center (removing preview iframe reloads).

## 1.3.3

Interactive beta-testing pass, responsive layout & widget polish, real-world calendar and custom-widget SDK fixes, and automated Windows release builds.

**Automated Windows releases**
- Added `.github/workflows/release.yml` so every version tag builds `Edge-Studio-Setup-x.y.z.exe` (per-user NSIS installer) and `Edge-Studio-Portable-x.y.z.exe` on `windows-latest`, runs the test suite and native daemon self-test, generates `SHA256SUMS.txt`, and attaches all three assets directly to the GitHub Release.

**Calendar, counters & dashboard polish**
- Fixed RFC-5545 `.ics` parsing for parameterized `SUMMARY`/`LOCATION` lines (e.g., Outlook/Apple `LANGUAGE=en-US`), text unescaping (`\n`, `\,`, `\;`, `\\`), `VALUE=DATE` all-day events (now kept visible all day and formatted as `Today · All day` / `<date> · All day`), `TZID` timezone resolution (IANA + common Windows TZIDs), and `STATUS:CANCELLED` filtering.
- Rebuilt responsive layouts for `left-dock`/`right-dock` (`1280×720`), `ribbon` (`2560×120`), and `portrait` (`720×2560`) using per-tile `data-col`/`data-row` spans to eliminate horizontal overflow and vertical clipping.
- Enabled sandboxed two-way Custom Widget SDK communication while preserving `sandbox="allow-scripts"` isolation: live `xeneon-init` theme/storage hydration on load and theme changes, parent-proxied `setStorage` persistence, and allowlisted `postAction` commands (`toast`, `preset`, `media`, `page`).
- Drove the Ambient Visualizer from smoothed live desktop audio peak telemetry instead of a fixed value.
- Eliminated remaining per-frame `getComputedStyle` calls in radial gauges, analog clock, Brick Breaker, and breathing animation; switched clock, stopwatch, timer, Pomodoro, Break Buddy, and focus timer updates to `querySelectorAll` and tile-scoped queries so duplicate tiles stay in sync.
- Added two-tap confirmation (`confirmTap`) on event delete, task delete, `Clear done`, snippet delete, countdown delete, and counter reset/delete; added counter deletion in the UI with automatic cleanup of orphaned `counters/<slug>.txt` OBS files; sanitized soundpad/counter colors with `safeHex`.
- Made `SoundEngine` skip audio playback in Control Center's live preview iframe and auto-suspend its `AudioContext` when all focus layers and soundpad clips go idle.

**Beta testing**
- Added `npm run verify:beta` (`tests/beta-e2e.mjs`), a headless Chrome CDP interactive test suite covering all 5 layout geometries, all 7 themes, calculator math, task/counter/countdown lifecycles, Break Buddy breathing, gallery duplicate widgets & edit mode, sandboxed Custom Widget SDK bridge, and all 8 Control Center tabs.
- Added `tests/v133-polish.test.mjs` covering ICS parsing edge cases, counter file cleanup, and the Windows release workflow.

## 1.3.2

Thorough review pass across server security, Windows native hardware/touch handling, Electron packaging, dashboard UI/accessibility, CLI, and docs.

**Security & data safety**
- Crash-safe atomic JSON saves (temp file + fsync + rename with `.bak` fallback and `.corrupt` preservation) for presets, deck pages, schedules, desk apps, and remembered monitor settings.
- DNS-rebinding protection via `Host` header checks on both HTTP and WebSocket connections (returns `421` for unexpected hosts).
- Strict Content-Security-Policy on `/cockpit` and `/control` pages, `sandbox allow-scripts` CSP header on `/widgets/custom/*`, and standard security headers (`nosniff`, `X-Frame-Options`, `Referrer-Policy`).
- Private calendar and webhook URLs are now masked in API responses (keeping the saved value if you save settings unchanged); changing the Home Assistant URL origin or OBS host clears saved credentials unless a new one is entered.
- Home Assistant toggles only accept entities you configured; ping targets, OBS port, dashboard UI state, report format, deck/schedule actions, and hardware settings are validated cleanly with `400` errors.
- Custom widget delete prevents path traversal; calendar and RSS feed reads are capped at 2 MB; WebSocket client frames require masking and are capped at 1 MB; health history rotates at 5 MB and flushes every 10 samples instead of every sample after filling memory.
- Fixed a crash when exporting a missing preset (now returns `404`), fixed overlapping telemetry polls, prevented stale OBS WebSocket reconnect races, and persisted foreground auto-switch across restarts with a busy guard.

**Windows hardware & touch**
- Enabled per-monitor DPI awareness (v2) in the native daemon and converted touch-guard bounds from DIP to physical screen pixels (with one retry if startup is slow).
- Pinned HID overlapped I/O buffers and waited on cancelled I/O before freeing; synchronized cursor-guard start/stop threads.
- Fixed Core Audio `PROPVARIANT` size (24 bytes) + `PropVariantClear`, explicit COM `Bool` marshaling, invariant-culture JSON formatting, and safe `ConvertFrom-Json` / `nvidia-smi` parsing.
- Improved daemon supervision with full `powershell.exe` path resolution, `stdin` error handling, UTF-8 decoding, `stderr` ring buffer, exponential-backoff restarts, 10 s hotplug re-probing, and shutdown cleanup if init fails.
- Cut per-tick WMI/process query overhead, refused terminating the app's own/parent/helper PIDs, checked `validateVcpWrite` on native DDC writes, removed the 2560×720 size fallback for DDC monitor matching, and passed `CDS_UPDATEREGISTRY` on rotation.
- Touch-mapping repair script verifies its registry backup (saved under `%APPDATA%\Edge Studio\backups`) before editing and creates a proper HID device interface entry name.
- Manual screen off is no longer undone by the idle policy; Kelvin rejects non-finite input and returns the clamped value.

**Desktop app & packaging**
- Intercepted `/control` and `/cockpit` links so the frameless Edge window opens Control Center instead of getting stuck navigating away.
- Added debounced display hotplug/metrics relayout so the dashboard follows the Edge when it connects late or wakes from power-off.
- Added temporary keyboard focus mode when tapping text fields on the Edge (`window.xeneonShell.setKeyboardMode`).
- Moved default global hotkeys to `Ctrl+Alt+Shift+X/P/B/L` to avoid colliding with European `AltGr` characters.
- Switched packaged Windows "Start with Windows" to `app.setLoginItemSettings` with `--hidden` (Unicode-safe, starts quietly in the tray) and added `build/installer.nsh` to clean up startup entries on uninstall.
- Locked dashboard zoom to 100% (independent of Control Center), hid the default menu in packaged builds, enabled explicit Electron sandbox + permission allowlist + security fuses, clamped `portrait` layout to the Edge bounds, and dropped unused `docs/` and `bin/` from `app.asar`.
- Updated `Build-Windows-Portable.bat` and `Launch-Edge-Studio.bat` to warn if run from inside a ZIP, check for Node.js 22.12+, use `npm ci` (with `npm install` fallback), honour `XENEON_PORT`, and prefer the built `dist\win-unpacked` app when present.
- Guarded `server.mjs` shutdown against repeated signals with a 3 s timeout and `SIGHUP` handling.

**Dashboard & accessibility**
- Paused background tile redraws briefly while touching tiles so taps and two-tap confirms (`Sure?`) aren't wiped mid-press; added two-tap confirmation to tile, custom-widget, and photo deletion.
- Fixed the cleaning-mode hold-to-exit interval leak, stale album-art blob URL races, and `animLoop` frame order/visibility/screensaver pausing with cached theme colors.
- Added WebSocket offline indicator with exponential backoff, immediate initial clock render, Control Center preview mode (`/cockpit?preview=1`), focus-visible outlines, screen-reader-only day checkboxes, toast ARIA live regions, `aria-current`, better light-theme contrast, and larger touch/edit targets.
- Renamed jargon preset labels to **Everyday**, **Night**, and **PC Health Check** (ids unchanged) and renamed the RSS hint to **Live Feeds**.

**CLI & docs**
- Fixed `xeneon-ctl health report --format json` failing on JSON without an `ok` field, added friendly ECONNREFUSED guidance, and validated `kelvin`, `get`, `set`, `preset apply`, `osd key`, and report formats.
- Rewrote `README.md` with accurate build-from-source instructions, screenshots, `System` as default page, hotkey/CLI/Sonora docs, MIT `LICENSE`, bug report template, and CI workflow.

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
- **Glance page** (added once to existing layouts): Photo Frame, Break Buddy, big clock, Countdowns, Crypto Ticker and world weather.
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
