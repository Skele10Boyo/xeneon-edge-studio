import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { HardwareController } from '../src/core/hardware-controller.mjs';
import { VirtualXeneonDevice } from '../src/core/virtual-xeneon-device.mjs';
import { COLOR_PRESETS, HID_CONSTANTS } from '../src/core/protocol-spec.mjs';
import { computeCircadianTarget, CircadianController } from '../src/core/circadian.mjs';
import { BACKUP_SCHEMA } from '../src/core/backup-bundle.mjs';
import { createXeneonServer } from '../src/server/api-server.mjs';
import { WIDGET_CATALOG } from '../src/renderer/widgets.mjs';

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(import.meta.dirname, '..');
const DAEMON_PATH = path.join(ROOT, 'src', 'native', 'win-xeneon-daemon.ps1');

function findRoslyn() {
  const dotnet = '/usr/lib/dotnet/dotnet';
  if (!fs.existsSync(dotnet)) return null;
  const sdkRoot = '/usr/lib/dotnet/sdk';
  if (!fs.existsSync(sdkRoot)) return null;
  const sdks = fs.readdirSync(sdkRoot).sort().reverse();
  let csc = null;
  for (const sdk of sdks) {
    const candidate = path.join(sdkRoot, sdk, 'Roslyn', 'bincore', 'csc.dll');
    if (fs.existsSync(candidate)) { csc = candidate; break; }
  }
  if (!csc) return null;
  const rtRoot = '/usr/lib/dotnet/shared/Microsoft.NETCore.App';
  if (!fs.existsSync(rtRoot)) return null;
  const rts = fs.readdirSync(rtRoot).sort().reverse();
  const rtDir = path.join(rtRoot, rts[0]);
  const refs = fs.readdirSync(rtDir)
    .filter((f) => /^(System.*\.dll|mscorlib\.dll|Microsoft\.Win32.*\.dll)$/.test(f))
    .map((f) => path.join(rtDir, f));
  return { dotnet, csc, refs };
}

