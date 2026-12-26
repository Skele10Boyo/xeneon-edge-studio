import { drawSparkline, drawRadialGauge, drawPassiveAudioViz } from './charts.mjs';
import { DEFAULT_GRID_PAGES, WIDGET_CATALOG, THEMES } from './widgets.mjs';

const state = {
  snapshot: null,
  activePage: 'system',
  pages: structuredClone(DEFAULT_GRID_PAGES),
  editMode: false,
  vizMode: 'spectrum',
  timerSec: 25 * 60,
  timerRunning: false,
  history: [],
};

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 2400);
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    const json = await res.json();
    if (!res.ok || !json.ok) throw new Error(json.error || `HTTP ${res.status}`);
    return json.data;
  }
  return res.text();
}

function applyTheme(themeId, customTheme) {
  document.body.dataset.theme = themeId || 'obsidian-ember';
  if (themeId === 'custom-studio' && customTheme) {
    document.body.style.setProperty('--custom-bg', customTheme.bg);
    document.body.style.setProperty('--custom-card', customTheme.card);
    document.body.style.setProperty('--custom-accent', customTheme.accent);
    document.body.style.setProperty('--custom-text', customTheme.text);
  }
  const t = THEMES.find((x) => x.id === themeId) || THEMES[0];
  const btn = document.getElementById('btnThemeCycle');
  if (btn) btn.textContent = `Theme: ${t.label.split(' ')[0]}`;
}

function applyLayoutClass(mode) {
  document.body.classList.remove('mode-full', 'mode-left-dock', 'mode-right-dock', 'mode-ribbon', 'mode-portrait');
  document.body.classList.add(`mode-${mode || 'full'}`);
  const sel = document.getElementById('layoutSelect');
  if (sel) sel.value = mode || 'full';
}

function renderRail() {
  const host = document.getElementById('railPages');
  host.innerHTML = state.pages.map((p) => `
    <button class="rail-btn ${p.id === state.activePage ? 'active' : ''}" data-page="${p.id}">
      <span class="ico">${p.icon || '◈'}</span><span>${p.label}</span>
    </button>
  `).join('');
  host.querySelectorAll('button[data-page]').forEach((btn) => {
    btn.onclick = () => {
      state.activePage = btn.dataset.page;
      renderRail();
      renderGrid();
    };
  });
}

function renderHeaderMeta() {
  const s = state.snapshot;
  if (!s) return;
  const activePageObj = state.pages.find((p) => p.id === state.activePage) || state.pages[0];
  document.getElementById('hdrPageTitle').textContent = `${activePageObj.label.toUpperCase()} · FW ${s.hardware?.firmware || '20250714V1'}`;

  const h = s.health || { score: 100, grade: 'Optimal' };
  const pill = document.getElementById('healthPill');
  pill.className = `pill ${h.score >= 80 ? 'ok' : h.score >= 55 ? 'warn' : 'crit'}`;
  document.getElementById('healthPillText').textContent = `Health ${h.score} · ${h.grade}`;

  const sp = document.getElementById('sonoraPill');
  const dsp = s.sonora?.dspActive;
  sp.className = `pill ${dsp ? 'accent' : ''}`;
  sp.textContent = dsp ? '♫ Sonora DSP Active (Passive)' : '♫ Sonora Coexistence Ready';

  const ps = document.getElementById('presetSelect');
  if (ps.options.length !== s.presets.length) {
    ps.innerHTML = s.presets.map((p) => `<option value="${p.name}">${p.label}</option>`).join('');
  }
  ps.value = s.activePreset || 'battlestation';

  const blankBtn = document.getElementById('btnBlank');
  blankBtn.textContent = s.hardware?.readable?.powerMode === 'on' ? 'Blank' : 'Wake';
}

