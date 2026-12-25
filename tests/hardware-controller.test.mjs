import test from 'node:test';
import assert from 'node:assert/strict';

import { COLOR_PRESETS, VCP_CODES, POWER_MODES } from '../src/core/protocol-spec.mjs';
import { VirtualXeneonDevice } from '../src/core/virtual-xeneon-device.mjs';
import { HardwareController } from '../src/core/hardware-controller.mjs';

function createVirtualBridge(device) {
  return {
    mode: 'virtual',
    connected: true,
    async transactHid(frame) {
      return device.transactHid(frame);
    },
    async readVcp(code) {
      return device.readVcp(code);
    },
    async writeVcp(code, value, opts) {
      return device.writeVcp(code, value, opts);
    },
    async getCapabilities() {
      return device.getCapabilitiesString();
    },
    async probe() {
      return {
        hidConnected: true,
        ddcConnected: true,
        touchConnected: true,
        mode: 'virtual',
        serial: device.serial,
      };
    },
  };
}

test('HardwareController auto-promotes preset 0x14 -> 0x0B (user) before writing RGB gains or Kelvin', async () => {
  const dev = new VirtualXeneonDevice({ initialPreset: COLOR_PRESETS['7500k'] });
  const ctrl = new HardwareController({ bridge: createVirtualBridge(dev), keySpacingMs: 0 });

  const rgbRes = await ctrl.setSetting('red', 212);
  assert.equal(rgbRes.verified, true);
  assert.equal(rgbRes.promotedToUserPreset, true);
  assert.equal(dev.readVcp(VCP_CODES.COLOR_PRESET).current, COLOR_PRESETS.user);
  assert.equal(rgbRes.readback, 212);

  // Switch back to 9300K and apply Kelvin
  await ctrl.setSetting('preset', '9300k');
  assert.equal(dev.readVcp(VCP_CODES.COLOR_PRESET).current, COLOR_PRESETS['9300k']);
  const kRes = await ctrl.setKelvin(3500);
  assert.equal(dev.readVcp(VCP_CODES.COLOR_PRESET).current, COLOR_PRESETS.user);
  assert.equal(kRes.gains.red, 255);
  assert.ok(kRes.gains.blue < kRes.gains.green);
  const status = await ctrl.getStatus();
  assert.equal(status.readable.red, kRes.gains.red);
  assert.equal(status.readable.green, kRes.gains.green);
  assert.equal(status.readable.blue, kRes.gains.blue);
});

test('HardwareController sets all 10 hidden OSD-only settings accurately on VirtualXeneonDevice', async () => {
  const dev = new VirtualXeneonDevice();
  const ctrl = new HardwareController({ bridge: createVirtualBridge(dev), keySpacingMs: 0 });

  await ctrl.setSetting('overdrive', 'on');
  await ctrl.setSetting('low-blue-light', 7);
  await ctrl.setSetting('aspect', '16:9');
  await ctrl.setSetting('rotate', '180');
  await ctrl.setSetting('volume', 35);
  await ctrl.setSetting('mute', 'on');
  await ctrl.setSetting('audio-source', 'analog');
  await ctrl.setSetting('saturation', 62);
  await ctrl.setSetting('dcr', 'on');
  await ctrl.setSetting('effect', 'vivid');

  const snap = dev.getInternalSnapshot().menuValues;
  assert.equal(snap.overdrive, 'on');
  assert.equal(snap['low-blue-light'], 7);
  assert.equal(snap.aspect, '16:9');
  assert.equal(snap.rotate, '180');
  assert.equal(snap.volume, 35);
  assert.equal(snap.mute, 'on');
  assert.equal(snap['audio-source'], 'analog');
  assert.equal(snap.saturation, 62);
  assert.equal(snap.dcr, 'on');
  assert.equal(snap.effect, 'vivid');
  assert.equal(dev.resetCount, 0);
});

test('HardwareController collateral check detects and restores readable setting drift after a dropped OSD key', async () => {
  const dev = new VirtualXeneonDevice({ sharpness: 2, brightness: 50, contrast: 50 });
  const ctrl = new HardwareController({ bridge: createVirtualBridge(dev), keySpacingMs: 0 });

  // Inject a dropped key right during an effect edit (which navigates Picture page)
  dev.dropNextOsdKey = true;
  const origTransact = dev.transactHid.bind(dev);
  let writeCount = 0;
  dev.transactHid = (frame) => {
    if (frame[1] === 0x0f && frame[6] === 0x01) {
      writeCount += 1;
      // Drop one 'right' key inside Picture entries so it lands on Sharpness instead of Effect
      if (writeCount === 6) {
        dev.dropNextOsdKey = true;
      }
    }
    return origTransact(frame);
  };

  const res = await ctrl.setSetting('effect', 'game');
  assert.equal(res.collateralChecked, true);
  // Sharpness must remain restored to original 2 even if a dropped key modified it
  assert.equal(dev.readVcp(VCP_CODES.SHARPNESS).current, 2);
  assert.equal(dev.resetCount, 0);
});

test('HardwareController serializes concurrent writes and handles DPMS blank/unblank + idle auto-dim', async () => {
  const dev = new VirtualXeneonDevice({ backlight: 85, brightness: 60 });
  const ctrl = new HardwareController({ bridge: createVirtualBridge(dev), keySpacingMs: 0 });

  const results = await Promise.all([
    ctrl.setSetting('backlight', 70),
    ctrl.setSetting('contrast', 64),
    ctrl.setSetting('brightness', 42),
    ctrl.setSetting('sharpness', 4),
  ]);
  assert.ok(results.every((r) => r.verified));
  assert.equal(dev.backlight, 70);
  assert.equal(dev.contrast, 64);
  assert.equal(dev.brightness, 42);
  assert.equal(dev.sharpness, 4);

  await ctrl.blank();
  assert.equal(dev.readVcp(VCP_CODES.POWER_MODE).current, POWER_MODES.standby);
  await ctrl.unblank();
  assert.equal(dev.readVcp(VCP_CODES.POWER_MODE).current, POWER_MODES.on);

  // Idle auto-dim policy
  ctrl.setIdlePolicy({ dimAfterSec: 60, dimBacklight: 12, blankAfterSec: 300 });
  const dimStep = await ctrl.onActivity(65000);
  assert.equal(dimStep.action, 'dimmed');
  assert.equal(dev.backlight, 12);

  const blankStep = await ctrl.onActivity(310000);
  assert.equal(blankStep.action, 'blanked');
  assert.equal(dev.readVcp(VCP_CODES.POWER_MODE).current, POWER_MODES.standby);

  const wakeStep = await ctrl.onActivity(100);
  assert.equal(wakeStep.action, 'restored');
  assert.equal(dev.readVcp(VCP_CODES.POWER_MODE).current, POWER_MODES.on);
  assert.equal(dev.backlight, 70);
});
