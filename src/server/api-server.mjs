import http from 'node:http';
import fs from 'node:fs';
import { pipeline } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PlatformBridge } from '../core/win-bridge.mjs';
import { HardwareController } from '../core/hardware-controller.mjs';
import { SonoraCoexistenceManager, APP_DEFAULTS } from '../core/sonora-coexistence.mjs';
import { PresetEngine } from '../core/preset-engine.mjs';
import { HealthMonitor } from '../core/health-monitor.mjs';
import { ObsWebSocketClient } from '../core/obs-client.mjs';
import { MacroRunner, MACRO_ACTION_TYPES, SYSTEM_COMMANDS } from '../core/macro-runner.mjs';
import { CustomWidgetLoader } from '../core/custom-widget-loader.mjs';
import { NetworkProbe, DEFAULT_PROBE_TARGETS } from '../core/net-probe.mjs';
import { Scheduler } from '../core/scheduler.mjs';
import { AutostartManager } from '../core/autostart.mjs';
import { DeskAppsManager } from '../core/desk-apps.mjs';
import { InputError } from '../core/errors.mjs';
import { PhotoLibrary, MAX_PHOTO_BYTES } from '../core/photo-library.mjs';
import { nativeScriptPath } from '../core/app-paths.mjs';
import { saveJson, readJsonSafe } from '../core/json-store.mjs';
import { normalizeTile } from '../core/macro-runner.mjs';
import {
  fetchOpenMeteoWeather,
  geocodeCity,
  parseIcsCalendar,
  sendAlertWebhook,
  fetchHomeAssistantStates,
  toggleHomeAssistantEntity,
} from '../core/integrations.mjs';
import { MENU_ONLY_SETTINGS, MENU_ONLY_MAP, READABLE_SETTINGS } from '../core/protocol-spec.mjs';
import { sanitizeCircadian, computeCircadianTarget, CircadianController } from '../core/circadian.mjs';
import { createBackupBundle, validateAndApplyBackup } from '../core/backup-bundle.mjs';
import { attachWsServer } from './ws-lite.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDERER_DIR = path.resolve(__dirname, '..', 'renderer');
const PKG = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8'));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

const SECURITY_HEADERS = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'no-referrer',
});

function sendJson(res, status, payload) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

/** Stream a file; a missing/locked file ends the response instead of crashing the process. */
function sendFile(res, file, headers) {
  res.writeHead(200, { ...SECURITY_HEADERS, ...headers });
  pipeline(fs.createReadStream(file), res, (err) => {
    if (err) res.destroy();
  });
}

async function readBody(req, maxBytes = 4 * 1024 * 1024) {
  const chunks = [];
  let len = 0;
  for await (const c of req) {
    len += c.length;
    if (len > maxBytes) throw new InputError('Request payload too large', 413);
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new InputError('Request body is not valid JSON');
  }
}

const readJsonFile = readJsonSafe;
const writeJsonFile = saveJson;

export const DEFAULT_INTEGRATIONS = Object.freeze({
  weatherLat: 47.6062,
  weatherLon: -122.3321,
  weatherCity: 'Seattle, Washington, US',
  weatherUnits: 'imperial',
  worldClocks: ['America/Los_Angeles', 'America/New_York', 'Europe/London', 'Asia/Tokyo'],
  icsUrl: '',
  homeAssistantUrl: '',
  homeAssistantToken: '',
  homeAssistantEntities: [],
  webhookUrl: '',
  obsEnabled: false,
  obsHost: '127.0.0.1',
  obsPort: 4455,
  obsPassword: '',
  pingTargets: DEFAULT_PROBE_TARGETS.map((t) => ({ ...t })),
});

const SECRET_KEYS = ['homeAssistantToken', 'obsPassword'];
// URLs that work as passwords on their own (secret iCal address, Discord/Slack webhook)
const SECRET_URL_KEYS = ['icsUrl', 'webhookUrl'];

/** Never send stored secrets back to the browser; expose only whether they are set. */
export function redactIntegrations(integrations) {
  const out = { ...integrations };
  for (const k of SECRET_KEYS) {
    out[`${k}Set`] = Boolean(out[k]);
    delete out[k];
  }
  for (const k of SECRET_URL_KEYS) {
    out[`${k}Set`] = Boolean(out[k]);
    out[k] = maskUrl(out[k]);
  }
  return out;
}

/** Show only scheme + host of a secret URL, e.g. "https://discord.com/…". */
export function maskUrl(u) {
  if (!u) return '';
  try {
    const url = new URL(String(u));
    return `${url.protocol}//${url.host}/…`;
  } catch {
    return '…';
  }
}

/**
 * Only answer requests addressed to this machine by name. Blocks DNS-rebinding, where a
 * website points its own hostname at 127.0.0.1 to read the local API.
 */
export function isAllowedHost(req, port, bindHost = '127.0.0.1') {
  const h = String(req.headers.host || '').toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}` || h === `${String(bindHost).toLowerCase()}:${port}`;
}

const PING_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$|^\[?[0-9a-f:.]+\]?$/i;

/** Clean ping targets before they are stored: valid host, port 1-65535, at most 4. */
export function sanitizePingTargets(list) {
  if (!Array.isArray(list)) throw new InputError('pingTargets must be a list');
  const out = [];
  for (const [i, t] of list.entries()) {
    const host = String(t?.host || '').trim();
    const port = Number(t?.port);
    if (!host || host.length > 253 || !PING_HOST_RE.test(host)) throw new InputError(`Invalid ping host: ${host || '(empty)'}`);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new InputError(`Invalid port for ${host}: use 1-65535`);
    out.push({ id: String(t.id || `t${i}`).slice(0, 24), label: String(t.label || host).slice(0, 40), host, port });
    if (out.length === 4) break;
  }
  return out;
}

const MAX_NOTES_CHARS = 20000;

/** Shape checks for POST /api/ui-state so a bad client can't store junk that breaks the dashboard. */
export function sanitizeUiStatePatch(body) {
  const out = {};
  const str = (v, max) => typeof v === 'string' && v.length <= max;
  if ('theme' in body) {
    if (!str(body.theme, 40) || !/^[a-z0-9-]+$/i.test(body.theme)) throw new InputError('Invalid theme');
    out.theme = body.theme;
  }
  if ('customTheme' in body) {
    const ct = body.customTheme;
    if (!ct || typeof ct !== 'object') throw new InputError('customTheme must be an object');
    const clean = {};
    for (const k of ['bg', 'card', 'accent', 'text']) {
      if (!/^#[0-9a-f]{6}$/i.test(String(ct[k] || ''))) throw new InputError(`customTheme.${k} must be a #rrggbb colour`);
      clean[k] = ct[k];
    }
    out.customTheme = clean;
  }
  if ('activePage' in body) {
    if (!str(body.activePage, 40)) throw new InputError('Invalid activePage');
    out.activePage = body.activePage;
  }
  if ('layoutMode' in body) {
    if (!str(body.layoutMode, 20)) throw new InputError('Invalid layoutMode');
    out.layoutMode = body.layoutMode;
  }
  if ('notes' in body) {
    if (typeof body.notes !== 'string') throw new InputError('notes must be text');
    out.notes = body.notes.slice(0, MAX_NOTES_CHARS);
  }
  if ('gridPages' in body) {
    const gp = body.gridPages;
    const ok = Array.isArray(gp) && gp.length <= 20 && gp.every((p) => p && typeof p === 'object' && str(p.id, 40) && (p.tiles === undefined || (Array.isArray(p.tiles) && p.tiles.length <= 40)));
    if (!ok) throw new InputError('Invalid page layout');
    if (JSON.stringify(gp).length > 200000) throw new InputError('Page layout too large');
    out.gridPages = gp;
  }
  return out;
}

