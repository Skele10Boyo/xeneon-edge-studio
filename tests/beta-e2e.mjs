import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createXeneonServer } from '../src/server/api-server.mjs';
import { THEMES } from '../src/renderer/widgets.mjs';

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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openTab(browserWsUrl, url, width, height) {
  const port = new URL(browserWsUrl).port;
  const targetRes = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const target = await targetRes.json();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });

  const consoleErrors = [];
  const pageErrors = [];
  const serverErrors = [];
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.method === 'Runtime.exceptionThrown') pageErrors.push(msg.params.exceptionDetails?.text || 'exception');
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push((msg.params.args || []).map((a) => a.value || a.description).join(' '));
    }
    if (msg.method === 'Network.responseReceived' && msg.params.response?.status >= 500) {
      serverErrors.push(`${msg.params.response.status} ${msg.params.response.url}`);
    }
  });

  let seq = 1;
  await sendCdp(ws, seq++, 'Runtime.enable');
  await sendCdp(ws, seq++, 'Page.enable');
  await sendCdp(ws, seq++, 'Network.enable');
  await sendCdp(ws, seq++, 'Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });

  const evaluate = async (expression) => {
    const res = await sendCdp(ws, seq++, 'Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(`Eval failed: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    }
    return res.result?.value;
  };
  const waitFor = async (expression, label, timeoutMs = 6000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const ok = await evaluate(expression);
      if (ok) return ok;
      await sleep(120);
    }
    throw new Error(`Timed out waiting for: ${label}`);
  };
  const setViewport = (w, h) => sendCdp(ws, seq++, 'Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  const close = async () => {
    ws.close();
    await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`);
  };
  return { evaluate, waitFor, setViewport, close, consoleErrors, pageErrors, serverErrors };
}

const TMP_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-beta-e2e-'));
const srv = await createXeneonServer({
  port: 0,
  host: '127.0.0.1',
  dataDir: TMP_DATA,
  forceVirtual: true,
  keySpacingMs: 0,
  pollIntervalMs: 1200,
  backgroundJobs: false,
});

const chrome = spawn(findChrome(), [
  '--headless=new',
  '--no-sandbox',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--remote-debugging-port=0',
  'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

const report = [];
const pass = (name, detail = '') => {
  report.push({ name, detail });
  console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
};

try {
  const wsUrl = await waitForDevTools(chrome);
  const allErrors = [];

  // 1. Cockpit layout sweep + themes + interactive flows
  const tab = await openTab(wsUrl, `${srv.url}/cockpit`, 2560, 720);
  try {
    await tab.waitFor('document.querySelectorAll(".tile").length > 0', 'cockpit tiles loaded');

    // Layout geometry stress test across all 5 modes
    const modes = [
      ['full', 2560, 720],
      ['left-dock', 1280, 720],
      ['right-dock', 1280, 720],
      ['ribbon', 2560, 120],
      ['portrait', 720, 2560],
    ];
    for (const [mode, w, h] of modes) {
      await tab.setViewport(w, h);
      await tab.evaluate(`(() => {
        const sel = document.getElementById('layoutSelect');
        sel.value = ${JSON.stringify(mode)};
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await sleep(350);
      const geom = await tab.evaluate(`(() => {
        const grid = document.getElementById('stripGrid').getBoundingClientRect();
        const tiles = [...document.querySelectorAll('.tile')].map((el) => {
          const r = el.getBoundingClientRect();
          return { widget: el.dataset.widget, left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
        });
        return {
          bodyClass: document.body.className,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          grid: { left: grid.left, right: grid.right, top: grid.top, bottom: grid.bottom },
          tiles,
        };
      })()`);
      assert.ok(geom.bodyClass.includes(`mode-${mode}`), `expected mode-${mode}`);
      assert.ok(geom.scrollWidth <= geom.innerWidth + 1, `${mode}: horizontal overflow ${geom.scrollWidth} > ${geom.innerWidth}`);
      for (const t of geom.tiles) {
        if (mode === 'ribbon') {
          assert.ok(t.bottom <= geom.grid.bottom + 2, `ribbon tile ${t.widget} clipped vertically (${t.bottom} > ${geom.grid.bottom})`);
          assert.ok(t.height >= 40, `ribbon tile ${t.widget} too short (${t.height})`);
        } else {
          assert.ok(t.right <= geom.grid.right + 2, `${mode} tile ${t.widget} overflowed grid right (${t.right} > ${geom.grid.right})`);
        }
      }
    }
    // Reset to full
    await tab.setViewport(2560, 720);
    await tab.evaluate(`(() => {
      const sel = document.getElementById('layoutSelect');
      sel.value = 'full';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(250);
    pass('Layout geometry sweep', '5/5 modes fit cleanly');

    // Theme sweep (all themes + arctic-daylight computed token check)
    const visitedThemes = new Set();
    let arcticAccent = '';
    for (let i = 0; i < THEMES.length; i += 1) {
      await tab.evaluate(`document.getElementById('btnThemeCycle').click()`);
      await sleep(120);
      const info = await tab.evaluate(`({
        theme: document.body.dataset.theme,
        accent: getComputedStyle(document.body).getPropertyValue('--accent').trim().toLowerCase(),
      })`);
      visitedThemes.add(info.theme);
      if (info.theme === 'arctic-daylight') arcticAccent = info.accent;
    }
    assert.equal(visitedThemes.size, THEMES.length, `expected ${THEMES.length} themes, saw ${[...visitedThemes].join(', ')}`);
    assert.equal(arcticAccent, '#0284c7', `expected arctic-daylight --accent #0284c7, got ${arcticAccent}`);
    pass('Theme cycle sweep', `${visitedThemes.size} themes checked`);

    // Calculator flow on World page
    await tab.evaluate(`document.querySelector('button[data-page="planner"]').click()`);
    await tab.waitFor('document.querySelector(".calc-display strong")', 'calculator visible');
    const calcOut = await tab.evaluate(`(() => {
      const press = (k) => document.querySelector(\`[data-calc-k="\${k}"]\`).click();
      press('C'); press('7'); press('×'); press('8'); press('=');
      return document.querySelector('.calc-display strong').textContent.trim();
    })()`);
    assert.equal(calcOut, '56', `calculator 7×8 should equal 56, got ${calcOut}`);
    pass('Calculator interaction', '7 × 8 = 56');

    // Desk page: Tasks (add -> toggle -> two-tap clear done)
    await tab.evaluate(`document.querySelector('button[data-page="productivity"]').click()`);
    await tab.waitFor('document.querySelector("[data-todo-form]")', 'tasks widget visible');
    await tab.evaluate(`(() => {
      const form = document.querySelector('[data-todo-form]');
      form.text.value = 'Beta task';
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await tab.waitFor(`[...document.querySelectorAll('.todo-text')].some((el) => el.textContent === 'Beta task')`, 'Beta task added');
    await tab.evaluate(`(() => {
      const row = [...document.querySelectorAll('.todo-item')].find((r) => r.querySelector('.todo-text')?.textContent === 'Beta task');
      const cb = row.querySelector('[data-todo-tog]');
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await tab.waitFor('document.querySelector("[data-todo-clear]")', 'Clear done button visible');
    const armState = await tab.evaluate(`(() => {
      const b = document.querySelector('[data-todo-clear]');
      b.click();
      return { text: b.textContent, armed: b.classList.contains('armed') };
    })()`);
    assert.equal(armState.text, 'Sure?');
    assert.equal(armState.armed, true);
    await tab.evaluate(`document.querySelector('[data-todo-clear]').click()`);
    await tab.waitFor(`![...document.querySelectorAll('.todo-text')].some((el) => el.textContent === 'Beta task')`, 'Beta task cleared');
    pass('Tasks two-tap Clear done', 'add, check, arm, clear');

    // Desk page: Counters (add -> +2 -> two-tap reset -> two-tap delete)
    await tab.evaluate(`document.querySelector('[data-ct-add-tog]').click()`);
    await tab.waitFor('document.querySelector("[data-ct-form]")', 'counter form visible');
    await tab.evaluate(`(() => {
      const f = document.querySelector('[data-ct-form]');
      f.label.value = 'BetaPts';
      f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await tab.waitFor(`[...document.querySelectorAll('.ct-label')].some((el) => el.textContent.includes('BetaPts'))`, 'BetaPts counter added');
    const ctCardExpr = `[...document.querySelectorAll('.counter-card')].find((c) => c.querySelector('.ct-label')?.textContent.includes('BetaPts'))`;
    await tab.evaluate(`(${ctCardExpr}).querySelector('[data-ct-step][data-delta="1"]').click()`);
    await tab.waitFor(`(${ctCardExpr}).querySelector('.ct-val').textContent.trim() === '1'`, 'counter = 1');
    await tab.evaluate(`(${ctCardExpr}).querySelector('[data-ct-step][data-delta="1"]').click()`);
    await tab.waitFor(`(${ctCardExpr}).querySelector('.ct-val').textContent.trim() === '2'`, 'counter = 2');
    const rstArm = await tab.evaluate(`(() => {
      const b = (${ctCardExpr}).querySelector('[data-ct-reset]');
      b.click();
      return { text: b.textContent, val: (${ctCardExpr}).querySelector('.ct-val').textContent.trim() };
    })()`);
    assert.equal(rstArm.text, '?');
    assert.equal(rstArm.val, '2');
    await tab.evaluate(`(${ctCardExpr}).querySelector('[data-ct-reset]').click()`);
    await tab.waitFor(`(${ctCardExpr}).querySelector('.ct-val').textContent.trim() === '0'`, 'counter reset to 0');
    const delArm = await tab.evaluate(`(() => {
      const b = (${ctCardExpr}).querySelector('[data-ct-del]');
      b.click();
      return b.textContent;
    })()`);
    assert.equal(delArm, '?');
    await tab.evaluate(`(${ctCardExpr}).querySelector('[data-ct-del]').click()`);
    await tab.waitFor(`!(${ctCardExpr})`, 'BetaPts counter deleted');
    pass('Counters lifecycle', 'add, +2, two-tap reset, two-tap delete');

    // Glance page: Countdowns + Break Buddy breathing
    await tab.evaluate(`document.querySelector('button[data-page="glance"]').click()`);
    await tab.waitFor('document.querySelector("[data-cd-toggle]")', 'countdowns visible');
    const futureDate = new Date(Date.now() + 45 * 86400000).toISOString().slice(0, 10);
    await tab.evaluate(`document.querySelector('[data-cd-toggle]').click()`);
    await tab.waitFor('document.querySelector("[data-cd-label]")', 'countdown form visible');
    await tab.evaluate(`(() => {
      document.querySelector('[data-cd-label]').value = 'Launch Day';
      document.querySelector('[data-cd-date]').value = ${JSON.stringify(futureDate)};
      document.querySelector('[data-cd-save]').click();
    })()`);
    await tab.waitFor(`document.body.innerText.includes('Launch Day')`, 'Launch Day countdown added');
    const cdDelArm = await tab.evaluate(`(() => {
      const host = [...document.querySelectorAll('.cd-hero, .cd-chip')].find((el) => el.textContent.includes('Launch Day'));
      const b = host.querySelector('[data-cd-del]');
      b.click();
      return b.textContent;
    })()`);
    assert.equal(cdDelArm, '?');
    await tab.evaluate(`(() => {
      const host = [...document.querySelectorAll('.cd-hero, .cd-chip')].find((el) => el.textContent.includes('Launch Day'));
      host.querySelector('[data-cd-del]').click();
    })()`);
    await tab.waitFor(`![...document.querySelectorAll('.cd-hero, .cd-chip')].some((el) => el.textContent.includes('Launch Day'))`, 'Launch Day removed');

    await tab.evaluate(`document.querySelector('[data-bb-tab="breathe"]').click()`);
    await tab.waitFor('document.querySelector("[data-breath-toggle]")', 'breathing tab visible');
    await tab.evaluate(`document.querySelector('[data-breath-toggle]').click()`);
    await tab.waitFor(`document.querySelector('[data-breath-phase]')?.textContent.startsWith('Breathe in')`, 'breathing phase started');
    pass('Countdowns & Break Buddy', 'two-tap delete + breathing animation');

    // Duplicate widget via Gallery + Edit Mode resize + two-tap delete
    const startCount = await tab.evaluate(`document.querySelectorAll('.tile').length`);
    await tab.evaluate(`document.getElementById('btnAppGallery').click()`);
    await tab.waitFor('!document.getElementById("appGalleryOverlay").classList.contains("hidden")', 'gallery opened');
    await tab.evaluate(`(() => {
      const inp = document.getElementById('gallerySearch');
      inp.value = 'Clock';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await tab.waitFor('document.querySelector("[data-gadd=\\"big-clock\\"]")', 'big-clock found in gallery');
    await tab.evaluate(`document.querySelector('[data-gadd="big-clock"]').click()`);
    await tab.waitFor(`document.querySelectorAll('[data-clock-big]').length >= 2`, 'second big-clock added');
    const clocksFilled = await tab.evaluate(`[...document.querySelectorAll('[data-clock-big]')].every((el) => el.textContent.trim().length > 0)`);
    assert.equal(clocksFilled, true, 'all duplicate big-clock elements should be populated');

    await tab.evaluate(`document.getElementById('btnEditGrid').click()`);
    await tab.waitFor('!document.getElementById("editToolbar").classList.contains("hidden")', 'edit toolbar visible');
    const lastIdx = startCount;
    const beforeCol = await tab.evaluate(`Number(document.querySelector('.tile[data-tile-idx="${lastIdx}"]').dataset.col)`);
    await tab.evaluate(`document.querySelector('[data-resize-w="1"][data-idx="${lastIdx}"]').click()`);
    await sleep(100);
    const afterCol = await tab.evaluate(`Number(document.querySelector('.tile[data-tile-idx="${lastIdx}"]').dataset.col)`);
    assert.equal(afterCol, Math.min(12, beforeCol + 1), 'tile width resize should persist');
    const tileDelArm = await tab.evaluate(`(() => {
      const b = document.querySelector('[data-tile-del="${lastIdx}"]');
      b.click();
      return b.textContent;
    })()`);
    assert.equal(tileDelArm, '?');
    await tab.evaluate(`document.querySelector('[data-tile-del="${lastIdx}"]').click()`);
    await tab.waitFor(`document.querySelectorAll('.tile').length === ${startCount}`, 'added tile deleted');
    await tab.evaluate(`document.getElementById('btnEditDone').click()`);
    pass('Gallery duplicate & Edit mode', 'duplicate clock ticks, resize, two-tap delete');

    // v1.4: Inline Page Rename (no window.prompt), New Page, two-tap Page Delete (no window.confirm)
    await tab.evaluate(`(() => {
      window.__dialogCalled = false;
      window.prompt = () => { window.__dialogCalled = true; return 'BAD'; };
      window.confirm = () => { window.__dialogCalled = true; return false; };
    })()`);
    await tab.evaluate(`document.getElementById('btnEditGrid').click()`);
    await tab.evaluate(`document.getElementById('btnAddPage').click()`);
    await tab.evaluate(`document.getElementById('btnRenamePage').click()`);
    await tab.waitFor(`!document.getElementById('editRenameForm').classList.contains('hidden')`, 'inline rename form visible');
    await tab.evaluate(`(() => {
      const inp = document.getElementById('editPageNameInput');
      inp.value = 'Thermals';
      document.getElementById('editRenameForm').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await tab.waitFor(`document.getElementById('hdrPageTitle').textContent.trim() === 'Thermals'`, 'page renamed inline');

    // Add thermals-fans & win-quick-controls to the new page and test controls
    await tab.evaluate(`document.getElementById('btnEditAddWidget').click()`);
    await tab.evaluate(`(() => {
      const inp = document.getElementById('gallerySearch');
      inp.value = '';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await tab.waitFor(`document.querySelector('[data-gadd="thermals-fans"]')`, 'thermals-fans in gallery');
    await tab.evaluate(`document.querySelector('[data-gadd="thermals-fans"]').click()`);
    await tab.waitFor(`document.querySelector('[data-action="reset-peaks"]')`, 'thermals-fans rendered');
    await tab.evaluate(`document.querySelector('[data-action="reset-peaks"]').click()`);
    await tab.waitFor(`document.getElementById('toast').textContent.includes('peaks reset')`, 'reset peaks toast');

    await tab.evaluate(`document.getElementById('btnEditAddWidget').click()`);
    await tab.waitFor(`document.querySelector('[data-gadd="win-quick-controls"]')`, 'win-quick-controls in gallery');
    await tab.evaluate(`document.querySelector('[data-gadd="win-quick-controls"]').click()`);
    await tab.waitFor(`document.querySelector('[data-qc-circadian]')`, 'win-quick-controls rendered');
    await tab.evaluate(`document.querySelector('[data-qc-circadian]').click()`);
    await tab.waitFor(`document.getElementById('toast').textContent.includes('Circadian sync')`, 'circadian toggle toast');
    await tab.evaluate(`document.querySelector('[data-qc-perf]').click()`);
    await tab.waitFor(`document.getElementById('toast').textContent.includes('Polling:')`, 'poll mode cycle toast');
    await tab.evaluate(`document.getElementById('btnEditDone').click()`);

    // Two-tap delete the custom page
    await tab.evaluate(`document.getElementById('btnEditGrid').click()`);
    const pageDelArm = await tab.evaluate(`(() => {
      const b = document.getElementById('btnDeletePage');
      b.click();
      return { text: b.textContent, armed: b.classList.contains('armed') };
    })()`);
    assert.equal(pageDelArm.text, 'Sure?');
    assert.equal(pageDelArm.armed, true);
    await tab.evaluate(`document.getElementById('btnDeletePage').click()`);
    await tab.waitFor(`document.getElementById('hdrPageTitle').textContent.trim() !== 'Thermals'`, 'page deleted two-tap');
    await tab.evaluate(`document.getElementById('btnEditDone').click()`);
    const dlgUsed = await tab.evaluate(`window.__dialogCalled`);
    assert.equal(dlgUsed, false, 'prompt()/confirm() must never be called');
    pass('v1.4 inline rename, new widgets & two-tap page delete', 'thermals-fans, quick-controls, zero native dialogs');

    // v1.4: Canvas identity preservation across telemetry update & demand-driven animLoop
    await tab.evaluate(`document.querySelector('button[data-page="system"]').click()`);
    await tab.waitFor(`document.querySelector('canvas[data-spark="cpu"]')`, 'cpu sparkline canvas present');
    await tab.evaluate(`window.__cpuCanvasRef = document.querySelector('canvas[data-spark="cpu"]')`);
    await sleep(1600);
    const sysPerf = await tab.evaluate(`({
      sameCanvas: document.querySelector('canvas[data-spark="cpu"]') === window.__cpuCanvasRef,
      animRunning: window.__edgeStudioDiag().animRunning,
    })`);
    assert.equal(sysPerf.sameCanvas, true, 'cpu sparkline canvas DOM element should be preserved across telemetry updates');
    assert.equal(sysPerf.animRunning, false, 'animLoop should stop when viewing static System page');

    await tab.evaluate(`document.querySelector('button[data-page="lounge"]').click()`);
    await sleep(250);
    const loungeAnim = await tab.evaluate(`window.__edgeStudioDiag().animRunning`);
    assert.equal(loungeAnim, true, 'animLoop should run on Lounge page with ambient canvas');
    pass('v1.4 canvas identity & demand-driven animLoop', 'preserved canvas, idle rAF stopped on system, active on lounge');

    allErrors.push(...tab.consoleErrors, ...tab.pageErrors, ...tab.serverErrors);
  } finally {
    await tab.close();
  }

  // 2. Custom Widget SDK sandbox isolation & two-way postAction bridge
  const cwRes = await fetch(`${srv.url}/api/widgets/custom`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 'sdk-beta',
      name: 'SDK Beta Check',
      html: '<div id="out">waiting</div>',
      js: `
        let parentBlocked = false;
        try { void window.parent.document.body; } catch { parentBlocked = true; }
        let sent = false;
        window.xeneonWidget.onTelemetry(() => {
          if (sent) return;
          sent = true;
          window.xeneonWidget.setStorage('hello', 'world');
          window.xeneonWidget.setStorage('sandboxBlocked', parentBlocked);
          window.xeneonWidget.postAction('toast', parentBlocked ? 'Custom SDK OK' : 'SANDBOX BROKEN');
          document.getElementById('out').textContent = 'ok';
        });
      `,
    }),
  });
  assert.equal(cwRes.status, 200, `custom widget create failed: ${cwRes.status}`);

  const cwTab = await openTab(wsUrl, `${srv.url}/cockpit`, 2560, 720);
  try {
    await cwTab.waitFor('document.querySelectorAll(".tile").length > 0', 'cockpit reloaded for custom widget');
    await cwTab.evaluate(`document.querySelector('button[data-page="deck"]').click()`);
    await cwTab.waitFor('document.querySelector("[data-cw-pick]")', 'custom widget picker visible');
    await cwTab.evaluate(`(() => {
      const sel = document.querySelector('[data-cw-pick]');
      const opt = [...sel.options].find((o) => o.textContent.includes('SDK Beta Check'));
      if (!opt) throw new Error('SDK Beta Check option missing');
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await cwTab.waitFor(`document.getElementById('toast')?.textContent.includes('Custom SDK OK')`, 'custom widget toast received');
    const stored = await cwTab.evaluate(`JSON.parse(localStorage.getItem('edgeStudio.cw.sdk-beta') || '{}')`);
    assert.equal(stored.hello, 'world', 'custom widget storage proxy should save hello=world');
    assert.equal(stored.sandboxBlocked, true, 'custom widget iframe must remain sandbox-isolated from parent DOM');
    pass('Custom Widget SDK bridge', 'sandbox isolated, telemetry + storage + toast verified');
    allErrors.push(...cwTab.consoleErrors, ...cwTab.pageErrors, ...cwTab.serverErrors);
  } finally {
    await cwTab.close();
  }

  // 3. Control Center tab navigation, preview mode, and schedule day checkbox
  const ccTab = await openTab(wsUrl, `${srv.url}/control`, 1600, 1000);
  try {
    await ccTab.waitFor(`document.getElementById('cockpitPreview')?.contentDocument?.documentElement?.classList?.contains('preview')`, 'preview iframe has html.preview');
    for (const name of ['display', 'touch', 'presets', 'deck', 'schedule', 'health', 'widgets', 'settings']) {
      await ccTab.evaluate(`document.querySelector('[data-tab="${name}"]').click()`);
      await sleep(220);
      const len = await ccTab.evaluate(`document.getElementById('tabHost').innerText.trim().length`);
      assert.ok(len > 20, `Control Center tab '${name}' rendered empty content`);
    }
    // v1.4: Circadian card in Display + Backup/Diagnostics in Settings
    await ccTab.evaluate(`document.querySelector('[data-tab="display"]').click()`);
    await ccTab.waitFor(`document.getElementById('circSave')`, 'Circadian card visible in Display tab');
    await ccTab.evaluate(`document.querySelector('[data-tab="settings"]').click()`);
    await ccTab.waitFor(`document.getElementById('diagBox')?.textContent.includes('Version: v1.4.0')`, 'Diagnostics loaded in Settings tab');
    const hasBackup = await ccTab.evaluate(`Boolean(document.getElementById('btnExportBackup') && document.getElementById('backupFileInput'))`);
    assert.equal(hasBackup, true, 'Backup export/restore controls missing in Settings');

    await ccTab.evaluate(`document.querySelector('[data-tab="schedule"]').click()`);
    await ccTab.waitFor('document.querySelector(".day input[type=\\"checkbox\\"]")', 'schedule day checkbox visible');
    const dayFlip = await ccTab.evaluate(`(() => {
      const cb = document.querySelector('.day input[type="checkbox"]');
      const label = cb.closest('.day');
      const before = cb.checked;
      cb.click();
      return { before, after: cb.checked, hasOnClass: label.classList.contains('on') };
    })()`);
    assert.notEqual(dayFlip.before, dayFlip.after, 'schedule day checkbox should toggle');
    assert.equal(dayFlip.hasOnClass, dayFlip.after, 'schedule day label .on class should match checkbox state');
    pass('Control Center flows', '8/8 tabs, Circadian/Backup/Diagnostics, preview mode, schedule day toggle');
    allErrors.push(...ccTab.consoleErrors, ...ccTab.pageErrors, ...ccTab.serverErrors);
  } finally {
    await ccTab.close();
  }

  if (allErrors.length) {
    console.error('Console/page/server errors detected:', allErrors);
    process.exitCode = 1;
  } else {
    console.log(`\nBeta E2E passed (${report.length} suites, 0 console/page/5xx errors).`);
  }
} finally {
  chrome.kill();
  await srv.close();
  fs.rmSync(TMP_DATA, { recursive: true, force: true });
}
