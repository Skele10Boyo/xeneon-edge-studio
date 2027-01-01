import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { NetworkProbe, summarizeSamples, tcpPing } from '../src/core/net-probe.mjs';
import { ObsWebSocketClient, computeObsAuthToken } from '../src/core/obs-client.mjs';
import {
  fetchHomeAssistantStates,
  toggleHomeAssistantEntity,
  formatWebhookPayload,
  geocodeCity,
  fetchOpenMeteoWeather,
  describeWeatherCode,
} from '../src/core/integrations.mjs';
import { Scheduler, validateRule } from '../src/core/scheduler.mjs';
import { AutostartManager } from '../src/core/autostart.mjs';
import { MacroRunner, normalizeTile } from '../src/core/macro-runner.mjs';
import { attachWsServer } from '../src/server/ws-lite.mjs';
import { createXeneonServer, redactIntegrations, isTrustedRequest } from '../src/server/api-server.mjs';

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

test('network probe computes avg / jitter / loss from real-shaped samples', async () => {
  const s = summarizeSamples([10, 14, null, 12]);
  assert.equal(s.lossPct, 25);
  assert.equal(s.avgMs, 12);
  assert.equal(s.jitterMs, 3); // |14-10| + |12-14| over 2 gaps
  assert.equal(summarizeSamples([null, null]).avgMs, null);

  const seq = [20, 22, 21];
  const probe = new NetworkProbe({ targets: [{ id: 'a', label: 'A', host: 'x', port: 1 }], pingFn: async () => seq.shift() });
  await probe.sampleOnce(); await probe.sampleOnce(); await probe.sampleOnce();
  const sum = probe.getSummary();
  assert.equal(sum.primaryMs, 21);
  assert.equal(sum.lossPct, 0);

  // Real TCP handshake against a local listener
  const srv = http.createServer();
  const port = await listen(srv);
  const ms = await tcpPing('127.0.0.1', port, 1000);
  assert.ok(typeof ms === 'number' && ms >= 0 && ms < 1000);
  srv.close();
  assert.equal(await tcpPing('127.0.0.1', 1, 500), null);
});

test('OBS client speaks obs-websocket v5: auth, scene list, events, requests', async () => {
  const password = 'hunter2';
  const salt = 'c2FsdA==';
  const challenge = 'Y2hhbGxlbmdl';
  const received = [];
  const httpSrv = http.createServer();
  const wss = attachWsServer(httpSrv, {
    path: '/',
    onConnection(client) {
      client.sendJson({ op: 0, d: { obsWebSocketVersion: '5.5.0', rpcVersion: 1, authentication: { salt, challenge } } });
      client.on('message', (text) => {
        const msg = JSON.parse(text);
        received.push(msg);
        if (msg.op === 1) {
          if (msg.d.authentication !== computeObsAuthToken(password, salt, challenge)) { client.close(); return; }
          client.sendJson({ op: 2, d: { negotiatedRpcVersion: 1 } });
        } else if (msg.op === 6) {
          const { requestType, requestId } = msg.d;
          const ok = (responseData = {}) => client.sendJson({ op: 7, d: { requestType, requestId, requestStatus: { result: true, code: 100 }, responseData } });
          if (requestType === 'GetSceneList') ok({ currentProgramSceneName: 'Game', scenes: [{ sceneName: 'BRB' }, { sceneName: 'Game' }, { sceneName: 'Intro' }] });
          else if (requestType === 'GetStreamStatus') ok({ outputActive: false, outputSkippedFrames: 0 });
          else if (requestType === 'GetRecordStatus') ok({ outputActive: false });
          else if (requestType === 'ToggleRecord') ok({ outputActive: true });
          else if (requestType === 'SetCurrentProgramScene') {
            ok();
            client.sendJson({ op: 5, d: { eventType: 'CurrentProgramSceneChanged', eventData: { sceneName: msg.d.requestData.sceneName } } });
          } else client.sendJson({ op: 7, d: { requestType, requestId, requestStatus: { result: false, code: 204, comment: 'nope' } } });
        }
      });
    },
  });
  const port = await listen(httpSrv);

  const obs = new ObsWebSocketClient({ host: '127.0.0.1', port, password, enabled: true, reconnectMs: 0 });
  await obs.connect();
  let st = obs.getState();
  assert.equal(st.status, 'connected');
  assert.equal(st.obsVersion, '5.5.0');
  assert.equal(st.currentScene, 'Game');
  assert.deepEqual(st.scenes, ['Intro', 'Game', 'BRB']);
  assert.equal(st.hasPassword, true);
  assert.equal('password' in st, false, 'password never exposed in state');

  st = await obs.toggleRecord();
  assert.equal(st.recording, true);
  await obs.setScene('BRB');
  assert.equal(obs.getState().currentScene, 'BRB');
  await assert.rejects(() => obs.request('Bogus'), /nope/);
  assert.ok(received.some((m) => m.op === 1 && m.d.eventSubscriptions > 0));

  obs.enabled = false;
  obs.disconnect();
  assert.equal(obs.getState().status, 'disabled');

  // Wrong / missing password is reported clearly
  const noPw = new ObsWebSocketClient({ host: '127.0.0.1', port, enabled: true, reconnectMs: 0 });
  await assert.rejects(() => noPw.connect(), /requires a password/);
  noPw.enabled = false; noPw.disconnect();
  wss.closeAll();
  httpSrv.close();
});

