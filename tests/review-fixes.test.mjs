import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile } from 'node:child_process';

import { writeJsonAtomic, readJsonSafe } from '../src/core/json-store.mjs';
import {
  createXeneonServer,
  maskUrl,
  sanitizePingTargets,
  sanitizeUiStatePatch,
} from '../src/server/api-server.mjs';
import { CustomWidgetLoader } from '../src/core/custom-widget-loader.mjs';
import { VirtualXeneonDevice } from '../src/core/virtual-xeneon-device.mjs';
import { HardwareController } from '../src/core/hardware-controller.mjs';
import { PlatformBridge, resolvePowerShellPath, parseSmiNumber } from '../src/core/win-bridge.mjs';
import { MAX_KELVIN } from '../src/core/kelvin-rgb.mjs';

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function rawHttpGet(port, hostHeader, pathname = '/api/status') {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'GET', headers: { Host: hostHeader } }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

function runCli(args, env = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [path.resolve('bin/xeneon-ctl.mjs'), ...args],
      { env: { ...process.env, ...env }, timeout: 10000 },
      (err, stdout, stderr) => {
        resolve({ code: err ? (err.code ?? 1) : 0, stdout: stdout.trim(), stderr: stderr.trim() });
      },
    );
  });
}

test('json-store writes atomically with .bak fallback and preserves corrupt main file', () => {
  const dir = tmp('es-json-');
  const file = path.join(dir, 'state.json');
  try {
    writeJsonAtomic(file, { v: 1 });
    writeJsonAtomic(file, { v: 2 });
    assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8')), { v: 1 });
    assert.deepEqual(readJsonSafe(file, null), { v: 2 });

    fs.writeFileSync(file, '{broken json');
    const recovered = readJsonSafe(file, { fallback: true });
    assert.deepEqual(recovered, { v: 1 });
    assert.equal(fs.readFileSync(`${file}.corrupt`, 'utf8'), '{broken json');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('server blocks DNS rebinding, returns 404 on missing preset export, validates ui-state and masks secret URLs', async () => {
  const dir = tmp('es-sec-');
  const srv = await createXeneonServer({ port: 0, host: '127.0.0.1', dataDir: dir, forceVirtual: true, keySpacingMs: 0, pollIntervalMs: 60000, backgroundJobs: false });
  const base = srv.url;
  const post = (p, body) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  try {
    // Host header DNS-rebinding defense
    const evil = await rawHttpGet(srv.port, `evil.com:${srv.port}`, '/api/status');
    assert.equal(evil.status, 421);
    const local = await rawHttpGet(srv.port, `localhost:${srv.port}`, '/api/status');
    assert.equal(local.status, 200);

    // Preset export 404 does not crash server
    const missing = await fetch(`${base}/api/presets/does-not-exist/export`);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).ok, false);

    // UI state validation & note truncation
    const badTheme = await post('/api/ui-state', { customTheme: { bg: 'red', card: '#000000', accent: '#111111', text: '#ffffff' } });
    assert.equal(badTheme.status, 400);
    const bigPages = await post('/api/ui-state', { gridPages: Array.from({ length: 21 }, (_, i) => ({ id: `p${i}`, tiles: [] })) });
    assert.equal(bigPages.status, 400);
    const noteRes = await (await post('/api/ui-state', { notes: 'a'.repeat(25000) })).json();
    assert.equal(noteRes.data.notes.length, 20000);

    // Secret URL masking round-trip & clearing on origin change
    const realHook = 'https://discord.com/api/webhooks/123456/secret-token';
    const realIcs = 'https://calendar.google.com/calendar/ical/secret/basic.ics';
    const saved = await (await post('/api/settings', {
      integrations: {
        webhookUrl: realHook,
        icsUrl: realIcs,
        homeAssistantUrl: 'http://ha-one.local:8123',
        homeAssistantToken: 'tok-abc',
        homeAssistantEntities: ['light.desk'],
      },
    })).json();
    assert.equal(saved.data.integrations.webhookUrl, maskUrl(realHook));
    assert.equal(saved.data.integrations.webhookUrlSet, true);
    assert.equal(saved.data.integrations.icsUrl, maskUrl(realIcs));
    assert.equal(saved.data.integrations.icsUrlSet, true);

    // Sending masked values back keeps real stored URLs
    await post('/api/settings', { integrations: { webhookUrl: saved.data.integrations.webhookUrl, icsUrl: saved.data.integrations.icsUrl } });
    let disk = JSON.parse(fs.readFileSync(path.join(dir, 'ui-state.json'), 'utf8'));
    assert.equal(disk.integrations.webhookUrl, realHook);
    assert.equal(disk.integrations.icsUrl, realIcs);

    // Empty string clears URL; changing HA origin without token clears saved token
    await post('/api/settings', { integrations: { webhookUrl: '', homeAssistantUrl: 'http://ha-two.local:8123' } });
    disk = JSON.parse(fs.readFileSync(path.join(dir, 'ui-state.json'), 'utf8'));
    assert.equal(disk.integrations.webhookUrl, '');
    assert.equal(disk.integrations.homeAssistantToken, '');

    // HA toggle refuses unconfigured entity
    await post('/api/settings', { integrations: { homeAssistantToken: 'tok-2' } });
    const haBad = await post('/api/integrations/smarthome', { id: 'lock.front_door' });
    assert.equal(haBad.status, 400);

    // Custom widget CSP header
    const cw = await fetch(`${base}/widgets/custom/cpu-temp-badge/index.html`);
    assert.equal(cw.status, 200);
    assert.equal(cw.headers.get('content-security-policy'), 'sandbox allow-scripts');

    // Report format validation
    const badRpt = await post('/api/health/report', { format: 'xml' });
    assert.equal(badRpt.status, 400);

    // pingTargets validation
    assert.throws(() => sanitizePingTargets([{ host: 'bad host!', port: 80 }]));
    assert.throws(() => sanitizePingTargets([{ host: '1.1.1.1', port: 70000 }]));
    assert.equal(sanitizePingTargets([{ host: '1.1.1.1', port: 443 }]).length, 1);

    // sanitizeUiStatePatch rejects bad theme string
    assert.throws(() => sanitizeUiStatePatch({ theme: '../evil' }));

    // CLI health report --format json and validation checks
    const cliEnv = { XENEON_URL: base };
    const rpt = await runCli(['health', 'report', '--format', 'json'], cliEnv);
    assert.equal(rpt.code, 0, rpt.stderr);
    const parsedRpt = JSON.parse(rpt.stdout);
    assert.equal(parsedRpt.schema, 'edge-studio-health-report-v1');
    assert.equal(typeof parsedRpt.summary?.score, 'number');

    const badK = await runCli(['kelvin', '99999'], cliEnv);
    assert.equal(badK.code, 1);
    const badPreset = await runCli(['preset', 'apply'], cliEnv);
    assert.equal(badPreset.code, 1);
    const badGet = await runCli(['get', 'not-a-setting'], cliEnv);
    assert.equal(badGet.code, 1);
    assert.match(badGet.stderr, /Valid settings:/);

    const down = await runCli(['status'], { XENEON_URL: 'http://127.0.0.1:1' });
    assert.equal(down.code, 1);
    assert.match(down.stderr, /Edge Studio isn't running/);
    assert.ok(!down.stderr.includes('at async'), 'must not print stack trace');
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CustomWidgetLoader blocks path traversal on delete', () => {
  const dir = tmp('es-cw-');
  try {
    const loader = new CustomWidgetLoader({ dataDir: dir });
    assert.throws(() => loader.deleteWidget('../escape'), /not found/i);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HardwareController preserves manual blank, validates kelvin and rejects unknown batch keys', async () => {
  const dev = new VirtualXeneonDevice();
  const bridge = new PlatformBridge({ virtualDevice: dev, forceVirtual: true });
  const hw = new HardwareController({ bridge, keySpacingMs: 0 });
  hw.setIdlePolicy({ enabled: true, dimAfterSec: 10, dimBacklight: 15, blankAfterSec: 20 });

  await hw.blank('standby');
  const wakeAttempt = await hw.onActivity(0);
  assert.equal(wakeAttempt.action, 'none');

  await hw.unblank();
  await assert.rejects(() => hw.setKelvin('nan'), /Invalid kelvin/i);
  const clamped = await hw.setKelvin(15000);
  assert.equal(clamped.kelvin, MAX_KELVIN);
  await assert.rejects(() => hw.applyBatch({ bogus: 1 }), /Unknown setting/i);
});

test('PlatformBridge helpers and PID self-termination guard', async () => {
  assert.match(resolvePowerShellPath({ SystemRoot: 'C:\\Windows' }, (p) => p.includes('System32')), /WindowsPowerShell\\v1\.0\\powershell\.exe$/);
  assert.equal(parseSmiNumber('[N/A]'), null);
  assert.equal(parseSmiNumber(' 65.5 W '), 65.5);

  const bridge = new PlatformBridge({ forceVirtual: true });
  await assert.rejects(() => bridge.terminateProcess(process.pid), /protected PID/);
});

test('Windows daemon embedded C# compiles cleanly with Mono mcs when available', { skip: !fs.existsSync('/usr/bin/mcs') }, () => {
  const ps1 = fs.readFileSync(path.resolve('src/native/win-xeneon-daemon.ps1'), 'utf8');
  const m = ps1.match(/\$CSharpBridge = @'\r?\n([\s\S]*?)\r?\n'@/);
  assert.ok(m, 'Could not extract $CSharpBridge from win-xeneon-daemon.ps1');
  const dir = tmp('es-mcs-');
  const csFile = path.join(dir, 'bridge.cs');
  const dllFile = path.join(dir, 'bridge.dll');
  fs.writeFileSync(csFile, m[1], 'utf8');
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/mcs', ['-target:library', `-out:${dllFile}`, csFile], (err, stdout, stderr) => {
      fs.rmSync(dir, { recursive: true, force: true });
      if (err) reject(new Error(`mcs failed:\n${stdout}\n${stderr}`));
      else resolve();
    });
  });
});
