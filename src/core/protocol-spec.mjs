/**
 * Verified Corsair Xeneon Edge 14.5" (2560x720) hardware protocol specification.
 * Based on reverse-engineered firmware 20250714V1 USB HID (1b1c:1d0d),
 * DDC/CI (DISPLAY\CRXED00), and WCH multi-touch digitizer (27c0:0859).
 */

export const HID_CONSTANTS = Object.freeze({
  VENDOR_ID: 0x1b1c,
  PRODUCT_ID: 0x1d0d,
  USAGE_PAGE: 0xff1b,
  USAGE: 0x91,
  REPORT_SIZE: 64,
  REPORT_ID: 0x01,

  TOUCH_VENDOR_ID: 0x27c0,
  TOUCH_PRODUCT_ID: 0x0859,
  TOUCH_SIGNATURE_MASK: 0xffffff00,
  TOUCH_SIGNATURE_VALUE: 0xff515700,

  CMD_READ_FIRMWARE: 0x09,
  CMD_READ_PARAMS: 0x0e,
  CMD_WRITE: 0x0f,
  CMD_READ_ANGLE: 0x11,

  GROUP_OSD_KEY: 0x01,
  GROUP_SLIDER: 0x02,
  GROUP_GAIN: 0x03,

  KEY_SELECT: 0x00,
  KEY_RIGHT: 0x01,
  KEY_LEFT: 0x02,
  KEY_BACK: 0x03,

  SLIDER_BACKLIGHT: 0x00,
  SLIDER_CONTRAST: 0x01,
  SLIDER_BRIGHTNESS: 0x02,

  GAIN_RED: 0x01,
  GAIN_GREEN: 0x02,
  GAIN_BLUE: 0x03,

  // Real hardware takes 887-997ms to reply to 0x0E.
  READ_TIMEOUT_MS: 3000,
  ACK_TIMEOUT_MS: 1000,
  KEY_SPACING_MS: 150,
  MENU_AUTO_CLOSE_MS: 8000,
  PAYLOAD_OFFSET: 6,
  LENGTH_OFFSET: 5,

  DEFAULT_FIRMWARE: '20250714V1',
  EDID_MFG: 'CRX',
  EDID_MODEL: 'XENEON EDGE',
  MONITOR_HW_ID: 'CRXED00',
});

export const ANGLE_CODE_TO_DEGREES = Object.freeze({
  0: 0,
  1: 90,
  2: 180,
  3: 270,
});

export const VCP_CODES = Object.freeze({
  BACKLIGHT: 0x10,      // MCCS Brightness == HID backlight (NOT HID brightness)
  CONTRAST: 0x12,
  COLOR_PRESET: 0x14,
  USER_GAIN_RED: 0x16,  // Lossy 0-100 write over DDC; read reflects stored user gain
  USER_GAIN_GREEN: 0x18,
  USER_GAIN_BLUE: 0x1a,
  SHARPNESS: 0x87,      // Real panel reports max 4 (not 10)
  OSD_LANGUAGE: 0xcc,
  POWER_MODE: 0xd6,
  INPUT_SOURCE: 0x60,   // Dangerous on buttonless Edge unless explicitly overridden
});

export const COLOR_PRESETS = Object.freeze({
  srgb: 0x01,
  native: 0x02,
  '5000k': 0x04,
  '6500k': 0x05,
  '7500k': 0x06,
  '9300k': 0x08,
  user: 0x0b,
});

export const COLOR_PRESET_LABELS = Object.freeze({
  0x01: 'sRGB',
  0x02: 'Native',
  0x04: '5000K',
  0x05: '6500K',
  0x06: '7500K',
  0x08: '9300K',
  0x0b: 'User 1',
});

export const OSD_LANGUAGES = Object.freeze({
  english: 0x02,
  french: 0x03,
  german: 0x04,
  italian: 0x05,
  spanish: 0x0a,
  japanese: 0x06,
  korean: 0x07,
  portuguese: 0x09,
  chinese_simplified: 0x0d,
  chinese_traditional: 0x01,
});

export const POWER_MODES = Object.freeze({
  on: 0x01,
  standby: 0x04,
  off: 0x05,
});

/**
 * Buttonless hardware protection: resets and blind input switches
 * can permanently blank a buttonless panel until physically power-cycled.
 */
export const FORBIDDEN_VCP_CODES = new Set([
  0x04, // Restore Factory Defaults
  0x05, // Restore Factory Luminance/Contrast Defaults
  0x06, // Restore Factory Geometry Defaults
  0x08, // Restore Factory Color Defaults
  0x0a, // Restore Factory TV Defaults
  0x60, // Input Source (scaler advertises unpopulated ports)
]);

export const RESET_VCP_CODES = new Set([0x04, 0x05, 0x06, 0x08, 0x0a]);