test('v1.4.0 daemon contains zero-WMI native telemetry, SafeRelease, micMuted, and compiles under C# 5.0', () => {
  const ps1 = fs.readFileSync(DAEMON_PATH, 'utf8');
  for (const sym of ['GetSystemTimes', 'GlobalMemoryStatusEx', 'QueryFullProcessImageName', 'SafeRelease', 'GetMicMuted']) {
    assert.ok(ps1.includes(sym), `missing ${sym} in win-xeneon-daemon.ps1`);
  }
  assert.ok(!ps1.includes('Marshal.PtrToStructure('), 'daemon mouse hook should be zero-alloc without Marshal.PtrToStructure(');

  const match = ps1.match(/\$CSharpBridge\s*=\s*@'\r?\n([\s\S]*?)\r?\n'@/);
  assert.ok(match, 'could not extract $CSharpBridge from win-xeneon-daemon.ps1');

  const roslyn = findRoslyn();
  if (!roslyn) return; // Gracefully skip when dotnet Roslyn is absent

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-roslyn-'));
  try {
    const csFile = path.join(tmpDir, 'bridge.cs');
    const outDll = path.join(tmpDir, 'bridge.dll');
    fs.writeFileSync(csFile, match[1], 'utf8');
    const args = [
      roslyn.csc,
      '-nologo',
      '-target:library',
      '-langversion:5',
      `-out:${outDll}`,
      ...roslyn.refs.map((r) => `-r:${r}`),
      csFile,
    ];
    const res = spawnSync(roslyn.dotnet, args, { encoding: 'utf8' });
    assert.equal(res.status, 0, `Roslyn C# 5.0 compile failed:\n${res.stdout}\n${res.stderr}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('HardwareController caches readable status, targets single-channel readbacks, and supports setRotation', async () => {
  const dev = new VirtualXeneonDevice({ initialPreset: COLOR_PRESETS.user });
  const counts = { readVcp: 0, writeVcp: 0, transactHid: 0, readParams: 0, setRot: 0 };
  const bridge = {
    mode: 'virtual',
    connected: true,
    async probe() {
      return { mode: 'virtual', hidConnected: true, ddcConnected: true, touchConnected: true, serial: dev.serial };
    },
    async readVcp(code) {
      counts.readVcp += 1;
      return dev.readVcp(code);
    },
    async writeVcp(code, value, opts) {
      counts.writeVcp += 1;
      return dev.writeVcp(code, value, opts);
    },
    async transactHid(frame) {
      counts.transactHid += 1;
      if (frame[1] === HID_CONSTANTS.CMD_READ_PARAMS) counts.readParams += 1;
      return dev.transactHid(frame);
    },
    async getCapabilities() {
      return dev.getCapabilitiesString();
    },
    async setDisplayRotation(deg) {
      counts.setRot += 1;
      return { ok: true, degrees: deg };
    },
  };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-hw-cache-'));
  try {
    const hw = new HardwareController({ bridge, dataDir: tmpDir, statusCacheTtlMs: 5000, ddcSpacingMs: 0 });
    const s1 = await hw.getStatus();
    assert.equal(typeof s1.readable.backlight, 'number');
    assert.equal(counts.readVcp, 9);

    // Cached hit should not re-read VCP
    counts.readVcp = 0;
    await hw.getStatus();
    assert.equal(counts.readVcp, 0);

    // setSetting('backlight', 65) + getStatus() -> 1 writeVcp + 1 readVcp targeted readback
    counts.readVcp = 0;
    counts.writeVcp = 0;
    await hw.setSetting('backlight', 65);
    const s2 = await hw.getStatus();
    assert.equal(s2.readable.backlight, 65);
    assert.equal(counts.writeVcp, 1);
    assert.equal(counts.readVcp, 1);

    // Already on User preset -> setKelvin(4200) + getStatus() -> 0 readVcp + 1 CMD_READ_PARAMS HID readback
    counts.readVcp = 0;
    counts.readParams = 0;
    await hw.setKelvin(4200);
    await hw.getStatus();
    assert.equal(counts.readVcp, 0);
    assert.equal(counts.readParams, 1);

    // Force refresh reads all 9 VCP codes
    counts.readVcp = 0;
    await hw.getStatus({ force: true });
    assert.equal(counts.readVcp, 9);

    // setRotation validates and remembers 0/180
    await hw.setRotation(180);
    assert.equal(hw.remembered.rotate, '180');
    assert.equal(counts.setRot, 1);
    await assert.rejects(() => hw.setRotation(45));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('CircadianController computes smooth phases and enforces hysteresis', async () => {
  const cfg = { enabled: true, dayKelvin: 6500, nightKelvin: 3500, adjustBacklight: true, dayBacklight: 80, nightBacklight: 20, transitionMin: 60 };
  const sunriseIso = '2027-01-01T07:00';
  const sunsetIso = '2027-01-01T19:00';

  const night = computeCircadianTarget(cfg, { now: new Date('2027-01-01T02:00:00'), sunriseIso, sunsetIso });
  assert.equal(night.phase, 'night');
  assert.equal(night.kelvin, 3500);
  assert.equal(night.backlight, 20);

  const rise = computeCircadianTarget(cfg, { now: new Date('2027-01-01T07:00:00'), sunriseIso, sunsetIso });
  assert.equal(rise.phase, 'sunrise');
  assert.equal(rise.kelvin, 5000);
  assert.equal(rise.backlight, 50);

  const day = computeCircadianTarget(cfg, { now: new Date('2027-01-01T13:00:00'), sunriseIso, sunsetIso });
  assert.equal(day.phase, 'day');
  assert.equal(day.kelvin, 6500);
  assert.equal(day.backlight, 80);

  const set = computeCircadianTarget(cfg, { now: new Date('2027-01-01T19:00:00'), sunriseIso, sunsetIso });
  assert.equal(set.phase, 'sunset');
  assert.equal(set.kelvin, 5000);

  // Hysteresis check
  const calls = [];
  const hw = {
    async setKelvin(k) { calls.push(['kelvin', k]); },
    async setSetting(s, v) { calls.push([s, v]); },
  };
  const ctrl = new CircadianController();
  const r1 = await ctrl.applyIfDue({ config: cfg, now: new Date('2027-01-01T13:00:00'), sunriseIso, sunsetIso, hw });
  assert.equal(r1.applied, true);
  assert.equal(calls.length, 2);

  calls.length = 0;
  const r2 = await ctrl.applyIfDue({ config: cfg, now: new Date('2027-01-01T13:05:00'), sunriseIso, sunsetIso, hw });
  assert.equal(r2.applied, false);
  assert.equal(r2.reason, 'within-threshold');
  assert.equal(calls.length, 0);
});

test('v1.4.0 catalog has 35 widgets and server routes cover circadian, backup, diagnostics, peaks, audio WS, ETag, power-state, and CLI', async () => {
  assert.equal(WIDGET_CATALOG.length, 35);
  assert.ok(WIDGET_CATALOG.some((w) => w.id === 'thermals-fans'));
  assert.ok(WIDGET_CATALOG.some((w) => w.id === 'win-quick-controls'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-v14-srv-'));
  const srv = await createXeneonServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir, forceVirtual: true, keySpacingMs: 0, backgroundJobs: false });
  const wsEvents = [];
  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  ws.addEventListener('message', (ev) => {
    try { wsEvents.push(JSON.parse(String(ev.data))); } catch {}
  });

  try {
    // Seed secret integrations
    const sRes = await fetch(`${srv.url}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        integrations: {
          homeAssistantUrl: 'http://ha.local:8123',
          homeAssistantToken: 'SUPER_SECRET_HA_TOKEN',
          obsPassword: 'SUPER_SECRET_OBS_PASSWORD',
          icsUrl: 'https://example.com/private-cal.ics',
          webhookUrl: 'https://discord.com/api/webhooks/123/secret',
          weatherCity: 'Portland',
        },
      }),
    });
    assert.equal(sRes.status, 200);

    // 1. Circadian GET/POST
    const cPost = await fetch(`${srv.url}/api/circadian`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, dayKelvin: 6200, nightKelvin: 3600, applyNow: true }),
    });
    const cJson = await cPost.json();
    assert.equal(cJson.ok, true);
    assert.equal(cJson.data.config.enabled, true);
    assert.equal(cJson.data.config.dayKelvin, 6200);
    const cGet = await (await fetch(`${srv.url}/api/circadian`)).json();
    assert.equal(cGet.data.config.nightKelvin, 3600);

    // 2. Backup export strips secrets
    const bRes = await fetch(`${srv.url}/api/backup`);
    assert.equal(bRes.status, 200);
    const bText = await bRes.text();
    assert.ok(!bText.includes('SUPER_SECRET_HA_TOKEN'));
    assert.ok(!bText.includes('SUPER_SECRET_OBS_PASSWORD'));
    assert.ok(!bText.includes('private-cal.ics'));
    assert.ok(!bText.includes('/webhooks/123/secret'));
    const bundle = JSON.parse(bText);
    assert.equal(bundle.schema, BACKUP_SCHEMA);

    // Restore invalid schema -> 400
    const badRes = await fetch(`${srv.url}/api/backup/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ schema: 'wrong-v0' }),
    });
    assert.equal(badRes.status, 400);

    // Modify city in bundle and restore -> local secrets remain set
    bundle.uiState.integrations.weatherCity = 'Vancouver';
    const rRes = await fetch(`${srv.url}/api/backup/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bundle),
    });
    assert.equal(rRes.status, 200);
    const afterSet = await (await fetch(`${srv.url}/api/settings`)).json();
    assert.equal(afterSet.data.integrations.weatherCity, 'Vancouver');
    assert.equal(afterSet.data.integrations.homeAssistantTokenSet, true);
    assert.equal(afterSet.data.integrations.obsPasswordSet, true);
    assert.equal(afterSet.data.integrations.icsUrlSet, true);
    assert.equal(afterSet.data.integrations.webhookUrlSet, true);

    // 3. Diagnostics leaks zero secrets
    const dRes = await fetch(`${srv.url}/api/diagnostics`);
    assert.equal(dRes.status, 200);
    const dText = await dRes.text();
    assert.ok(!dText.includes('SUPER_SECRET_HA_TOKEN'));
    assert.ok(!dText.includes('SUPER_SECRET_OBS_PASSWORD'));
    const dJson = JSON.parse(dText);
    assert.ok(dJson.data.memory.rssMb > 0);
    assert.ok(dJson.data.daemon.mode);

    // 4. Health reset-peaks
    const pRes = await (await fetch(`${srv.url}/api/health/reset-peaks`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
    assert.equal(pRes.ok, true);
    assert.ok('cpuTempC' in pRes.data.peaks);

    // 5. Audio POST broadcasts { type: 'audio' } over WS
    wsEvents.length = 0;
    const aRes = await (await fetch(`${srv.url}/api/audio`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'mic-mute' }),
    })).json();
    assert.equal(aRes.ok, true);
    assert.ok(aRes.data.audio);
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(wsEvents.some((e) => e.type === 'audio'), 'expected WS audio event broadcast');

    // 6. Static asset ETag / 304
    const css1 = await fetch(`${srv.url}/styles.css`);
    assert.equal(css1.status, 200);
    const etag = css1.headers.get('etag');
    assert.ok(etag, 'expected ETag header on styles.css');
    assert.equal(css1.headers.get('cache-control'), 'no-cache');
    const css2 = await fetch(`${srv.url}/styles.css`, { headers: { 'If-None-Match': etag } });
    assert.equal(css2.status, 304);

    // 7. Adaptive power state
    const pwRes = await (await fetch(`${srv.url}/api/system/power-state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ suspended: true }),
    })).json();
    assert.equal(pwRes.data.suspended, true);
    assert.ok(pwRes.data.effectivePollMs >= 5000);

    // 8. CLI diagnostics & circadian status
    const env = { ...process.env, XENEON_URL: srv.url };
    const { stdout: diagOut } = await execFileAsync(process.execPath, [path.join(ROOT, 'bin', 'xeneon-ctl.mjs'), 'diagnostics', '--json'], { env, encoding: 'utf8' });
    assert.ok(JSON.parse(diagOut).data.memory?.rssMb > 0);
    const { stdout: circOut } = await execFileAsync(process.execPath, [path.join(ROOT, 'bin', 'xeneon-ctl.mjs'), 'circadian', 'status', '--json'], { env, encoding: 'utf8' });
    assert.equal(JSON.parse(circOut).data.config.enabled, true);
  } finally {
    ws.close();
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
