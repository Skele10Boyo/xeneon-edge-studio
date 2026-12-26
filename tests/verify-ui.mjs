import fs from 'node:fs';
import os from 'node:os';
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

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'xeneon-ui-verify-'));
const srv = await createXeneonServer({ port: 0, host: '127.0.0.1', dataDir: TMP_DATA, forceVirtual: true, keySpacingMs: 0, pollIntervalMs: 1200, backgroundJobs: false });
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
  const c2 = await capturePage(wsUrl, `${srv.url}/cockpit`, 2560, 720, path.join(OUT_DIR, 'cockpit-desk.png'), [
    `document.querySelector('button[data-page="productivity"]')?.click()`,
  ]);
  const c3 = await capturePage(wsUrl, `${srv.url}/cockpit`, 2560, 720, path.join(OUT_DIR, 'cockpit-planner.png'), [
    `document.querySelector('button[data-page="planner"]')?.click()`,
  ]);
  const c4 = await capturePage(wsUrl, `${srv.url}/cockpit`, 2560, 720, path.join(OUT_DIR, 'cockpit-lounge.png'), [
    `document.querySelector('button[data-page="lounge"]')?.click()`,
  ]);
  const c5 = await capturePage(wsUrl, `${srv.url}/cockpit`, 2560, 720, path.join(OUT_DIR, 'cockpit-gallery.png'), [
    `document.getElementById('btnAppGallery')?.click()`,
  ]);
  const c6 = await capturePage(wsUrl, `${srv.url}/cockpit`, 2560, 720, path.join(OUT_DIR, 'cockpit-audio-sonora.png'), [
    `document.querySelector('button[data-page="audio"]')?.click()`,
    `document.getElementById('btnThemeCycle')?.click(); document.getElementById('btnThemeCycle')?.click()`,
  ]);
  const c7 = await capturePage(wsUrl, `${srv.url}/control`, 1600, 1000, path.join(OUT_DIR, 'control-center.png'));
  const c8 = await capturePage(wsUrl, `${srv.url}/control`, 1600, 1300, path.join(OUT_DIR, 'control-widgets.png'), [
    `document.querySelector('[data-tab="widgets"]')?.click(); window.scrollTo(0, 320)`,
  ]);
  const c9 = await capturePage(wsUrl, `${srv.url}/control`, 1600, 1400, path.join(OUT_DIR, 'control-deck.png'), [
    `document.querySelector('[data-tab="deck"]')?.click(); window.scrollTo(0, 420)`,
  ]);
  const c10 = await capturePage(wsUrl, `${srv.url}/control`, 1600, 1400, path.join(OUT_DIR, 'control-settings.png'), [
    `document.querySelector('[data-tab="settings"]')?.click(); window.scrollTo(0, 420)`,
  ]);

  const results = {
    'cockpit-system.png': c1,
    'cockpit-desk.png': c2,
    'cockpit-planner.png': c3,
    'cockpit-lounge.png': c4,
    'cockpit-gallery.png': c5,
    'cockpit-audio-sonora.png': c6,
    'control-center.png': c7,
    'control-widgets.png': c8,
    'control-deck.png': c9,
    'control-settings.png': c10,
  };
  const totalErrs = Object.values(results).flatMap((r) => [...r.consoleErrors, ...r.pageErrors]);
  console.log('UI Verification Results:');
  for (const [name, r] of Object.entries(results)) console.log(`  ${name.padEnd(26)} ${r.consoleErrors.length} console err, ${r.pageErrors.length} page err`);
  if (totalErrs.length) {
    console.error('Errors detected:', totalErrs);
    process.exitCode = 1;
  }
} finally {
  chrome.kill();
  await srv.close();
  fs.rmSync(TMP_DATA, { recursive: true, force: true });
}
