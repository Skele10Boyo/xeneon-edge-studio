import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  validateNoSonoraCollision,
  computeSplitStripLayout,
  SonoraCoexistenceManager,
  APP_DEFAULTS,
} from '../src/core/sonora-coexistence.mjs';
import { PlatformBridge } from '../src/core/win-bridge.mjs';

test('Sonora coexistence enforces non-colliding port, hotkeys, and exact split-strip bounds', () => {
  assert.equal(validateNoSonoraCollision({ port: APP_DEFAULTS.port, hotkeys: APP_DEFAULTS.hotkeys }).ok, true);
  assert.equal(validateNoSonoraCollision({ port: 3000, hotkeys: {} }).ok, false);
  assert.equal(validateNoSonoraCollision({ port: 47890, hotkeys: { a: 'Ctrl+Shift+G' } }).ok, false);

  const left = computeSplitStripLayout({ x: 1920, y: 0, width: 2560, height: 720 }, 'left-dock');
  assert.deepEqual(left.cockpit, { x: 1920, y: 0, width: 1280, height: 720 });
  assert.deepEqual(left.companion, { x: 3200, y: 0, width: 1280, height: 720 });

  const right = computeSplitStripLayout({ x: 0, y: 0, width: 2560, height: 720 }, 'right-dock');
  assert.deepEqual(right.cockpit, { x: 1280, y: 0, width: 1280, height: 720 });
  assert.deepEqual(right.companion, { x: 0, y: 0, width: 1280, height: 720 });

  const ribbon = computeSplitStripLayout({ x: 0, y: 0, width: 2560, height: 720 }, 'ribbon');
  assert.equal(ribbon.cockpit.height, 120);
  assert.equal(ribbon.companion.height, 600);
});

test('PlatformBridge collects live host telemetry and win-xeneon-daemon.ps1 covers required RPC methods without touching SetDefaultEndpoint', async () => {
  const bridge = new PlatformBridge();
  try {
    await bridge.init();
    const snap = await bridge.collectTelemetry();
    assert.ok(snap.cpu.cores >= 1);
    assert.ok(snap.memory.totalGb > 0);
    assert.ok(Array.isArray(snap.disks) && snap.disks.length >= 1);
    assert.ok(Array.isArray(snap.gpus), 'gpus is always an array (empty when no real GPU sensor)');

    const mgr = new SonoraCoexistenceManager({ bridge });
    mgr.updateFromTelemetry(snap);
    assert.equal(mgr.getStatus().audioRoutingTouched, false);
    const docked = await mgr.snapSonoraBesideCockpit('left-dock');
    assert.equal(typeof docked.snapResult.ok, 'boolean');
    if (!bridge.nativeHost) assert.equal(docked.snapResult.ok, true);
    assert.equal(docked.layout.companion.width, 1280);
  } finally {
    await bridge.shutdown();
  }

  const ps1Path = path.resolve('src/native/win-xeneon-daemon.ps1');
  const ps1 = fs.readFileSync(ps1Path, 'utf8');
  for (const method of [
    'hid_probe', 'hid_transact', 'ddc_read', 'ddc_write', 'ddc_capabilities',
    'touch_set_noactivate', 'touch_set_cursor_guard', 'touch_inspect_digimon',
    'display_set_rotation', 'window_snap_external', 'audio_get_sessions',
    'audio_set_master_volume', 'audio_toggle_mic_mute', 'telemetry_snapshot', 'media_artwork', 'media_now_playing',
  ]) {
    assert.ok(ps1.includes(`'${method}'`), `Expected RPC method ${method} in win-xeneon-daemon.ps1`);
  }
  const ps1Code = ps1.replace(/<#[\s\S]*?#>/g, '').replace(/\/\/.*$/gm, '');
  assert.ok(!ps1Code.includes('SetDefaultEndpoint'), 'Daemon MUST NEVER change default Windows audio endpoint');
  assert.ok(ps1.includes('0xFF515700'), 'Daemon must filter touch-injected signature 0xFF515700');
  assert.ok(ps1.includes('WS_EX_NOACTIVATE'), 'Daemon must support WS_EX_NOACTIVATE non-activating window');

  // Verify PowerShell C# braces are balanced
  const openBraces = (ps1.match(/\{/g) || []).length;
  const closeBraces = (ps1.match(/\}/g) || []).length;
  assert.equal(openBraces, closeBraces, 'Balanced braces in win-xeneon-daemon.ps1');
});
