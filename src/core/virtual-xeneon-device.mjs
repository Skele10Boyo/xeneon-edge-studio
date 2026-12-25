import {
  HID_CONSTANTS,
  VCP_CODES,
  COLOR_PRESETS,
  OSD_LANGUAGES,
  POWER_MODES,
  MENU_ONLY_SETTINGS,
} from './protocol-spec.mjs';
import { validateHidFrame, validateVcpWrite } from './frame-gate.mjs';

const PRESET_EFFECTIVE_GAINS = Object.freeze({
  [COLOR_PRESETS.srgb]: { red: 128, green: 128, blue: 128 },
  [COLOR_PRESETS.native]: { red: 255, green: 255, blue: 255 },
  [COLOR_PRESETS['5000k']]: { red: 145, green: 118, blue: 92 },
  [COLOR_PRESETS['6500k']]: { red: 128, green: 128, blue: 128 },
  [COLOR_PRESETS['7500k']]: { red: 104, green: 105, blue: 107 },
  [COLOR_PRESETS['9300k']]: { red: 92, green: 104, blue: 128 },
});

const OSD_PAGES = Object.freeze([
  { name: 'Picture', entries: ['Brightness', 'Contrast', 'Sharpness', 'Effect'] },
  { name: 'Colour', entries: ['Temperature', 'R', 'G', 'B', 'Saturation'] },
  { name: 'Display', entries: ['Low Blue Light', 'Aspect', 'DCR', 'Rotate', 'OD'] },
  { name: 'Audio', entries: ['Volume', 'Mute', 'Audio Source'] },
  { name: 'Misc', entries: ['Language', 'Menu Time', 'OSD H Position', 'OSD V Position', 'Reset'] },
]);

/**
 * Byte-accurate emulator for the Corsair Xeneon Edge (firmware 20250714V1).
 * Used for safe unit testing, development without hardware, and live previewing.
 */
export class VirtualXeneonDevice {
  constructor(opts = {}) {
    this.firmware = opts.firmware || HID_CONSTANTS.DEFAULT_FIRMWARE;
    this.serial = opts.serial || '634326065656';
    this.backlight = opts.backlight ?? 80;
    this.contrast = opts.contrast ?? 50;
    this.brightness = opts.brightness ?? 50;
    this.sharpness = opts.sharpness ?? 2;
    this.preset = opts.initialPreset ?? COLOR_PRESETS.user;
    this.language = opts.language ?? OSD_LANGUAGES.english;
    this.powerMode = opts.powerMode ?? POWER_MODES.on;
    this.angleCode = opts.angleCode ?? 0;

    this.storedUserGains = {
      red: opts.red ?? 255,
      green: opts.green ?? 255,
      blue: opts.blue ?? 255,
    };

    // Internal menu-only setting values so simulated OSD key runs actually mutate state
    this.menuValues = Object.fromEntries(MENU_ONLY_SETTINGS.map((s) => [s.name, s.defaultValue]));
    this.menuCursor = { level: 'closed', page: 0, entry: 0 };

    // Optional hooks for fault injection in tests (e.g., simulate 1% dropped key)
    this.dropNextOsdKey = false;
    this.resetCount = 0;
    this.txLog = [];
    this.dropKeyCounter = 0;
    this.onWriteFault = null;
  }

  getEffectiveGains() {
    if (this.preset === COLOR_PRESETS.user) {
      return { ...this.storedUserGains };
    }
    return { ...(PRESET_EFFECTIVE_GAINS[this.preset] || { red: 128, green: 128, blue: 128 }) };
  }

  setSimulatedAngle(angleCode) {
    this.angleCode = Number(angleCode) & 0x03;
  }

  getCapabilitiesString() {
    return '(prot(monitor)type(lcd)model(XENEON EDGE)cmds(01 02 03 07 0C E3 F3)vcp(10 12 14(01 02 04 05 06 08 0B) 16 18 1A 60(01 03 04 0F 10 11 12) 87(00 01 02 03 04) CC(01 02 03 04 05 06 07 09 0A 0D) D6(01 04 05))mccs_ver(2.2))';
  }

  getInternalSnapshot() {
    return {
      firmware: this.firmware,
      serial: this.serial,
      backlight: this.backlight,
      contrast: this.contrast,
      brightness: this.brightness,
      sharpness: this.sharpness,
      preset: this.preset,
      language: this.language,
      powerMode: this.powerMode,
      angleCode: this.angleCode,
      storedUserGains: { ...this.storedUserGains },
      effectiveGains: this.getEffectiveGains(),
      menuValues: { ...this.menuValues },
      menuCursor: { ...this.menuCursor },
      resetCount: this.resetCount,
    };
  }

