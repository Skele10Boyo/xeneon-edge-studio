import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

import { VirtualXeneonDevice } from '../src/core/virtual-xeneon-device.mjs';
import { HardwareController } from '../src/core/hardware-controller.mjs';
import { PresetEngine } from '../src/core/preset-engine.mjs';
import { HealthMonitor } from '../src/core/health-monitor.mjs';
import { parseIcsCalendar } from '../src/core/integrations.mjs';
import { CustomWidgetLoader } from '../src/core/custom-widget-loader.mjs';
import { MacroRunner } from '../src/core/macro-runner.mjs';
import { computeObsAuthToken } from '../src/core/obs-client.mjs';

function makeVirtCtrl(dev) {
  return new HardwareController({
    keySpacingMs: 0,
    bridge: {
      mode: 'virtual',
      async transactHid(f) { return dev.transactHid(f); },
      async readVcp(c) { return dev.readVcp(c); },
      async writeVcp(c, v, o) { return dev.writeVcp(c, v, o); },
      async getCapabilities() { return dev.getCapabilitiesString(); },
      async probe() { return { hidConnected: true, ddcConnected: true, touchConnected: true, mode: 'virtual' }; },
    },
  });
}

test('PresetEngine applies presets atomically and rolls back hardware on mid-apply failure', async () => {
  const dev = new VirtualXeneonDevice({ backlight: 80, contrast: 50, brightness: 50 });
  const hw = makeVirtCtrl(dev);
  const engine = new PresetEngine({ hardwareController: hw });

  const applied = await engine.applyPreset('competitive-gaming', { source: 'manual' });
  assert.equal(applied.ok, true);
  assert.equal(engine.activePresetName, 'competitive-gaming');
  assert.equal(dev.backlight, 95);
  assert.equal(dev.menuValues.overdrive, 'on');

  // Inject failure during contrast write of cinema-stealth
  dev.onWriteFault = ({ code }) => {
    if (code === 0x12) throw new Error('Simulated DDC bus glitch');
  };
  await assert.rejects(() => engine.applyPreset('cinema-stealth'), /DDC bus glitch/);
  dev.onWriteFault = null;
  // Rollback restored backlight to competitive-gaming value (95)
  assert.equal(dev.backlight, 95);
});

test('PresetEngine foreground auto-switch respects manual override until active app changes', async () => {
  const dev = new VirtualXeneonDevice();
  const hw = makeVirtCtrl(dev);
  const engine = new PresetEngine({ hardwareController: hw });

  const r1 = await engine.evaluateForegroundRule('cs2.exe');
  assert.equal(r1.switched, true);
  assert.equal(engine.activePresetName, 'competitive-gaming');

  // User manually switches to deep-work while cs2.exe is still focused
  await engine.applyPreset('deep-work', { source: 'manual' });
  const r2 = await engine.evaluateForegroundRule('cs2.exe');
  assert.equal(r2.switched, false);
  assert.equal(engine.activePresetName, 'deep-work');

  // Switching foreground to Sonora.exe resumes auto-switch cleanly
  const r3 = await engine.evaluateForegroundRule('Sonora.exe');
  assert.equal(r3.switched, true);
  assert.equal(engine.activePresetName, 'sonora-companion');

  // Circadian helper
  assert.equal(engine.evaluateCircadianSchedule(new Date('2026-12-25T23:30:00')), 'cinema-stealth');
});