function widgetHtml(widgetId, rowSpan = 2) {
  const s = state.snapshot;
  const hw = s.hardware?.readable || {};
  const mo = s.hardware?.menuOnly || {};
  const t = s.telemetry || {};
  const gpu = t.gpus?.[0] || { name: 'GPU', loadPct: 0, vramUsedMb: 0, vramTotalMb: 24576, tempC: 0, powerW: 0, fanPct: 0 };
  const disk = t.disks?.[0] || { model: 'NVMe', sizeGb: 0, freePct: 50, tempC: 0, wearPct: 0, healthStatus: 'Healthy', readMBps: 0, writeMBps: 0 };
  const net = t.network || { rxKbps: 0, txKbps: 0, gatewayMs: 0, cloudflareMs: 0, jitterMs: 0, lossPct: 0 };
  const h = s.health || { score: 100, grade: 'Optimal', subScores: {}, alerts: [] };

  switch (widgetId) {
    case 'display-unlocker':
      if (rowSpan === 1) {
        return `
          <div class="tile-hdr"><span class="tile-title">Xeneon Hardware &amp; Hidden OSD Unlocker</span><span class="tile-meta">HID 1b1c:1d0d · ${s.hardware?.angle?.degrees ?? 0}°</span></div>
          <div class="tile-body" style="justify-content:center;">
            <div class="ctrl-grid-3">
              <div class="slider-row"><span>Backlight</span><input type="range" min="0" max="100" value="${hw.backlight ?? 80}" data-hw="backlight"><span class="val">${hw.backlight ?? 80}</span></div>
              <div class="slider-row"><span>HID Bright</span><input type="range" min="0" max="100" value="${hw.brightness ?? 50}" data-hw="brightness"><span class="val">${hw.brightness ?? 50}</span></div>
              <div class="slider-row"><span>Kelvin K</span><input type="range" min="2500" max="9500" step="100" value="${hw.estimatedKelvin ?? 6500}" data-kelvin="1"><span class="val">${hw.estimatedKelvin ?? 6500}</span></div>
              <div class="slider-row"><span>Contrast</span><input type="range" min="0" max="100" value="${hw.contrast ?? 50}" data-hw="contrast"><span class="val">${hw.contrast ?? 50}</span></div>
              <div class="slider-row"><span>Low Blue</span><input type="range" min="0" max="10" value="${mo['low-blue-light'] ?? 0}" data-hw="low-blue-light"><span class="val">${mo['low-blue-light'] ?? 0}</span></div>
              <div class="slider-row"><span>Sharp (0-4)</span><input type="range" min="0" max="4" value="${hw.sharpness ?? 2}" data-hw="sharpness"><span class="val">${hw.sharpness ?? 2}</span></div>
            </div>
            <div class="ctrl-grid-3">
              <select class="select-sm" data-hw-sel="effect">${['standard','game','movie','photo','vivid'].map((o) => `<option ${mo.effect === o ? 'selected' : ''}>${o}</option>`).join('')}</select>
              <button class="btn ${mo.overdrive === 'on' ? 'active' : ''}" data-hw-toggle="overdrive" data-cur="${mo.overdrive}">OD: ${(mo.overdrive || 'off').toUpperCase()}</button>
              <button class="btn ${mo.dcr === 'on' ? 'active' : ''}" data-hw-toggle="dcr" data-cur="${mo.dcr}">DCR: ${(mo.dcr || 'off').toUpperCase()}</button>
            </div>
          </div>`;
      }
      return `
        <div class="tile-hdr"><span class="tile-title">Xeneon Hardware &amp; Hidden OSD Unlocker</span><span class="tile-meta">HID 1b1c:1d0d · VCP · ${s.hardware?.angle?.degrees ?? 0}°</span></div>
        <div class="tile-body">
          <div class="ctrl-grid">
            <div class="slider-row"><span>Backlight</span><input type="range" min="0" max="100" value="${hw.backlight ?? 80}" data-hw="backlight"><span class="val">${hw.backlight ?? 80}</span></div>
            <div class="slider-row"><span>HID Bright</span><input type="range" min="0" max="100" value="${hw.brightness ?? 50}" data-hw="brightness"><span class="val">${hw.brightness ?? 50}</span></div>
            <div class="slider-row"><span>Contrast</span><input type="range" min="0" max="100" value="${hw.contrast ?? 50}" data-hw="contrast"><span class="val">${hw.contrast ?? 50}</span></div>
            <div class="slider-row"><span>Kelvin K</span><input type="range" min="2500" max="9500" step="100" value="${hw.estimatedKelvin ?? 6500}" data-kelvin="1"><span class="val">${hw.estimatedKelvin ?? 6500}</span></div>
            <div class="slider-row"><span>Low Blue</span><input type="range" min="0" max="10" value="${mo['low-blue-light'] ?? 0}" data-hw="low-blue-light"><span class="val">${mo['low-blue-light'] ?? 0}</span></div>
            <div class="slider-row"><span>Sharp (0-4)</span><input type="range" min="0" max="4" value="${hw.sharpness ?? 2}" data-hw="sharpness"><span class="val">${hw.sharpness ?? 2}</span></div>
          </div>
          <div class="ctrl-grid-3">
            <select class="select-sm" data-hw-sel="effect" title="OSD Picture Effect">
              ${['standard','game','movie','photo','vivid'].map((o) => `<option ${mo.effect === o ? 'selected' : ''}>${o}</option>`).join('')}
            </select>
            <button class="btn ${mo.overdrive === 'on' ? 'active' : ''}" data-hw-toggle="overdrive" data-cur="${mo.overdrive}">OD: ${(mo.overdrive || 'off').toUpperCase()}</button>
            <button class="btn ${mo.dcr === 'on' ? 'active' : ''}" data-hw-toggle="dcr" data-cur="${mo.dcr}">DCR: ${(mo.dcr || 'off').toUpperCase()}</button>
          </div>
          <div class="osd-pad">
            <button class="btn" data-osd="open">Menu</button>
            <button class="btn" data-osd-key="left">◀</button>
            <button class="btn" data-osd-key="right">▶</button>
            <button class="btn" data-osd-key="select">OK</button>
          </div>
        </div>`;

    case 'cpu-matrix':
      return `
        <div class="tile-hdr"><span class="tile-title">CPU &amp; Per-Core Thermals</span><span class="tile-meta">${t.cpu?.freqGhz ?? 0} GHz · ${Math.round(t.cpu?.tempC ?? 0)}°C</span></div>
        <div class="tile-body">
          <div class="kv-row"><span class="big-num">${Math.round(t.cpu?.loadPct ?? 0)}%</span><span class="sub-num">${t.cpu?.cores ?? 0} Cores · RAM ${Math.round(t.memory?.usedPct ?? 0)}%</span></div>
          <canvas class="spark-canvas" data-spark="cpu"></canvas>
          <div class="core-bars">${(t.cpu?.perCore || [10,20,30,15]).slice(0, 12).map((c) => `<div class="core-bar"><i style="height:${Math.min(100, c)}%"></i></div>`).join('')}</div>
        </div>`;

    case 'gpu-radar':
      return `
        <div class="tile-hdr"><span class="tile-title">GPU &amp; VRAM Telemetry</span><span class="tile-meta">${Math.round(gpu.powerW)} W · ${Math.round(gpu.tempC)}°C</span></div>
        <div class="tile-body">
          <div class="kv-row"><span class="big-num">${Math.round(gpu.loadPct)}%</span><span class="sub-num">VRAM ${(gpu.vramUsedMb / 1024).toFixed(1)}/${(gpu.vramTotalMb / 1024).toFixed(0)} GB</span></div>
          <canvas class="spark-canvas" data-spark="gpu"></canvas>
          <div class="kv-row"><span class="sub-num">${gpu.name}</span><span class="tile-meta">Fan ${gpu.fanPct}%</span></div>
        </div>`;

    case 'health-score':
      return `
        <div class="tile-hdr"><span class="tile-title">PC Health Score &amp; Alert Triage</span><span class="tile-meta">${h.alerts?.length || 0} Active</span></div>
        <div class="tile-body">
          <div style="display:flex;align-items:center;gap:14px;">
            <canvas id="healthGauge" width="96" height="96" style="width:96px;height:96px;flex-shrink:0;"></canvas>
            <div style="flex:1;display:grid;gap:5px;font-size:12px;">
              <div class="kv-row"><span>Thermal</span><strong style="color:var(--accent)">${h.subScores?.thermal ?? 100}</strong></div>
              <div class="kv-row"><span>Storage SMART</span><strong>${h.subScores?.storage ?? 100}</strong></div>
              <div class="kv-row"><span>Memory</span><strong>${h.subScores?.memory ?? 100}</strong></div>
              <div class="kv-row"><span>Network</span><strong>${h.subScores?.network ?? 100}</strong></div>
            </div>
          </div>
          <div class="sub-num" style="margin-top:auto;">${h.alerts?.[0] ? `⚠ ${h.alerts[0].label}: ${h.alerts[0].value}` : '✓ All sensors nominal'}</div>
          <button class="btn primary touch" data-action="export-report">Export Standalone HTML Health Report</button>
        </div>`;

    case 'smart-storage':
      return `
        <div class="tile-hdr"><span class="tile-title">SMART Storage &amp; I/O</span><span class="tile-meta">${disk.healthStatus}</span></div>
        <div class="tile-body">
          <div class="kv-row"><strong style="font-size:13px;">${disk.model}</strong><span class="tile-meta">${disk.tempC ?? '--'}°C</span></div>
          <div class="kv-row"><span class="sub-num">Free ${disk.freePct}% · Wear ${disk.wearPct}%</span><span class="sub-num">R ${disk.readMBps} / W ${disk.writeMBps} MB/s</span></div>
          <div style="height:8px;background:rgba(148,163,184,0.18);border-radius:99px;overflow:hidden;"><div style="width:${100 - (disk.freePct ?? 50)}%;height:100%;background:linear-gradient(90deg,var(--accent-2),var(--accent));"></div></div>
        </div>`;

    case 'network-quality':
      return `
        <div class="tile-hdr"><span class="tile-title">Network &amp; Latency Quality</span><span class="tile-meta">Loss ${net.lossPct}%</span></div>
        <div class="tile-body">
          <div class="kv-row"><span class="big-num">${net.cloudflareMs}ms</span><span class="sub-num">GW ${net.gatewayMs}ms · Jitter ${net.jitterMs}ms</span></div>
          <canvas class="spark-canvas" data-spark="net"></canvas>
          <div class="kv-row"><span class="sub-num">RX ${(net.rxKbps / 1000).toFixed(2)} Mb/s</span><span class="sub-num">TX ${(net.txKbps / 1000).toFixed(2)} Mb/s</span></div>
        </div>`;

    case 'process-watchdog':
      return `
        <div class="tile-hdr"><span class="tile-title">Process Watchdog</span><span class="tile-meta">Top ${(t.processes || []).length}</span></div>
        <div class="tile-body" style="overflow-y:auto;">
          <table class="mini-table">
            <thead><tr><th>Process</th><th style="text-align:right">CPU%</th><th style="text-align:right">RAM</th><th></th></tr></thead>
            <tbody>${(t.processes || []).slice(0, 4).map((p) => `<tr><td>${p.name}</td><td class="num">${p.cpuPct ?? '-'}</td><td class="num">${Math.round(p.ramMb || 0)}M</td><td style="text-align:right"><button class="btn danger" style="min-height:22px;padding:1px 6px;font-size:10px;" data-proc-end="${p.pid}" data-proc-name="${p.name}">End</button></td></tr>`).join('')}</tbody>
          </table>
        </div>`;

    case 'sonora-mixer': {
      const aud = s.audio || { default: { name: 'Audio', volume: 70, muted: false }, sessions: [] };
      return `
        <div class="tile-hdr"><span class="tile-title">Sonora-Safe Audio Mixer</span><span class="tile-meta">PASSIVE · NO ROUTE HIJACK</span></div>
        <div class="tile-body">
          <div class="kv-row"><strong style="font-size:12px;">${aud.default?.name || 'Speakers'}</strong><button class="btn ${aud.micMuted ? 'danger' : ''}" data-audio-mic="1">${aud.micMuted ? 'Mic Muted' : 'Mute Mic'}</button></div>
          <div class="slider-row"><span>Master</span><input type="range" min="0" max="100" value="${aud.default?.volume ?? 70}" data-audio-master="1"><span class="val">${aud.default?.volume ?? 70}%</span></div>
          ${(aud.sessions || []).slice(0, 3).map((ses) => `<div class="slider-row"><span>${ses.name.slice(0, 10)}</span><input type="range" min="0" max="100" value="${ses.volume}" data-audio-session="${ses.id}"><span class="val">${ses.volume}%</span></div>`).join('')}
          <button class="btn primary" data-action="dock-sonora">Snap Sonora Beside Cockpit (1280×720)</button>
        </div>`;
    }

    case 'audio-viz':
      return `
        <div class="tile-hdr"><span class="tile-title">Passive Stereo Visualizer</span><button class="btn" style="min-height:24px;padding:2px 8px;font-size:10px;" data-action="cycle-viz">${state.vizMode.toUpperCase()}</button></div>
        <div class="tile-body">
          <canvas class="viz-canvas" id="passiveVizCanvas"></canvas>
          <div class="kv-row">
            <span class="sub-num" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${t.media?.title || 'No Media'}</span>
            <div style="display:flex;gap:4px;flex-shrink:0;">
              <button class="btn" style="min-height:26px;padding:2px 8px;" data-media="prev" title="Previous">⏮</button>
              <button class="btn primary" style="min-height:26px;padding:2px 8px;" data-media="toggle" title="Play/Pause">⏯</button>
              <button class="btn" style="min-height:26px;padding:2px 8px;" data-media="next" title="Next">⏭</button>
            </div>
          </div>
        </div>`;

    case 'macro-deck': {
      const tiles = s.macros?.[0]?.tiles || [];
      return `
        <div class="tile-hdr"><span class="tile-title">Virtual Stream Deck</span><span class="tile-meta">${tiles.length} Keys</span></div>
        <div class="tile-body">
          <div class="deck-grid">${tiles.map((k, idx) => `<button class="deck-key" style="border-color:${k.color}66;box-shadow:inset 0 0 22px ${k.color}20" data-macro-idx="${idx}"><span class="d-ico">${k.icon}</span><span>${k.label}</span></button>`).join('')}</div>
        </div>`;
    }

    case 'obs-controller': {
      const obs = s.obs || { streaming: false, recording: false, currentScene: 'Main Studio', scenes: [] };
      return `
        <div class="tile-hdr"><span class="tile-title">OBS Studio</span><span class="tile-meta">${obs.currentScene}</span></div>
        <div class="tile-body">
          <div class="ctrl-grid">
            <button class="btn ${obs.streaming ? 'danger active' : ''}" data-obs="toggle-stream">${obs.streaming ? '■ Stop Stream' : '● Go Live'}</button>
            <button class="btn ${obs.recording ? 'danger active' : ''}" data-obs="toggle-record">${obs.recording ? '■ Stop Rec' : '● Record'}</button>
          </div>
          <div class="ctrl-grid">${(obs.scenes || []).slice(0, 2).map((sc) => `<button class="btn ${obs.currentScene === sc ? 'active' : ''}" data-obs-scene="${sc}">${sc}</button>`).join('')}</div>
        </div>`;
    }

    case 'smart-home': {
      const ents = s.uiState?.smartHomeEntities || [];
      return `
        <div class="tile-hdr"><span class="tile-title">Smart Desk / Home Assistant</span><span class="tile-meta">${ents.filter((e) => e.state === 'on').length} On</span></div>
        <div class="tile-body">
          <div class="ctrl-grid">${ents.map((e) => `<button class="btn touch ${e.state === 'on' ? 'active' : ''}" data-ha-id="${e.id}">${e.name}: ${e.state.toUpperCase()}</button>`).join('')}</div>
        </div>`;
    }

    case 'world-weather': {
      const w = s.uiState?.weatherCache || { tempF: 52, humidityPct: 68, windMph: 7, city: 'Seattle' };
      const zones = s.uiState?.integrations?.worldClocks || ['America/Los_Angeles', 'America/New_York', 'Europe/London', 'Asia/Tokyo'];
      return `
        <div class="tile-hdr"><span class="tile-title">World Clocks &amp; Weather</span><span class="tile-meta">${w.city}</span></div>
        <div class="tile-body">
          <div class="kv-row"><span class="big-num">${w.tempF}°F</span><span class="sub-num">RH ${w.humidityPct}% · Wind ${w.windMph} mph</span></div>
          <div class="ctrl-grid">${zones.slice(0, 4).map((z) => {
            const label = z.split('/').pop().replaceAll('_', ' ');
            const time = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', timeZone: z }).format(new Date());
            return `<div class="kv-row" style="padding:6px 8px;background:rgba(148,163,184,0.08);border-radius:8px;"><span>${label}</span><strong style="font-family:var(--font-mono)">${time}</strong></div>`;
          }).join('')}</div>
        </div>`;
    }

    case 'ics-calendar': {
      const evs = s.uiState?.calendarCache || [];
      return `
        <div class="tile-hdr"><span class="tile-title">ICS Calendar Agenda</span><span class="tile-meta">${evs.length} Upcoming</span></div>
        <div class="tile-body">
          ${evs.slice(0, 4).map((e) => `<div style="padding:8px 10px;border-radius:10px;background:rgba(148,163,184,0.08);border-left:3px solid var(--accent);"><div style="font-weight:700;font-size:12px;">${e.summary}</div><div class="sub-num">in ${e.startsInMinutes}m · ${e.location || 'Desk'}</div></div>`).join('')}
        </div>`;
    }

    case 'focus-notes': {
      const mm = String(Math.floor(state.timerSec / 60)).padStart(2, '0');
      const ss = String(state.timerSec % 60).padStart(2, '0');
      return `
        <div class="tile-hdr"><span class="tile-title">Focus Timer &amp; Scratchpad</span><span class="tile-meta">${state.timerRunning ? 'RUNNING' : 'PAUSED'}</span></div>
        <div class="tile-body">
          <div class="kv-row">
            <span class="big-num">${mm}:${ss}</span>
            <div style="display:flex;gap:6px;">
              <button class="btn primary" data-timer="toggle">${state.timerRunning ? 'Pause' : 'Start'}</button>
              <button class="btn" data-timer="reset">Reset</button>
            </div>
          </div>
          <textarea class="input-sm" id="scratchpad" style="flex:1;resize:none;">${s.uiState?.notes || ''}</textarea>
        </div>`;
    }

    case 'custom-slot': {
      const cw = s.customWidgets?.[0];
      return `
        <div class="tile-hdr"><span class="tile-title">Custom / .icuewidget SDK</span><span class="tile-meta">${cw ? cw.name : 'Empty'}</span></div>
        <div class="tile-body">
          ${cw ? `<iframe src="/widgets/custom/${cw.id}/index.html" sandbox="allow-scripts" style="width:100%;height:100%;border:0;border-radius:10px;"></iframe>` : '<div class="sub-num">Add widgets in Control Center</div>'}
        </div>`;
    }

    default:
      return `<div class="tile-hdr"><span class="tile-title">${widgetId}</span></div>`;
  }
}

