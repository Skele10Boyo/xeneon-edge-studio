import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createXeneonServer } from '../src/server/api-server.mjs';

const OUT_DIR = path.resolve('tests/screenshots');
fs.mkdirSync(OUT_DIR, { recursive: true });

async function waitForDevTools(chromeProc) {
  return new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chrome DevTools timeout: ${stderr}`)), 12000);
    chromeProc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      const m = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    chromeProc.once('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

async function sendCdp(ws, id, method, params = {}) {
  return new Promise((resolve, reject) => {
    const onMsg = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id === id) {
        ws.removeEventListener('message', onMsg);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function capturePage(browserWsUrl, url, width, height, outPath, actions = []) {
  const port = new URL(browserWsUrl).port;
  const targetRes = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const target = await targetRes.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });

  const consoleErrors = [];
  const pageErrors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.method === 'Runtime.exceptionThrown') pageErrors.push(msg.params.exceptionDetails?.text || 'exception');
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push((msg.params.args || []).map((a) => a.value || a.description).join(' '));
    }
  });

  let seq = 1;
  await sendCdp(ws, seq++, 'Runtime.enable');
  await sendCdp(ws, seq++, 'Page.enable');
  await sendCdp(ws, seq++, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  await new Promise((r) => setTimeout(r, 1400));

  for (const expr of actions) {
    await sendCdp(ws, seq++, 'Runtime.evaluate', { expression: expr, awaitPromise: true });
    await new Promise((r) => setTimeout(r, 600));
  }

  const shot = await sendCdp(ws, seq++, 'Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
  ws.close();
  await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`);

  return { consoleErrors, pageErrors };
}

import os from 'node:os';
const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'xeneon-ui-verify-'));
const srv = await createXeneonServer({ port: 0, host: '127.0.0.1', dataDir: TMP_DATA, forceVirtual: true, keySpacingMs: 0, pollIntervalMs: 1200 });
const chrome = spawn('/usr/bin/google-chrome', [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--remote-debugging-port=0',
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

try {
  const wsUrl = await waitForDevTools(chrome);
  const c1 = await capturePage(wsUrl, `${srv.url}/cockpit`, 2560, 720, path.join(OUT_DIR, 'cockpit-system.png'));
  const c2 = await capturePage(wsUrl, `${srv.url}/cockpit`, 2560, 720, path.join(OUT_DIR, 'cockpit-audio-sonora.png'), [
    `document.querySelector('button[data-page="audio"]')?.click()`,
    `document.getElementById('btnThemeCycle')?.click(); document.getElementById('btnThemeCycle')?.click()`,
  ]);
  const c3 = await capturePage(wsUrl, `${srv.url}/control`, 1600, 1000, path.join(OUT_DIR, 'control-center.png'));

  const totalErrs = [
    ...c1.consoleErrors, ...c1.pageErrors,
    ...c2.consoleErrors, ...c2.pageErrors,
    ...c3.consoleErrors, ...c3.pageErrors,
  ];
  console.log('UI Verification Results:');
  console.log(`  cockpit-system.png:       ${c1.consoleErrors.length} console err, ${c1.pageErrors.length} page err`);
  console.log(`  cockpit-audio-sonora.png: ${c2.consoleErrors.length} console err, ${c2.pageErrors.length} page err`);
  console.log(`  control-center.png:       ${c3.consoleErrors.length} console err, ${c3.pageErrors.length} page err`);
  if (totalErrs.length) {
    console.error('Errors detected:', totalErrs);
    process.exitCode = 1;
  }
} finally {
  chrome.kill();
  await srv.close();
  fs.rmSync(TMP_DATA, { recursive: true, force: true });
}