test('Home Assistant: reads entity states and toggles via the REST API', async () => {
  const calls = [];
  const srv = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    if (req.headers.authorization !== 'Bearer tok') { res.writeHead(401); res.end(); return; }
    if (req.url === '/api/states/light.desk') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ state: 'on', attributes: { friendly_name: 'Desk Lamp' } })); return; }
    if (req.url === '/api/states/sensor.office_temp') { res.writeHead(200); res.end(JSON.stringify({ state: '21.5', attributes: { friendly_name: 'Office', unit_of_measurement: '°C' } })); return; }
    if (req.url.startsWith('/api/services/')) { res.writeHead(200); res.end('[]'); return; }
    res.writeHead(404); res.end();
  });
  const port = await listen(srv);
  const cfg = { url: `http://127.0.0.1:${port}/`, token: 'tok' };
  const states = await fetchHomeAssistantStates(cfg, ['light.desk', 'sensor.office_temp', 'switch.missing']);
  assert.deepEqual(states.map((s) => [s.name, s.state]), [['Desk Lamp', 'on'], ['Office', '21.5'], ['switch.missing', 'unavailable']]);
  assert.equal(states[1].unit, '°C');

  await toggleHomeAssistantEntity(cfg, 'light.desk');
  const svc = calls.find((c) => c.url === '/api/services/homeassistant/toggle');
  assert.ok(svc && JSON.parse(svc.body).entity_id === 'light.desk');
  await toggleHomeAssistantEntity(cfg, 'scene.movie');
  assert.ok(calls.some((c) => c.url === '/api/services/scene/turn_on'));
  await assert.rejects(() => toggleHomeAssistantEntity(cfg, 'sensor.office_temp'), /read-only/);
  await assert.rejects(() => fetchHomeAssistantStates({ url: 'ftp://x', token: 't' }, ['light.a']), /http/);
  srv.close();
});

test('weather + webhook helpers format real API shapes', async () => {
  const fakeFetch = async (url) => ({
    ok: true,
    json: async () => (url.includes('geocoding')
      ? { results: [{ name: 'Austin', admin1: 'Texas', country_code: 'US', latitude: 30.27, longitude: -97.74, timezone: 'America/Chicago' }] }
      : { current: { temperature_2m: 31.6, apparent_temperature: 35, relative_humidity_2m: 40, weather_code: 3, wind_speed_10m: 12.2 },
        daily: { time: ['2026-12-26'], temperature_2m_max: [33], temperature_2m_min: [20], weather_code: [61], precipitation_probability_max: [70] } }),
  });
  const loc = await geocodeCity('austin', fakeFetch);
  assert.equal(loc.city, 'Austin, Texas, US');
  const w = await fetchOpenMeteoWeather(loc.lat, loc.lon, 'metric', fakeFetch);
  assert.equal(w.temp, 32);
  assert.equal(w.tempUnit, '°C');
  assert.equal(w.condition, 'Overcast');
  assert.equal(w.daily[0].label, 'Light rain');
  assert.equal(describeWeatherCode(999), 'Unknown');

  const alert = { source: 'edge-studio', alert: { label: 'CPU too hot', value: 95 } };
  const discord = formatWebhookPayload('https://discord.com/api/webhooks/1/abc', alert);
  assert.match(JSON.parse(discord.body).content, /CPU too hot: 95/);
  assert.ok('text' in JSON.parse(formatWebhookPayload('https://hooks.slack.com/services/x', alert).body));
  assert.equal(formatWebhookPayload('https://ntfy.sh/mytopic', alert).contentType.startsWith('text/plain'), true);
});