/**
 * Only accept state-changing requests from this app's own pages (or non-browser clients
 * like the CLI, which send no Origin). Blocks other websites from driving the local API.
 */
export function isTrustedRequest(req, port) {
  const origin = req.headers.origin;
  if (!origin) return true;
  const allowed = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  return allowed.has(origin);
}

const SCREENSAVER_SCENES = ['starfield', 'orbs', 'rain', 'synthgrid', 'ripples', 'photos'];

/** Dashboard screensaver: after N idle minutes show art/photos with a big clock (0 = off). */
export function sanitizeScreensaver(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const idleMin = Math.round(Number(r.idleMin));
  return {
    idleMin: Number.isFinite(idleMin) ? Math.max(0, Math.min(240, idleMin)) : 0,
    scene: SCREENSAVER_SCENES.includes(r.scene) ? r.scene : 'starfield',
    showClock: r.showClock === undefined ? true : Boolean(r.showClock),
  };
}

/** Auto-rotate dashboard pages every N seconds (0 = off, otherwise 10–3600). */
export function sanitizeAutoCycle(raw) {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(10, Math.min(3600, n));
}

export const POLL_MODE_MS = Object.freeze({
  fast: 1000,
  balanced: 1500,
  lean: 3000,
  eco: 5000,
});

/** Adaptive telemetry polling profile and game auto-lean preference. */
export function sanitizePerformance(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const pollMode = Object.prototype.hasOwnProperty.call(POLL_MODE_MS, r.pollMode) ? r.pollMode : 'balanced';
  return {
    pollMode,
    gameAutoLean: r.gameAutoLean === undefined ? true : Boolean(r.gameAutoLean),
  };
}

