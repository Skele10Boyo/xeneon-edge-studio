# Corsair Xeneon Edge — Reverse-Engineered Protocol, Unlocking & Windows 11 Architecture

## 1. Hardware Architecture Overview

The **Corsair Xeneon Edge (14.5", `2560×720`, 60 Hz, 32:9 capacitive touch strip)** exposes **three independent hardware interfaces** and has **zero physical buttons or joystick**:

| Channel | Identifier | Protocol | Key Capabilities |
| :--- | :--- | :--- | :--- |
| **USB HID Control** | `VID 0x1B1C` / `PID 0x1D0D` (Usage Page `0xFF1B`, Usage `0x91`) | 64-byte Report ID `0x01` | Firmware string (`0x09`), live state readback (`0x0E`, `887–997 ms` latency), **HID-only OSD Brightness**, lossless `0–255` RGB gains, **built-in angle sensor (`0x11`)**, virtual 4-key OSD presses (`0x0F 01`) |
| **DDC/CI over DisplayPort / HDMI / USB-C** | `DISPLAY\CRXED00` (EDID `CRX` / `XENEON EDGE`) | MCCS VCP v2.2 (`dxva2.dll`) | Backlight (`0x10`), Contrast (`0x12`), Sharpness (`0x87`, **max `4`**, not `10`), 7 Color Presets (`0x14`), OSD Language (`0xCC`), DPMS Standby/Off/Wake (`0xD6`) |
| **USB Touch Digitizer** | `VID 0x27C0` / `PID 0x0859` (`wch.cn TouchScreen`) | Standard HID multi-touch (10-pt measured) | Absolute touch coordinates + legacy phantom mouse interface |

---

## 2. Exact Verified USB HID Framing (`20250714V1`)

All transfers are **64 bytes**: `[0x01, cmd, ...zero-padded]`.

### Read Commands
- **`0x09` (Firmware Version)**: `[0x01, 0x09, 0x00 × 62]` → reply length at byte `5`, ASCII string from byte `6` (e.g., `"20250714V1"`).
- **`0x0E` (Screen Params)**: `[0x01, 0x0E, 0x00 × 62]` → **MUST use `>= 3000 ms` read timeout** (`887–997 ms` measured on real hardware). Reply bytes `6..11`: `[brightness, backlight, contrast, red, green, blue]`.
- **`0x11` (Angle Sensor)**: `[0x01, 0x11, 0x00 × 62]` → orientation code at byte `7 & 0x03` (`0`=0°, `1`=90°, `2`=180°, `3`=270°).

### Write Command (`0x0F`)
Format: `[0x01, 0x0F, 0x00, 0x00, 0x00, 0x00, group, selector, value, 0x00 × 55]`.

- **Group `0x01` — Virtual OSD Keys (`value = 0x00`)**: `0x00` = `select`, `0x01` = `right`, `0x02` = `left`, `0x03` = `back`. Minimum spacing: **`150 ms`**. Menu auto-close: **`8000 ms`** conservative ceiling.
- **Group `0x02` — Sliders (`0..100`)**: `0x00` = backlight, `0x01` = contrast, **`0x02` = OSD Brightness (HID-only; absent from DDC/CI)**.
- **Group `0x03` — Lossless RGB Gains (`0..255`)**: `0x01` = red, `0x02` = green, `0x03` = blue. **Hardware trap:** RGB writes only take effect when VCP `0x14` is set to `0x0B` (`User 1`). Xeneon Sovereign automatically promotes `0x14 -> 0x0B` before writing RGB gains or Kelvin color temperature.

---

## 3. The 10 Hidden "OSD-Only" Capabilities & Single-Lost-Key Safety Proof

These 10 panel features have **zero DDC/CI or direct HID register**:

| Setting | OSD Page | Entry | Type / Values |
| :--- | :--- | :--- | :--- |
| `effect` | Picture | Effect | `standard`, `game`, `movie`, `photo`, `vivid` |
| `saturation` | Colour | Saturation | Slider `0..100` |
| `low-blue-light` | Display | Low Blue Light | Slider `0..10` |
| `aspect` | Display | Aspect | `full`, `16:9`, `4:3` |
| `dcr` | Display | DCR | `off`, `on` *(Note: when ON, entering Picture skips Brightness & Contrast and lands on Sharpness index `2`)* |
| `rotate` | Display | Rotate | `0`, `180` |
| `overdrive` | Display | OD | `off`, `on` |
| `volume` | Audio | Volume | Slider `0..100` |
| `mute` | Audio | Mute | `off`, `on` |
| `audio-source` | Audio | Audio Source | `digital`, `analog` |

**Buttonless Reset Protection:**
- VCP `0x04`, `0x05`, `0x06`, `0x08`, `0x0A` (resets) and `0x60` (input switch to unpopulated scaler ports) are **refused** by `frame-gate.mjs`.
- Automated OSD sequences **never enter Page 4 (`Misc`)**.
- Before transmitting the first key of any menu-only edit, `verifySingleLostKeySafety()` exhaustively simulates dropping **every single key `0..N-1`** to mathematically prove no single dropped HID packet (~1% real hardware rate) can select `Misc > Reset`.
- `HardwareController` snapshots readable settings before the run and automatically restores any drifted value afterwards.

---

## 4. Windows 11 Focus-Steal Jailbreak (`WS_EX_NOACTIVATE` + `WH_MOUSE_LL` + `Digimon`)

1. **Non-Activating Overlay (`WS_EX_NOACTIVATE`)**: Applied to the frameless `2560×720` cockpit window so tapping widgets never drops focus from fullscreen games or DAWs.
2. **Touch Cursor-Restore Guard (`WH_MOUSE_LL`)**: Low-level Windows mouse hook inspects `(dwExtraInfo & 0xFFFFFF00) == 0xFF515700`. Touch-injected clicks landing inside the Edge display bounds restore the physical mouse cursor coordinate within `4 ms`.
3. **Windows 11 24H2 `Digimon` Registry Repair**: `src/native/repair-win11-touch-mapping.ps1` creates a timestamped `.reg` backup of `HKLM\SOFTWARE\Microsoft\Wisp\Pen\Digimon` and binds `VID_27C0&PID_0859` strictly to `DISPLAY\CRXED00`.

---

## 5. Standalone Sonora Coexistence Rules

Xeneon Sovereign stays **100% independent** of `Skele10Boyo/sonora`:
- **Audio Routing Untouched**: Never invokes `IPolicyConfig::SetDefaultEndpoint` or exclusive WASAPI streams. Passive shared-mode Core Audio COM reads volume/mute/peak levels and detects `"Sonora DSP Bridge"` / `"VB-Audio Virtual Cable"`.
- **Non-Colliding Ports & Hotkeys**: Uses `127.0.0.1:47890` (never Sonora's `3000`) and `Ctrl+Alt+X/P/B/L` (never Sonora's `Ctrl+Shift+G`).
- **Side-by-Side Split-Dock (`1280×720` + `1280×720`)**: One tap docks the cockpit cleanly onto the left or right half and snaps `Sonora.exe` via non-activating `SetWindowPos(..., SWP_NOACTIVATE)` into the open half.