test('HealthMonitor scores vitals 0-100, triggers cooldown-guarded alerts, and exports HTML/Markdown/JSON reports', () => {
  const hm = new HealthMonitor({ historyCapacity: 100 });

  const healthy = hm.ingest({
    timestamp: 1000,
    cpu: { loadPct: 22, tempC: 48, freqGhz: 4.9 },
    memory: { usedPct: 38, usedGb: 12.2, totalGb: 32 },
    gpus: [{ name: 'RTX 4090', loadPct: 18, tempC: 45, powerW: 65, vramUsedMb: 3200, vramTotalMb: 24576 }],
    disks: [{ model: 'NVMe 990 Pro', healthStatus: 'Healthy', sizeGb: 2000, freePct: 68, tempC: 36, wearPct: 2, readErrors: 0 }],
    network: { rxKbps: 1200, txKbps: 300, gatewayMs: 0.7, cloudflareMs: 11.2, jitterMs: 1.0, lossPct: 0 },
  });
  assert.ok(healthy.score >= 92, `Expected healthy score >=92, got ${healthy.score}`);
  assert.equal(healthy.alerts.length, 0);

  const degraded = hm.ingest({
    timestamp: 2000,
    cpu: { loadPct: 98, tempC: 94, freqGhz: 4.1 },
    memory: { usedPct: 94, usedGb: 30.1, totalGb: 32 },
    gpus: [{ name: 'RTX 4090', loadPct: 99, tempC: 89, powerW: 440, vramUsedMb: 23000, vramTotalMb: 24576 }],
    disks: [{ model: 'Old SSD', healthStatus: 'Warning', sizeGb: 1000, freePct: 5, tempC: 69, wearPct: 84, readErrors: 12 }],
    network: { rxKbps: 400, txKbps: 90, gatewayMs: 8.5, cloudflareMs: 140, jitterMs: 38, lossPct: 12 },
  });
  assert.ok(degraded.score < 50, `Expected degraded score <50, got ${degraded.score}`);
  assert.ok(degraded.alerts.length >= 3);

  // Cooldown suppresses duplicate alert within cooldown window
  const repeat = hm.ingest({
    timestamp: 3000,
    cpu: { loadPct: 98, tempC: 94, freqGhz: 4.1 },
    memory: { usedPct: 94, usedGb: 30.1, totalGb: 32 },
    gpus: [{ name: 'RTX 4090', loadPct: 99, tempC: 89, powerW: 440, vramUsedMb: 23000, vramTotalMb: 24576 }],
    disks: [{ model: 'Old SSD', healthStatus: 'Warning', sizeGb: 1000, freePct: 5, tempC: 69, wearPct: 84, readErrors: 12 }],
    network: { rxKbps: 400, txKbps: 90, gatewayMs: 8.5, cloudflareMs: 140, jitterMs: 38, lossPct: 12 },
  });
  assert.equal(repeat.newAlerts.length, 0);

  const html = hm.generateHealthReport({ format: 'html' });
  assert.ok(html.includes('<!DOCTYPE html>') && html.includes('<svg') && html.includes('Old SSD'));
  const md = hm.generateHealthReport({ format: 'markdown' });
  assert.ok(md.includes('# Xeneon Sovereign PC Health Report') && md.includes('Old SSD'));
  const json = JSON.parse(hm.generateHealthReport({ format: 'json' }));
  assert.ok(typeof json.summary.score === 'number' && json.summary.recommendations.length > 0);
});

test('parseIcsCalendar extracts upcoming meetings, OBS auth matches spec, and CustomWidgetLoader injects .icuewidget shim', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'SUMMARY:Audio Mastering Review',
    'DTSTART:20261225T233000Z',
    'DTEND:20261226T000000Z',
    'LOCATION:Studio B',
    'END:VEVENT',
    'BEGIN:VEVENT',
    'SUMMARY:Past Event',
    'DTSTART:20261220T120000Z',
    'DTEND:20261220T130000Z',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  const events = parseIcsCalendar(ics, new Date('2026-12-25T23:00:00Z'));
  assert.equal(events.length, 1);
  assert.equal(events[0].summary, 'Audio Mastering Review');
  assert.equal(events[0].startsInMinutes, 30);

  // OBS v5 SHA-256 challenge-response token check
  const auth = computeObsAuthToken('supersecret', 'salt123', 'challenge456');
  assert.ok(typeof auth === 'string' && auth.length === 44);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xeneon-widgets-'));
  try {
    const loader = new CustomWidgetLoader({ dataDir: tmpDir });
    const created = loader.createWidget({
      id: 'my-icue-widget',
      name: 'Imported Telemetry Tile',
      type: 'icuewidget',
      html: '<div id="out">hello</div>',
    });
    assert.equal(created.id, 'my-icue-widget');
    const rendered = loader.getRenderedHtml('my-icue-widget');
    assert.ok(rendered.includes('window.icue'));
    assert.ok(rendered.includes('window.xeneonWidget'));
    assert.ok(rendered.includes('<div id="out">hello</div>'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const macros = new MacroRunner();
  assert.ok(macros.getPages().length >= 1);
});