  transactHid(frame) {
    const verdict = validateHidFrame(frame);
    if (!verdict.allowed) {
      throw new Error(`VirtualXeneonDevice rejected frame: ${verdict.reason}`);
    }
    const cmd = frame[1];
    const reply = Buffer.alloc(HID_CONSTANTS.REPORT_SIZE, 0);
    reply[0] = HID_CONSTANTS.REPORT_ID;
    reply[1] = cmd;

    if (cmd === HID_CONSTANTS.CMD_READ_FIRMWARE) {
      const fwBuf = Buffer.from(this.firmware, 'ascii');
      reply[HID_CONSTANTS.LENGTH_OFFSET] = fwBuf.length;
      fwBuf.copy(reply, HID_CONSTANTS.PAYLOAD_OFFSET);
      return reply;
    }

    if (cmd === HID_CONSTANTS.CMD_READ_PARAMS) {
      const g = this.getEffectiveGains();
      reply[HID_CONSTANTS.LENGTH_OFFSET] = 6;
      reply[HID_CONSTANTS.PAYLOAD_OFFSET] = this.brightness;
      reply[HID_CONSTANTS.PAYLOAD_OFFSET + 1] = this.backlight;
      reply[HID_CONSTANTS.PAYLOAD_OFFSET + 2] = this.contrast;
      reply[HID_CONSTANTS.PAYLOAD_OFFSET + 3] = g.red;
      reply[HID_CONSTANTS.PAYLOAD_OFFSET + 4] = g.green;
      reply[HID_CONSTANTS.PAYLOAD_OFFSET + 5] = g.blue;
      return reply;
    }

    if (cmd === HID_CONSTANTS.CMD_READ_ANGLE) {
      reply[HID_CONSTANTS.LENGTH_OFFSET] = 2;
      reply[HID_CONSTANTS.PAYLOAD_OFFSET] = 0x00;
      reply[HID_CONSTANTS.PAYLOAD_OFFSET + 1] = this.angleCode & 0x03;
      return reply;
    }

    if (cmd === HID_CONSTANTS.CMD_WRITE) {
      const group = frame[6];
      const selector = frame[7];
      const value = frame[8];
      this.txLog.push({ group, selector, value, at: Date.now() });

      if (group === HID_CONSTANTS.GROUP_OSD_KEY) {
        if (this.dropNextOsdKey) {
          this.dropNextOsdKey = false;
          this.dropKeyCounter += 1;
        } else {
          this._applyOsdKey(selector);
        }
      } else if (group === HID_CONSTANTS.GROUP_SLIDER) {
        if (selector === HID_CONSTANTS.SLIDER_BACKLIGHT) this.backlight = value;
        if (selector === HID_CONSTANTS.SLIDER_CONTRAST) this.contrast = value;
        if (selector === HID_CONSTANTS.SLIDER_BRIGHTNESS) this.brightness = value;
      } else if (group === HID_CONSTANTS.GROUP_GAIN) {
        // Real hardware trap: gains are only editable/effective under User 1 (0x0B)
        if (this.preset === COLOR_PRESETS.user) {
          if (selector === HID_CONSTANTS.GAIN_RED) this.storedUserGains.red = value;
          if (selector === HID_CONSTANTS.GAIN_GREEN) this.storedUserGains.green = value;
          if (selector === HID_CONSTANTS.GAIN_BLUE) this.storedUserGains.blue = value;
        }
      }

      // Firmware ACK pattern: [01][0F][0F][00][00][02][group][selector][value]
      reply[2] = 0x0f;
      reply[5] = 0x02;
      reply[6] = group;
      reply[7] = selector;
      reply[8] = value;
      return reply;
    }

    throw new Error(`Unsupported virtual command 0x${cmd.toString(16)}`);
  }