function renderGrid() {
  if (!state.snapshot) return;
  const grid = document.getElementById('stripGrid');
  const page = state.pages.find((p) => p.id === state.activePage) || state.pages[0];
  grid.innerHTML = page.tiles.map((tile, idx) => `
    <section class="tile ${state.editMode ? 'editing' : ''}" data-tile-idx="${idx}" style="grid-column: span ${Math.min(12, Math.max(2, tile.col))}; grid-row: span ${Math.min(3, Math.max(1, tile.row))};">
      ${state.editMode ? `<div class="edit-bar"><button data-resize-w="-1" data-idx="${idx}">-W</button><button data-resize-w="1" data-idx="${idx}">+W</button><button data-swap-next="${idx}">⇄</button></div>` : ''}
      ${widgetHtml(tile.widget, tile.row)}
    </section>
  `).join('');

  bindTileHandlers();
  drawLiveVisuals();
}

function drawLiveVisuals() {
  const hist = state.history || [];
  drawSparkline(document.querySelector('[data-spark="cpu"]'), hist.map((h) => h.cpuLoadPct), { color: '#38bdf8', max: 100 });
  drawSparkline(document.querySelector('[data-spark="gpu"]'), hist.map((h) => h.gpuLoadPct), { color: '#f59e0b', max: 100 });
  drawSparkline(document.querySelector('[data-spark="net"]'), hist.map((h) => h.cloudflareMs), { color: '#10b981', max: 40 });
  const hScore = state.snapshot?.health?.score ?? 100;
  drawRadialGauge(document.getElementById('healthGauge'), hScore, hScore >= 80 ? '#10b981' : hScore >= 55 ? '#f59e0b' : '#f43f5e');

  // Broadcast telemetry to any sandboxed custom / .icuewidget iframes
  document.querySelectorAll('iframe[src^="/widgets/custom/"]').forEach((fr) => {
    try { fr.contentWindow?.postMessage({ type: 'xeneon-telemetry', payload: state.snapshot?.telemetry }, '*'); } catch {}
  });
}

