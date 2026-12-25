import {
  HID_CONSTANTS,
  VCP_CODES,
  FORBIDDEN_VCP_CODES,
  RESET_VCP_CODES,
  ANGLE_CODE_TO_DEGREES,
  POWER_MODES,
} from './protocol-spec.mjs';

export class SafetyRefusedError extends Error {
  constructor(message, code = 'SAFETY_REFUSED') {
    super(message);
    this.name = 'SafetyRefusedError';
    this.code = code;
  }
}

const ALLOW_RULES = Object.freeze([
  {
    name: 'read-firmware',
    regex: /^0109(00){62}$/,
    note: 'Command 0x09 reads screen firmware version ASCII string',
  },
  {
    name: 'read-params',
    regex: /^010e(00){62}$/,
    note: 'Command 0x0E reads brightness, backlight, contrast, red, green, blue',
  },
  {
    name: 'read-angle',
    regex: /^0111(00){62}$/,
    note: 'Command 0x11 reads built-in orientation angle sensor',
  },
  {
    name: 'press-osd-key',
    regex: /^010f0000000001(00|01|02|03)(00){56}$/,
    note: 'Group 01 OSD key: 00=select, 01=right, 02=left, 03=back (value must be 0x00)',
  },
  {
    name: 'set-slider',
    regex: /^010f0000000002(00|01|02)(0[0-9a-f]|[1-5][0-9a-f]|6[0-4])(00){55}$/,
    note: 'Group 02 slider: 00=backlight, 01=contrast, 02=brightness (0..100)',
  },
  {
    name: 'set-rgb-gain',
    regex: /^010f0000000003(01|02|03)[0-9a-f]{2}(00){55}$/,
    note: 'Group 03 RGB gain: 01=red, 02=green, 03=blue (0..255)',
  },
]);

const DENY_RULES = Object.freeze([
  {
    name: 'deny-firmware-flash',
    regex: /^01(f[0-9a-f]|e[0-9a-f])/,
    note: 'Firmware flashing / bootloader opcodes are permanently blocked',
  },
  {
    name: 'deny-unknown-write-group',
    regex: /^010f00000000(?!01|02|03)[0-9a-f]{2}/,
    note: 'Only write groups 01, 02, and 03 are verified safe',
  },
]);

const VALID_READ_COMMANDS = new Set([
  HID_CONSTANTS.CMD_READ_FIRMWARE,
  HID_CONSTANTS.CMD_READ_PARAMS,
  HID_CONSTANTS.CMD_READ_ANGLE,
]);

const VALID_POWER_MODES = new Set(Object.values(POWER_MODES));

export function validateHidFrame(frame) {
  if (!(frame instanceof Uint8Array || Buffer.isBuffer(frame)) || frame.length !== HID_CONSTANTS.REPORT_SIZE) {
    return {
      allowed: false,
      rule: null,
      reason: `HID frame must be exactly ${HID_CONSTANTS.REPORT_SIZE} bytes`,
    };
  }
  const hex = Buffer.from(frame).toString('hex').toLowerCase();
  for (const rule of DENY_RULES) {
    if (rule.regex.test(hex)) {
      return { allowed: false, rule: rule.name, reason: `Denied by ${rule.name}: ${rule.note}` };
    }
  }
  for (const rule of ALLOW_RULES) {
    if (rule.regex.test(hex)) {
      return { allowed: true, rule: rule.name, reason: rule.note };
    }
  }
  return {
    allowed: false,
    rule: null,
    reason: `No allow rule matches HID frame header [${hex.slice(0, 18)}]`,
  };
}

function assertAllowedFrame(frame) {
  const verdict = validateHidFrame(frame);
  if (!verdict.allowed) {
    throw new SafetyRefusedError(`HID frame refused: ${verdict.reason}`, 'HID_FRAME_REFUSED');
  }
  return frame;
}

export function buildHidReadFrame(command) {
  if (!Number.isInteger(command) || !VALID_READ_COMMANDS.has(command)) {
    throw new SafetyRefusedError(
      `Unsupported or unsafe HID read command: 0x${Number(command).toString(16)}`,
      'HID_READ_REFUSED',
    );
  }
  const buf = Buffer.alloc(HID_CONSTANTS.REPORT_SIZE, 0);
  buf[0] = HID_CONSTANTS.REPORT_ID;
  buf[1] = command;
  return assertAllowedFrame(buf);
}

export function buildHidWriteFrame(group, selector, value = 0) {
  for (const [label, part] of [['group', group], ['selector', selector], ['value', value]]) {
    if (!Number.isInteger(part) || part < 0 || part > 0xff) {
      throw new SafetyRefusedError(
        `HID write refused: ${label} (${part}) must be an integer byte 0..255`,
        'HID_WRITE_REFUSED',
      );
    }
  }
  const buf = Buffer.alloc(HID_CONSTANTS.REPORT_SIZE, 0);
  buf[0] = HID_CONSTANTS.REPORT_ID;
  buf[1] = HID_CONSTANTS.CMD_WRITE;
  buf[6] = group;
  buf[7] = selector;
  buf[8] = value;
  return assertAllowedFrame(buf);
}

