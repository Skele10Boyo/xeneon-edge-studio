import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DeskAppsManager,
  describeAqi,
  fetchAirQuality,
  fetchSteamDeals,
  fetchHackerNewsTop,
  parseRssOrAtom,
  todayKey,
} from '../src/core/desk-apps.mjs';
import { fetchOpenMeteoWeather } from '../src/core/integrations.mjs';
import { evaluateExpression } from '../src/renderer/desk-widgets.mjs';
import { WIDGET_CATALOG, DEFAULT_GRID_PAGES } from '../src/renderer/widgets.mjs';
import { createXeneonServer } from '../src/server/api-server.mjs';

test('DeskAppsManager handles todos, habits with daily rollover, snippets, OBS counter files, local events, and arcade bests', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-desk-test-'));
  let fakeNow = new Date('2026-12-26T15:00:00');
  try {
    const mgr = new DeskAppsManager({ dataDir: dir, nowFn: () => fakeNow });

    // Starter todos + add/toggle/pin/clear-done
    let snap = mgr.mutateTodos({ action: 'add', text: 'Test widget gallery', pinned: true });
    const added = snap.todos.find((t) => t.text === 'Test widget gallery');
    assert.ok(added && added.pinned);
    snap = mgr.mutateTodos({ action: 'toggle', id: added.id });
    assert.equal(snap.todos.find((t) => t.id === added.id).done, true);
    snap = mgr.mutateTodos({ action: 'clear-done' });
    assert.equal(snap.todos.some((t) => t.id === added.id), false);

    // Habits increment & automatic daily rollover
    snap = mgr.mutateHabits({ action: 'increment', id: 'hb-water', delta: 3 });
    assert.equal(snap.habits.find((h) => h.id === 'hb-water').count, 3);
    assert.equal(snap.habits.find((h) => h.id === 'hb-water').lastDate, todayKey(fakeNow));
    fakeNow = new Date('2026-12-27T08:00:00');
    snap = mgr.getSnapshot();
    assert.equal(snap.habits.find((h) => h.id === 'hb-water').count, 0);

    // Snippets CRUD
    snap = mgr.mutateSnippets({ action: 'add', label: 'Ping', text: 'ping 1.1.1.1', category: 'Dev' });
    const snip = snap.snippets.find((s) => s.label === 'Ping');
    assert.ok(snip);
    snap = mgr.mutateSnippets({ action: 'update', id: snip.id, text: 'ping 8.8.8.8' });
    assert.equal(snap.snippets.find((s) => s.id === snip.id).text, 'ping 8.8.8.8');
    snap = mgr.mutateSnippets({ action: 'delete', id: snip.id });
    assert.equal(snap.snippets.some((s) => s.id === snip.id), false);

    // Counters write plain-text files for OBS Text (GDI+)
    snap = mgr.mutateCounters({ action: 'step', id: 'ct-wins', delta: 5 });
    assert.equal(snap.counters.find((c) => c.id === 'ct-wins').value, 5);
    assert.equal(fs.readFileSync(path.join(dir, 'counters', 'wins.txt'), 'utf8').trim(), '5');
    snap = mgr.mutateCounters({ action: 'reset', id: 'ct-wins' });
    assert.equal(fs.readFileSync(path.join(dir, 'counters', 'wins.txt'), 'utf8').trim(), '0');

    // Local events add/delete
    snap = mgr.mutateEvents({ action: 'add', summary: 'Stand-up', time: '09:30', location: 'Desk' });
    assert.equal(snap.localEvents.length, 1);
    snap = mgr.mutateEvents({ action: 'delete', id: snap.localEvents[0].id });
    assert.equal(snap.localEvents.length, 0);

    // Arcade best scores (breaker higher wins, reflex lower wins)
    snap = mgr.recordScore({ game: 'breaker', score: 120 });
    snap = mgr.recordScore({ game: 'breaker', score: 80 });
    assert.equal(snap.arcade.breakerBest, 120);
    snap = mgr.recordScore({ game: 'reflex', score: 265 });
    snap = mgr.recordScore({ game: 'reflex', score: 310 });
    snap = mgr.recordScore({ game: 'reflex', score: 42 }); // ignored (<80 ms)
    assert.equal(snap.arcade.reflexBestMs, 265);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AQI, weather sunrise/sunset, Steam deals, HN, and RSS/Atom parsers handle live-shaped payloads safely', async () => {
  assert.deepEqual(describeAqi(null), { label: 'Unavailable', level: 'muted' });
  assert.deepEqual(describeAqi(28), { label: 'Good', level: 'ok' });
  assert.deepEqual(describeAqi(88), { label: 'Moderate', level: 'warn' });
  assert.deepEqual(describeAqi(180), { label: 'Unhealthy', level: 'crit' });

  const aq = await fetchAirQuality(47.6, -122.3, async () => ({
    ok: true,
    json: async () => ({ current: { us_aqi: 41, european_aqi: 19, pm2_5: 7.44, pm10: 14.2, uv_index: 2.3 } }),
  }));
  assert.equal(aq.usAqi, 41);
  assert.equal(aq.label, 'Good');
  assert.equal(aq.pm25, 7.4);

  const weather = await fetchOpenMeteoWeather(47.6, -122.3, 'imperial', async () => ({
    ok: true,
    json: async () => ({
      current: { temperature_2m: 51, apparent_temperature: 47, relative_humidity_2m: 70, wind_speed_10m: 8, weather_code: 2 },
      daily: {
        time: ['2026-12-26'],
        temperature_2m_max: [54],
        temperature_2m_min: [41],
        weather_code: [2],
        precipitation_probability_max: [20],
        sunrise: ['2026-12-26T07:57'],
        sunset: ['2026-12-26T16:23'],
        uv_index_max: [1.4],
      },
    }),
  }));
  assert.equal(weather.sunrise, '2026-12-26T07:57');
  assert.equal(weather.sunset, '2026-12-26T16:23');
  assert.equal(weather.uvMax, 1.4);

  const deals = await fetchSteamDeals(async () => ({
    ok: true,
    json: async () => ({
      specials: {
        items: [
          { id: 1091500, name: 'Cyberpunk 2077', discount_percent: 55, final_price: 2699, original_price: 5999 },
          { id: 1091500, name: 'Duplicate', discount_percent: 55, final_price: 2699, original_price: 5999 },
          { id: 500, name: 'Not discounted', discount_percent: 0, final_price: 999, original_price: 999 },
        ],
      },
    }),
  }));
  assert.equal(deals.length, 1);
  assert.equal(deals[0].discountPct, 55);
  assert.equal(deals[0].finalPrice, '$26.99');
  assert.equal(deals[0].steamUri, 'steam://store/1091500');

  const hn = await fetchHackerNewsTop(async () => ({
    ok: true,
    json: async () => ({
      hits: [
        { objectID: '42', title: 'Cool Post', points: 250, num_comments: 40, url: 'https://example.com/post' },
        { objectID: '43', title: 'Ask HN', points: 99, num_comments: 12, url: 'javascript:alert(1)' },
      ],
    }),
  }));
  assert.equal(hn[0].host, 'example.com');
  assert.equal(hn[1].url, 'https://news.ycombinator.com/item?id=43');

  const rssItems = parseRssOrAtom(`
    <rss><channel>
      <item><title><![CDATA[Hello &amp; <b>World</b> &#x2605;]]></title><link>https://blog.example.com/1</link><pubDate>Sat, 26 Dec 2026</pubDate></item>
      <item><title>Bad Link</title><link>javascript:evil()</link></item>
    </channel></rss>`);
  assert.equal(rssItems.length, 1);
  assert.equal(rssItems[0].title, 'Hello & World ★');
  assert.equal(rssItems[0].host, 'blog.example.com');

  const atomItems = parseRssOrAtom(`
    <feed>
      <entry><title>Atom Story</title><link rel="alternate" href="https://atom.example.com/story"/><updated>2026-12-26</updated></entry>
    </feed>`);
  assert.equal(atomItems.length, 1);
  assert.equal(atomItems[0].url, 'https://atom.example.com/story');
});

