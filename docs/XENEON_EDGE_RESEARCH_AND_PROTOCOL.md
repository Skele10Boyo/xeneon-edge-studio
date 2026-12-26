# Corsair Xeneon Edge — Protocol Notes & Windows 11 Architecture

These are the working notes Edge Studio is built on. Values marked *community-reported* come from public reverse-engineering write-ups and have not been re-verified on every firmware; treat them as a starting point and re-check on your own unit.

## 1. Hardware overview

The Xeneon Edge (14.5", 2560×720, 60 Hz touch strip) has no physical buttons. It exposes three interfaces:

| Channel | Identifier | Protocol | What it's used for |
| :--- | :--- | :--- | :--- |
| USB HID control | `VID 0x1B1C` / `PID 0x1D0D` (usage page `0xFF1B`, usage `0x91`) | 64-byte reports, report ID `0x01` | Firmware string, live state readback, OSD brightness, 0–255 RGB gains, orientation sensor, virtual OSD key presses |
| DDC/CI (DP / HDMI / USB-C) | `DISPLAY\CRXED00` | MCCS VCP via `dxva2.dll` | Backlight (`0x10`), contrast (`0x12`), sharpness (`0x87`, max 4), colour preset (`0x14`), OSD language (`0xCC`), power mode (`0xD6`) |
| USB touch digitizer | `VID 0x27C0` / `PID 0x0859` | Standard HID multi-touch | Touch input (plus a legacy mouse interface) |

## 2. USB HID framing (*community-reported*, firmware `20250714V1`)

All transfers are 64 bytes: `[0x01, cmd, ...zero-padded]`.

**Reads**
- `0x09` firmware version → length at byte 5, ASCII from byte 6.
- `0x0E` screen parameters → slow to reply (~1 s); Edge Studio uses a 3 s timeout. Bytes 6..11: `[brightness, backlight, contrast, red, green, blue]`.
- `0x11` orientation → `byte7 & 0x03` (0°, 90°, 180°, 270°).

**Write (`0x0F`)**: `[0x01, 0x0F, 0, 0, 0, 0, group, selector, value, ...]`
- Group `0x01` — OSD keys (`0` select, `1` right, `2` left, `3` back). Edge Studio waits ≥150 ms between presses and assumes the menu closes after ~8 s idle.
- Group `0x02` — sliders 0..100 (`0` backlight, `1` contrast, `2` OSD brightness — HID only).
- Group `0x03` — RGB gains 0..255 (`1` R, `2` G, `3` B). Gains only apply in the *User 1* colour preset (VCP `0x14 = 0x0B`), so Edge Studio switches to it first.

## 3. Menu-only settings and reset protection

Some settings have no DDC/CI code or HID register and can only be changed by navigating the on-screen menu with virtual key presses:

| Setting | Menu page | Values |
| :--- | :--- | :--- |
| Picture effect | Picture | standard, game, movie, photo, vivid |
| Saturation | Colour | 0..100 |
| Low blue light | Display | 0..10 |
| Aspect | Display | full, 16:9, 4:3 |
| Dynamic contrast (DCR) | Display | off, on (when on, the Picture page starts at Sharpness) |
| Rotate | Display | 0, 180 |
| Overdrive | Display | off, on |
| Volume / Mute / Audio source | Audio | 0..100 / off, on / digital, analog |

Because the panel has no buttons, an accidental factory reset or input switch could leave it unusable without iCUE. Edge Studio guards against that:
- Reset VCP codes (`0x04`, `0x05`, `0x06`, `0x08`, `0x0A`) and input switching (`0x60`) are refused (`frame-gate.mjs`).
- Menu sequences never enter the Misc page, where Reset lives.
- Before sending a menu sequence, it simulates what would happen if any single key press were dropped by USB, and refuses to run the sequence if any such case could land on Reset (`osd-navigator.mjs`).
- Readable settings are snapshotted before a menu run and restored afterwards if they drifted.

## 4. Windows 11 touch focus fix

1. **Non-activating window** (`WS_EX_NOACTIVATE`): tapping the dashboard doesn't steal focus from your game or DAW.
2. **Cursor restore** (`WH_MOUSE_LL`): touch-generated clicks on the Edge are detected via the `dwExtraInfo` touch signature and the mouse cursor is put back where it was.
3. **Touch mapping repair**: `src/native/repair-win11-touch-mapping.ps1` backs up `HKLM\SOFTWARE\Microsoft\Wisp\Pen\Digimon` to a `.reg` file and maps the touch digitizer to the Edge display, fixing touches landing on the main monitor.

## 5. Running alongside Sonora

Edge Studio is independent of Sonora and is designed not to interfere with it:
- Never changes the default audio device or opens exclusive audio streams; volume/mute/levels are read in shared mode.
- Uses port `47890` (Sonora uses `3000`) and `Ctrl+Alt+X/P/B/L` hotkeys (Sonora uses `Ctrl+Shift+G`).
- Optional split layout: dashboard on one half of the Edge, Sonora's window placed in the other half without taking focus.