export function validateVcpWrite(code, value, opts = {}) {
  if (!Number.isInteger(code) || code < 0 || code > 0xff) {
    throw new SafetyRefusedError(`Invalid VCP code: ${code}`, 'VCP_INVALID');
  }
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new SafetyRefusedError(`Invalid VCP value: ${value}`, 'VCP_INVALID');
  }
  if (RESET_VCP_CODES.has(code)) {
    throw new SafetyRefusedError(
      `VCP 0x${code.toString(16).toUpperCase()} triggers a factory reset and is permanently refused on the buttonless Xeneon Edge.`,
      'VCP_RESET_REFUSED',
    );
  }
  if (code === VCP_CODES.INPUT_SOURCE && !opts.allowInputSwitch) {
    throw new SafetyRefusedError(
      'VCP 0x60 input switching is blocked by default because the scaler advertises unpopulated ports that blank this buttonless display.',
      'VCP_INPUT_REFUSED',
    );
  }
  if (FORBIDDEN_VCP_CODES.has(code) && !(code === VCP_CODES.INPUT_SOURCE && opts.allowInputSwitch)) {
    throw new SafetyRefusedError(`VCP 0x${code.toString(16).toUpperCase()} is forbidden.`, 'VCP_REFUSED');
  }

  switch (code) {
    case VCP_CODES.BACKLIGHT:
    case VCP_CODES.CONTRAST:
      if (value < 0 || value > 100) {
        throw new SafetyRefusedError(`VCP 0x${code.toString(16)} must be 0..100, got ${value}`, 'VCP_RANGE');
      }
      break;
    case VCP_CODES.SHARPNESS:
      if (value < 0 || value > 4) {
        throw new SafetyRefusedError(`VCP 0x87 Sharpness must be 0..4 on Xeneon Edge, got ${value}`, 'VCP_RANGE');
      }
      break;
    case VCP_CODES.POWER_MODE:
      if (!VALID_POWER_MODES.has(value)) {
        throw new SafetyRefusedError(
          `VCP 0xD6 Power Mode only allows 0x01 (on), 0x04 (standby), or 0x05 (off); got 0x${value.toString(16)}`,
          'VCP_RANGE',
        );
      }
      break;
    case VCP_CODES.COLOR_PRESET:
    case VCP_CODES.OSD_LANGUAGE:
      if (value > 0xff) {
        throw new SafetyRefusedError(`VCP 0x${code.toString(16)} must be 0..255, got ${value}`, 'VCP_RANGE');
      }
      break;
    default:
      break;
  }
  return { allowed: true, code, value };
}

export function parseHidParamsReply(frame) {
  if (!frame || frame.length < HID_CONSTANTS.PAYLOAD_OFFSET + 6) {
    throw new Error('HID 0x0E reply too short');
  }
  if (frame[1] !== HID_CONSTANTS.CMD_READ_PARAMS) {
    throw new Error(`Unexpected HID reply command 0x${frame[1].toString(16)} for 0x0E`);
  }
  const o = HID_CONSTANTS.PAYLOAD_OFFSET;
  return {
    brightness: frame[o],
    backlight: frame[o + 1],
    contrast: frame[o + 2],
    red: frame[o + 3],
    green: frame[o + 4],
    blue: frame[o + 5],
  };
}

export function parseHidFirmwareReply(frame) {
  if (!frame || frame.length < HID_CONSTANTS.PAYLOAD_OFFSET + 2) {
    throw new Error('HID 0x09 reply too short');
  }
  if (frame[1] !== HID_CONSTANTS.CMD_READ_FIRMWARE) {
    throw new Error(`Unexpected HID reply command 0x${frame[1].toString(16)} for 0x09`);
  }
  const len = frame[HID_CONSTANTS.LENGTH_OFFSET];
  const end = len > 0 ? Math.min(frame.length, HID_CONSTANTS.PAYLOAD_OFFSET + len) : frame.length;
  const slice = Buffer.from(frame.subarray(HID_CONSTANTS.PAYLOAD_OFFSET, end));
  const nul = slice.indexOf(0x00);
  return slice.subarray(0, nul === -1 ? slice.length : nul).toString('ascii').trim();
}

export function parseHidAngleReply(frame) {
  if (!frame || frame.length < HID_CONSTANTS.PAYLOAD_OFFSET + 2) {
    throw new Error('HID 0x11 reply too short');
  }
  if (frame[1] !== HID_CONSTANTS.CMD_READ_ANGLE) {
    throw new Error(`Unexpected HID reply command 0x${frame[1].toString(16)} for 0x11`);
  }
  const raw = frame[HID_CONSTANTS.PAYLOAD_OFFSET + 1] & 0x03;
  return {
    angleCode: raw,
    degrees: ANGLE_CODE_TO_DEGREES[raw] ?? 0,
    orientation: raw === 1 || raw === 3 ? 'portrait' : 'landscape',
  };
}
