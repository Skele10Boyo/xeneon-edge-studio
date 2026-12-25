import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HID_CONSTANTS,
  VCP_CODES,
  COLOR_PRESETS,
  READABLE_SETTINGS,
  MENU_ONLY_SETTINGS,
  FORBIDDEN_VCP_CODES,
} from '../src/core/protocol-spec.mjs';
import {
  SafetyRefusedError,
  buildHidReadFrame,
  buildHidWriteFrame,
  validateHidFrame,
  validateVcpWrite,
  parseHidParamsReply,
  parseHidFirmwareReply,
  parseHidAngleReply,
} from '../src/core/frame-gate.mjs';
import { kelvinToRgbGains, estimateKelvinFromRgb } from '../src/core/kelvin-rgb.mjs';
import { VirtualXeneonDevice } from '../src/core/virtual-xeneon-device.mjs';

test('protocol-spec exposes verified Corsair Xeneon Edge constants', () => {
  assert.equal(HID_CONSTANTS.VENDOR_ID, 0x1b1c);
  assert.equal(HID_CONSTANTS.PRODUCT_ID, 0x1d0d);
  assert.equal(HID_CONSTANTS.TOUCH_VENDOR_ID, 0x27c0);
  assert.equal(HID_CONSTANTS.TOUCH_PRODUCT_ID, 0x0859);
  assert.equal(HID_CONSTANTS.REPORT_SIZE, 64);
  assert.equal(HID_CONSTANTS.REPORT_ID, 0x01);
  assert.equal(HID_CONSTANTS.READ_TIMEOUT_MS, 3000);
  assert.equal(HID_CONSTANTS.KEY_SPACING_MS, 150);
  assert.equal(COLOR_PRESETS.user, 0x0b);
  assert.equal(VCP_CODES.BACKLIGHT, 0x10);
  assert.equal(VCP_CODES.CONTRAST, 0x12);
  assert.equal(VCP_CODES.COLOR_PRESET, 0x14);
  assert.equal(VCP_CODES.SHARPNESS, 0x87);
  assert.equal(VCP_CODES.OSD_LANGUAGE, 0xcc);
  assert.equal(VCP_CODES.POWER_MODE, 0xd6);
  assert.equal(READABLE_SETTINGS.sharpness.max, 4);
  assert.equal(MENU_ONLY_SETTINGS.length, 10);
  for (const resetCode of [0x04, 0x05, 0x06, 0x08, 0x0a, 0x60]) {
    assert.ok(FORBIDDEN_VCP_CODES.has(resetCode), `Expected VCP 0x${resetCode.toString(16)} to be forbidden`);
  }
});

test('buildHidReadFrame creates exact 64-byte frames for 0x09, 0x0E, 0x11', () => {
  for (const cmd of [0x09, 0x0e, 0x11]) {
    const frame = buildHidReadFrame(cmd);
    assert.equal(frame.length, 64);
    assert.equal(frame[0], 0x01);
    assert.equal(frame[1], cmd);
    for (let i = 2; i < 64; i++) assert.equal(frame[i], 0x00);
    assert.equal(validateHidFrame(frame).allowed, true);
  }
});

test('buildHidWriteFrame creates exact 64-byte frames for OSD keys, sliders, and RGB gains', () => {
  // Group 0x01: OSD keys 0x00..0x03 with value 0x00
  for (const keySel of [0x00, 0x01, 0x02, 0x03]) {
    const f = buildHidWriteFrame(0x01, keySel, 0x00);
    assert.equal(f.length, 64);
    assert.deepEqual([...f.subarray(0, 9)], [0x01, 0x0f, 0, 0, 0, 0, 0x01, keySel, 0x00]);
    assert.equal(validateHidFrame(f).allowed, true);
  }
  // Group 0x02: Sliders 0x00..0x02, 0..100
  for (const sel of [0x00, 0x01, 0x02]) {
    for (const v of [0, 50, 100]) {
      const f = buildHidWriteFrame(0x02, sel, v);
      assert.deepEqual([...f.subarray(0, 9)], [0x01, 0x0f, 0, 0, 0, 0, 0x02, sel, v]);
      assert.equal(validateHidFrame(f).allowed, true);
    }
  }
  // Group 0x03: RGB gains 0x01..0x03, 0..255
  for (const sel of [0x01, 0x02, 0x03]) {
    for (const v of [0, 128, 255]) {
      const f = buildHidWriteFrame(0x03, sel, v);
      assert.deepEqual([...f.subarray(0, 9)], [0x01, 0x0f, 0, 0, 0, 0, 0x03, sel, v]);
      assert.equal(validateHidFrame(f).allowed, true);
    }
  }
});