test('Safe calculator evaluator, widget catalog integrity, and /api/desk endpoints work end-to-end', async () => {
  assert.equal(evaluateExpression('(12 + 8) × 3 ÷ 4'), 15);
  assert.equal(evaluateExpression('-5 + 10 % 4'), -3);
  assert.throws(() => evaluateExpression('1/0'));
  assert.throws(() => evaluateExpression('process.exit(1)'));

  // 29 catalog entries (28 built-in + custom-slot) and all default page tiles exist
  assert.ok(WIDGET_CATALOG.length >= 28);
  const ids = new Set(WIDGET_CATALOG.map((w) => w.id));
  for (const p of DEFAULT_GRID_PAGES) {
    assert.equal(p.tiles.reduce((acc, t) => acc + t.col * t.row, 0), 36, `Page ${p.id} fills 12x3 grid`);
    for (const t of p.tiles) assert.ok(ids.has(t.widget), `Unknown widget ${t.widget} on page ${p.id}`);
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-desk-api-'));
  const srv = await createXeneonServer({ port: 0, host: '127.0.0.1', dataDir: dir, forceVirtual: true, keySpacingMs: 0, backgroundJobs: false });
  try {
    const blocked = await fetch(`${srv.url}/api/desk/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ action: 'add', text: 'nope' }),
    });
    assert.equal(blocked.status, 403);

    const status = await (await fetch(`${srv.url}/api/status`)).json();
    assert.ok(status.data.desk);

    const todoRes = await (await fetch(`${srv.url}/api/desk/todos`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'add', text: 'Ship v1.2.0' }),
    })).json();
    assert.equal(todoRes.ok, true);
    assert.ok(todoRes.data.todos.some((t) => t.text === 'Ship v1.2.0'));

    const clipRes = await (await fetch(`${srv.url}/api/desk/clipboard`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'hello clipboard' }),
    })).json();
    assert.equal(clipRes.ok, true);
    assert.equal(clipRes.data.length, 15);
  } finally {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
