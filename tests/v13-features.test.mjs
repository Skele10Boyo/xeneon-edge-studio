import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { PhotoLibrary, safePhotoName, looksLikeImage } from '../src/core/photo-library.mjs';
import { DeskAppsManager, normalizeCoinIds, fetchMarkets } from '../src/core/desk-apps.mjs';
import { createXeneonServer, sanitizeScreensaver, sanitizeAutoCycle } from '../src/server/api-server.mjs';
import { WIDGET_CATALOG, DEFAULT_GRID_PAGES } from '../src/renderer/widgets.mjs';

// 1×1 transparent PNG
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const PNG_URL = `data:image/png;base64,${PNG_B64}`;
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test('PhotoLibrary keeps uploads flat, typed, and inside its folder', () => {
  assert.equal(safePhotoName('../../evil.png'), 'evil.png');
  assert.equal(safePhotoName('My Holiday (1).JPG'), 'My-Holiday-1.jpg');
  assert.equal(safePhotoName('.hidden.png'), 'hidden.png');
  assert.equal(safePhotoName('script.svg'), null);
  assert.equal(safePhotoName('noext'), null);
  assert.ok(looksLikeImage(Buffer.from(PNG_B64, 'base64')));
  assert.ok(!looksLikeImage(Buffer.from('<svg onload=alert(1)></svg>')));

  const lib = new PhotoLibrary({ dataDir: tmp('edge-photos-') });
  assert.deepEqual(lib.list(), []);
  const a = lib.add({ name: 'desk.png', dataUrl: PNG_URL });
  const b = lib.add({ name: 'desk.png', dataUrl: PNG_URL });
  assert.equal(a, 'desk.png');
  assert.equal(b, 'desk-2.png');
  assert.deepEqual(lib.list().map((p) => p.name), ['desk-2.png', 'desk.png']);

  assert.throws(() => lib.add({ name: 'x.png', dataUrl: 'data:text/html;base64,PGI+' }), /supported image/);
  assert.throws(() => lib.add({ name: 'x.png', dataUrl: `data:image/png;base64,${Buffer.from('not really a png at all').toString('base64')}` }), /not a valid/);
  assert.throws(() => lib.add({ name: 'x.exe', dataUrl: PNG_URL }), /must be/);

  assert.equal(lib.resolve('../desk.png'), null);
  assert.equal(lib.resolve('.desk.png'), null);
  assert.equal(lib.resolve('missing.png'), null);
  assert.equal(lib.resolve('desk.png').mime, 'image/png');
  lib.remove('desk-2.png');
  assert.deepEqual(lib.list().map((p) => p.name), ['desk.png']);
  assert.throws(() => lib.remove('../desk.png'), /not found/);
});