test('scheduler fires matching rules once per minute and respects weekdays', async () => {
  const fired = [];
  const sch = new Scheduler({ execute: async (a) => { fired.push(a); return { ok: true }; } });
  sch.setRules([
    { id: 'a', time: '21:30', days: [], action: { type: 'kelvin', kelvin: 4000 } },
    { id: 'b', time: '21:30', days: [1], action: { type: 'blank' } },
    { id: 'c', time: '21:30', enabled: false, action: { type: 'blank' } },
  ]);
  const sat = new Date(2026, 11, 26, 21, 30, 5); // Saturday
  await sch.tick(sat);
  await sch.tick(new Date(2026, 11, 26, 21, 30, 40)); // same minute → no double fire
  assert.deepEqual(fired.map((a) => a.type), ['kelvin']);
  await sch.tick(new Date(2026, 11, 28, 21, 30, 0)); // Monday
  assert.deepEqual(fired.map((a) => a.type), ['kelvin', 'kelvin', 'blank']);
  assert.throws(() => validateRule({ time: '25:00', action: { type: 'blank' } }), /Invalid time/);
  assert.equal(sch.list().log.length, 3);
});

test('autostart writes and removes a per-user Startup entry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-startup-'));
  const mgr = new AutostartManager({ startupDir: dir, launcher: 'C:\\Apps\\Edge Studio\\Edge Studio.exe', supported: true });
  assert.equal(mgr.status().enabled, false);
  mgr.setEnabled(true);
  const body = fs.readFileSync(mgr.entryPath, 'utf8');
  assert.match(body, /start "" \/min "C:\\Apps\\Edge Studio\\Edge Studio.exe"/);
  assert.equal(mgr.status().enabled, true);
  mgr.setEnabled(false);
  assert.equal(fs.existsSync(mgr.entryPath), false);
  assert.throws(() => new AutostartManager({ supported: false }).setEnabled(true), /only available on Windows/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('deck keys validate actions and launch only fixed Windows commands', async () => {
  const launched = [];
  const runner = new MacroRunner({ platform: 'win32', spawnFn: (exe, args) => { launched.push([exe, ...args]); return { pid: 1 }; } });
  await runner.executeMacro({ type: 'system', command: 'lock' });
  await runner.executeMacro({ type: 'url', url: 'https://github.com' });
  await runner.executeMacro({ type: 'launch', path: 'C:\\Games\\game.exe', args: '-novid -high' });
  await runner.executeMacro({ type: 'launch', path: 'C:\\Users\\me\\Desktop\\Notes.lnk' });
  assert.deepEqual(launched, [
    ['rundll32.exe', 'user32.dll,LockWorkStation'],
    ['explorer.exe', 'https://github.com'],
    ['C:\\Games\\game.exe', '-novid', '-high'],
    ['explorer.exe', 'C:\\Users\\me\\Desktop\\Notes.lnk'],
  ]);
  await assert.rejects(() => runner.executeMacro({ type: 'system', command: 'format-c' }), /Unknown Windows action/);
  await assert.rejects(() => runner.executeMacro({ type: 'url', url: 'file:///C:/x.bat' }), /Unsupported URL/);
  assert.throws(() => normalizeTile({ label: 'x', action: { type: 'shell', command: 'rm' } }), /Unknown action type/);
  const t = normalizeTile({ label: 'A very long label that keeps going', color: 'red', action: { type: 'mic-mute' } });
  assert.equal(t.label.length, 24);
  assert.equal(t.color, '#38bdf8');
});

test('API: blocks cross-site requests, redacts secrets, captures presets, saves deck & schedule', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-api-'));
  const startupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'es-api-startup-'));
  const srv = await createXeneonServer({
    port: 0, host: '127.0.0.1', dataDir: tmpDir, forceVirtual: true, keySpacingMs: 0, pollIntervalMs: 60000,
    backgroundJobs: false, autostart: new AutostartManager({ startupDir, launcher: 'C:\\ES\\es.exe', supported: true }),
  });
  const base = srv.url;
  const post = (p, body, headers = {}) => fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    const evil = await post('/api/macros/execute', { action: { type: 'system', command: 'lock' } }, { Origin: 'https://evil.example' });
    assert.equal(evil.status, 403);
    const own = await post('/api/macros/execute', { action: { type: 'mic-mute' } }, { Origin: base });
    assert.equal(own.status, 200);
    assert.equal(isTrustedRequest({ headers: {} }, 1), true);

    let r = await (await post('/api/settings', {
      integrations: { homeAssistantUrl: 'http://ha.local:8123', homeAssistantToken: 'SECRET', homeAssistantEntities: 'light.desk, bad entity, switch.fan', worldClocks: 'Europe/Paris, Not/AZone', obsPassword: 'pw', weatherUnits: 'metric' },
      idlePolicy: { enabled: true, dimAfterSec: 120, dimBacklight: 10 },
      alertRules: [{ id: 'cpu-temp-high', threshold: 80 }],
      autostart: true,
    })).json();
    assert.equal(r.ok, true);
    assert.equal(r.data.integrations.homeAssistantTokenSet, true);
    assert.equal(r.data.integrations.homeAssistantToken, undefined);
    assert.deepEqual(r.data.integrations.homeAssistantEntities, ['light.desk', 'switch.fan']);
    assert.deepEqual(r.data.integrations.worldClocks, ['Europe/Paris']);
    assert.equal(r.data.idlePolicy.dimAfterSec, 120);
    assert.equal(r.data.alertRules.find((x) => x.id === 'cpu-temp-high').threshold, 80);
    assert.equal(r.data.autostart.enabled, true);

    // Blank secret keeps stored value; snapshot never contains it
    await post('/api/settings', { integrations: { homeAssistantToken: '' } });
    const snap = (await (await fetch(`${base}/api/status`)).json()).data;
    assert.equal(snap.uiState.integrations.homeAssistantTokenSet, true);
    assert.ok(!JSON.stringify(snap).includes('SECRET'));
    assert.equal(snap.app.name, 'Edge Studio');
    assert.equal(snap.smartHome.configured, true);
    assert.deepEqual(redactIntegrations({ obsPassword: 'x' }), {
      homeAssistantTokenSet: false,
      obsPasswordSet: true,
      icsUrlSet: false,
      icsUrl: '',
      webhookUrlSet: false,
      webhookUrl: '',
    });

    await post('/api/hardware/settings', { backlight: 33 });
    const cap = await (await post('/api/presets/capture', { label: 'Late Night' })).json();
    assert.equal(cap.data.name, 'late-night');
    assert.equal(cap.data.hardware.backlight, 33);
    const exp = await (await fetch(`${base}/api/presets/late-night/export`)).json();
    assert.equal(exp.preset.label, 'Late Night');

    const types = (await (await fetch(`${base}/api/macros/types`)).json()).data;
    assert.ok(types.systemCommands.some((c) => c.id === 'screenshot'));
    const pages = (await (await post('/api/macros/pages', { pages: [{ id: 'p', name: 'Mine', tiles: [{ label: 'Spotify', icon: '♫', color: '#1db954', action: { type: 'url', url: 'spotify:' } }] }] })).json()).data;
    assert.equal(pages[0].tiles[0].label, 'Spotify');
    const badDeck = await post('/api/macros/pages', { pages: [{ tiles: [{ action: { type: 'url', url: 'javascript:alert(1)' } }] }] });
    assert.equal(badDeck.status, 400);

    const sched = (await (await post('/api/schedule', { rules: [{ id: 'n', label: 'Night', time: '22:00', action: { type: 'preset', preset: 'cinema-stealth' } }] })).json()).data;
    assert.equal(sched.rules[0].time, '22:00');

    const ha = await post('/api/integrations/smarthome', { id: 'light.desk' });
    assert.equal(ha.status, 500, 'unreachable HA host surfaces an error instead of faking a toggle');
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(startupDir, { recursive: true, force: true });
  }
});