  _applyOsdKey(selector) {
    const c = this.menuCursor;
    const isDcr = this.menuValues.dcr === 'on';

    if (selector === HID_CONSTANTS.KEY_BACK) {
      if (c.level === 'editing') c.level = 'entries';
      else if (c.level === 'entries') c.level = 'pages';
      else if (c.level === 'pages') c.level = 'closed';
      return;
    }

    if (selector === HID_CONSTANTS.KEY_SELECT) {
      if (c.level === 'closed') {
        c.level = 'pages';
        c.page = 0;
        c.entry = 0;
      } else if (c.level === 'pages') {
        c.level = 'entries';
        c.entry = c.page === 0 && isDcr ? 2 : 0;
      } else if (c.level === 'entries') {
        const entryName = OSD_PAGES[c.page].entries[c.entry];
        if (entryName === 'Reset') {
          this.resetCount += 1;
          c.level = 'closed';
          return;
        }
        c.level = 'editing';
      } else if (c.level === 'editing') {
        c.level = 'entries';
      }
      return;
    }

    const dir = selector === HID_CONSTANTS.KEY_RIGHT ? 1 : -1;
    if (c.level === 'pages') {
      c.page = (c.page + dir + OSD_PAGES.length) % OSD_PAGES.length;
    } else if (c.level === 'entries') {
      const n = OSD_PAGES[c.page].entries.length;
      c.entry = (c.entry + dir + n) % n;
    } else if (c.level === 'editing') {
      const entryName = OSD_PAGES[c.page].entries[c.entry];
      const pageName = OSD_PAGES[c.page].name;
      this._nudgeEntry(pageName, entryName, dir);
    }
  }

  _nudgeEntry(pageName, entryName, dir) {
    if (pageName === 'Picture' && entryName === 'Brightness') {
      this.brightness = Math.max(0, Math.min(100, this.brightness + dir));
      return;
    }
    if (pageName === 'Picture' && entryName === 'Contrast') {
      this.contrast = Math.max(0, Math.min(100, this.contrast + dir));
      return;
    }
    if (pageName === 'Picture' && entryName === 'Sharpness') {
      this.sharpness = Math.max(0, Math.min(4, this.sharpness + dir));
      return;
    }
    const def = MENU_ONLY_SETTINGS.find((s) => s.page === pageName && s.entry === entryName);
    if (!def) return;
    if (def.kind === 'slider') {
      this.menuValues[def.name] = Math.max(def.min, Math.min(def.max, this.menuValues[def.name] + dir));
    } else {
      const idx = def.options.indexOf(this.menuValues[def.name]);
      const nextIdx = (idx + dir + def.options.length) % def.options.length;
      this.menuValues[def.name] = def.options[nextIdx];
    }
  }

  readVcp(code) {
    switch (code) {
      case VCP_CODES.BACKLIGHT: return { current: this.backlight, max: 100 };
      case VCP_CODES.CONTRAST: return { current: this.contrast, max: 100 };
      case VCP_CODES.SHARPNESS: return { current: this.sharpness, max: 4 };
      case VCP_CODES.COLOR_PRESET: return { current: this.preset, max: 0x0b };
      case VCP_CODES.OSD_LANGUAGE: return { current: this.language, max: 0xff };
      case VCP_CODES.POWER_MODE: return { current: this.powerMode, max: 0x05 };
      case VCP_CODES.USER_GAIN_RED: return { current: this.storedUserGains.red, max: 255 };
      case VCP_CODES.USER_GAIN_GREEN: return { current: this.storedUserGains.green, max: 255 };
      case VCP_CODES.USER_GAIN_BLUE: return { current: this.storedUserGains.blue, max: 255 };
      default:
        throw new Error(`Unsupported VCP read 0x${code.toString(16)}`);
    }
  }

  writeVcp(code, value, opts = {}) {
    validateVcpWrite(code, value, opts);
    if (typeof this.onWriteFault === 'function') {
      this.onWriteFault({ code, value });
    }
    switch (code) {
      case VCP_CODES.BACKLIGHT: this.backlight = value; break;
      case VCP_CODES.CONTRAST: this.contrast = value; break;
      case VCP_CODES.SHARPNESS: this.sharpness = value; break;
      case VCP_CODES.COLOR_PRESET: this.preset = value; break;
      case VCP_CODES.OSD_LANGUAGE: this.language = value; break;
      case VCP_CODES.POWER_MODE: this.powerMode = value; break;
      case VCP_CODES.USER_GAIN_RED:
        this.storedUserGains.red = Math.round((Math.min(100, value) / 100) * 255);
        break;
      case VCP_CODES.USER_GAIN_GREEN:
        this.storedUserGains.green = Math.round((Math.min(100, value) / 100) * 255);
        break;
      case VCP_CODES.USER_GAIN_BLUE:
        this.storedUserGains.blue = Math.round((Math.min(100, value) / 100) * 255);
        break;
      default:
        break;
    }
    return { ok: true, code, value };
  }
}
