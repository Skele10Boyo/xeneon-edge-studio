import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PlatformBridge } from '../core/win-bridge.mjs';
import { HardwareController } from '../core/hardware-controller.mjs';
import { SonoraCoexistenceManager, SOVEREIGN_DEFAULTS } from '../core/sonora-coexistence.mjs';
import { PresetEngine } from '../core/preset-engine.mjs';
import { HealthMonitor } from '../core/health-monitor.mjs';
import { ObsWebSocketClient } from '../core/obs-client.mjs';
import { MacroRunner } from '../core/macro-runner.mjs';
import { CustomWidgetLoader } from '../core/custom-widget-loader.mjs';
import { fetchOpenMeteoWeather, parseIcsCalendar, sendAlertWebhook } from '../core/integrations.mjs';
import { MENU_ONLY_SETTINGS, READABLE_SETTINGS } from '../core/protocol-spec.mjs';
import { attachWsServer } from './ws-lite.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RENDERER_DIR = path.resolve(__dirname, '..', 'renderer');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let len = 0;
  for await (const c of req) {
    len += c.length;
    if (len > 4 * 1024 * 1024) throw new Error('Request payload too large');
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonFile(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2));
  } catch {
    // Non-fatal
  }
}

export async function createXeneonServer(opts = {}) {
  const host = opts.host || '127.0.0.1';
  const port = opts.port ?? Number(process.env.XENEON_PORT || SOVEREIGN_DEFAULTS.port);
  const dataDir = opts.dataDir || path.resolve(process.cwd(), '.xeneon-data');
  const pollIntervalMs = opts.pollIntervalMs ?? 1500;

  const bridge = new PlatformBridge({ forceVirtual: Boolean(opts.forceVirtual) });
  await bridge.init();

  const hw = new HardwareController({
    bridge,
    dataDir,
    keySpacingMs: opts.keySpacingMs,
  });
  const sonora = new SonoraCoexistenceManager({ bridge });
  const presets = new PresetEngine({ hardwareController: hw, dataDir });
  const health = new HealthMonitor({ dataDir });
  const obs = new ObsWebSocketClient();
  const customWidgets = new CustomWidgetLoader({ dataDir });

  // Seed one awesome free sample custom widget if none exist
  if (customWidgets.listWidgets().length === 0) {
    customWidgets.createWidget({
      id: 'sonora-gain-watch',
      name: 'Compact Gain & Temp Badge',
      type: 'icuewidget',
      description: 'Sample .icuewidget-compatible live telemetry tile showing CPU temp and health score.',
      html: `<div style="display:flex;align-items:center;justify-content:space-between;height:100%;padding:8px 14px;box-sizing:border-box;background:linear-gradient(135deg,rgba(245,158,11,.14),rgba(15,23,42,.9));border:1px solid rgba(245,158,11,.35);border-radius:12px;">
        <div><div style="font-size:11px;letter-spacing:.08em;opacity:.7;">LIVE SHIM WIDGET</div><div id="temp" style="font-size:28px;font-weight:800;color:#fbbf24;">--°C</div></div>
        <div style="text-align:right;"><div style="font-size:11px;opacity:.7;">CPU LOAD</div><div id="load" style="font-size:22px;font-weight:700;">--%</div></div>
      </div>`,
      js: `window.icue.sensors.subscribe((d) => {
        if (!d?.cpu) return;
        document.getElementById('temp').textContent = Math.round(d.cpu.tempC) + '°C';
        document.getElementById('load').textContent = Math.round(d.cpu.loadPct) + '%';
      });`,
    });
  }

  const stateFile = path.join(dataDir, 'ui-state.json');
  const uiState = readJsonFile(stateFile, {
    theme: 'obsidian-ember',
    customTheme: { bg: '#0c1018', card: '#141a26', accent: '#f59e0b', text: '#eef2f7' },
    activePage: 'system',
    layoutMode: 'full',
    gridPages: null,
    notes: '• Check NVMe SMART endurance monthly\n• Sonora Split-Dock uses left 1280×720 strip\n• Ctrl+Alt+X toggles Desktop Peek',
    integrations: {
      weatherLat: 47.6062,
      weatherLon: -122.3321,
      weatherCity: 'Seattle, WA',
      worldClocks: ['America/Los_Angeles', 'America/New_York', 'Europe/London', 'Asia/Tokyo'],
      icsUrl: '',
      homeAssistantUrl: '',
      homeAssistantToken: '',
      webhookUrl: '',
      obsHost: '127.0.0.1',
      obsPort: 4455,
    },
    weatherCache: { tempF: 52, humidityPct: 68, windMph: 7, weatherCode: 2, city: 'Seattle, WA' },
    calendarCache: [
      { summary: 'Studio Session — Acoustic Check', location: 'Desk', startIso: new Date(Date.now() + 2700000).toISOString(), startsInMinutes: 45, activeNow: false },
      { summary: 'Night Backup Verification', location: 'Automated', startIso: new Date(Date.now() + 10800000).toISOString(), startsInMinutes: 180, activeNow: false },
    ],
    smartHomeEntities: [
      { id: 'light.desk_keylight', name: 'Key Light', state: 'on', kind: 'light' },
      { id: 'light.bias_strip', name: 'Bias RGB', state: 'on', kind: 'light' },
      { id: 'switch.studio_monitors', name: 'Studio Monitors', state: 'on', kind: 'switch' },
      { id: 'switch.desk_fan', name: 'Desk Fan', state: 'off', kind: 'switch' },
    ],
  });

  const macros = new MacroRunner({
    dataDir,
    handlers: {
      applyPreset: async (name) => {
        const res = await presets.applyPreset(name, { source: 'deck' });
        uiState.theme = res.preset.theme;
        uiState.layoutMode = res.preset.layoutMode;
        uiState.activePage = res.preset.defaultPage;
        sonora.setLayoutMode(res.preset.layoutMode);
        writeJsonFile(stateFile, uiState);
        ws.broadcast({ type: 'preset', data: res.preset });
        return res;
      },
      dockSonora: async (side) => {
        const res = await sonora.snapSonoraBesideCockpit(side);
        uiState.layoutMode = res.layout.mode;
        writeJsonFile(stateFile, uiState);
        ws.broadcast({ type: 'sonora', data: sonora.getStatus() });
        return res;
      },
      toggleMicMute: () => bridge.toggleMicMute(),
      blankDisplay: () => hw.blank('standby'),
      unblankDisplay: () => hw.unblank(),
      obsCommand: (cmd, scene) => {
        if (cmd === 'toggle-stream') return obs.toggleStream();
        if (cmd === 'toggle-record') return obs.toggleRecord();
        if (cmd === 'scene') return obs.setScene(scene);
        return obs.getState();
      },
      setHardware: (s, v) => hw.setSetting(s, v),
    },
  });

  let latestTelemetry = await bridge.collectTelemetry();
  health.ingest(latestTelemetry);
  sonora.updateFromTelemetry(latestTelemetry);

  async function buildSnapshot() {
    const hardware = await hw.getStatus();
    const audio = await bridge.getAudioState();
    const touch = await bridge.getTouchDiagnostics();
    return {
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
      macros: macros.getPages(),
      customWidgets: customWidgets.listWidgets(),
      uiState,
      schema: {
        readable: READABLE_SETTINGS,
        menuOnly: MENU_ONLY_SETTINGS,
      },
    };
  }

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${host}`);
    const pathname = url.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }

    try {
      // Custom widget sandboxed rendering
      if (pathname.startsWith('/widgets/custom/')) {
        const parts = pathname.split('/').filter(Boolean);
        const widgetId = decodeURIComponent(parts[2] || '');
        const html = customWidgets.getRenderedHtml(widgetId);
        if (!html) return sendJson(res, 404, { ok: false, error: 'Widget not found' });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
        return;
      }

      // API routes
      if (pathname.startsWith('/api/')) {
        if (req.method === 'GET' && pathname === '/api/status') {
          return sendJson(res, 200, { ok: true, data: await buildSnapshot() });
        }

        if (req.method === 'GET' && pathname === '/api/hardware/settings') {
          return sendJson(res, 200, { ok: true, data: await hw.getStatus() });
        }

        if (req.method === 'POST' && pathname === '/api/hardware/settings') {
          const body = await readBody(req);
          const batchRes = await hw.applyBatch(body);
          const hwStatus = await hw.getStatus();
          ws.broadcast({ type: 'hardware', data: hwStatus });
          return sendJson(res, 200, { ok: true, data: { result: batchRes, hardware: hwStatus } });
        }

        if (req.method === 'POST' && pathname === '/api/hardware/kelvin') {
          const body = await readBody(req);
          const kRes = await hw.setKelvin(body.kelvin, body.maxGain);
          const hwStatus = await hw.getStatus();
          ws.broadcast({ type: 'hardware', data: hwStatus });
          return sendJson(res, 200, { ok: true, data: { ...kRes, hardware: hwStatus } });
        }

        if (req.method === 'POST' && pathname === '/api/hardware/power') {
          const body = await readBody(req);
          const resPower = body.action === 'unblank' || body.mode === 'on'
            ? await hw.unblank()
            : await hw.blank(body.mode || 'standby');
          const hwStatus = await hw.getStatus();
          ws.broadcast({ type: 'hardware', data: hwStatus });
          return sendJson(res, 200, { ok: true, data: resPower });
        }

        if (req.method === 'POST' && pathname === '/api/hardware/idle') {
          const body = await readBody(req);
          return sendJson(res, 200, { ok: true, data: hw.setIdlePolicy(body) });
        }

        if (req.method === 'POST' && pathname === '/api/osd/action') {
          const body = await readBody(req);
          let out;
          if (body.action === 'open') out = await hw.osdOpen({ dcr: body.dcr });
          else if (body.action === 'close') out = await hw.osdClose();
          else if (body.action === 'where') out = { ok: true, where: hw.osdWhere() };
          else if (body.action === 'key') out = await hw.osdPress(body.key, { repeat: body.repeat, confirmReset: body.confirmReset });
          else return sendJson(res, 400, { ok: false, error: 'Unknown OSD action' });
          ws.broadcast({ type: 'hardware', data: await hw.getStatus() });
          return sendJson(res, 200, { ok: true, data: out });
        }

        if (req.method === 'GET' && pathname === '/api/presets') {
          return sendJson(res, 200, { ok: true, data: { active: presets.activePresetName, autoSwitchEnabled: presets.autoSwitchEnabled, presets: presets.listPresets() } });
        }

        if (req.method === 'POST' && pathname === '/api/presets/apply') {
          const body = await readBody(req);
          const applied = await presets.applyPreset(body.name, { source: body.source || 'api' });
          uiState.theme = applied.preset.theme;
          uiState.layoutMode = applied.preset.layoutMode;
          uiState.activePage = applied.preset.defaultPage;
          sonora.setLayoutMode(applied.preset.layoutMode);
          writeJsonFile(stateFile, uiState);
          ws.broadcast({ type: 'preset', data: applied.preset });
          ws.broadcast({ type: 'hardware', data: await hw.getStatus() });
          return sendJson(res, 200, { ok: true, data: applied });
        }

        if (req.method === 'POST' && pathname === '/api/presets') {
          const body = await readBody(req);
          if (body.importJson) {
            return sendJson(res, 200, { ok: true, data: presets.importPreset(body.importJson) });
          }
          const saved = presets.savePreset(body.name, body);
          return sendJson(res, 200, { ok: true, data: saved });
        }

        if (req.method === 'DELETE' && pathname.startsWith('/api/presets/')) {
          const name = decodeURIComponent(pathname.slice('/api/presets/'.length));
          return sendJson(res, 200, { ok: true, data: presets.deletePreset(name) });
        }

        if (req.method === 'POST' && pathname === '/api/presets/autoswitch') {
          const body = await readBody(req);
          presets.autoSwitchEnabled = Boolean(body.enabled);
          return sendJson(res, 200, { ok: true, data: { autoSwitchEnabled: presets.autoSwitchEnabled } });
        }

        if (req.method === 'GET' && pathname === '/api/touch') {
          return sendJson(res, 200, { ok: true, data: await bridge.getTouchDiagnostics() });
        }

        if (req.method === 'POST' && pathname === '/api/touch') {
          const body = await readBody(req);
          const out = await bridge.setTouchGuard(body);
          return sendJson(res, 200, { ok: true, data: out });
        }

        if (req.method === 'POST' && pathname === '/api/geometry') {
          const body = await readBody(req);
          const layout = sonora.setLayoutMode(body.mode || 'full');
          uiState.layoutMode = layout.mode;
          writeJsonFile(stateFile, uiState);
          ws.broadcast({ type: 'geometry', data: layout });
          return sendJson(res, 200, { ok: true, data: layout });
        }

        if (req.method === 'GET' && pathname === '/api/sonora') {
          return sendJson(res, 200, { ok: true, data: sonora.getStatus() });
        }

        if (req.method === 'POST' && pathname === '/api/sonora/dock') {
          const body = await readBody(req);
          const out = await sonora.snapSonoraBesideCockpit(body.side || 'left-dock');
          uiState.layoutMode = out.layout.mode;
          writeJsonFile(stateFile, uiState);
          ws.broadcast({ type: 'sonora', data: sonora.getStatus() });
          return sendJson(res, 200, { ok: true, data: out });
        }

        if (req.method === 'GET' && pathname === '/api/health/summary') {
          return sendJson(res, 200, { ok: true, data: health.getSummary() });
        }

        if (req.method === 'GET' && pathname === '/api/health/history') {
          const limit = Number(url.searchParams.get('limit') || 180);
          return sendJson(res, 200, { ok: true, data: health.getHistory(limit) });
        }

        if (req.method === 'POST' && pathname === '/api/health/report') {
          const body = await readBody(req);
          const format = body.format || 'html';
          const content = health.generateHealthReport({ format });
          if (format === 'html') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(content);
            return;
          }
          if (format === 'markdown') {
            res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
            res.end(content);
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(content);
          return;
        }

        if (req.method === 'GET' && pathname === '/api/audio') {
          return sendJson(res, 200, { ok: true, data: await bridge.getAudioState() });
        }

        if (req.method === 'POST' && pathname === '/api/audio') {
          const body = await readBody(req);
          if (body.action === 'master-volume') return sendJson(res, 200, { ok: true, data: await bridge.setMasterVolume(body.volume) });
          if (body.action === 'session') return sendJson(res, 200, { ok: true, data: await bridge.setSessionVolume(body.id, body.volume, body.muted) });
          if (body.action === 'mic-mute') return sendJson(res, 200, { ok: true, data: await bridge.toggleMicMute() });
          return sendJson(res, 400, { ok: false, error: 'Unknown audio action' });
        }

        if (req.method === 'POST' && pathname === '/api/media') {
          const body = await readBody(req);
          const out = await bridge.sendMediaTransport(body.action || 'toggle');
          return sendJson(res, 200, { ok: true, data: out });
        }

        if (req.method === 'POST' && pathname === '/api/processes/terminate') {
          const body = await readBody(req);
          const out = await bridge.terminateProcess(body.pid);
          return sendJson(res, 200, { ok: true, data: out });
        }

        if (req.method === 'GET' && pathname === '/api/macros') {
          return sendJson(res, 200, { ok: true, data: macros.getPages() });
        }

        if (req.method === 'POST' && pathname === '/api/macros/execute') {
          const body = await readBody(req);
          return sendJson(res, 200, { ok: true, data: await macros.executeMacro(body.action || body) });
        }

        if (req.method === 'POST' && pathname === '/api/macros/pages') {
          const body = await readBody(req);
          const pages = macros.savePages(body.pages);
          ws.broadcast({ type: 'macros', data: pages });
          return sendJson(res, 200, { ok: true, data: pages });
        }

        if (req.method === 'GET' && pathname === '/api/widgets/custom') {
          return sendJson(res, 200, { ok: true, data: customWidgets.listWidgets() });
        }

        if (req.method === 'POST' && pathname === '/api/widgets/custom') {
          const body = await readBody(req);
          const w = customWidgets.createWidget(body);
          ws.broadcast({ type: 'customWidgets', data: customWidgets.listWidgets() });
          return sendJson(res, 200, { ok: true, data: w });
        }

        if (req.method === 'DELETE' && pathname.startsWith('/api/widgets/custom/')) {
          const id = decodeURIComponent(pathname.slice('/api/widgets/custom/'.length));
          const out = customWidgets.deleteWidget(id);
          ws.broadcast({ type: 'customWidgets', data: customWidgets.listWidgets() });
          return sendJson(res, 200, { ok: true, data: out });
        }

        if (req.method === 'GET' && pathname === '/api/ui-state') {
          return sendJson(res, 200, { ok: true, data: uiState });
        }

        if (req.method === 'POST' && pathname === '/api/ui-state') {
          const body = await readBody(req);
          Object.assign(uiState, body);
          writeJsonFile(stateFile, uiState);
          ws.broadcast({ type: 'uiState', data: uiState });
          return sendJson(res, 200, { ok: true, data: uiState });
        }

        if (req.method === 'POST' && pathname === '/api/obs') {
          const body = await readBody(req);
          if (body.action === 'toggle-stream') return sendJson(res, 200, { ok: true, data: await obs.toggleStream() });
          if (body.action === 'toggle-record') return sendJson(res, 200, { ok: true, data: await obs.toggleRecord() });
          if (body.action === 'scene') return sendJson(res, 200, { ok: true, data: await obs.setScene(body.scene) });
          return sendJson(res, 200, { ok: true, data: obs.getState() });
        }

        if (req.method === 'POST' && pathname === '/api/integrations/smarthome') {
          const body = await readBody(req);
          const ent = uiState.smartHomeEntities.find((e) => e.id === body.id);
          if (ent) ent.state = ent.state === 'on' ? 'off' : 'on';
          writeJsonFile(stateFile, uiState);
          return sendJson(res, 200, { ok: true, data: uiState.smartHomeEntities });
        }

        if (req.method === 'POST' && pathname === '/api/integrations/refresh') {
          const body = await readBody(req);
          if (body.type === 'weather') {
            try {
              const w = await fetchOpenMeteoWeather(uiState.integrations.weatherLat, uiState.integrations.weatherLon);
              uiState.weatherCache = { ...w, city: uiState.integrations.weatherCity };
            } catch {
              // Keep cached weather on offline hosts
            }
            writeJsonFile(stateFile, uiState);
          } else if (body.type === 'calendar' && uiState.integrations.icsUrl) {
            try {
              const r = await fetch(uiState.integrations.icsUrl, { signal: AbortSignal.timeout(4000) });
              if (r.ok) uiState.calendarCache = parseIcsCalendar(await r.text());
            } catch {
              // Keep cached events
            }
          }
          return sendJson(res, 200, { ok: true, data: { weather: uiState.weatherCache, calendar: uiState.calendarCache } });
        }

        return sendJson(res, 404, { ok: false, error: `Unknown endpoint ${pathname}` });
      }

      // Static renderer routes
      let rel = pathname === '/' || pathname === '/cockpit' ? 'cockpit.html'
        : pathname === '/control' ? 'control-center.html'
          : pathname.replace(/^\/+/, '');
      const full = path.resolve(RENDERER_DIR, rel);
      if (!full.startsWith(RENDERER_DIR)) {
        return sendJson(res, 403, { ok: false, error: 'Forbidden' });
      }
      if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        return sendJson(res, 404, { ok: false, error: 'Not found' });
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(full).pipe(res);
    } catch (err) {
      sendJson(res, err.code === 'SAFETY_REFUSED' || String(err.name) === 'SafetyRefusedError' ? 400 : 500, {
        ok: false,
        error: err.message,
        code: err.code || 'SERVER_ERROR',
      });
    }
  });

  const ws = attachWsServer(httpServer, {
    path: '/ws',
    async onConnection(client) {
      try {
        client.sendJson({ type: 'snapshot', data: await buildSnapshot() });
      } catch {
        // Ignore transient disconnect
      }
    },
  });

  health.on('alert', (alert) => {
    ws.broadcast({ type: 'alert', data: alert });
    if (uiState.integrations.webhookUrl) {
      sendAlertWebhook(uiState.integrations.webhookUrl, { source: 'xeneon-sovereign', alert }).catch(() => {});
    }
  });

  const pollTimer = setInterval(async () => {
    try {
      latestTelemetry = await bridge.collectTelemetry();
      const scored = health.ingest(latestTelemetry);
      sonora.updateFromTelemetry(latestTelemetry);
      if (presets.autoSwitchEnabled && latestTelemetry.foregroundExe) {
        presets.evaluateForegroundRule(latestTelemetry.foregroundExe).catch(() => {});
      }
      ws.broadcast({
        type: 'telemetry',
        data: {
          telemetry: latestTelemetry,
          health: {
            score: scored.score,
            grade: scored.grade,
            subScores: scored.subScores,
            alerts: scored.alerts,
            peaks: health.peaks,
          },
          sonora: sonora.getStatus(),
        },
      });
    } catch {
      // Keep polling alive
    }
  }, pollIntervalMs);

  await new Promise((resolve) => httpServer.listen(port, host, resolve));
  const actualPort = httpServer.address().port;

  return {
    port: actualPort,
    host,
    url: `http://${host}:${actualPort}`,
    httpServer,
    ws,
    services: { bridge, hw, sonora, presets, health, obs, macros, customWidgets },
    async close() {
      clearInterval(pollTimer);
      ws.closeAll();
      await bridge.shutdown();
      await new Promise((resolve) => httpServer.close(resolve));
    },
  };
}