function bindTileHandlers() {
  document.querySelectorAll('[data-hw]').forEach((inp) => {
    inp.oninput = () => { inp.nextElementSibling.textContent = inp.value; };
    inp.onchange = async () => {
      try {
        await api('POST', '/api/hardware/settings', { [inp.dataset.hw]: Number(inp.value) });
        toast(`Set ${inp.dataset.hw} = ${inp.value}`);
      } catch (e) { toast(e.message); }
    };
  });
  document.querySelectorAll('[data-kelvin]').forEach((inp) => {
    inp.oninput = () => { inp.nextElementSibling.textContent = inp.value; };
    inp.onchange = async () => {
      try {
        await api('POST', '/api/hardware/kelvin', { kelvin: Number(inp.value) });
        toast(`White balance → ${inp.value}K (auto User 0x0B)`);
      } catch (e) { toast(e.message); }
    };
  });
  document.querySelectorAll('[data-hw-sel]').forEach((sel) => {
    sel.onchange = async () => {
      await api('POST', '/api/hardware/settings', { [sel.dataset.hwSel]: sel.value });
      toast(`OSD ${sel.dataset.hwSel} → ${sel.value}`);
    };
  });
  document.querySelectorAll('[data-hw-toggle]').forEach((btn) => {
    btn.onclick = async () => {
      const next = btn.dataset.cur === 'on' ? 'off' : 'on';
      await api('POST', '/api/hardware/settings', { [btn.dataset.hwToggle]: next });
      btn.dataset.cur = next;
      toast(`OSD ${btn.dataset.hwToggle} → ${next.toUpperCase()}`);
      await refreshStatus();
    };
  });
  document.querySelectorAll('[data-osd]').forEach((btn) => {
    btn.onclick = async () => { await api('POST', '/api/osd/action', { action: btn.dataset.osd }); toast(`OSD ${btn.dataset.osd}`); };
  });
  document.querySelectorAll('[data-osd-key]').forEach((btn) => {
    btn.onclick = async () => {
      try { await api('POST', '/api/osd/action', { action: 'key', key: btn.dataset.osdKey }); }
      catch (e) { toast(e.message); }
    };
  });
  document.querySelectorAll('[data-macro-idx]').forEach((btn) => {
    btn.onclick = async () => {
      const tile = state.snapshot?.macros?.[0]?.tiles?.[Number(btn.dataset.macroIdx)];
      if (!tile) return;
      if (tile.action?.type === 'health-report') return downloadHealthReport();
      await api('POST', '/api/macros/execute', { action: tile.action });
      toast(`Executed: ${tile.label}`);
      await refreshStatus();
    };
  });
  document.querySelectorAll('[data-obs]').forEach((btn) => {
    btn.onclick = async () => { await api('POST', '/api/obs', { action: btn.dataset.obs }); await refreshStatus(); };
  });
  document.querySelectorAll('[data-obs-scene]').forEach((btn) => {
    btn.onclick = async () => { await api('POST', '/api/obs', { action: 'scene', scene: btn.dataset.obsScene }); await refreshStatus(); };
  });
  document.querySelectorAll('[data-ha-id]').forEach((btn) => {
    btn.onclick = async () => { await api('POST', '/api/integrations/smarthome', { id: btn.dataset.haId }); await refreshStatus(); };
  });
  document.querySelectorAll('[data-audio-master]').forEach((inp) => {
    inp.oninput = () => { inp.nextElementSibling.textContent = `${inp.value}%`; };
    inp.onchange = () => api('POST', '/api/audio', { action: 'master-volume', volume: Number(inp.value) });
  });
  document.querySelectorAll('[data-audio-session]').forEach((inp) => {
    inp.oninput = () => { inp.nextElementSibling.textContent = `${inp.value}%`; };
    inp.onchange = () => api('POST', '/api/audio', { action: 'session', id: inp.dataset.audioSession, volume: Number(inp.value) });
  });
  document.querySelectorAll('[data-audio-mic]').forEach((btn) => {
    btn.onclick = async () => { await api('POST', '/api/audio', { action: 'mic-mute' }); await refreshStatus(); };
  });
  document.querySelectorAll('[data-media]').forEach((btn) => {
    btn.onclick = async () => {
      try {
        await api('POST', '/api/media', { action: btn.dataset.media });
        toast(`Media: ${btn.dataset.media}`);
      } catch (e) { toast(e.message); }
    };
  });
  document.querySelectorAll('[data-proc-end]').forEach((btn) => {
    btn.onclick = async () => {
      const name = btn.dataset.procName || 'process';
      const pid = Number(btn.dataset.procEnd);
      if (btn.dataset.armed !== '1') {
        btn.dataset.armed = '1';
        btn.textContent = 'Confirm';
        setTimeout(() => { if (btn.isConnected) { btn.dataset.armed = '0'; btn.textContent = 'End'; } }, 3500);
        return;
      }
      try {
        await api('POST', '/api/processes/terminate', { pid });
        toast(`Requested end: ${name} (${pid})`);
      } catch (e) { toast(e.message); }
    };
  });
  document.querySelectorAll('[data-action="export-report"]').forEach((b) => b.onclick = downloadHealthReport);
  document.querySelectorAll('[data-action="dock-sonora"]').forEach((b) => b.onclick = dockSonora);
  document.querySelectorAll('[data-action="cycle-viz"]').forEach((b) => {
    b.onclick = () => {
      const order = ['spectrum', 'oscilloscope', 'vectorscope'];
      state.vizMode = order[(order.indexOf(state.vizMode) + 1) % order.length];
      b.textContent = state.vizMode.toUpperCase();
    };
  });
  document.querySelectorAll('[data-timer]').forEach((b) => {
    b.onclick = () => {
      if (b.dataset.timer === 'toggle') state.timerRunning = !state.timerRunning;
      else { state.timerRunning = false; state.timerSec = 25 * 60; }
      renderGrid();
    };
  });
  const sp = document.getElementById('scratchpad');
  if (sp) sp.onchange = () => api('POST', '/api/ui-state', { notes: sp.value });

  // Edit grid controls
  document.querySelectorAll('[data-resize-w]').forEach((btn) => {
    btn.onclick = () => {
      const page = state.pages.find((p) => p.id === state.activePage);
      const t = page.tiles[Number(btn.dataset.idx)];
      t.col = Math.max(2, Math.min(12, t.col + Number(btn.dataset.resizeW)));
      renderGrid();
    };
  });
  document.querySelectorAll('[data-swap-next]').forEach((btn) => {
    btn.onclick = () => {
      const page = state.pages.find((p) => p.id === state.activePage);
      const i = Number(btn.dataset.swapNext);
      const j = (i + 1) % page.tiles.length;
      [page.tiles[i], page.tiles[j]] = [page.tiles[j], page.tiles[i]];
      renderGrid();
    };
  });
}

