import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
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

/** Writes a smooth two-colour gradient PNG (no deps) so Photo Frame / screensaver have something to show. */
function writeGradientPng(file, w, h, [r1, g1, b1], [r2, g2, b2]) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const t = (x / w) * 0.7 + (y / h) * 0.3;
      const glow = Math.max(0, 1 - Math.hypot(x - w * 0.7, y - h * 0.35) / (w * 0.35)) * 60;
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = Math.min(255, r1 + (r2 - r1) * t + glow);
      raw[o + 1] = Math.min(255, g1 + (g2 - g1) * t + glow);
      raw[o + 2] = Math.min(255, b1 + (b2 - b1) * t + glow);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
}

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'xeneon-ui-verify-'));
fs.mkdirSync(path.join(TMP_DATA, 'photos'));
writeGradientPng(path.join(TMP_DATA, 'photos', 'aurora.png'), 960, 540, [10, 30, 60], [40, 200, 160]);
writeGradientPng(path.join(TMP_DATA, 'photos', 'sunset.png'), 960, 540, [70, 20, 60], [250, 140, 60]);
const srv = await createXeneonServer({ port: 0, host: '127.0.0.1', dataDir: TMP_DATA, forceVirtual: true, keySpacingMs: 0, pollIntervalMs: 1200, backgroundJobs: false });
const spark = (base, drift) => Array.from({ length: 42 }, (_, i) => base * (1 + drift * (i / 42) + 0.015 * Math.sin(i / 3)));
srv.services.deskApps.markets = {
  items: [
    { id: 'bitcoin', symbol: 'BTC', name: 'Bitcoin', price: 94210, changePct: 1.84, spark: spark(92000, 0.03) },
    { id: 'ethereum', symbol: 'ETH', name: 'Ethereum', price: 3388.4, changePct: -0.92, spark: spark(3450, -0.02) },
    { id: 'solana', symbol: 'SOL', name: 'Solana', price: 188.12, changePct: 4.1, spark: spark(178, 0.05) },
  ],
  error: null,
  fetchedAt: new Date().toISOString(),
};
const setUi = (body) => fetch(`${srv.url}/api/ui-state`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('Could not find Chrome or Edge. Set CHROME_PATH to its executable.');
}
const chrome = spawn(findChrome(), [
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
  const c11 = await capturePage(wsUrl, `${srv.url}/cockpit`, 2560, 720, path.join(OUT_DIR, 'cockpit-glance.png'), [
    `document.querySelector('button[data-page="glance"]')?.click()`,
    `new Promise((r) => setTimeout(r, 1500))`,
  ]);
  const c12 = await capturePage(wsUrl, `${srv.url}/cockpit`, 2560, 720, path.join(OUT_DIR, 'cockpit-breathe.png'), [
    `document.querySelector('button[data-page="glance"]')?.click()`,
    `document.querySelector('[data-bb-tab="breathe"]')?.click()`,
    `new Promise((r) => setTimeout(r, 1500))`,
  ]);
  await setUi({ screensaver: { idleMin: 10, scene: 'photos', showClock: true } });
  const c13 = await capturePage(wsUrl, `${srv.url}/cockpit`, 2560, 720, path.join(OUT_DIR, 'cockpit-screensaver-photos.png'), [
    `document.getElementById('clockPill')?.click()`,
    `new Promise((r) => setTimeout(r, 2500))`,
  ]);
  await setUi({ screensaver: { idleMin: 10, scene: 'synthgrid', showClock: true } });
  const c14 = await capturePage(wsUrl, `${srv.url}/cockpit`, 2560, 720, path.join(OUT_DIR, 'cockpit-screensaver-scene.png'), [
    `document.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true }))`,
    `new Promise((r) => setTimeout(r, 2500))`,
  ]);
  const c15 = await capturePage(wsUrl, `${srv.url}/control`, 1600, 1300, path.join(OUT_DIR, 'control-photos.png'), [
    `document.querySelector('[data-tab="widgets"]')?.click()`,
    `document.querySelector('.photo-grid')?.closest('.cc-card')?.scrollIntoView()`,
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
    'cockpit-glance.png': c11,
    'cockpit-breathe.png': c12,
    'cockpit-screensaver-photos.png': c13,
    'cockpit-screensaver-scene.png': c14,
    'control-photos.png': c15,
  };
  const totalErrs = Object.values(results).flatMap((r) => [...r.consoleErrors, ...r.pageErrors]);
  console.log('UI Verification Results:');
  for (const [name, r] of Object.entries(results)) console.log(`  ${name.padEnd(32)} ${r.consoleErrors.length} console err, ${r.pageErrors.length} page err`);
  if (totalErrs.length) {
    console.error('Errors detected:', totalErrs);
    process.exitCode = 1;
  }
} finally {
  chrome.kill();
  await srv.close();
  fs.rmSync(TMP_DATA, { recursive: true, force: true });
}
