# Xeneon Sovereign

Standalone, zero-iCUE **Windows 11** control studio, hardware unlocker, focus-safe `2560×720` touch cockpit, preset orchestrator, and PC health diagnostics suite for the **Corsair Xeneon Edge 14.5" Touchscreen**.

Designed to **replace iCUE and paid Elgato Marketplace widgets** with zero cloud accounts, zero `node-gyp` native build headaches, and seamless standalone coexistence alongside **Sonora**.

## Features Unlocked
- **Full Dual-Channel Hardware Control**: USB HID `1b1c:1d0d` (`0x09` firmware, `0x0E` params, `0x11` orientation angle, HID-only OSD brightness, lossless `0–255` RGB gains, auto-`0x0B` User preset promotion) + DDC/CI `CRXED00` (backlight, contrast, sharpness `0–4`, 7 color presets, DPMS blank/wake).
- **10 Hidden OSD-Only Settings Unlocked Safely**: Overdrive, Picture Effect (`game`/`movie`/`vivid`/`photo`/`standard`), Low Blue Light, Saturation, DCR (DCR-aware menu cursor), Aspect (`full`/`16:9`/`4:3`), Hardware `180°` Rotate, Panel Volume, Mute, and Audio Source — guarded by exhaustive single-lost-key `Misc > Reset` verification and automatic collateral rollback.
- **Windows 11 Touch Jailbreak**: `WS_EX_NOACTIVATE` cockpit shield, `WH_MOUSE_LL` (`0xFF515700`) cursor-restore guard, and auditable `Digimon` registry repair script (`src/native/repair-win11-touch-mapping.ps1`).
- **Marketplace-Replacement `2560×720` Touch Cockpit**: 15 interactive widgets + sandboxed Custom HTML/JS & `.icuewidget` shim SDK, 8 live themes, editable `12×3` grid, Clean-Screen Touch Lock, and responsive Split-Dock (`1280×720`) / Ribbon (`2560×120`) / Portrait (`720×2560`) reflow.
- **Unified Presets & Smart Automation**: 6 built-in presets with atomic rollback journaling, foreground `.exe` auto-switching (respects manual overrides), and circadian Kelvin/backlight scheduling.
- **PC Health Monitoring & Reports**: Weighted `0–100` Health Score (Thermal, Storage SMART, Memory, Network, Compute), cooldown-guarded threshold alerts, webhooks, 60-min history, and standalone **HTML (SVG sparklines) / Markdown / JSON** report exports.
- **Sonora Coexistence**: Zero audio-endpoint hijacking (passive Core Audio only), zero port/hotkey collision (`47890` & `Ctrl+Alt+X/P/B/L`), and one-tap Split-Dock snapping for `Sonora.exe`.

## Quick Start

### Browser / Local Daemon Mode (Windows 11, Linux, macOS)
```bash
npm start
# Cockpit:        http://127.0.0.1:47890/cockpit
# Control Center: http://127.0.0.1:47890/control
```

### Windows 11 Desktop App (Electron 35)
Double-click `Launch-Xeneon-Sovereign.bat` (or run `Build-Windows-Portable.bat` to package portable `.exe` + NSIS installer).

### Scriptable CLI (`xeneon-ctl`)
```bash
node bin/xeneon-ctl.mjs status --json
node bin/xeneon-ctl.mjs set backlight 70
node bin/xeneon-ctl.mjs set overdrive on
node bin/xeneon-ctl.mjs kelvin 4200
node bin/xeneon-ctl.mjs preset apply competitive-gaming
node bin/xeneon-ctl.mjs sonora dock left-dock
node bin/xeneon-ctl.mjs health report --format html
```

### Tests & Verification
```bash
npm test
npm run verify:ui
```

See [docs/XENEON_EDGE_RESEARCH_AND_PROTOCOL.md](docs/XENEON_EDGE_RESEARCH_AND_PROTOCOL.md) for the complete reverse-engineered protocol spec.