async function downloadHealthReport() {
  const html = await api('POST', '/api/health/report', { format: 'html' });
  const blob = new Blob([html], { type: 'text/html' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `xeneon-health-report-${new Date().toISOString().slice(0, 10)}.html`;
  a.click();
  toast('Exported standalone HTML Health Report');
}

async function dockSonora() {
  const res = await api('POST', '/api/sonora/dock', { side: 'left-dock' });
  applyLayoutClass(res.layout.mode);
  if (window.xeneonShell?.setGeometry) await window.xeneonShell.setGeometry(res.layout.mode);
  toast('Split-Dock active: Cockpit Left 1280×720 · Sonora Zone Right 1280×720');
  renderGrid();
}

async function refreshStatus() {
  state.snapshot = await api('GET', '/api/status');
  state.history = state.snapshot.history || [];
  applyTheme(state.snapshot.uiState?.theme, state.snapshot.uiState?.customTheme);
  applyLayoutClass(state.snapshot.uiState?.layoutMode);
  renderHeaderMeta();
  renderRail();
  renderGrid();
}

// Header controls
document.getElementById('presetSelect').onchange = async (e) => {
  const res = await api('POST', '/api/presets/apply', { name: e.target.value, source: 'manual' });
  state.activePage = res.preset.defaultPage;
  applyTheme(res.preset.theme);
  applyLayoutClass(res.preset.layoutMode);
  toast(`Applied preset: ${res.preset.label}`);
  await refreshStatus();
};
document.getElementById('layoutSelect').onchange = async (e) => {
  const mode = e.target.value;
  await api('POST', '/api/geometry', { mode });
  applyLayoutClass(mode);
  if (window.xeneonShell?.setGeometry) await window.xeneonShell.setGeometry(mode);
  renderGrid();
};
document.getElementById('btnDockSonora').onclick = dockSonora;
document.getElementById('btnThemeCycle').onclick = async () => {
  const cur = document.body.dataset.theme;
  const idx = THEMES.findIndex((t) => t.id === cur);
  const next = THEMES[(idx + 1) % THEMES.length];
  applyTheme(next.id, state.snapshot?.uiState?.customTheme);
  await api('POST', '/api/ui-state', { theme: next.id });
  toast(`Theme → ${next.label}`);
};
document.getElementById('btnBlank').onclick = async () => {
  const isOn = state.snapshot?.hardware?.readable?.powerMode === 'on';
  await api('POST', '/api/hardware/power', { action: isOn ? 'blank' : 'unblank' });
  await refreshStatus();
};
document.getElementById('btnEditGrid').onclick = (e) => {
  state.editMode = !state.editMode;
  e.currentTarget.classList.toggle('active', state.editMode);
  renderGrid();
};

// Clean-screen touch lock (2s hold to unlock)
const lockOverlay = document.getElementById('touchLockOverlay');
const unlockBtn = document.getElementById('btnUnlockHold');
document.getElementById('btnTouchLock').onclick = () => lockOverlay.classList.remove('hidden');
let holdTimer = null;
let holdStart = 0;
const startHold = () => {
  holdStart = Date.now();
  holdTimer = setInterval(() => {
    const pct = Math.min(100, Math.round(((Date.now() - holdStart) / 1800) * 100));
    unlockBtn.textContent = `Hold to Unlock (${pct}%)`;
    if (pct >= 100) {
      clearInterval(holdTimer);
      lockOverlay.classList.add('hidden');
      unlockBtn.textContent = 'Hold to Unlock (0%)';
    }
  }, 50);
};
const endHold = () => { clearInterval(holdTimer); unlockBtn.textContent = 'Hold to Unlock (0%)'; };
unlockBtn.onpointerdown = startHold;
unlockBtn.onpointerup = endHold;
unlockBtn.onpointerleave = endHold;

// Live WebSocket feed
function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'snapshot') {
        state.snapshot = msg.data;
        state.history = msg.data.history || [];
        applyTheme(msg.data.uiState?.theme, msg.data.uiState?.customTheme);
        applyLayoutClass(msg.data.uiState?.layoutMode);
        renderHeaderMeta();
        renderRail();
        renderGrid();
      } else if (msg.type === 'telemetry') {
        if (!state.snapshot) return;
        state.snapshot.telemetry = msg.data.telemetry;
        state.snapshot.health = { ...state.snapshot.health, ...msg.data.health };
        state.snapshot.sonora = msg.data.sonora;
        state.history.push({
          cpuLoadPct: msg.data.telemetry?.cpu?.loadPct ?? 0,
          gpuLoadPct: msg.data.telemetry?.gpus?.[0]?.loadPct ?? 0,
          cloudflareMs: msg.data.telemetry?.network?.cloudflareMs ?? 12,
        });
        if (state.history.length > 60) state.history.shift();
        renderHeaderMeta();
        drawLiveVisuals();
      } else if (msg.type === 'preset' || msg.type === 'hardware') {
        refreshStatus();
      }
    } catch {}
  };
  ws.onclose = () => setTimeout(connectWs, 2000);
}

// Clock & passive viz loop
setInterval(() => {
  document.getElementById('clockPill').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  if (state.timerRunning && state.timerSec > 0) state.timerSec -= 1;
}, 1000);

function animLoop(now) {
  const c = document.getElementById('passiveVizCanvas');
  if (c) {
    const cs = getComputedStyle(document.body);
    drawPassiveAudioViz(
      c,
      state.vizMode,
      now / 1000,
      state.snapshot?.telemetry?.audio?.peak ?? 0.35,
      cs.getPropertyValue('--accent').trim() || '#f59e0b',
      cs.getPropertyValue('--accent-2').trim() || '#38bdf8',
    );
  }
  requestAnimationFrame(animLoop);
}
requestAnimationFrame(animLoop);

if (window.xeneonShell?.onToggleTouchLock) {
  window.xeneonShell.onToggleTouchLock(() => lockOverlay.classList.toggle('hidden'));
}

refreshStatus().then(connectWs);
