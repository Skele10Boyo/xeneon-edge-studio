import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { createXeneonServer } from '../src/server/api-server.mjs';

function runCli(args, env = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      process.execPath,
      [path.resolve('bin/xeneon-ctl.mjs'), ...args],
      { env: { ...process.env, ...env }, timeout: 10000 },
      (err, stdout, stderr) => {
        if (err && !stdout) return reject(new Error(stderr || err.message));
        resolve({ code: err ? err.code : 0, stdout: stdout.trim(), stderr: stderr.trim() });
      },
    );
  });
}

test('HTTP API, WebSocket broadcast, custom widgets, health reports, and xeneon-ctl CLI work end-to-end', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xeneon-srv-'));
  const srv = await createXeneonServer({ port: 0, host: '127.0.0.1', dataDir: tmpDir, forceVirtual: true, keySpacingMs: 0, pollIntervalMs: 60000, backgroundJobs: false });
  const baseUrl = `http://127.0.0.1:${srv.port}`;

  try {
    // 1. REST status
    const stRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(stRes.status, 200);
    const st = await stRes.json();
    assert.equal(st.ok, true);
    assert.equal(st.data.hardware.firmware, '20250714V1');

    // 2. Hardware settings & Kelvin
    const setRes = await fetch(`${baseUrl}/api/hardware/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backlight: 66, overdrive: 'on' }),
    });
    assert.equal(setRes.status, 200);
    const setJson = await setRes.json();
    assert.equal(setJson.ok, true);

    const kRes = await fetch(`${baseUrl}/api/hardware/kelvin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kelvin: 4800 }),
    });
    assert.equal((await kRes.json()).data.gains.red, 255);

    // 3. Health report export
    const rptRes = await fetch(`${baseUrl}/api/health/report`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ format: 'html' }),
    });
    const rptText = await rptRes.text();
    assert.ok(rptText.includes('<!DOCTYPE html>') && rptText.includes('Edge Studio'));

    // 4. Custom widget SDK CRUD + shim delivery
    const cwCreate = await fetch(`${baseUrl}/api/widgets/custom`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'test-tile', name: 'Test Tile', type: 'icuewidget', html: '<p>Tile OK</p>' }),
    });
    assert.equal(cwCreate.status, 200);
    const cwPage = await fetch(`${baseUrl}/widgets/custom/test-tile/index.html`);
    const cwHtml = await cwPage.text();
    assert.ok(cwHtml.includes('window.icue') && cwHtml.includes('Tile OK'));

    // 5. WebSocket live connection receives initial snapshot
    const wsSnapshot = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
      const timer = setTimeout(() => { ws.close(); reject(new Error('WS timeout')); }, 4000);
      ws.addEventListener('message', (ev) => {
        clearTimeout(timer);
        const msg = JSON.parse(String(ev.data));
        ws.close();
        resolve(msg);
      });
      ws.addEventListener('error', (err) => { clearTimeout(timer); reject(err); });
    });
    assert.equal(wsSnapshot.type, 'snapshot');
    assert.equal(wsSnapshot.data.hardware.readable.backlight, 66);

    // 6. CLI commands over live daemon
    const cliEnv = { XENEON_URL: baseUrl };
    const statusCli = JSON.parse((await runCli(['status', '--json'], cliEnv)).stdout);
    assert.equal(statusCli.ok, true);
    assert.equal(statusCli.data.hardware.readable.backlight, 66);

    const setCli = JSON.parse((await runCli(['set', 'contrast', '58', '--json'], cliEnv)).stdout);
    assert.equal(setCli.ok, true);
    const getCli = JSON.parse((await runCli(['get', 'contrast', '--json'], cliEnv)).stdout);
    assert.equal(getCli.data.value, 58);

    const presetCli = JSON.parse((await runCli(['preset', 'apply', 'deep-work', '--json'], cliEnv)).stdout);
    assert.equal(presetCli.ok, true);
    assert.equal(presetCli.data.preset.name, 'deep-work');

    const geoCli = JSON.parse((await runCli(['geometry', 'left-dock', '--json'], cliEnv)).stdout);
    assert.equal(geoCli.data.cockpit.width, 1280);

    const sonoraCli = JSON.parse((await runCli(['sonora', 'status', '--json'], cliEnv)).stdout);
    assert.equal(sonoraCli.data.audioRoutingTouched, false);

    const rptCli = await runCli(['health', 'report', '--format', 'markdown'], cliEnv);
    assert.ok(rptCli.stdout.includes('# Edge Studio PC Health Report'));
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