test('Crypto ticker parsing, countdowns, and dashboard preference sanitizers', async () => {
  assert.deepEqual(normalizeCoinIds('Bitcoin, ethereum ethereum, <script>, solana'), ['bitcoin', 'ethereum', 'solana']);
  assert.equal(normalizeCoinIds(Array.from({ length: 20 }, (_, i) => `c${i}`)).length, 8);

  let requested = '';
  const fakeFetch = async (url) => {
    requested = url;
    return {
      ok: true,
      status: 200,
      json: async () => [
        { id: 'ethereum', symbol: 'eth', name: 'Ethereum', current_price: 3000, price_change_percentage_24h: -1.5, sparkline_in_7d: { price: Array.from({ length: 168 }, (_, i) => 2900 + i) } },
        { id: 'bitcoin', symbol: 'btc', name: 'Bitcoin', current_price: 90000, price_change_percentage_24h: 2.25, high_24h: 91000, low_24h: 88000 },
        { id: 'broken', symbol: 'x', current_price: 'n/a' },
      ],
    };
  };
  const items = await fetchMarkets(['bitcoin', 'ethereum'], fakeFetch);
  assert.ok(requested.includes('ids=bitcoin%2Cethereum'));
  assert.deepEqual(items.map((c) => c.symbol), ['BTC', 'ETH']);
  assert.equal(items[1].spark.length, 42);
  assert.equal(items[0].changePct, 2.25);
  await assert.rejects(fetchMarkets(['bitcoin'], async () => ({ ok: false, status: 429 })), /busy/);

  const desk = new DeskAppsManager({ dataDir: tmp('edge-desk13-'), fetchImpl: fakeFetch, nowFn: () => new Date('2026-06-01T12:00:00') });
  assert.equal(desk.getSnapshot().countdowns[0].date, '2027-01-01');
  assert.throws(() => desk.mutateCountdowns({ action: 'add', label: '', date: '2026-07-04' }), /name/);
  assert.throws(() => desk.mutateCountdowns({ action: 'add', label: 'Bad', date: '07/04/2026' }), /valid date/);
  const snap = desk.mutateCountdowns({ action: 'add', label: 'Launch day', date: '2026-07-04', icon: '🚀' });
  assert.equal(snap.countdowns[0].label, 'Launch day'); // sorted by date
  desk.mutateCountdowns({ action: 'delete', id: snap.countdowns[0].id });
  assert.equal(desk.getSnapshot().countdowns.length, 1);

  assert.throws(() => desk.updateMarketConfig({ coins: '!!!' }), /at least one/);
  desk.updateMarketConfig({ coins: 'bitcoin, ethereum' });
  await desk.refreshMarkets();
  assert.equal(desk.getSnapshot().markets.items.length, 2);
  assert.equal(desk.getSnapshot().markets.error, null);

  assert.deepEqual(sanitizeScreensaver({ idleMin: 999, scene: 'evil', showClock: 0 }), { idleMin: 240, scene: 'starfield', showClock: false });
  assert.equal(sanitizeScreensaver({ idleMin: 5, scene: 'photos' }).scene, 'photos');
  assert.equal(sanitizeAutoCycle(3), 10);
  assert.equal(sanitizeAutoCycle(0), 0);
  assert.equal(sanitizeAutoCycle(99999), 3600);

  // New widgets are in the catalog and the Glance page fills the grid.
  for (const id of ['photo-frame', 'countdowns', 'break-buddy', 'market-ticker']) assert.ok(WIDGET_CATALOG.some((w) => w.id === id), id);
  assert.ok(DEFAULT_GRID_PAGES.some((p) => p.id === 'glance'));
});

test('Photo, countdown, and dashboard-preference API routes', async () => {
  const dir = tmp('edge-api13-');
  const srv = await createXeneonServer({ port: 0, host: '127.0.0.1', dataDir: dir, forceVirtual: true, keySpacingMs: 0, backgroundJobs: false });
  const post = (url, body, headers = {}) => fetch(`${srv.url}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    const blocked = await post('/api/photos', { name: 'a.png', dataUrl: PNG_URL }, { Origin: 'https://evil.example' });
    assert.equal(blocked.status, 403);

    const up = await (await post('/api/photos', { name: 'wall.png', dataUrl: PNG_URL })).json();
    assert.equal(up.ok, true);
    assert.equal(up.data.name, 'wall.png');

    const listed = await (await fetch(`${srv.url}/api/photos`)).json();
    assert.equal(listed.data.photos.length, 1);
    assert.equal(listed.data.folder, path.join(dir, 'photos'));

    const img = await fetch(`${srv.url}/photos/wall.png`);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/png');
    assert.equal(img.headers.get('x-content-type-options'), 'nosniff');
    assert.equal((await fetch(`${srv.url}/photos/..%2Fui-state.json`)).status, 404);
    assert.equal((await fetch(`${srv.url}/photos/missing.png`)).status, 404);

    const bad = await post('/api/photos', { name: 'x.png', dataUrl: 'data:image/png;base64,AAAA' });
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).code, 'BAD_INPUT');
    const notJson = await fetch(`${srv.url}/api/desk/todos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
    assert.equal(notJson.status, 400);
    assert.equal((await post('/api/desk/todos', { action: 'add', text: '' })).status, 400);
    assert.equal((await fetch(`${srv.url}/api/photos/nope.png`, { method: 'DELETE' })).status, 404);

    const del = await fetch(`${srv.url}/api/photos/wall.png`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.equal((await (await fetch(`${srv.url}/api/status`)).json()).data.photos.length, 0);

    const cd = await (await post('/api/desk/countdowns', { action: 'add', label: 'Trip', date: '2030-05-01' })).json();
    assert.ok(cd.data.countdowns.some((c) => c.label === 'Trip'));

    const ui = await (await post('/api/ui-state', { screensaver: { idleMin: 10, scene: 'rain' }, autoCycleSec: 5 })).json();
    assert.deepEqual(ui.data.screensaver, { idleMin: 10, scene: 'rain', showClock: true });
    assert.equal(ui.data.autoCycleSec, 10);
  } finally {
    await srv.close();
  }
});