test('frame-gate strictly refuses out-of-range sliders, unknown HID commands, and forbidden VCP writes', () => {
  assert.throws(() => buildHidWriteFrame(0x02, 0x02, 101), SafetyRefusedError);
  assert.throws(() => buildHidWriteFrame(0x01, 0x04, 0x00), SafetyRefusedError);
  assert.throws(() => buildHidWriteFrame(0x01, 0x00, 0x01), SafetyRefusedError);
  assert.throws(() => buildHidWriteFrame(0x03, 0x00, 100), SafetyRefusedError);
  assert.throws(() => buildHidWriteFrame(0x03, 0x01, 256), SafetyRefusedError);
  assert.throws(() => buildHidReadFrame(0xff), SafetyRefusedError);

  const firmwareFlashFrame = Buffer.alloc(64);
  firmwareFlashFrame[0] = 0x01;
  firmwareFlashFrame[1] = 0xfe;
  assert.equal(validateHidFrame(firmwareFlashFrame).allowed, false);

  const nonZeroTail = Buffer.from(buildHidWriteFrame(0x02, 0x02, 50));
  nonZeroTail[63] = 0x01;
  assert.equal(validateHidFrame(nonZeroTail).allowed, false);

  for (const code of [0x04, 0x05, 0x06, 0x08, 0x0a]) {
    assert.throws(() => validateVcpWrite(code, 1), SafetyRefusedError);
  }
  assert.throws(() => validateVcpWrite(0x60, 0x0f), SafetyRefusedError);
  assert.doesNotThrow(() => validateVcpWrite(0x60, 0x0f, { allowInputSwitch: true }));
  assert.throws(() => validateVcpWrite(0x87, 5), SafetyRefusedError);
  assert.throws(() => validateVcpWrite(0x10, 101), SafetyRefusedError);
  assert.throws(() => validateVcpWrite(0xd6, 0x02), SafetyRefusedError);
  assert.doesNotThrow(() => validateVcpWrite(0xd6, 0x01));
  assert.doesNotThrow(() => validateVcpWrite(0xd6, 0x04));
});

test('kelvinToRgbGains produces smooth Planckian white balance gains', () => {
  const neutral = kelvinToRgbGains(6500);
  assert.deepEqual(neutral, { red: 255, green: 255, blue: 255 });

  const warm = kelvinToRgbGains(3200);
  assert.equal(warm.red, 255);
  assert.ok(warm.green < warm.red && warm.blue < warm.green);

  const cool = kelvinToRgbGains(9300);
  assert.equal(cool.blue, 255);
  assert.ok(cool.red < cool.green && cool.green <= cool.blue);

  const roundTripWarm = estimateKelvinFromRgb(warm);
  assert.ok(Math.abs(roundTripWarm - 3200) <= 600, `Expected ~3200K, got ${roundTripWarm}`);
  const roundTripNeutral = estimateKelvinFromRgb(neutral);
  assert.ok(Math.abs(roundTripNeutral - 6500) <= 400, `Expected ~6500K, got ${roundTripNeutral}`);
});

test('VirtualXeneonDevice emulates firmware 20250714V1 HID, DDC/CI, angle, and User preset RGB semantics', () => {
  const dev = new VirtualXeneonDevice({ initialPreset: COLOR_PRESETS['7500k'] });
  assert.equal(parseHidFirmwareReply(dev.transactHid(buildHidReadFrame(0x09))), '20250714V1');

  const initialAngle = parseHidAngleReply(dev.transactHid(buildHidReadFrame(0x11)));
  assert.equal(initialAngle.angleCode, 0);
  assert.equal(initialAngle.degrees, 0);
  dev.setSimulatedAngle(2);
  assert.equal(parseHidAngleReply(dev.transactHid(buildHidReadFrame(0x11))).degrees, 180);

  // Under fixed preset 7500K (0x06), writing RGB over HID does NOT overwrite stored user gains
  const beforeUser = dev.getInternalSnapshot().storedUserGains;
  dev.transactHid(buildHidWriteFrame(0x03, 0x01, 200));
  const afterFixedWrite = parseHidParamsReply(dev.transactHid(buildHidReadFrame(0x0e)));
  assert.notEqual(afterFixedWrite.red, 200);
  assert.deepEqual(dev.getInternalSnapshot().storedUserGains, beforeUser);

  // Switching VCP 0x14 to User (0x0B) unlocks lossless RGB gain writes
  dev.writeVcp(VCP_CODES.COLOR_PRESET, COLOR_PRESETS.user);
  dev.transactHid(buildHidWriteFrame(0x03, 0x01, 200));
  dev.transactHid(buildHidWriteFrame(0x03, 0x02, 185));
  dev.transactHid(buildHidWriteFrame(0x03, 0x03, 140));
  const afterUserWrite = parseHidParamsReply(dev.transactHid(buildHidReadFrame(0x0e)));
  assert.equal(afterUserWrite.red, 200);
  assert.equal(afterUserWrite.green, 185);
  assert.equal(afterUserWrite.blue, 140);

  // HID-only brightness changes without touching VCP 0x10 backlight
  const prevBacklight = dev.readVcp(VCP_CODES.BACKLIGHT).current;
  dev.transactHid(buildHidWriteFrame(0x02, 0x02, 37));
  assert.equal(parseHidParamsReply(dev.transactHid(buildHidReadFrame(0x0e))).brightness, 37);
  assert.equal(dev.readVcp(VCP_CODES.BACKLIGHT).current, prevBacklight);

  // VCP sharpness and power mode
  dev.writeVcp(VCP_CODES.SHARPNESS, 3);
  assert.equal(dev.readVcp(VCP_CODES.SHARPNESS).current, 3);
  dev.writeVcp(VCP_CODES.POWER_MODE, 0x04);
  assert.equal(dev.readVcp(VCP_CODES.POWER_MODE).current, 0x04);
  dev.writeVcp(VCP_CODES.POWER_MODE, 0x01);
  assert.equal(dev.readVcp(VCP_CODES.POWER_MODE).current, 0x01);
});