export const READABLE_SETTINGS = Object.freeze({
  backlight: {
    name: 'backlight',
    label: 'Backlight (VCP 0x10)',
    writeChannel: 'ddc',
    readChannel: 'ddc',
    vcpCode: VCP_CODES.BACKLIGHT,
    hidSlider: HID_CONSTANTS.SLIDER_BACKLIGHT,
    hidField: 'backlight',
    min: 0,
    max: 100,
    defaultValue: 80,
    verifiable: true,
  },
  contrast: {
    name: 'contrast',
    label: 'Contrast (VCP 0x12)',
    writeChannel: 'ddc',
    readChannel: 'ddc',
    vcpCode: VCP_CODES.CONTRAST,
    hidSlider: HID_CONSTANTS.SLIDER_CONTRAST,
    hidField: 'contrast',
    min: 0,
    max: 100,
    defaultValue: 50,
    verifiable: true,
  },
  brightness: {
    name: 'brightness',
    label: 'OSD Brightness (HID-only)',
    writeChannel: 'hid',
    readChannel: 'hid',
    hidSlider: HID_CONSTANTS.SLIDER_BRIGHTNESS,
    hidField: 'brightness',
    min: 0,
    max: 100,
    defaultValue: 50,
    verifiable: true,
  },
  sharpness: {
    name: 'sharpness',
    label: 'Sharpness (VCP 0x87)',
    writeChannel: 'ddc',
    readChannel: 'ddc',
    vcpCode: VCP_CODES.SHARPNESS,
    min: 0,
    max: 4,
    defaultValue: 2,
    verifiable: true,
  },
  preset: {
    name: 'preset',
    label: 'Color Preset (VCP 0x14)',
    writeChannel: 'ddc',
    readChannel: 'ddc',
    vcpCode: VCP_CODES.COLOR_PRESET,
    min: 0,
    max: 255,
    symbolic: true,
    names: COLOR_PRESETS,
    defaultValue: COLOR_PRESETS.user,
    verifiable: true,
  },
  language: {
    name: 'language',
    label: 'OSD Language (VCP 0xCC)',
    writeChannel: 'ddc',
    readChannel: 'ddc',
    vcpCode: VCP_CODES.OSD_LANGUAGE,
    min: 0,
    max: 255,
    symbolic: true,
    names: OSD_LANGUAGES,
    defaultValue: OSD_LANGUAGES.english,
    verifiable: true,
  },
  red: {
    name: 'red',
    label: 'Red Gain (HID 0-255)',
    writeChannel: 'hid',
    readChannel: 'hid',
    hidGain: HID_CONSTANTS.GAIN_RED,
    hidField: 'red',
    min: 0,
    max: 255,
    requiresUserPreset: true,
    defaultValue: 255,
    verifiable: true,
  },
  green: {
    name: 'green',
    label: 'Green Gain (HID 0-255)',
    writeChannel: 'hid',
    readChannel: 'hid',
    hidGain: HID_CONSTANTS.GAIN_GREEN,
    hidField: 'green',
    min: 0,
    max: 255,
    requiresUserPreset: true,
    defaultValue: 255,
    verifiable: true,
  },
  blue: {
    name: 'blue',
    label: 'Blue Gain (HID 0-255)',
    writeChannel: 'hid',
    readChannel: 'hid',
    hidGain: HID_CONSTANTS.GAIN_BLUE,
    hidField: 'blue',
    min: 0,
    max: 255,
    requiresUserPreset: true,
    defaultValue: 255,
    verifiable: true,
  },
});

export const MENU_ONLY_SETTINGS = Object.freeze([
  Object.freeze({
    name: 'effect',
    label: 'Picture Effect',
    page: 'Picture',
    entry: 'Effect',
    kind: 'list',
    options: Object.freeze(['standard', 'game', 'movie', 'photo', 'vivid']),
    defaultValue: 'standard',
  }),
  Object.freeze({
    name: 'saturation',
    label: 'Saturation',
    page: 'Colour',
    entry: 'Saturation',
    kind: 'slider',
    min: 0,
    max: 100,
    defaultValue: 50,
  }),
  Object.freeze({
    name: 'low-blue-light',
    label: 'Low Blue Light',
    page: 'Display',
    entry: 'Low Blue Light',
    kind: 'slider',
    min: 0,
    max: 10,
    defaultValue: 0,
  }),
  Object.freeze({
    name: 'aspect',
    label: 'Aspect Ratio',
    page: 'Display',
    entry: 'Aspect',
    kind: 'list',
    options: Object.freeze(['full', '16:9', '4:3']),
    defaultValue: 'full',
  }),
  Object.freeze({
    name: 'dcr',
    label: 'Dynamic Contrast (DCR)',
    page: 'Display',
    entry: 'DCR',
    kind: 'list',
    options: Object.freeze(['off', 'on']),
    defaultValue: 'off',
  }),
  Object.freeze({
    name: 'rotate',
    label: 'Hardware Rotate',
    page: 'Display',
    entry: 'Rotate',
    kind: 'list',
    options: Object.freeze(['0', '180']),
    defaultValue: '0',
  }),
  Object.freeze({
    name: 'overdrive',
    label: 'Response Overdrive (OD)',
    page: 'Display',
    entry: 'OD',
    kind: 'list',
    options: Object.freeze(['off', 'on']),
    defaultValue: 'off',
  }),
  Object.freeze({
    name: 'volume',
    label: 'Panel Audio Volume',
    page: 'Audio',
    entry: 'Volume',
    kind: 'slider',
    min: 0,
    max: 100,
    defaultValue: 50,
  }),
  Object.freeze({
    name: 'mute',
    label: 'Panel Audio Mute',
    page: 'Audio',
    entry: 'Mute',
    kind: 'list',
    options: Object.freeze(['off', 'on']),
    defaultValue: 'off',
  }),
  Object.freeze({
    name: 'audio-source',
    label: 'Panel Audio Source',
    page: 'Audio',
    entry: 'Audio Source',
    kind: 'list',
    options: Object.freeze(['digital', 'analog']),
    defaultValue: 'digital',
  }),
]);

export const MENU_ONLY_MAP = Object.freeze(
  Object.fromEntries(MENU_ONLY_SETTINGS.map((s) => [s.name, s])),
);