async function readResponseTextLimited(res, maxBytes = 2 * 1024 * 1024) {
  if (!res.body?.getReader) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('Response too large');
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error('Response too large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function urlOrigin(u) {
  try {
    const x = new URL(String(u));
    return `${x.protocol}//${x.host}`.toLowerCase();
  } catch {
    return '';
  }
}

export async function createXeneonServer(opts = {}) {
  const host = opts.host || '127.0.0.1';
  const port = opts.port ?? Number(process.env.XENEON_PORT || APP_DEFAULTS.port);
  const dataDir = path.resolve(opts.dataDir || process.env.XENEON_DATA_DIR || path.join(process.cwd(), '.xeneon-data'));
  const explicitPollIntervalMs = opts.pollIntervalMs;
  const enableBackgroundJobs = opts.backgroundJobs !== false;

  const bridge = new PlatformBridge({ forceVirtual: Boolean(opts.forceVirtual) });
  await bridge.init();

  const hw = new HardwareController({ bridge, dataDir, keySpacingMs: opts.keySpacingMs });
  const sonora = new SonoraCoexistenceManager({ bridge });
  const presets = new PresetEngine({ hardwareController: hw, dataDir });
  const health = new HealthMonitor({ dataDir });
  const customWidgets = new CustomWidgetLoader({ dataDir });
  const autostart = opts.autostart || new AutostartManager();
  const deskApps = new DeskAppsManager({ dataDir });
  const photos = new PhotoLibrary({ dataDir });
  const circadian = new CircadianController();
  let systemSuspended = false;
  let gameLeanActive = false;

  // Seed one sample custom widget (shows how the iCUE-compatible widget API works)
  if (customWidgets.listWidgets().length === 0) {
    customWidgets.createWidget({
      id: 'cpu-temp-badge',
      name: 'CPU Badge (sample)',
      type: 'icuewidget',
      description: 'Sample iCUE-compatible widget showing live CPU temperature and load.',
      html: `<div style="display:flex;align-items:center;justify-content:space-between;height:100%;padding:8px 14px;box-sizing:border-box;background:linear-gradient(135deg,rgba(245,158,11,.14),rgba(15,23,42,.9));border:1px solid rgba(245,158,11,.35);border-radius:12px;font-family:system-ui;color:#eef2f7;">
        <div><div style="font-size:11px;letter-spacing:.08em;opacity:.7;">CPU TEMP</div><div id="temp" style="font-size:28px;font-weight:800;color:#fbbf24;">--</div></div>
        <div style="text-align:right;"><div style="font-size:11px;opacity:.7;">CPU LOAD</div><div id="load" style="font-size:22px;font-weight:700;">--%</div></div>
      </div>`,
      js: `window.icue.sensors.subscribe((d) => {
        if (!d?.cpu) return;
        document.getElementById('temp').textContent = d.cpu.tempC == null ? 'n/a' : Math.round(d.cpu.tempC) + '°C';
        document.getElementById('load').textContent = Math.round(d.cpu.loadPct) + '%';
      });`,
    });
  }

  const stateFile = path.join(dataDir, 'ui-state.json');
  const uiState = readJsonFile(stateFile, {});
  uiState.theme ??= 'obsidian-ember';
  uiState.customTheme ??= { bg: '#0c1018', card: '#141a26', accent: '#f59e0b', text: '#eef2f7' };
  uiState.activePage ??= 'system';
  uiState.layoutMode ??= 'full';
  uiState.notes ??= '';
  uiState.integrations = { ...DEFAULT_INTEGRATIONS, ...(uiState.integrations || {}) };
  try {
    uiState.integrations.pingTargets = sanitizePingTargets(uiState.integrations.pingTargets);
  } catch {
    uiState.integrations.pingTargets = DEFAULT_PROBE_TARGETS.map((t) => ({ ...t }));
  }
  uiState.idlePolicy ??= { enabled: false, dimAfterSec: 300, dimBacklight: 15, blankAfterSec: 0 };
  uiState.alertRules ??= [];
  uiState.weatherCache ??= null;
  uiState.calendarCache ??= [];
  uiState.calendarError ??= null;
  uiState.screensaver = sanitizeScreensaver(uiState.screensaver);
  uiState.autoCycleSec = sanitizeAutoCycle(uiState.autoCycleSec);
  uiState.circadian = sanitizeCircadian(uiState.circadian);
  uiState.performance = sanitizePerformance(uiState.performance);
  if (typeof uiState.autoSwitchEnabled === 'boolean') presets.autoSwitchEnabled = uiState.autoSwitchEnabled;
  // Remove placeholder data written by pre-1.1 builds
  delete uiState.smartHomeEntities;
  if (Array.isArray(uiState.calendarCache) && uiState.calendarCache.some((e) => e.summary === 'Studio Session — Acoustic Check')) uiState.calendarCache = [];
  if (uiState.weatherCache && uiState.weatherCache.temp === undefined) uiState.weatherCache = null;

  const persist = () => writeJsonFile(stateFile, uiState);
  hw.setIdlePolicy(uiState.idlePolicy);
  health.updateRules(uiState.alertRules);

  const integ = () => uiState.integrations;
  const haCfg = () => ({ url: integ().homeAssistantUrl, token: integ().homeAssistantToken });
  const haConfigured = () => Boolean(integ().homeAssistantUrl && integ().homeAssistantToken);
  const runtime = { haStates: [], haError: null, weatherError: null };

  const isGameExe = (exe) => {
    const target = String(exe || '').trim().toLowerCase();
    if (!target) return false;
    return presets.listPresets().some((p) => (p.name === 'competitive-gaming' || !p.builtin)
      && Array.isArray(p.autoApps)
      && p.autoApps.some((a) => String(a || '').trim().toLowerCase() === target));
  };

  const effectivePollMs = () => {
    if (explicitPollIntervalMs !== undefined) return explicitPollIntervalMs;
    const base = POLL_MODE_MS[uiState.performance?.pollMode] || POLL_MODE_MS.balanced;
    if (systemSuspended) return Math.max(base, 5000);
    if (gameLeanActive && uiState.performance?.gameAutoLean) return Math.max(base, 3000);
    return base;
  };

  const perfPayload = () => ({
    ...uiState.performance,
    gameLeanActive: Boolean(gameLeanActive && uiState.performance?.gameAutoLean),
    suspended: systemSuspended,
    effectivePollMs: effectivePollMs(),
  });

  const circadianStatus = () => {
    const target = computeCircadianTarget(uiState.circadian, {
      sunriseIso: uiState.weatherCache?.sunrise || null,
      sunsetIso: uiState.weatherCache?.sunset || null,
    });
    return {
      config: { ...uiState.circadian },
      target,
      lastApplied: circadian.lastApplied ? { ...circadian.lastApplied } : null,
    };
  };

  const obs = new ObsWebSocketClient({
    host: integ().obsHost,
    port: integ().obsPort,
    password: integ().obsPassword,
    enabled: false,
  });

  const netProbe = new NetworkProbe({ targets: integ().pingTargets });

  let ws; // assigned after the HTTP server is created
  const broadcast = (msg) => ws?.broadcast(msg);

  async function refreshWeather() {
    try {
      const w = await fetchOpenMeteoWeather(integ().weatherLat, integ().weatherLon, integ().weatherUnits);
      uiState.weatherCache = { ...w, city: integ().weatherCity };
      runtime.weatherError = null;
      persist();
    } catch (e) {
      runtime.weatherError = e.message;
    }
    await deskApps.refreshAirQuality(integ().weatherLat, integ().weatherLon).catch(() => {});
    broadcast({ type: 'uiState', data: publicUiState() });
    broadcast({ type: 'desk', data: deskApps.getSnapshot() });
    return uiState.weatherCache;
  }

  async function refreshCalendar() {
    if (!integ().icsUrl) {
      uiState.calendarCache = [];
      uiState.calendarError = null;
      broadcast({ type: 'uiState', data: publicUiState() });
      return [];
    }
    try {
      const url = String(integ().icsUrl).replace(/^webcal:\/\//i, 'https://');
      const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) throw new Error(`Calendar HTTP ${r.status}`);
      uiState.calendarCache = parseIcsCalendar(await readResponseTextLimited(r, 2 * 1024 * 1024));
      uiState.calendarError = null;
      persist();
    } catch (e) {
      uiState.calendarError = e.message;
    }
    broadcast({ type: 'uiState', data: publicUiState() });
    return uiState.calendarCache;
  }

  async function refreshHomeAssistant() {
    if (!haConfigured() || !integ().homeAssistantEntities.length) {
      runtime.haStates = [];
      runtime.haError = null;
      broadcast({ type: 'smartHome', data: { configured: haConfigured(), entities: runtime.haStates, error: runtime.haError } });
      return runtime.haStates;
    }
    try {
      runtime.haStates = await fetchHomeAssistantStates(haCfg(), integ().homeAssistantEntities);
      runtime.haError = null;
    } catch (e) {
      runtime.haError = e.message;
    }
    broadcast({ type: 'smartHome', data: { configured: haConfigured(), entities: runtime.haStates, error: runtime.haError } });
    return runtime.haStates;
  }

  async function applyPresetAndSync(name, source) {
    const res = await presets.applyPreset(name, { source });
    uiState.theme = res.preset.theme;
    uiState.layoutMode = res.preset.layoutMode;
    uiState.activePage = res.preset.defaultPage;
    sonora.setLayoutMode(res.preset.layoutMode);
    persist();
    broadcast({ type: 'preset', data: res.preset });
    return res;
  }

  presets.onAutoApply = async (name, source) => {
    const out = await applyPresetAndSync(name, source);
    broadcast({ type: 'hardware', data: await hw.getStatus() });
    return out;
  };

  const macros = new MacroRunner({
    dataDir,
    platform: opts.platform,
    spawnFn: opts.spawnFn,
    handlers: {
      applyPreset: (name) => applyPresetAndSync(name, 'deck'),
      dockSonora: async (side) => {
        const res = await sonora.snapSonoraBesideCockpit(side);
        uiState.layoutMode = res.layout.mode;
        persist();
        broadcast({ type: 'sonora', data: sonora.getStatus() });
        return res;
      },
      toggleMicMute: () => bridge.toggleMicMute(),
      blankDisplay: () => hw.blank('standby'),
      unblankDisplay: () => hw.unblank(),
      obsCommand: (cmd, scene) => {
        if (cmd === 'toggle-stream') return obs.toggleStream();
        if (cmd === 'toggle-record') return obs.toggleRecord();
        if (cmd === 'save-replay') return obs.saveReplay();
        if (cmd === 'scene') return obs.setScene(scene);
        return obs.getState();
      },
      setHardware: (s, v) => hw.setSetting(s, v),
      setKelvin: (k) => hw.setKelvin(k),
      mediaTransport: (cmd) => bridge.sendMediaTransport(cmd),
      adjustVolume: async (delta) => {
        const a = await bridge.getAudioState();
        const cur = Number(a?.default?.volume ?? 50);
        return bridge.setMasterVolume(Math.max(0, Math.min(100, cur + delta)));
      },
      haToggle: async (entity) => {
        if (!haConfigured()) throw new InputError('Home Assistant is not set up (Settings → Home Assistant)');
        const entityId = String(entity || '').trim();
        if (!integ().homeAssistantEntities.includes(entityId)) {
          throw new InputError(`Entity '${entityId}' is not in your configured Home Assistant entities`);
        }
        await toggleHomeAssistantEntity(haCfg(), entityId);
        return refreshHomeAssistant();
      },
    },
  });

  const scheduler = new Scheduler({
    dataDir,
    execute: async (action) => {
      const out = await macros.executeMacro(action);
      broadcast({ type: 'hardware', data: await hw.getStatus() });
      return out;
    },
  });

  let latestTelemetry;
  try {
    latestTelemetry = await bridge.collectTelemetry();
  } catch {
    latestTelemetry = {
      cpu: { loadPct: 0, cores: 1, perCore: [] },
      memory: { usedPct: 0, totalGb: 0, usedGb: 0 },
      gpus: [],
      disks: [],
      processes: [],
    };
  }
  const mergeNetwork = (t) => {
    const n = netProbe.getSummary();
    t.network = { ...(t.network || {}), pingMs: n.primaryMs, jitterMs: n.jitterMs, lossPct: n.lossPct, pingTargets: n.targets };
    return t;
  };
  mergeNetwork(latestTelemetry);
  health.ingest(latestTelemetry);
  sonora.updateFromTelemetry(latestTelemetry);

  function publicUiState() {
    return { ...uiState, integrations: redactIntegrations(uiState.integrations) };
  }

  function integrationStatus() {
    return {
      weather: { configured: true, error: runtime.weatherError, fetchedAt: uiState.weatherCache?.fetchedAt || null },
      calendar: { configured: Boolean(integ().icsUrl), error: uiState.calendarError },
      homeAssistant: { configured: haConfigured(), entities: integ().homeAssistantEntities.length, error: runtime.haError },
      obs: { enabled: obs.enabled, status: obs.state.status, error: obs.state.error },
      webhook: { configured: Boolean(integ().webhookUrl) },
    };
  }

  async function buildSnapshot() {
    const hardware = await hw.getStatus();
    const audio = await bridge.getAudioState().catch((e) => ({ error: e.message }));
    const touch = await bridge.getTouchDiagnostics().catch((e) => ({ error: e.message }));
    return {
      app: {
        name: 'Edge Studio',
        version: PKG.version,
        nativeHost: bridge.nativeHost,
        platform: process.platform,
        paths: { dataDir, touchRepairScript: nativeScriptPath('repair-win11-touch-mapping.ps1') },
      },
      hardware,
      telemetry: latestTelemetry,
      health: health.getSummary(),
      history: health.getHistory(60),
      presets: presets.listPresets(),
      activePreset: presets.activePresetName,
      autoSwitchEnabled: presets.autoSwitchEnabled,
      sonora: sonora.getStatus(),
      touch,
      audio,
      obs: obs.getState(),
      smartHome: { configured: haConfigured(), entities: runtime.haStates, error: runtime.haError },
      macros: macros.getPages(),
      customWidgets: customWidgets.listWidgets(),
      schedule: scheduler.list(),
      desk: deskApps.getSnapshot(),
      photos: photos.list(),
      integrationStatus: integrationStatus(),
      circadian: circadianStatus(),
      performance: perfPayload(),
      uiState: publicUiState(),
      schema: { readable: READABLE_SETTINGS, menuOnly: MENU_ONLY_SETTINGS },
    };
  }

  function getSettings() {
    return {
      integrations: redactIntegrations(uiState.integrations),
      idlePolicy: hw.idlePolicy,
      alertRules: health.rules.map((r) => ({ id: r.id, label: r.label, metric: r.metric, op: r.op, threshold: r.threshold, enabled: r.enabled !== false })),
      autostart: autostart.status(),
      circadian: circadianStatus(),
      performance: perfPayload(),
      status: integrationStatus(),
    };
  }

  async function applySettings(body = {}) {
    if (body.integrations && typeof body.integrations === 'object') {
      const prev = { ...uiState.integrations };
      const incoming = { ...body.integrations };
      for (const k of SECRET_KEYS) {
        // Blank secret field = keep existing; explicit null = clear
        if (incoming[k] === '' || incoming[k] === undefined) delete incoming[k];
        else if (incoming[k] === null) incoming[k] = '';
      }
      for (const k of SECRET_URL_KEYS) {
        if (incoming[k] === undefined) continue;
        if (incoming[k] === null || incoming[k] === '') incoming[k] = '';
        else if (incoming[k] === maskUrl(prev[k]) || String(incoming[k]).endsWith('/…') || incoming[k] === '…') {
          delete incoming[k];
        }
      }
      for (const k of Object.keys(incoming)) {
        if (!(k in DEFAULT_INTEGRATIONS)) delete incoming[k];
      }
      if (incoming.icsUrl && !/^(https?|webcal):\/\//i.test(String(incoming.icsUrl))) {
        throw new InputError('Calendar URL must start with https://, http://, or webcal://');
      }
      if (incoming.webhookUrl && !/^https?:\/\//i.test(String(incoming.webhookUrl))) {
        throw new InputError('Webhook URL must start with https:// or http://');
      }
      if (incoming.homeAssistantEntities !== undefined) {
        const list = Array.isArray(incoming.homeAssistantEntities)
          ? incoming.homeAssistantEntities
          : String(incoming.homeAssistantEntities).split(/[\s,]+/);
        incoming.homeAssistantEntities = list.map((e) => String(e).trim()).filter((e) => /^[a-z_]+\.[a-z0-9_]+$/i.test(e)).slice(0, 24);
      }
      if (incoming.worldClocks !== undefined) {
        const list = Array.isArray(incoming.worldClocks) ? incoming.worldClocks : String(incoming.worldClocks).split(/[\s,]+/);
        incoming.worldClocks = list.map((z) => String(z).trim()).filter((z) => {
          try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return true; } catch { return false; }
        }).slice(0, 6);
      }
      if (incoming.weatherUnits !== undefined) incoming.weatherUnits = incoming.weatherUnits === 'metric' ? 'metric' : 'imperial';
      if (incoming.obsPort !== undefined) {
        const p = Number(incoming.obsPort);
        if (!Number.isInteger(p) || p < 1 || p > 65535) throw new InputError('OBS port must be 1-65535');
        incoming.obsPort = p;
      }
      if (incoming.pingTargets !== undefined) {
        incoming.pingTargets = sanitizePingTargets(incoming.pingTargets);
      }
      // Prevent leaking saved credentials to a newly entered server.
      if ('homeAssistantUrl' in incoming && urlOrigin(incoming.homeAssistantUrl) !== urlOrigin(prev.homeAssistantUrl) && !('homeAssistantToken' in incoming)) {
        incoming.homeAssistantToken = '';
      }
      if ('obsHost' in incoming && String(incoming.obsHost).trim() !== String(prev.obsHost).trim() && !('obsPassword' in incoming)) {
        incoming.obsPassword = '';
      }
      Object.assign(uiState.integrations, incoming);

      if (incoming.pingTargets) netProbe.setTargets(uiState.integrations.pingTargets);
      const obsKeys = ['obsEnabled', 'obsHost', 'obsPort', 'obsPassword'];
      if (obsKeys.some((k) => k in incoming && incoming[k] !== prev[k])) {
        obs.configure({ host: integ().obsHost, port: integ().obsPort, password: integ().obsPassword, enabled: integ().obsEnabled });
      }
      if ('weatherUnits' in incoming && incoming.weatherUnits !== prev.weatherUnits) refreshWeather().catch(() => {});
      if ('icsUrl' in incoming && incoming.icsUrl !== prev.icsUrl) refreshCalendar().catch(() => {});
      if (['homeAssistantUrl', 'homeAssistantToken', 'homeAssistantEntities'].some((k) => k in incoming)) refreshHomeAssistant().catch(() => {});
    }
    if (body.idlePolicy) uiState.idlePolicy = hw.setIdlePolicy({ ...hw.idlePolicy, ...body.idlePolicy });
    if (body.circadian && typeof body.circadian === 'object') {
      uiState.circadian = sanitizeCircadian({ ...uiState.circadian, ...body.circadian });
    }
    if (body.performance && typeof body.performance === 'object') {
      uiState.performance = sanitizePerformance({ ...uiState.performance, ...body.performance });
    }
    if (Array.isArray(body.alertRules)) {
      health.updateRules(body.alertRules);
      uiState.alertRules = health.rules.map((r) => ({ id: r.id, threshold: r.threshold, enabled: r.enabled !== false }));
    }
    if (typeof body.autostart === 'boolean') autostart.setEnabled(body.autostart);
    persist();
    broadcast({ type: 'uiState', data: publicUiState() });
    return getSettings();
  }

  async function handleRequest(req, res) {
    if (!isAllowedHost(req, httpServer.address()?.port, host)) {
      res.writeHead(421, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid Host header' }));
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return;
    }

    try {
      let url;
      try {
        url = new URL(req.url || '/', `http://${host}`);
      } catch {
        return sendJson(res, 400, { ok: false, error: 'Malformed request URL' });
      }
      const pathname = url.pathname;

      if (pathname.startsWith('/widgets/custom/')) {
        const parts = pathname.split('/').filter(Boolean);
        const widgetId = decodeURIComponent(parts[2] || '');
        const html = customWidgets.getRenderedHtml(widgetId);
        if (!html) return sendJson(res, 404, { ok: false, error: 'Widget not found' });
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': 'sandbox allow-scripts',
        });
        res.end(html);
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/photos/')) {
        const hit = photos.resolve(decodeURIComponent(pathname.slice('/photos/'.length)));
        if (!hit) return sendJson(res, 404, { ok: false, error: 'Photo not found' });
        sendFile(res, hit.file, { 'Content-Type': hit.mime, 'Cache-Control': 'max-age=300' });
        return;
      }

      if (pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && !isTrustedRequest(req, httpServer.address()?.port)) {
          return sendJson(res, 403, { ok: false, error: 'Requests from other websites are not allowed' });
        }
        const route = `${req.method} ${pathname}`;

        switch (route) {
          case 'GET /api/status':
            return sendJson(res, 200, { ok: true, data: await buildSnapshot() });

          case 'GET /api/hardware/settings':
            return sendJson(res, 200, { ok: true, data: await hw.getStatus() });

          case 'POST /api/hardware/settings': {
            const body = await readBody(req);
            const batchRes = await hw.applyBatch(body);
            const hwStatus = await hw.getStatus();
            broadcast({ type: 'hardware', data: hwStatus });
            return sendJson(res, 200, { ok: true, data: { result: batchRes, hardware: hwStatus } });
          }

          case 'POST /api/hardware/kelvin': {
            const body = await readBody(req);
            const kRes = await hw.setKelvin(body.kelvin, body.maxGain);
            const hwStatus = await hw.getStatus();
            broadcast({ type: 'hardware', data: hwStatus });
            return sendJson(res, 200, { ok: true, data: { ...kRes, hardware: hwStatus } });
          }

          case 'POST /api/hardware/power': {
            const body = await readBody(req);
            const resPower = body.action === 'unblank' || body.mode === 'on'
              ? await hw.unblank()
              : await hw.blank(body.mode || 'standby');
            broadcast({ type: 'hardware', data: await hw.getStatus() });
            return sendJson(res, 200, { ok: true, data: resPower });
          }

          case 'POST /api/hardware/idle': {
            const body = await readBody(req);
            uiState.idlePolicy = hw.setIdlePolicy(body);
            persist();
            return sendJson(res, 200, { ok: true, data: uiState.idlePolicy });
          }

          case 'POST /api/hardware/rotation': {
            const body = await readBody(req);
            const rot = await hw.setRotation(Number(body.degrees));
            const hwStatus = await hw.getStatus();
            broadcast({ type: 'hardware', data: hwStatus });
            return sendJson(res, 200, { ok: true, data: { ...rot, hardware: hwStatus } });
          }

          case 'POST /api/osd/action': {
            const body = await readBody(req);
            let out;
            if (body.action === 'open') out = await hw.osdOpen({ dcr: body.dcr });
            else if (body.action === 'close') out = await hw.osdClose();
            else if (body.action === 'where') out = { ok: true, where: hw.osdWhere() };
            else if (body.action === 'key') out = await hw.osdPress(body.key, { repeat: body.repeat, confirmReset: body.confirmReset });
            else return sendJson(res, 400, { ok: false, error: 'Unknown OSD action' });
            broadcast({ type: 'hardware', data: await hw.getStatus() });
            return sendJson(res, 200, { ok: true, data: out });
          }

          case 'GET /api/presets':
            return sendJson(res, 200, { ok: true, data: { active: presets.activePresetName, autoSwitchEnabled: presets.autoSwitchEnabled, presets: presets.listPresets() } });

          case 'POST /api/presets/apply': {
            const body = await readBody(req);
            const applied = await applyPresetAndSync(body.name, body.source || 'api');
            broadcast({ type: 'hardware', data: await hw.getStatus() });
            return sendJson(res, 200, { ok: true, data: applied });
          }

          case 'POST /api/presets': {
            const body = await readBody(req);
            if (body.importJson) return sendJson(res, 200, { ok: true, data: presets.importPreset(body.importJson) });
            return sendJson(res, 200, { ok: true, data: presets.savePreset(body.name, body) });
          }

          case 'POST /api/presets/capture': {
            // Save the display's current settings + current theme/layout as a new custom preset
            const body = await readBody(req);
            const st = await hw.getStatus();
            const r = st.readable || {};
            const m = st.menuOnly || {};
            const hardware = {
              backlight: r.backlight, contrast: r.contrast, brightness: r.brightness, sharpness: r.sharpness,
              kelvin: r.estimatedKelvin, effect: m.effect, saturation: m.saturation,
              'low-blue-light': m['low-blue-light'], dcr: m.dcr, overdrive: m.overdrive,
            };
            for (const k of Object.keys(hardware)) if (hardware[k] === undefined || hardware[k] === null) delete hardware[k];
            const label = String(body.label || 'My Preset').slice(0, 40);
            const saved = presets.savePreset(body.name || label, {
              label,
              description: body.description || 'Saved from current display settings',
              theme: uiState.theme,
              layoutMode: uiState.layoutMode,
              defaultPage: uiState.activePage,
              hardware,
              autoApps: body.autoApps || [],
            });
            return sendJson(res, 200, { ok: true, data: saved });
          }

          case 'POST /api/presets/autoswitch': {
            const body = await readBody(req);
            presets.autoSwitchEnabled = Boolean(body.enabled);
            uiState.autoSwitchEnabled = presets.autoSwitchEnabled;
            persist();
            return sendJson(res, 200, { ok: true, data: { autoSwitchEnabled: presets.autoSwitchEnabled } });
          }

          case 'GET /api/touch':
            return sendJson(res, 200, { ok: true, data: await bridge.getTouchDiagnostics() });

          case 'POST /api/touch': {
            const body = await readBody(req);
            return sendJson(res, 200, { ok: true, data: await bridge.setTouchGuard(body) });
          }

          case 'POST /api/geometry': {
            const body = await readBody(req);
            const layout = sonora.setLayoutMode(body.mode || 'full');
            uiState.layoutMode = layout.mode;
            persist();
            broadcast({ type: 'geometry', data: layout });
            return sendJson(res, 200, { ok: true, data: layout });
          }

          case 'GET /api/sonora':
            return sendJson(res, 200, { ok: true, data: sonora.getStatus() });

          case 'POST /api/sonora/dock': {
            const body = await readBody(req);
            const out = await sonora.snapSonoraBesideCockpit(body.side || 'left-dock');
            uiState.layoutMode = out.layout.mode;
            persist();
            broadcast({ type: 'sonora', data: sonora.getStatus() });
            return sendJson(res, 200, { ok: true, data: out });
          }

          case 'GET /api/health/summary':
            return sendJson(res, 200, { ok: true, data: health.getSummary() });

          case 'GET /api/health/history': {
            const limit = Number(url.searchParams.get('limit') || 180);
            return sendJson(res, 200, { ok: true, data: health.getHistory(limit) });
          }

          case 'POST /api/health/report': {
            const body = await readBody(req);
            const format = body.format || 'html';
            if (!['html', 'markdown', 'json'].includes(format)) {
              throw new InputError('Report format must be html, markdown, or json');
            }
            const content = health.generateHealthReport({ format });
            const type = format === 'html' ? 'text/html' : format === 'markdown' ? 'text/markdown' : 'application/json';
            res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': `${type}; charset=utf-8` });
            res.end(content);
            return;
          }

          case 'POST /api/health/reset-peaks': {
            const peaks = health.resetPeaks();
            const scored = health.latest || { score: 100, grade: 'A', subScores: {}, alerts: [] };
            broadcast({
              type: 'telemetry',
              data: {
                telemetry: latestTelemetry,
                health: { score: scored.score, grade: scored.grade, subScores: scored.subScores, alerts: scored.alerts, peaks },
                sonora: sonora.getStatus(),
                performance: perfPayload(),
              },
            });
            return sendJson(res, 200, { ok: true, data: { peaks } });
          }

          case 'GET /api/network':
            return sendJson(res, 200, { ok: true, data: netProbe.getSummary() });

          case 'GET /api/audio':
            return sendJson(res, 200, { ok: true, data: await bridge.getAudioState() });

          case 'POST /api/audio': {
            const body = await readBody(req);
            let actionRes;
            if (body.action === 'master-volume') actionRes = await bridge.setMasterVolume(body.volume);
            else if (body.action === 'session') actionRes = await bridge.setSessionVolume(body.id, body.volume, body.muted);
            else if (body.action === 'mic-mute') actionRes = await bridge.toggleMicMute();
            else if (body.action === 'master-mute') actionRes = await bridge.toggleMasterMute();
            else return sendJson(res, 400, { ok: false, error: 'Unknown audio action' });
            const audioState = await bridge.getAudioState().catch(() => null);
            if (audioState) broadcast({ type: 'audio', data: audioState });
            return sendJson(res, 200, { ok: true, data: { ...actionRes, ...(audioState ? { audio: audioState } : {}) } });
          }

          case 'POST /api/media': {
            const body = await readBody(req);
            return sendJson(res, 200, { ok: true, data: await bridge.sendMediaTransport(body.action || 'toggle') });
          }

          case 'GET /api/media/artwork': {
            const art = await bridge.getNowPlayingArtwork();
            if (!art) { res.writeHead(204, SECURITY_HEADERS); res.end(); return; }
            res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': art.mime, 'Cache-Control': 'no-store' });
            res.end(art.data);
            return;
          }

          case 'POST /api/processes/terminate': {
            const body = await readBody(req);
            return sendJson(res, 200, { ok: true, data: await bridge.terminateProcess(body.pid) });
          }

          case 'GET /api/macros':
            return sendJson(res, 200, { ok: true, data: macros.getPages() });

          case 'GET /api/macros/types':
            return sendJson(res, 200, {
              ok: true,
              data: {
                actions: MACRO_ACTION_TYPES,
                systemCommands: Object.entries(SYSTEM_COMMANDS).map(([id, c]) => ({ id, label: c.label })),
              },
            });

          case 'POST /api/macros/execute': {
            const body = await readBody(req);
            const clean = normalizeTile({ action: body.action || body }).action;
            return sendJson(res, 200, { ok: true, data: await macros.executeMacro(clean) });
          }

          case 'POST /api/macros/pages': {
            const body = await readBody(req);
            const pages = macros.savePages(body.pages);
            broadcast({ type: 'macros', data: pages });
            return sendJson(res, 200, { ok: true, data: pages });
          }

          case 'POST /api/macros/reset': {
            const pages = macros.resetDefaults();
            broadcast({ type: 'macros', data: pages });
            return sendJson(res, 200, { ok: true, data: pages });
          }

          case 'GET /api/schedule':
            return sendJson(res, 200, { ok: true, data: scheduler.list() });

          case 'POST /api/schedule': {
            const body = await readBody(req);
            return sendJson(res, 200, { ok: true, data: scheduler.setRules(body.rules) });
          }

          case 'GET /api/widgets/custom':
            return sendJson(res, 200, { ok: true, data: customWidgets.listWidgets() });

          case 'POST /api/widgets/custom': {
            const body = await readBody(req);
            const w = customWidgets.createWidget(body);
            broadcast({ type: 'customWidgets', data: customWidgets.listWidgets() });
            return sendJson(res, 200, { ok: true, data: w });
          }

          case 'GET /api/ui-state':
            return sendJson(res, 200, { ok: true, data: publicUiState() });

          case 'POST /api/ui-state': {
            const body = await readBody(req);
            Object.assign(uiState, sanitizeUiStatePatch(body));
            if ('screensaver' in body) uiState.screensaver = sanitizeScreensaver({ ...uiState.screensaver, ...body.screensaver });
            if ('autoCycleSec' in body) uiState.autoCycleSec = sanitizeAutoCycle(body.autoCycleSec);
            if ('circadian' in body) uiState.circadian = sanitizeCircadian({ ...uiState.circadian, ...body.circadian });
            if ('performance' in body) uiState.performance = sanitizePerformance({ ...uiState.performance, ...body.performance });
            persist();
            broadcast({ type: 'uiState', data: publicUiState() });
            return sendJson(res, 200, { ok: true, data: publicUiState() });
          }

          case 'GET /api/settings':
            return sendJson(res, 200, { ok: true, data: getSettings() });

          case 'POST /api/settings': {
            const body = await readBody(req);
            return sendJson(res, 200, { ok: true, data: await applySettings(body) });
          }

          case 'GET /api/circadian':
            return sendJson(res, 200, { ok: true, data: circadianStatus() });

          case 'POST /api/circadian': {
            const body = await readBody(req);
            uiState.circadian = sanitizeCircadian({ ...uiState.circadian, ...body });
            persist();
            let result = { applied: false, reason: 'disabled' };
            if (body.applyNow || uiState.circadian.enabled) {
              result = await circadian.applyIfDue({
                config: uiState.circadian,
                sunriseIso: uiState.weatherCache?.sunrise || null,
                sunsetIso: uiState.weatherCache?.sunset || null,
                hw,
                force: Boolean(body.applyNow),
                skip: !body.applyNow && (gameLeanActive || hw._manualBlank || hw._idleState !== 'active'),
              });
              if (result.applied) broadcast({ type: 'hardware', data: await hw.getStatus() });
            }
            broadcast({ type: 'uiState', data: publicUiState() });
            return sendJson(res, 200, { ok: true, data: { ...circadianStatus(), result } });
          }

          case 'GET /api/diagnostics': {
            const mem = process.memoryUsage();
            const touch = await bridge.getTouchDiagnostics().catch((e) => ({ error: e.message }));
            return sendJson(res, 200, {
              ok: true,
              data: {
                app: {
                  name: 'Edge Studio',
                  version: PKG.version,
                  uptimeSec: Math.round(process.uptime()),
                  node: process.version,
                  platform: process.platform,
                  dataDir,
                },
                memory: {
                  rssMb: Number((mem.rss / 1048576).toFixed(1)),
                  heapUsedMb: Number((mem.heapUsed / 1048576).toFixed(1)),
                  heapTotalMb: Number((mem.heapTotal / 1048576).toFixed(1)),
                },
                wsClients: ws?.clients?.size || 0,
                performance: perfPayload(),
                daemon: typeof bridge.diagnostics === 'function' ? bridge.diagnostics() : { mode: bridge.mode },
                hardware: {
                  cacheFresh: typeof hw._isReadableCacheFresh === 'function' ? hw._isReadableCacheFresh() : false,
                  cacheAgeMs: hw._readableCacheAt ? Math.max(0, Date.now() - hw._readableCacheAt) : null,
                  idleState: hw._idleState,
                  manualBlank: hw._manualBlank,
                },
                touch,
                integrations: integrationStatus(),
                circadian: circadianStatus(),
              },
            });
          }

          case 'GET /api/backup': {
            const bundle = createBackupBundle({
              version: PKG.version,
              uiState,
              presets,
              macros,
              schedule: scheduler,
              deskApps,
              health,
            });
            res.writeHead(200, {
              ...SECURITY_HEADERS,
              'Content-Type': 'application/json; charset=utf-8',
              'Content-Disposition': 'attachment; filename="edge-studio-backup.json"',
              'Cache-Control': 'no-store',
            });
            res.end(JSON.stringify(bundle, null, 2));
            return;
          }

          case 'POST /api/backup/restore': {
            const body = await readBody(req, 4 * 1024 * 1024);
            const prevPing = JSON.stringify(uiState.integrations.pingTargets || []);
            const prevObs = JSON.stringify([integ().obsEnabled, integ().obsHost, integ().obsPort]);
            const restored = validateAndApplyBackup(body, {
              uiState,
              sanitizeUiStatePatch,
              sanitizeScreensaver,
              sanitizeAutoCycle,
              sanitizeCircadian,
              sanitizePerformance,
              sanitizePingTargets,
              presets,
              macros,
              scheduler,
              deskApps,
              health,
              hw,
            });
            persist();
            if (JSON.stringify(uiState.integrations.pingTargets || []) !== prevPing) {
              netProbe.setTargets(uiState.integrations.pingTargets);
            }
            if (JSON.stringify([integ().obsEnabled, integ().obsHost, integ().obsPort]) !== prevObs) {
              obs.configure({ host: integ().obsHost, port: integ().obsPort, password: integ().obsPassword, enabled: integ().obsEnabled });
            }
            broadcast({ type: 'snapshot', data: await buildSnapshot() });
            return sendJson(res, 200, { ok: true, data: { restored } });
          }

          case 'POST /api/system/power-state': {
            const body = await readBody(req);
            systemSuspended = Boolean(body.suspended);
            return sendJson(res, 200, { ok: true, data: { suspended: systemSuspended, effectivePollMs: effectivePollMs() } });
          }

          case 'GET /api/autostart':
            return sendJson(res, 200, { ok: true, data: autostart.status() });

          case 'POST /api/autostart': {
            const body = await readBody(req);
            return sendJson(res, 200, { ok: true, data: autostart.setEnabled(Boolean(body.enabled)) });
          }

          case 'POST /api/obs': {
            const body = await readBody(req);
            if (body.action === 'toggle-stream') return sendJson(res, 200, { ok: true, data: await obs.toggleStream() });
            if (body.action === 'toggle-record') return sendJson(res, 200, { ok: true, data: await obs.toggleRecord() });
            if (body.action === 'save-replay') return sendJson(res, 200, { ok: true, data: await obs.saveReplay() });
            if (body.action === 'scene') return sendJson(res, 200, { ok: true, data: await obs.setScene(body.scene) });
            if (body.action === 'connect') {
              if (!obs.enabled) obs.configure({ enabled: true });
              else await obs.connect().catch(() => {});
              return sendJson(res, 200, { ok: true, data: obs.getState() });
            }
            return sendJson(res, 200, { ok: true, data: obs.getState() });
          }

          case 'POST /api/integrations/smarthome': {
            const body = await readBody(req);
            if (!haConfigured()) return sendJson(res, 400, { ok: false, error: 'Home Assistant is not set up yet (Control Center → Settings)' });
            const entityId = String(body.id || '').trim();
            if (!integ().homeAssistantEntities.includes(entityId)) {
              throw new InputError(`Entity '${entityId}' is not in your configured Home Assistant entities`);
            }
            await toggleHomeAssistantEntity(haCfg(), entityId);
            return sendJson(res, 200, { ok: true, data: await refreshHomeAssistant() });
          }

          case 'POST /api/integrations/weather/location': {
            const body = await readBody(req);
            const loc = await geocodeCity(body.city);
            Object.assign(uiState.integrations, { weatherLat: loc.lat, weatherLon: loc.lon, weatherCity: loc.city });
            persist();
            await refreshWeather();
            return sendJson(res, 200, { ok: true, data: { location: loc, weather: uiState.weatherCache, error: runtime.weatherError } });
          }

          case 'POST /api/integrations/refresh': {
            const body = await readBody(req);
            if (body.type === 'weather') await refreshWeather();
            else if (body.type === 'calendar') await refreshCalendar();
            else if (body.type === 'homeassistant') await refreshHomeAssistant();
            return sendJson(res, 200, {
              ok: true,
              data: { weather: uiState.weatherCache, calendar: uiState.calendarCache, smartHome: runtime.haStates, status: integrationStatus() },
            });
          }

          case 'POST /api/integrations/test': {
            const body = await readBody(req);
            if (body.type === 'webhook') {
              const out = await sendAlertWebhook(integ().webhookUrl, { source: 'edge-studio', text: '✅ Edge Studio test notification — alerts are working.' });
              return sendJson(res, 200, { ok: true, data: out });
            }
            if (body.type === 'homeassistant') {
              const states = await refreshHomeAssistant();
              return sendJson(res, runtime.haError ? 502 : 200, { ok: !runtime.haError, data: states, error: runtime.haError || undefined });
            }
            return sendJson(res, 400, { ok: false, error: 'Unknown test type' });
          }

          case 'GET /api/desk':
            return sendJson(res, 200, { ok: true, data: deskApps.getSnapshot() });

          case 'POST /api/desk/todos': {
            const body = await readBody(req);
            const snap = deskApps.mutateTodos(body);
            broadcast({ type: 'desk', data: snap });
            return sendJson(res, 200, { ok: true, data: snap });
          }

          case 'POST /api/desk/habits': {
            const body = await readBody(req);
            const snap = deskApps.mutateHabits(body);
            broadcast({ type: 'desk', data: snap });
            return sendJson(res, 200, { ok: true, data: snap });
          }

          case 'POST /api/desk/snippets': {
            const body = await readBody(req);
            const snap = deskApps.mutateSnippets(body);
            broadcast({ type: 'desk', data: snap });
            return sendJson(res, 200, { ok: true, data: snap });
          }

          case 'POST /api/desk/counters': {
            const body = await readBody(req);
            const snap = deskApps.mutateCounters(body);
            broadcast({ type: 'desk', data: snap });
            return sendJson(res, 200, { ok: true, data: snap });
          }

          case 'POST /api/desk/events': {
            const body = await readBody(req);
            const snap = deskApps.mutateEvents(body);
            broadcast({ type: 'desk', data: snap });
            return sendJson(res, 200, { ok: true, data: snap });
          }

          case 'POST /api/desk/scores': {
            const body = await readBody(req);
            const snap = deskApps.recordScore(body);
            broadcast({ type: 'desk', data: snap });
            return sendJson(res, 200, { ok: true, data: snap });
          }

          case 'POST /api/desk/feeds': {
            const body = await readBody(req);
            if (body.activeTab !== undefined || body.customRssUrl !== undefined) {
              deskApps.updateFeedConfig(body);
            }
            if (body.refresh || body.customRssUrl !== undefined) {
              await deskApps.refreshFeeds(body.only);
            }
            const snap = deskApps.getSnapshot();
            broadcast({ type: 'desk', data: snap });
            return sendJson(res, 200, { ok: true, data: snap });
          }

          case 'POST /api/desk/countdowns': {
            const body = await readBody(req);
            const snap = deskApps.mutateCountdowns(body);
            broadcast({ type: 'desk', data: snap });
            return sendJson(res, 200, { ok: true, data: snap });
          }

          case 'POST /api/desk/markets': {
            const body = await readBody(req);
            if (body.coins !== undefined) deskApps.updateMarketConfig(body);
            if (body.refresh || body.coins !== undefined) await deskApps.refreshMarkets();
            const snap = deskApps.getSnapshot();
            broadcast({ type: 'desk', data: snap });
            return sendJson(res, 200, { ok: true, data: snap });
          }

          case 'GET /api/photos':
            return sendJson(res, 200, { ok: true, data: { folder: photos.dir, photos: photos.list() } });

          case 'POST /api/photos': {
            const body = await readBody(req, Math.ceil(MAX_PHOTO_BYTES * 1.4) + 4096);
            const name = photos.add(body);
            broadcast({ type: 'photos', data: photos.list() });
            return sendJson(res, 200, { ok: true, data: { name, photos: photos.list() } });
          }

          case 'POST /api/desk/clipboard': {
            const body = await readBody(req);
            return sendJson(res, 200, { ok: true, data: await bridge.setClipboardText(body.text) });
          }

          default:
            break;
        }

        if (req.method === 'DELETE' && pathname.startsWith('/api/presets/')) {
          const name = decodeURIComponent(pathname.slice('/api/presets/'.length));
          return sendJson(res, 200, { ok: true, data: presets.deletePreset(name) });
        }
        if (req.method === 'GET' && pathname.startsWith('/api/presets/') && pathname.endsWith('/export')) {
          const name = decodeURIComponent(pathname.slice('/api/presets/'.length, -'/export'.length));
          const exported = presets.exportPreset(name);
          res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
          res.end(exported);
          return;
        }
        if (req.method === 'DELETE' && pathname.startsWith('/api/photos/')) {
          photos.remove(decodeURIComponent(pathname.slice('/api/photos/'.length)));
          broadcast({ type: 'photos', data: photos.list() });
          return sendJson(res, 200, { ok: true, data: photos.list() });
        }
        if (req.method === 'DELETE' && pathname.startsWith('/api/widgets/custom/')) {
          const id = decodeURIComponent(pathname.slice('/api/widgets/custom/'.length));
          const out = customWidgets.deleteWidget(id);
          broadcast({ type: 'customWidgets', data: customWidgets.listWidgets() });
          return sendJson(res, 200, { ok: true, data: out });
        }

        return sendJson(res, 404, { ok: false, error: `Unknown endpoint ${pathname}` });
      }

      // Static renderer routes
      const rel = pathname === '/' || pathname === '/cockpit' ? 'cockpit.html'
        : pathname === '/control' ? 'control-center.html'
          : pathname.replace(/^\/+/, '');
      const full = path.resolve(RENDERER_DIR, rel);
      if (!full.startsWith(RENDERER_DIR + path.sep)) return sendJson(res, 403, { ok: false, error: 'Forbidden' });
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        return sendJson(res, 404, { ok: false, error: 'Not found' });
      }
      if (stat.isDirectory()) return sendJson(res, 404, { ok: false, error: 'Not found' });
      const ext = path.extname(full).toLowerCase();
      if (ext === '.html') {
        sendFile(res, full, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; frame-src 'self'; object-src 'none'; base-uri 'none'",
        });
        return;
      }
      const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ...SECURITY_HEADERS, ETag: etag, 'Cache-Control': 'no-cache' });
        res.end();
        return;
      }
      sendFile(res, full, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        ETag: etag,
      });
    } catch (err) {
      const status = err.code === 'SAFETY_REFUSED' || String(err.name) === 'SafetyRefusedError' ? 400
        : Number.isInteger(err.statusCode) && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode
          : 500;
      sendJson(res, status, {
        ok: false,
        error: err.message,
        code: err.code || 'SERVER_ERROR',
      });
    }
  }

  const httpServer = http.createServer((req, res) => {
    handleRequest(req, res).catch(() => { try { res.destroy(); } catch {} });
  });

  ws = attachWsServer(httpServer, {
    path: '/ws',
    verify: (req) => isAllowedHost(req, httpServer.address()?.port, host) && isTrustedRequest(req, httpServer.address()?.port),
    async onConnection(client) {
      try {
        client.sendJson({ type: 'snapshot', data: await buildSnapshot() });
      } catch {
        // Ignore transient disconnect
      }
    },
  });

  health.on('alert', (alert) => {
    broadcast({ type: 'alert', data: alert });
    if (integ().webhookUrl) {
      sendAlertWebhook(integ().webhookUrl, { source: 'edge-studio', alert }).catch(() => {});
    }
  });

  obs.on('state', (s) => broadcast({ type: 'obs', data: s }));

  let pollStopped = false;
  let pollTimer = null;
  const schedulePoll = () => {
    if (pollStopped) return;
    pollTimer = setTimeout(runPoll, effectivePollMs());
    pollTimer.unref?.();
  };
  async function runPoll() {
    if (pollStopped) return;
    try {
      latestTelemetry = mergeNetwork(await bridge.collectTelemetry());
      gameLeanActive = isGameExe(latestTelemetry.foregroundExe);
      const scored = health.ingest(latestTelemetry);
      sonora.updateFromTelemetry(latestTelemetry);
      if (presets.autoSwitchEnabled && latestTelemetry.foregroundExe) {
        presets.evaluateForegroundRule(latestTelemetry.foregroundExe).catch(() => {});
      }
      if (Number.isFinite(latestTelemetry.idleMs)) hw.onActivity(latestTelemetry.idleMs).catch(() => {});
      broadcast({
        type: 'telemetry',
        data: {
          telemetry: latestTelemetry,
          health: { score: scored.score, grade: scored.grade, subScores: scored.subScores, alerts: scored.alerts, peaks: health.peaks },
          sonora: sonora.getStatus(),
          performance: perfPayload(),
        },
      });
    } catch {
      // Keep polling alive
    } finally {
      schedulePoll();
    }
  }
  schedulePoll();

  // Background refreshers (network latency, weather, calendar, Home Assistant, circadian, schedule)
  const timers = [];
  if (enableBackgroundJobs) {
    const every = (ms, fn) => {
      const t = setInterval(() => fn().catch(() => {}), ms);
      t.unref?.();
      timers.push(t);
    };
    netProbe.sampleOnce().catch(() => {});
    every(5000, () => netProbe.sampleOnce());
    refreshWeather().catch(() => {});
    every(15 * 60 * 1000, refreshWeather);
    refreshCalendar().catch(() => {});
    every(10 * 60 * 1000, refreshCalendar);
    refreshHomeAssistant().catch(() => {});
    every(10000, refreshHomeAssistant);
    deskApps.refreshFeeds().catch(() => {});
    every(15 * 60 * 1000, async () => {
      await deskApps.refreshFeeds();
      broadcast({ type: 'desk', data: deskApps.getSnapshot() });
    });
    deskApps.refreshMarkets().catch(() => {});
    every(5 * 60 * 1000, async () => {
      await deskApps.refreshMarkets();
      broadcast({ type: 'desk', data: deskApps.getSnapshot() });
    });
    every(3 * 60 * 1000, async () => {
      const res = await circadian.applyIfDue({
        config: uiState.circadian,
        sunriseIso: uiState.weatherCache?.sunrise || null,
        sunsetIso: uiState.weatherCache?.sunset || null,
        hw,
        skip: gameLeanActive || hw._manualBlank || hw._idleState !== 'active',
      });
      if (res.applied) broadcast({ type: 'hardware', data: await hw.getStatus() });
    });
    scheduler.start();
    if (integ().obsEnabled) obs.configure({ enabled: true });
  }

  const stopAll = async () => {
    pollStopped = true;
    clearTimeout(pollTimer);
    for (const t of timers) clearInterval(t);
    scheduler.stop();
    obs.disconnect();
    ws.closeAll();
    await bridge.shutdown();
  };

  try {
    await new Promise((resolve, reject) => {
      const onError = (err) => { httpServer.off('listening', onListening); reject(err); };
      const onListening = () => { httpServer.off('error', onError); resolve(); };
      httpServer.once('error', onError);
      httpServer.once('listening', onListening);
      httpServer.listen(port, host);
    });
  } catch (err) {
    await stopAll().catch(() => {});
    if (err?.code === 'EADDRINUSE') {
      const busy = new Error(`Port ${port} is already in use. Edge Studio may already be running (check the tray), or set XENEON_PORT to use another port.`);
      busy.code = 'EADDRINUSE';
      busy.port = port;
      throw busy;
    }
    throw err;
  }
  const actualPort = httpServer.address().port;

  return {
    port: actualPort,
    host,
    url: `http://${host}:${actualPort}`,
    httpServer,
    ws,
    dataDir,
    setSystemSuspended(suspended) {
      systemSuspended = Boolean(suspended);
      return { suspended: systemSuspended, effectivePollMs: effectivePollMs() };
    },
    services: { bridge, hw, sonora, presets, health, obs, macros, customWidgets, netProbe, scheduler, autostart, deskApps, photos, circadian },
    async close() {
      await stopAll();
      await new Promise((resolve) => httpServer.close(resolve));
    },
  };
}
