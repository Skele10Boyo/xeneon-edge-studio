import { drawSparkline, drawRadialGauge, drawPassiveAudioViz } from './charts.mjs';
import { DEFAULT_GRID_PAGES, WIDGET_CATALOG, WIDGET_CATEGORIES, THEMES } from './widgets.mjs';
import { renderDeskWidget, bindDeskHandlers, tickDeskWidgets, drawDeskCanvases, DESK_SYNC_WIDGETS } from './desk-widgets.mjs';
import { AMBIENT_SCENES, ambientArt } from './ambient-art.mjs';
import { esc, num, fmtTime, tileHdr, emptyState, toast, api, run, safeHex, refreshThemeColors, themeColors, downloadBlob, confirmTap } from './ui-common.mjs';
import { renderExtraWidget, bindExtraHandlers, tickExtraWidgets, drawExtraCanvases, drawExtraStatic, EXTRA_SYNC_WIDGETS } from './extra-widgets.mjs';

/** Control Center embeds the dashboard as a live preview (`/cockpit?preview=1`): no screensaver, no reminders, slow animation. */
const PREVIEW = new URLSearchParams(location.search).has('preview');
if (PREVIEW) document.documentElement.classList.add('preview');

const TELEMETRY_WIDGETS = new Set([
  'cpu-matrix', 'gpu-radar', 'health-score', 'smart-storage',
  'network-quality', 'process-watchdog', 'now-playing', 'sonora-mixer',
]);
const SYNCED_DATA_WIDGETS = new Set([...DESK_SYNC_WIDGETS, ...EXTRA_SYNC_WIDGETS]);
/** Widgets that only display server data, so a background refresh can safely redraw them. */
const SOFT_REFRESH_WIDGETS = new Set([
  ...TELEMETRY_WIDGETS, ...SYNCED_DATA_WIDGETS,
  'world-weather', 'smart-home', 'obs-controller', 'display-controls', 'macro-deck',
]);
/** Widget ids renamed in earlier versions → current id (keeps old saved layouts working). */
const LEGACY_WIDGET_IDS = { 'display-unlocker': 'display-controls' };

const state = {
  snapshot: null,
  activePage: 'system',
  pages: structuredClone(DEFAULT_GRID_PAGES),
  layoutLoadedFromServer: false,
  editMode: false,
  vizMode: 'spectrum',
  vizPeak: 0.35,
  timerSec: 25 * 60,
  timerPreset: 25 * 60,
  timerRunning: false,
  deckPage: 0,
  customWidgetIdx: 0,
  galleryCategory: 'All',
  gallerySearch: '',
  history: [],
  artKey: '',
  artUrl: '',
  lastActivity: Date.now(),
  lastPageChange: Date.now(),
  screensaverOn: false,
};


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
  if (btn) btn.textContent = t.label;
  refreshThemeColors();
  document.querySelectorAll('iframe[src^="/widgets/custom/"]').forEach((fr) => {
    try { fr.contentWindow?.postMessage({ type: 'xeneon-init', theme: document.body.dataset.theme }, '*'); } catch {}
  });
}

function applyLayoutClass(mode) {
  document.body.classList.remove('mode-full', 'mode-left-dock', 'mode-right-dock', 'mode-ribbon', 'mode-portrait');
  document.body.classList.add(`mode-${mode || 'full'}`);
  const sel = document.getElementById('layoutSelect');
  if (sel) sel.value = mode || 'full';
}

function currentPage() {
  let page = state.pages.find((p) => p.id === state.activePage);
  if (!page) {
    page = state.pages[0];
    state.activePage = page.id;
  }
  return page;
}

function renderRail() {
  const host = document.getElementById('railPages');
  host.innerHTML = state.pages.map((p) => `
    <button class="rail-btn ${p.id === state.activePage ? 'active' : ''}" data-page="${esc(p.id)}" aria-current="${p.id === state.activePage ? 'page' : 'false'}">
      <span class="ico">${esc(p.icon || '◈')}</span><span>${esc(p.label)}</span>
    </button>
  `).join('');
  host.querySelectorAll('button[data-page]').forEach((btn) => {
    btn.onclick = () => goToPage(btn.dataset.page);
  });
}

/** Switches page by id, or by relative step (+1 / -1) when given a number. Animates the change. */
function goToPage(target) {
  const ids = state.pages.map((p) => p.id);
  const cur = ids.indexOf(currentPage().id);
  const nextIdx = typeof target === 'number' ? (cur + target + ids.length) % ids.length : ids.indexOf(target);
  if (nextIdx < 0 || nextIdx === cur) return;
  state.activePage = ids[nextIdx];
  state.lastPageChange = Date.now();
  renderRail();
  renderHeaderMeta();
  renderGrid();
  const grid = document.getElementById('stripGrid');
  grid.classList.remove('page-enter-left', 'page-enter-right');
  void grid.offsetWidth; // restart the animation
  grid.classList.add(nextIdx > cur ? 'page-enter-right' : 'page-enter-left');
}

function renderHeaderMeta() {
  const s = state.snapshot;
  if (!s) return;
  document.getElementById('hdrPageTitle').textContent = currentPage().label;

  const h = s.health || { score: 100, grade: 'Good' };
  const pill = document.getElementById('healthPill');
  if (document.body.classList.contains('offline')) {
    pill.className = 'pill warn reconnecting';
    document.getElementById('healthPillText').textContent = 'Reconnecting…';
  } else {
    pill.className = `pill ${h.score >= 80 ? 'ok' : h.score >= 55 ? 'warn' : 'crit'}`;
    document.getElementById('healthPillText').textContent = `Health ${num(h.score)} · ${h.grade}`;
  }

  const sp = document.getElementById('sonoraPill');
  const running = s.sonora?.sonoraRunning;
  sp.className = `pill ${running ? 'accent' : ''}`;
  sp.textContent = running ? '♫ Sonora running' : '♫ Sonora not running';

  const ps = document.getElementById('presetSelect');
  const sig = s.presets.map((p) => p.name).join('|');
  if (ps.dataset.sig !== sig) {
    ps.innerHTML = s.presets.map((p) => `<option value="${esc(p.name)}">${esc(p.label)}</option>`).join('');
    ps.dataset.sig = sig;
  }
  ps.value = s.activePreset || s.presets[0]?.name || '';

  const blankBtn = document.getElementById('btnBlank');
  blankBtn.textContent = s.hardware?.readable?.powerMode === 'on' ? 'Screen off' : 'Wake';
}

function displayControls(s, compact) {
  const hw = s.hardware?.readable || {};
  const mo = s.hardware?.menuOnly || {};
  const slider = (label, key, min, max, val, step = 1, attr = 'data-hw') =>
    `<div class="slider-row"><span>${label}</span><input type="range" min="${min}" max="${max}" step="${step}" value="${esc(val)}" ${attr}="${key}" aria-label="${esc(label)}"><span class="val">${esc(val)}</span></div>`;
  const sliders = [
    slider('Backlight', 'backlight', 0, 100, hw.backlight ?? 80),
    slider('Brightness', 'brightness', 0, 100, hw.brightness ?? 50),
    slider('Contrast', 'contrast', 0, 100, hw.contrast ?? 50),
    slider('White balance', '1', 2500, 9500, hw.estimatedKelvin ?? 6500, 100, 'data-kelvin'),
    slider('Blue-light filter', 'low-blue-light', 0, 10, mo['low-blue-light'] ?? 0),
    slider('Sharpness', 'sharpness', 0, 4, hw.sharpness ?? 2),
  ].join('');
  const toggles = `
    <div class="ctrl-grid-3">
      <select class="select-sm" data-hw-sel="effect" title="Picture mode">
        ${['standard', 'game', 'movie', 'photo', 'vivid'].map((o) => `<option value="${o}" ${mo.effect === o ? 'selected' : ''}>${o[0].toUpperCase() + o.slice(1)}</option>`).join('')}
      </select>
      <button class="btn ${mo.overdrive === 'on' ? 'active' : ''}" data-hw-toggle="overdrive" data-cur="${esc(mo.overdrive)}">Overdrive ${mo.overdrive === 'on' ? 'on' : 'off'}</button>
      <button class="btn ${mo.dcr === 'on' ? 'active' : ''}" data-hw-toggle="dcr" data-cur="${esc(mo.dcr)}">Dynamic contrast ${mo.dcr === 'on' ? 'on' : 'off'}</button>
    </div>`;
  const probe = s.hardware?.probe || {};
  const conn = probe.mode === 'virtual' ? 'Demo mode' : probe.hidConnected ? 'Connected' : 'Not detected';
  return `
    ${tileHdr('Display', conn)}
    <div class="tile-body" ${compact ? 'style="justify-content:center;"' : ''}>
      <div class="${compact ? 'ctrl-grid-3' : 'ctrl-grid'}">${sliders}</div>
      ${toggles}
      ${compact ? '' : `<div class="osd-pad">
        <button class="btn" data-osd="open">Menu</button>
        <button class="btn" data-osd-key="left">◀</button>
        <button class="btn" data-osd-key="right">▶</button>
        <button class="btn" data-osd-key="select">OK</button>
      </div>`}
    </div>`;
}

function widgetHtml(widgetId, rowSpan = 2, colSpan = 4) {
  const s = state.snapshot;
  const deskOut = renderDeskWidget(widgetId, rowSpan, s) ?? renderExtraWidget(widgetId, rowSpan, s);
  if (deskOut !== null) return deskOut;

  const t = s.telemetry || {};
  const gpu = t.gpus?.[0] || null;
  const disk = t.disks?.[0] || null;
  const net = t.network || {};
  const h = s.health || { score: 100, grade: 'Good', subScores: {}, alerts: [] };

  switch (widgetId) {
    case 'display-controls':
      return displayControls(s, rowSpan === 1);

    case 'cpu-matrix': {
      const cores = (t.cpu?.perCore || []).slice(0, 16);
      return `
        ${tileHdr('CPU & Memory', `${num(t.cpu?.freqGhz, 1)} GHz · ${t.cpu?.tempC == null ? 'temp —' : `${Math.round(t.cpu.tempC)}°C`}`)}
        <div class="tile-body">
          <div class="kv-row"><span class="big-num">${Math.round(t.cpu?.loadPct ?? 0)}%</span><span class="sub-num">${num(t.cpu?.cores ?? 0)} threads · RAM ${Math.round(t.memory?.usedPct ?? 0)}%</span></div>
          <canvas class="spark-canvas" data-spark="cpu"></canvas>
          ${cores.length ? `<div class="core-bars">${cores.map((c) => `<div class="core-bar" title="${Math.round(c)}%"><i style="height:${Math.min(100, Math.max(0, c))}%"></i></div>`).join('')}</div>` : ''}
        </div>`;
    }

    case 'gpu-radar':
      if (!gpu) {
        return `${tileHdr('GPU')}<div class="tile-body">${emptyState('No GPU sensor found. NVIDIA cards work out of the box; for AMD/Intel, run <b>LibreHardwareMonitor</b> in the background.')}</div>`;
      }
      return `
        ${tileHdr('GPU', `${gpu.powerW == null ? '' : `${Math.round(gpu.powerW)} W · `}${gpu.tempC == null ? 'temp —' : `${Math.round(gpu.tempC)}°C`}`)}
        <div class="tile-body">
          <div class="kv-row"><span class="big-num">${Math.round(gpu.loadPct ?? 0)}%</span><span class="sub-num">${gpu.vramTotalMb ? `VRAM ${(gpu.vramUsedMb / 1024).toFixed(1)}/${(gpu.vramTotalMb / 1024).toFixed(0)} GB` : ''}</span></div>
          <canvas class="spark-canvas" data-spark="gpu"></canvas>
          <div class="kv-row"><span class="sub-num">${esc(gpu.name)}</span><span class="tile-meta">${gpu.fanPct == null ? '' : `Fan ${num(gpu.fanPct)}%`}</span></div>
        </div>`;

    case 'health-score':
      return `
        ${tileHdr('PC Health', `${h.alerts?.length || 0} alert${h.alerts?.length === 1 ? '' : 's'}`)}
        <div class="tile-body">
          <div style="display:flex;align-items:center;gap:14px;">
            <canvas data-health-gauge width="96" height="96" style="width:96px;height:96px;flex-shrink:0;"></canvas>
            <div style="flex:1;display:grid;gap:5px;font-size:12px;">
              <div class="kv-row"><span>Temperatures</span><strong style="color:var(--accent)">${num(h.subScores?.thermal ?? 100)}</strong></div>
              <div class="kv-row"><span>Storage</span><strong>${num(h.subScores?.storage ?? 100)}</strong></div>
              <div class="kv-row"><span>Memory</span><strong>${num(h.subScores?.memory ?? 100)}</strong></div>
              <div class="kv-row"><span>Network</span><strong>${num(h.subScores?.network ?? 100)}</strong></div>
            </div>
          </div>
          <div class="sub-num" style="margin-top:auto;">${h.alerts?.[0] ? `⚠ ${esc(h.alerts[0].label)}: ${esc(h.alerts[0].value)}` : '✓ Everything looks good'}</div>
          ${rowSpan > 1 ? '<button class="btn primary touch" data-action="export-report">Save health report</button>' : ''}
        </div>`;

    case 'smart-storage':
      if (!disk) return `${tileHdr('Storage')}<div class="tile-body">${emptyState('No drive data yet.')}</div>`;
      return `
        ${tileHdr('Storage', esc(disk.healthStatus || ''))}
        <div class="tile-body">
          <div class="kv-row"><strong style="font-size:13px;">${esc(disk.model || disk.name || 'Drive')}</strong><span class="tile-meta">${disk.tempC == null ? '' : `${num(disk.tempC)}°C`}</span></div>
          <div class="kv-row"><span class="sub-num">${num(disk.freePct)}% free${disk.sizeGb ? ` of ${Math.round(disk.sizeGb)} GB` : ''}${disk.wearPct == null ? '' : ` · wear ${num(disk.wearPct)}%`}</span><span class="sub-num">${disk.readMBps == null ? '' : `R ${num(disk.readMBps, 1)} / W ${num(disk.writeMBps, 1)} MB/s`}</span></div>
          <div class="bar"><i style="width:${100 - (Number(disk.freePct) || 0)}%"></i></div>
          ${(t.disks || []).slice(1, rowSpan > 1 ? 4 : 1).map((d) => `<div class="kv-row"><span class="sub-num">${esc(d.model || d.name)}</span><span class="sub-num">${num(d.freePct)}% free</span></div>`).join('')}
        </div>`;

    case 'network-quality':
      return `
        ${tileHdr('Network', net.lossPct == null ? '' : `Loss ${num(net.lossPct)}%`)}
        <div class="tile-body">
          <div class="kv-row"><span class="big-num">${net.pingMs == null ? '—' : `${Math.round(net.pingMs)} ms`}</span><span class="sub-num">Jitter ${net.jitterMs == null ? '—' : `${num(net.jitterMs, 1)} ms`}</span></div>
          <canvas class="spark-canvas" data-spark="net"></canvas>
          <div class="kv-row"><span class="sub-num">↓ ${((net.rxKbps || 0) / 1000).toFixed(2)} Mb/s</span><span class="sub-num">↑ ${((net.txKbps || 0) / 1000).toFixed(2)} Mb/s</span></div>
        </div>`;

    case 'process-watchdog': {
      const procs = (t.processes || []).slice(0, rowSpan > 1 ? 8 : 4);
      return `
        ${tileHdr('Top Processes')}
        <div class="tile-body" style="overflow-y:auto;">
          ${procs.length ? `<table class="mini-table">
            <thead><tr><th>Process</th><th style="text-align:right">CPU</th><th style="text-align:right">RAM</th><th></th></tr></thead>
            <tbody>${procs.map((p) => `<tr><td>${esc(p.name)}</td><td class="num">${p.cpuPct == null ? '—' : `${num(p.cpuPct, 1)}%`}</td><td class="num">${Math.round(p.ramMb || 0)} MB</td><td style="text-align:right"><button class="btn danger btn-xs" data-proc-end="${Number(p.pid)}" data-proc-name="${esc(p.name)}">End</button></td></tr>`).join('')}</tbody>
          </table>` : emptyState('Process list unavailable.')}
        </div>`;
    }

    case 'sonora-mixer': {
      const aud = s.audio || { default: { name: 'Speakers', volume: 70, muted: false }, sessions: [] };
      return `
        ${tileHdr('Audio Mixer', esc(aud.default?.name || ''))}
        <div class="tile-body">
          <div class="kv-row">
            <button class="btn ${aud.default?.muted ? 'danger' : ''}" data-audio-mute="1">${aud.default?.muted ? 'Unmute' : 'Mute'}</button>
            <button class="btn ${aud.micMuted ? 'danger' : ''}" data-audio-mic="1">${aud.micMuted ? 'Mic muted' : 'Mute mic'}</button>
          </div>
          <div class="slider-row"><span>Master</span><input type="range" min="0" max="100" value="${num(aud.default?.volume ?? 70)}" data-audio-master="1" aria-label="Master volume"><span class="val">${num(aud.default?.volume ?? 70)}%</span></div>
          ${(aud.sessions || []).slice(0, rowSpan > 1 ? 4 : 1).map((ses) => `<div class="slider-row"><span title="${esc(ses.name)}">${esc(String(ses.name).slice(0, 12))}</span><input type="range" min="0" max="100" value="${num(ses.volume)}" data-audio-session="${esc(ses.id)}" aria-label="${esc(ses.name)} volume"><span class="val">${num(ses.volume)}%</span></div>`).join('')}
          ${rowSpan > 1 ? '<button class="btn" data-action="dock-sonora">Put Sonora beside the dashboard</button>' : ''}
        </div>`;
    }

    case 'now-playing': {
      const m = t.media;
      if (!m) return `${tileHdr('Now Playing')}<div class="tile-body">${emptyState('Nothing playing. Spotify, browsers, and most media apps show up here automatically.')}</div>`;
      const pct = m.durationSec > 0 ? Math.min(100, (m.positionSec / m.durationSec) * 100) : 0;
      const app = String(m.app || '').split('!').pop().replace(/\.exe$/i, '').split('.').pop();
      return `
        ${tileHdr('Now Playing', esc(app))}
        <div class="tile-body np">
          <div class="np-row">
            ${m.hasArtwork && state.artUrl ? `<img class="np-art" src="${esc(state.artUrl)}" alt="">` : '<div class="np-art np-art-empty">♫</div>'}
            <div class="np-text">
              <div class="np-title">${esc(m.title)}</div>
              <div class="sub-num">${esc(m.artist)}${m.album ? ` · ${esc(m.album)}` : ''}</div>
              ${m.durationSec > 0 ? `<div class="bar"><i style="width:${pct}%"></i></div><div class="kv-row sub-num"><span>${fmtTime(m.positionSec)}</span><span>${fmtTime(m.durationSec)}</span></div>` : ''}
            </div>
          </div>
          <div class="np-controls">
            <button class="btn" data-media="prev" title="Previous">⏮</button>
            <button class="btn primary" data-media="toggle" title="Play/Pause">${m.playing ? '⏸' : '▶'}</button>
            <button class="btn" data-media="next" title="Next">⏭</button>
          </div>
        </div>`;
    }

    case 'audio-viz':
      return `
        ${tileHdr('Ambient Visualizer', `<button class="btn btn-xs" data-action="cycle-viz">${esc(state.vizMode)}</button>`)}
        <div class="tile-body">
          <canvas class="viz-canvas" data-passive-viz></canvas>
          <div class="sub-num">Reacts to desktop audio peak. For full spectrum analysis, dock Sonora beside the dashboard.</div>
        </div>`;

    case 'macro-deck': {
      const pages = s.macros || [];
      if (state.deckPage >= pages.length) state.deckPage = 0;
      const page = pages[state.deckPage];
      const tiles = page?.tiles || [];
      const deckCols = colSpan >= 10 ? 8 : colSpan >= 7 ? 6 : 4;
      return `
        ${tileHdr('Deck', pages.length > 1 ? pages.map((p, i) => `<button class="btn btn-xs ${i === state.deckPage ? 'active' : ''}" data-deck-page="${i}">${esc(p.name)}</button>`).join(' ') : `${tiles.length} keys`)}
        <div class="tile-body">
          ${tiles.length ? `<div class="deck-grid" style="grid-template-columns:repeat(${deckCols},minmax(0,1fr));">${tiles.map((k, idx) => `<button class="deck-key" style="border-color:${safeHex(k.color, '#64748b')}66;box-shadow:inset 0 0 22px ${safeHex(k.color, '#64748b')}20" data-macro-idx="${idx}" title="${esc(k.label)}"><span class="d-ico">${esc(k.icon)}</span><span>${esc(k.label)}</span></button>`).join('')}</div>`
            : emptyState('No keys yet. Add some in Control Center → Deck.')}
        </div>`;
    }

    case 'obs-controller': {
      const obs = s.obs || { status: 'disabled' };
      if (obs.status !== 'connected') {
        const msg = obs.status === 'disabled' || !obs.enabled
          ? 'Turn on OBS in Control Center → Settings (OBS → Tools → WebSocket Server Settings).'
          : obs.status === 'connecting' ? 'Connecting to OBS…' : `Can't reach OBS${obs.error ? `: ${esc(obs.error)}` : ''}`;
        return `${tileHdr('OBS Studio', esc(obs.status))}<div class="tile-body">${emptyState(msg)}${obs.enabled ? '<button class="btn" data-obs="connect">Retry</button>' : ''}</div>`;
      }
      return `
        ${tileHdr('OBS Studio', esc(obs.currentScene || ''))}
        <div class="tile-body">
          <div class="ctrl-grid-3">
            <button class="btn ${obs.streaming ? 'danger active' : ''}" data-obs="toggle-stream">${obs.streaming ? `■ End stream ${esc(obs.streamTimecode || '')}` : '● Go live'}</button>
            <button class="btn ${obs.recording ? 'danger active' : ''}" data-obs="toggle-record">${obs.recording ? `■ Stop ${esc(obs.recordTimecode || '')}` : '● Record'}</button>
            <button class="btn" data-obs="save-replay">Save replay</button>
          </div>
          <div class="ctrl-grid">${(obs.scenes || []).slice(0, rowSpan > 1 ? 8 : 2).map((sc) => `<button class="btn ${obs.currentScene === sc ? 'active' : ''}" data-obs-scene="${esc(sc)}">${esc(sc)}</button>`).join('')}</div>
        </div>`;
    }

    case 'smart-home': {
      const sh = s.smartHome || {};
      if (!sh.configured) return `${tileHdr('Home Assistant')}<div class="tile-body">${emptyState('Connect Home Assistant in Control Center → Settings to control lights, plugs, and scenes.')}</div>`;
      const ents = sh.entities || [];
      const readOnly = new Set(['sensor', 'binary_sensor', 'weather', 'sun', 'person', 'device_tracker']);
      return `
        ${tileHdr('Home Assistant', sh.error ? 'Offline' : `${ents.filter((e) => e.state === 'on').length} on`)}
        <div class="tile-body">
          ${ents.length ? `<div class="ctrl-grid">${ents.map((e) => readOnly.has(e.kind)
            ? `<div class="chip"><span>${esc(e.name)}</span><strong>${esc(e.state)}${e.unit ? ` ${esc(e.unit)}` : ''}</strong></div>`
            : `<button class="btn touch ${e.state === 'on' || e.state === 'open' || e.state === 'playing' ? 'active' : ''}" data-ha-id="${esc(e.id)}" ${e.state === 'unavailable' ? 'disabled' : ''}>${esc(e.name)} · ${esc(e.state)}</button>`).join('')}</div>`
            : emptyState('Add entity IDs (e.g. light.desk) in Settings.')}
        </div>`;
    }

    case 'world-weather': {
      const w = s.uiState?.weatherCache;
      const city = s.uiState?.integrations?.weatherCity || '';
      const zones = s.uiState?.integrations?.worldClocks || [];
      const clocks = zones.slice(0, 4).map((z) => {
        let time = '—';
        try { time = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', timeZone: z }).format(new Date()); } catch {}
        return `<div class="chip"><span>${esc(z.split('/').pop().replaceAll('_', ' '))}</span><strong class="mono">${esc(time)}</strong></div>`;
      }).join('');
      return `
        ${tileHdr('Weather', esc(city))}
        <div class="tile-body">
          ${w ? `<div class="kv-row"><span class="big-num">${num(w.temp)}${esc(w.tempUnit)}</span><span class="sub-num">${esc(w.condition)} · feels ${num(w.feelsLike)}° · ${num(w.wind)} ${esc(w.windUnit)}</span></div>
            ${rowSpan > 1 && w.daily?.length ? `<div class="ctrl-grid-3">${w.daily.slice(0, 3).map((d) => `<div class="chip col"><span>${new Date(`${d.date}T12:00`).toLocaleDateString([], { weekday: 'short' })}</span><strong>${num(d.hi)}° / ${num(d.lo)}°</strong><span class="sub-num">${esc(d.label)}${d.rainPct != null ? ` · ${num(d.rainPct)}%` : ''}</span></div>`).join('')}</div>` : ''}`
            : emptyState(s.integrationStatus?.weather?.error ? `Weather unavailable: ${esc(s.integrationStatus.weather.error)}` : city ? `Loading weather for ${esc(city)}…` : 'Set your city in Control Center → Settings.')}
          ${rowSpan > 1 && clocks ? `<div class="ctrl-grid">${clocks}</div>` : ''}
        </div>`;
    }

    case 'focus-notes': {
      const mm = String(Math.floor(state.timerSec / 60)).padStart(2, '0');
      const ss = String(state.timerSec % 60).padStart(2, '0');
      return `
        ${tileHdr('Focus Timer & Notes', state.timerRunning ? 'Running' : 'Paused')}
        <div class="tile-body">
          <div class="kv-row">
            <span class="big-num mono" data-timer-display>${mm}:${ss}</span>
            <div style="display:flex;gap:6px;">
              ${[15, 25, 50].map((m) => `<button class="btn btn-xs ${state.timerPreset === m * 60 ? 'active' : ''}" data-timer-preset="${m}">${m}m</button>`).join('')}
              <button class="btn primary btn-xs" data-timer="toggle">${state.timerRunning ? 'Pause' : 'Start'}</button>
              <button class="btn btn-xs" data-timer="reset">Reset</button>
            </div>
          </div>
          <textarea class="input-sm" data-scratchpad aria-label="Scratchpad notes" placeholder="Scratchpad notes…" style="flex:1;resize:none;">${esc(s.uiState?.notes || '')}</textarea>
        </div>`;
    }

    case 'custom-slot': {
      const list = s.customWidgets || [];
      if (state.customWidgetIdx >= list.length) state.customWidgetIdx = 0;
      const cw = list[state.customWidgetIdx];
      const picker = list.length > 1
        ? `<select class="select-sm" data-cw-pick="1" style="padding:1px 6px;font-size:10px;">${list.map((x, i) => `<option value="${i}" ${i === state.customWidgetIdx ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`
        : (cw ? esc(cw.name) : '');
      return `
        ${tileHdr('Custom Widget', picker)}
        <div class="tile-body">
          ${cw ? `<iframe src="/widgets/custom/${encodeURIComponent(cw.id)}/index.html" sandbox="allow-scripts" style="width:100%;height:100%;border:0;border-radius:10px;"></iframe>` : emptyState('Import an HTML or .icuewidget file in Control Center → Widgets.')}
        </div>`;
    }

    default:
      return tileHdr(esc(widgetId));
  }
}

function editBarHtml(tile, idx, total) {
  const opts = WIDGET_CATALOG.map((w) => `<option value="${esc(w.id)}" ${w.id === tile.widget ? 'selected' : ''}>${esc(w.name)}</option>`).join('');
  return `<div class="edit-bar">
    <select data-tile-widget="${idx}" title="Swap widget">${opts}</select>
    <button data-resize-w="-1" data-idx="${idx}" title="Narrower">−</button>
    <button data-resize-w="1" data-idx="${idx}" title="Wider">+</button>
    <button data-resize-h="${idx}" title="Cycle height (1/2/3 rows)">↕${num(tile.row)}</button>
    <button data-swap="-1" data-idx="${idx}" title="Move left" ${idx === 0 ? 'disabled' : ''}>◀</button>
    <button data-swap="1" data-idx="${idx}" title="Move right" ${idx === total - 1 ? 'disabled' : ''}>▶</button>
    <button class="edit-del" data-tile-del="${idx}" title="Remove tile (tap twice)">✕</button>
  </div>`;
}

function tileMarkup(tile, idx, total) {
  const col = Math.min(12, Math.max(2, tile.col));
  const row = Math.min(3, Math.max(1, tile.row));
  return `
    <section class="tile ${state.editMode ? 'editing' : ''}" data-tile-idx="${idx}" data-widget="${esc(tile.widget)}" data-col="${col}" data-row="${row}" style="grid-column: span ${col}; grid-row: span ${row};">
      ${state.editMode ? editBarHtml(tile, idx, total) : ''}
      ${widgetHtml(tile.widget, tile.row, tile.col)}
    </section>`;
}

function renderGrid() {
  if (!state.snapshot) return;
  const grid = document.getElementById('stripGrid');
  const page = currentPage();
  grid.innerHTML = page.tiles.map((tile, idx) => tileMarkup(tile, idx, page.tiles.length)).join('');
  bindTileHandlers();
  drawLiveVisuals();
}

/** Surgically re-renders all visible tiles showing a given widget id (preserves other tiles/canvases/inputs). */
function renderTile(widgetId) {
  if (!state.snapshot || state.editMode) return;
  const page = currentPage();
  document.querySelectorAll(`.tile[data-widget="${CSS.escape(widgetId)}"]`).forEach((el) => {
    if (el.contains(document.activeElement) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    const idx = Number(el.dataset.tileIdx);
    const tile = page.tiles[idx];
    if (!tile) return;
    el.innerHTML = widgetHtml(tile.widget, tile.row, tile.col);
  });
  bindTileHandlers();
  drawLiveVisuals();
}

function renderTilesInSet(widgetSet) {
  if (!state.snapshot || state.editMode) return;
  if (renderHeld()) {
    // Someone is touching a tile (or deciding on a "Sure?" button): redraw once they're done.
    for (const w of widgetSet) deferredWidgets.add(w);
    scheduleDeferredRender();
    return;
  }
  const page = currentPage();
  let changed = false;
  document.querySelectorAll('.tile[data-widget]').forEach((el) => {
    const w = el.dataset.widget;
    if (!widgetSet.has(w)) return;
    if (el.contains(document.activeElement) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
    const idx = Number(el.dataset.tileIdx);
    const tile = page.tiles[idx];
    if (!tile) return;
    el.innerHTML = widgetHtml(tile.widget, tile.row, tile.col);
    changed = true;
  });
  if (changed) bindTileHandlers();
  drawLiveVisuals();
}

/**
 * Background telemetry redraws are paused briefly while the user touches a tile, so taps land on the
 * button they pressed (and a "Sure?" confirm isn't wiped by the next 1.5 s update).
 */
let holdRenderUntil = 0;
let pointerHeld = false;
const deferredWidgets = new Set();
let deferredTimer = null;
const renderHeld = () => pointerHeld || Date.now() < holdRenderUntil;
function holdRenders(ms) { holdRenderUntil = Math.max(holdRenderUntil, Date.now() + ms); }
function scheduleDeferredRender() {
  if (deferredTimer) return;
  const wait = Math.max(120, holdRenderUntil - Date.now() + 50);
  deferredTimer = setTimeout(() => {
    deferredTimer = null;
    if (renderHeld()) { scheduleDeferredRender(); return; }
    if (!deferredWidgets.size) return;
    const set = new Set(deferredWidgets);
    deferredWidgets.clear();
    renderTilesInSet(set);
  }, wait);
}
document.addEventListener('pointerdown', (e) => {
  if (e.target.closest?.('input,select,textarea')) { pointerHeld = true; holdRenders(300); }
  if (e.target.closest?.('.tile')) holdRenders(700);
});
const releasePointer = () => { if (pointerHeld) { pointerHeld = false; holdRenders(300); } };
document.addEventListener('pointerup', releasePointer);
document.addEventListener('pointercancel', releasePointer);
document.addEventListener('confirm-armed', () => holdRenders(3500));

async function refreshArtwork() {
  const m = state.snapshot?.telemetry?.media;
  const key = m?.hasArtwork ? `${m.title}|${m.artist}` : '';
  if (key === state.artKey) return;
  state.artKey = key;
  if (state.artUrl) URL.revokeObjectURL(state.artUrl);
  state.artUrl = '';
  if (!key) return;
  try {
    const res = await fetch('/api/media/artwork');
    if (res.status === 200) {
      const url = URL.createObjectURL(await res.blob());
      // The track may have changed while this image was downloading: drop the stale one.
      if (state.artKey !== key) { URL.revokeObjectURL(url); return; }
      if (state.artUrl) URL.revokeObjectURL(state.artUrl);
      state.artUrl = url;
      renderTile('now-playing');
    }
  } catch {}
}

function customWidgetIdFromFrame(fr) {
  const m = fr?.getAttribute?.('src')?.match(/^\/widgets\/custom\/([^/]+)\//);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

function readCustomWidgetStorage(id) {
  try {
    const raw = localStorage.getItem(`edgeStudio.cw.${id}`);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function sendCustomWidgetState(fr) {
  const id = customWidgetIdFromFrame(fr);
  if (!id || !fr.contentWindow) return;
  try {
    fr.contentWindow.postMessage({
      type: 'xeneon-init',
      theme: document.body.dataset.theme || 'obsidian-ember',
      storage: readCustomWidgetStorage(id),
    }, '*');
    fr.contentWindow.postMessage({
      type: 'xeneon-telemetry',
      payload: state.snapshot?.telemetry,
    }, '*');
  } catch {}
}

window.addEventListener('message', (ev) => {
  if (!ev.data || ev.data.source !== 'xeneon-widget') return;
  const fr = [...document.querySelectorAll('iframe[src^="/widgets/custom/"]')].find((el) => el.contentWindow === ev.source);
  if (!fr) return;
  const widgetId = customWidgetIdFromFrame(fr);
  if (!widgetId) return;
  const { action, payload } = ev.data;
  if (action === 'storage-set') {
    if (!payload || typeof payload !== 'object' || typeof payload.key !== 'string' || !payload.key || payload.key.length > 64) return;
    const cur = readCustomWidgetStorage(widgetId);
    cur[payload.key] = payload.value;
    try {
      const encoded = JSON.stringify(cur);
      if (encoded.length <= 16384) localStorage.setItem(`edgeStudio.cw.${widgetId}`, encoded);
    } catch {}
  } else if (action === 'toast') {
    if (payload != null && String(payload).trim()) toast(String(payload).slice(0, 100));
  } else if (action === 'preset') {
    if (typeof payload === 'string' && payload.trim()) {
      api('POST', '/api/presets/apply', { name: payload.trim(), source: 'widget' })
        .then(() => refreshStatus())
        .catch((e) => toast(e.message));
    }
  } else if (action === 'media') {
    if (['toggle', 'next', 'prev'].includes(payload)) {
      api('POST', '/api/media', { action: payload }).catch(() => {});
    }
  } else if (action === 'page') {
    if (typeof payload === 'string') goToPage(payload);
  }
});

function drawLiveVisuals() {
  const hist = state.history || [];
  const cpu = hist.map((h) => h.cpuLoadPct ?? 0);
  const gpu = hist.map((h) => h.gpuLoadPct ?? 0);
  const pings = hist.map((h) => h.pingMs ?? 0);
  const pingMax = Math.max(40, ...pings);
  document.querySelectorAll('[data-spark="cpu"]').forEach((c) => drawSparkline(c, cpu, { color: '#38bdf8', max: 100 }));
  document.querySelectorAll('[data-spark="gpu"]').forEach((c) => drawSparkline(c, gpu, { color: '#f59e0b', max: 100 }));
  document.querySelectorAll('[data-spark="net"]').forEach((c) => drawSparkline(c, pings, { color: '#10b981', max: pingMax }));
  const hScore = state.snapshot?.health?.score ?? 100;
  document.querySelectorAll('[data-health-gauge]').forEach((c) => drawRadialGauge(c, hScore, hScore >= 80 ? '#10b981' : hScore >= 55 ? '#f59e0b' : '#f43f5e'));

  drawExtraStatic(() => state.snapshot);

  document.querySelectorAll('iframe[src^="/widgets/custom/"]').forEach((fr) => {
    try { fr.contentWindow?.postMessage({ type: 'xeneon-telemetry', payload: state.snapshot?.telemetry }, '*'); } catch {}
  });
}

const LABELS = { backlight: 'Backlight', brightness: 'Brightness', contrast: 'Contrast', sharpness: 'Sharpness', 'low-blue-light': 'Blue-light filter', effect: 'Picture mode', overdrive: 'Overdrive', dcr: 'Dynamic contrast' };

function bindTileHandlers() {
  const on = (sel, ev, fn) => document.querySelectorAll(sel).forEach((el) => { el[ev] = run(() => fn(el)); });
  document.querySelectorAll('iframe[src^="/widgets/custom/"]').forEach((fr) => {
    fr.onload = () => sendCustomWidgetState(fr);
  });

  document.querySelectorAll('[data-hw], [data-kelvin]').forEach((inp) => {
    inp.oninput = () => { inp.nextElementSibling.textContent = inp.value; };
  });
  on('[data-hw]', 'onchange', async (inp) => {
    await api('POST', '/api/hardware/settings', { [inp.dataset.hw]: Number(inp.value) });
    toast(`${LABELS[inp.dataset.hw] || inp.dataset.hw}: ${inp.value}`);
  });
  on('[data-kelvin]', 'onchange', async (inp) => {
    await api('POST', '/api/hardware/kelvin', { kelvin: Number(inp.value) });
    toast(`White balance: ${inp.value}K`);
  });
  on('[data-hw-sel]', 'onchange', async (sel) => {
    await api('POST', '/api/hardware/settings', { [sel.dataset.hwSel]: sel.value });
    toast(`${LABELS[sel.dataset.hwSel] || sel.dataset.hwSel}: ${sel.value}`);
  });
  on('[data-hw-toggle]', 'onclick', async (btn) => {
    const next = btn.dataset.cur === 'on' ? 'off' : 'on';
    await api('POST', '/api/hardware/settings', { [btn.dataset.hwToggle]: next });
    toast(`${LABELS[btn.dataset.hwToggle]}: ${next}`);
    await refreshStatus();
  });
  on('[data-osd]', 'onclick', (btn) => api('POST', '/api/osd/action', { action: btn.dataset.osd }));
  on('[data-osd-key]', 'onclick', (btn) => api('POST', '/api/osd/action', { action: 'key', key: btn.dataset.osdKey }));
  on('[data-deck-page]', 'onclick', (btn) => { state.deckPage = Number(btn.dataset.deckPage); renderTile('macro-deck'); });
  on('[data-macro-idx]', 'onclick', async (btn) => {
    const tile = state.snapshot?.macros?.[state.deckPage]?.tiles?.[Number(btn.dataset.macroIdx)];
    if (!tile) return;
    if (tile.action?.type === 'health-report') return downloadHealthReport();
    btn.classList.add('pressed');
    setTimeout(() => btn.classList.remove('pressed'), 180);
    await api('POST', '/api/macros/execute', { action: tile.action });
    toast(tile.label);
    if (['preset', 'kelvin', 'blank', 'ha-toggle', 'obs'].includes(tile.action?.type)) await refreshStatus();
  });
  on('[data-obs]', 'onclick', async (btn) => {
    await api('POST', '/api/obs', { action: btn.dataset.obs });
    if (btn.dataset.obs === 'save-replay') toast('Replay saved');
    await refreshStatus();
  });
  on('[data-obs-scene]', 'onclick', async (btn) => { await api('POST', '/api/obs', { action: 'scene', scene: btn.dataset.obsScene }); await refreshStatus(); });
  on('[data-ha-id]', 'onclick', async (btn) => { btn.disabled = true; await api('POST', '/api/integrations/smarthome', { id: btn.dataset.haId }); await refreshStatus(); });
  document.querySelectorAll('[data-audio-master], [data-audio-session]').forEach((inp) => {
    inp.oninput = () => { inp.nextElementSibling.textContent = `${inp.value}%`; };
  });
  on('[data-audio-master]', 'onchange', (inp) => api('POST', '/api/audio', { action: 'master-volume', volume: Number(inp.value) }));
  on('[data-audio-session]', 'onchange', (inp) => api('POST', '/api/audio', { action: 'session', id: inp.dataset.audioSession, volume: Number(inp.value) }));
  on('[data-audio-mic]', 'onclick', async () => { await api('POST', '/api/audio', { action: 'mic-mute' }); await refreshStatus(); });
  on('[data-audio-mute]', 'onclick', async () => { await api('POST', '/api/audio', { action: 'master-mute' }); await refreshStatus(); });
  on('[data-media]', 'onclick', (btn) => api('POST', '/api/media', { action: btn.dataset.media }));
  on('[data-cw-pick]', 'onchange', (sel) => { state.customWidgetIdx = Number(sel.value); renderTile('custom-slot'); });
  on('[data-proc-end]', 'onclick', async (btn) => {
    const name = btn.dataset.procName || 'process';
    if (!confirmTap(btn)) return;
    await api('POST', '/api/processes/terminate', { pid: Number(btn.dataset.procEnd) });
    toast(`Ended ${name}`);
  });
  on('[data-action="export-report"]', 'onclick', downloadHealthReport);
  on('[data-action="dock-sonora"]', 'onclick', dockSonora);
  on('[data-action="cycle-viz"]', 'onclick', (b) => {
    const order = ['spectrum', 'oscilloscope', 'vectorscope'];
    state.vizMode = order[(order.indexOf(state.vizMode) + 1) % order.length];
    b.textContent = state.vizMode;
  });
  on('[data-timer]', 'onclick', (b) => {
    if (b.dataset.timer === 'toggle') state.timerRunning = !state.timerRunning;
    else { state.timerRunning = false; state.timerSec = state.timerPreset; }
    renderTile('focus-notes');
  });
  on('[data-timer-preset]', 'onclick', (b) => {
    state.timerPreset = Number(b.dataset.timerPreset) * 60;
    state.timerSec = state.timerPreset;
    state.timerRunning = false;
    renderTile('focus-notes');
  });
  document.querySelectorAll('[data-scratchpad]').forEach((sp) => {
    sp.onchange = run(async () => {
      await api('POST', '/api/ui-state', { notes: sp.value });
      if (state.snapshot?.uiState) state.snapshot.uiState.notes = sp.value;
      document.querySelectorAll('[data-scratchpad]').forEach((o) => { if (o !== sp) o.value = sp.value; });
    });
  });

  // Desk widget handlers
  bindDeskHandlers({
    api,
    toast,
    getSnapshot: () => state.snapshot,
    setDesk: (snap) => { if (state.snapshot) state.snapshot.desk = snap; },
    renderGrid,
    renderTile,
    openAmbientFullscreen,
  });
  bindExtraHandlers({
    api,
    toast,
    getSnapshot: () => state.snapshot,
    setDesk: (snap) => { if (state.snapshot) state.snapshot.desk = snap; },
    renderTile,
  });

  // Layout edit bar handlers
  document.querySelectorAll('[data-tile-widget]').forEach((sel) => {
    sel.onchange = () => {
      currentPage().tiles[Number(sel.dataset.tileWidget)].widget = sel.value;
      saveLayout();
      renderGrid();
    };
  });
  document.querySelectorAll('[data-resize-w]').forEach((btn) => {
    btn.onclick = () => {
      const t = currentPage().tiles[Number(btn.dataset.idx)];
      t.col = Math.max(2, Math.min(12, t.col + Number(btn.dataset.resizeW)));
      saveLayout();
      renderGrid();
    };
  });
  document.querySelectorAll('[data-resize-h]').forEach((btn) => {
    btn.onclick = () => {
      const t = currentPage().tiles[Number(btn.dataset.resizeH)];
      t.row = (t.row % 3) + 1;
      saveLayout();
      renderGrid();
    };
  });
  document.querySelectorAll('[data-swap]').forEach((btn) => {
    btn.onclick = () => {
      const page = currentPage();
      const i = Number(btn.dataset.idx);
      const j = i + Number(btn.dataset.swap);
      if (j < 0 || j >= page.tiles.length) return;
      [page.tiles[i], page.tiles[j]] = [page.tiles[j], page.tiles[i]];
      saveLayout();
      renderGrid();
    };
  });
  document.querySelectorAll('[data-tile-del]').forEach((btn) => {
    btn.onclick = () => {
      if (!confirmTap(btn, '?')) return;
      currentPage().tiles.splice(Number(btn.dataset.tileDel), 1);
      saveLayout();
      renderGrid();
    };
  });
}

function validPages(pages) {
  return Array.isArray(pages) && pages.length && pages.every((p) => p.id && Array.isArray(p.tiles));
}

/**
 * Cleans up a saved layout: renames legacy widget ids, drops unknown widgets, and
 * appends any built-in page introduced in a newer version (offered once, so a page
 * the user deleted stays deleted).
 */
function normalizePages(pages) {
  const known = new Set(WIDGET_CATALOG.map((w) => w.id));
  const out = pages.map((p) => ({
    ...p,
    tiles: p.tiles
      .map((t) => ({ ...t, widget: LEGACY_WIDGET_IDS[t.widget] || t.widget }))
      .filter((t) => known.has(t.widget)),
  }));
  let offered = [];
  try { offered = JSON.parse(localStorage.getItem('edgeStudio.offeredPages') || '[]'); } catch {}
  if (!Array.isArray(offered) || !offered.length) offered = ['system', 'productivity', 'planner', 'lounge', 'gaming', 'audio', 'deck'];
  let appended = false;
  for (const def of DEFAULT_GRID_PAGES) {
    if (offered.includes(def.id) && !freshlyOfferedPages.has(def.id)) continue;
    if (!offered.includes(def.id)) {
      offered.push(def.id);
      freshlyOfferedPages.add(def.id);
    }
    if (!out.some((p) => p.id === def.id)) {
      out.push(structuredClone(def));
      appended = true;
    }
  }
  try { localStorage.setItem('edgeStudio.offeredPages', JSON.stringify(offered)); } catch {}
  if (appended) setTimeout(saveLayout, 0); // runs after the caller stores the result in state.pages
  return out;
}
const freshlyOfferedPages = new Set();

function saveLayout() {
  try { localStorage.setItem('edgeStudio.pages.v2', JSON.stringify(state.pages)); } catch {}
  api('POST', '/api/ui-state', { gridPages: state.pages }).catch(() => {});
}

function loadLayoutLocal() {
  try {
    const saved = JSON.parse(localStorage.getItem('edgeStudio.pages.v2') || 'null');
    if (validPages(saved)) state.pages = normalizePages(saved);
  } catch {}
}

/* ---------------- App & Widget Gallery ---------------- */

const galleryOverlay = document.getElementById('appGalleryOverlay');
function renderGallery() {
  const catsHost = document.getElementById('galleryCats');
  const gridHost = document.getElementById('galleryGrid');
  const countEl = document.getElementById('galleryCount');
  const allCats = ['All', ...WIDGET_CATEGORIES];
  catsHost.innerHTML = allCats.map((c) => `<button class="btn btn-xs ${state.galleryCategory === c ? 'active' : ''}" data-gcat="${esc(c)}">${esc(c)}</button>`).join('');
  catsHost.querySelectorAll('[data-gcat]').forEach((b) => {
    b.onclick = () => { state.galleryCategory = b.dataset.gcat; renderGallery(); };
  });

  const q = state.gallerySearch.trim().toLowerCase();
  const filtered = WIDGET_CATALOG.filter((w) => {
    if (state.galleryCategory !== 'All' && w.category !== state.galleryCategory) return false;
    if (q && !`${w.name} ${w.desc} ${w.category}`.toLowerCase().includes(q)) return false;
    return true;
  });
  countEl.textContent = `${filtered.length} of ${WIDGET_CATALOG.length} widgets`;
  gridHost.innerHTML = filtered.map((w) => `
    <div class="gallery-card">
      <div class="gallery-card-top">
        <span style="display:flex;align-items:center;gap:6px;"><span class="gallery-ico">${esc(w.icon)}</span><strong>${esc(w.name)}</strong></span>
        <span class="sub-num mono" style="font-size:10px;">${w.col}×${w.row}</span>
      </div>
      <div class="gallery-desc">${esc(w.desc)}</div>
      <div class="kv-row">
        <span class="badge-chip" style="font-size:10px;">${esc(w.category)}</span>
        <button class="btn btn-xs primary" data-gadd="${esc(w.id)}">+ Add to ${esc(currentPage().label)}</button>
      </div>
    </div>`).join('') || emptyState('No matching widgets.');

  gridHost.querySelectorAll('[data-gadd]').forEach((b) => {
    b.onclick = () => {
      const def = WIDGET_CATALOG.find((x) => x.id === b.dataset.gadd);
      if (!def) return;
      currentPage().tiles.push({ id: `t-${Date.now().toString(36)}`, widget: def.id, col: def.col || 4, row: def.row || 2 });
      saveLayout();
      renderGrid();
      toast(`Added ${def.name} to ${currentPage().label}`);
      galleryOverlay.classList.add('hidden');
    };
  });
}

function openGallery() {
  renderGallery();
  galleryOverlay.classList.remove('hidden');
}

document.getElementById('btnAppGallery').onclick = openGallery;
document.getElementById('btnCloseGallery').onclick = () => galleryOverlay.classList.add('hidden');
galleryOverlay.addEventListener('click', (e) => { if (e.target === galleryOverlay) galleryOverlay.classList.add('hidden'); });
document.getElementById('gallerySearch').oninput = (e) => { state.gallerySearch = e.target.value; renderGallery(); };

/* ---------------- Full-screen Ambient Art ---------------- */

const ambientOverlay = document.getElementById('ambientFullscreenOverlay');
function renderAmbientHud() {
  const host = document.getElementById('ambientHudScenes');
  host.innerHTML = AMBIENT_SCENES.map((sc) => `<button class="btn btn-xs ${ambientArt.scene === sc.id ? 'active' : ''}" data-afull-scene="${sc.id}">${sc.label}</button>`).join('');
  host.querySelectorAll('[data-afull-scene]').forEach((b) => {
    b.onclick = () => { ambientArt.setScene(b.dataset.afullScene); renderAmbientHud(); };
  });
}
function openAmbientFullscreen() {
  renderAmbientHud();
  ambientOverlay.classList.remove('hidden');
}
document.getElementById('btnExitAmbient').onclick = () => ambientOverlay.classList.add('hidden');

/* ---------------- Shared actions ---------------- */

async function downloadHealthReport() {
  const html = await api('POST', '/api/health/report', { format: 'html' });
  downloadBlob(new Blob([html], { type: 'text/html' }), `pc-health-report-${new Date().toISOString().slice(0, 10)}.html`);
  toast('Health report saved');
}

async function dockSonora() {
  const res = await api('POST', '/api/sonora/dock', { side: 'left-dock' });
  applyLayoutClass(res.layout.mode);
  if (window.xeneonShell?.setGeometry) await window.xeneonShell.setGeometry(res.layout.mode);
  toast(res.snapResult?.ok ? 'Sonora moved to the right half' : 'Dashboard on the left half — open Sonora to fill the right');
  renderGrid();
}

/**
 * Applies a full status snapshot. `soft` (used by the 30 s background refresh) only
 * redraws data widgets, so games, canvases, timers, and half-typed inputs aren't reset.
 */
function ingestSnapshot(data, { soft = false } = {}) {
  const prevPhotos = JSON.stringify(state.snapshot?.photos || []);
  state.snapshot = data;
  state.history = data.history || [];
  if (!state.layoutLoadedFromServer && validPages(data.uiState?.gridPages)) {
    state.pages = normalizePages(data.uiState.gridPages);
    state.layoutLoadedFromServer = true;
  }
  applyTheme(data.uiState?.theme, data.uiState?.customTheme);
  applyLayoutClass(data.uiState?.layoutMode);
  renderHeaderMeta();
  if (soft) {
    const set = new Set(SOFT_REFRESH_WIDGETS);
    if (JSON.stringify(data.photos || []) !== prevPhotos) set.add('photo-frame');
    renderTilesInSet(set);
  } else {
    renderRail();
    renderGrid();
  }
  refreshArtwork();
}

async function refreshStatus(opts) {
  ingestSnapshot(await api('GET', '/api/status'), opts);
}

/* ---------------- Header & Edit Toolbar ---------------- */

document.getElementById('presetSelect').onchange = run(async (e) => {
  const res = await api('POST', '/api/presets/apply', { name: e.target.value, source: 'manual' });
  if (res.preset.defaultPage && state.pages.some((p) => p.id === res.preset.defaultPage)) state.activePage = res.preset.defaultPage;
  toast(`Preset: ${res.preset.label}`);
  await refreshStatus();
});
document.getElementById('layoutSelect').onchange = run(async (e) => {
  const mode = e.target.value;
  await api('POST', '/api/geometry', { mode });
  applyLayoutClass(mode);
  if (window.xeneonShell?.setGeometry) await window.xeneonShell.setGeometry(mode);
  renderGrid();
});
document.getElementById('btnDockSonora').onclick = run(dockSonora);
document.getElementById('btnThemeCycle').onclick = run(async () => {
  const cur = document.body.dataset.theme;
  const idx = THEMES.findIndex((t) => t.id === cur);
  const next = THEMES[(idx + 1) % THEMES.length];
  applyTheme(next.id, state.snapshot?.uiState?.customTheme);
  await api('POST', '/api/ui-state', { theme: next.id });
});
document.getElementById('btnBlank').onclick = run(async () => {
  const isOn = state.snapshot?.hardware?.readable?.powerMode === 'on';
  await api('POST', '/api/hardware/power', { action: isOn ? 'blank' : 'unblank' });
  await refreshStatus();
});

const editToolbar = document.getElementById('editToolbar');
function setEditMode(on) {
  state.editMode = Boolean(on);
  document.getElementById('btnEditGrid').classList.toggle('active', state.editMode);
  editToolbar.classList.toggle('hidden', !state.editMode);
  renderGrid();
}
document.getElementById('btnEditGrid').onclick = () => setEditMode(!state.editMode);
document.getElementById('btnEditDone').onclick = () => setEditMode(false);
document.getElementById('btnEditAddWidget').onclick = openGallery;
document.getElementById('btnAddPage').onclick = () => {
  const id = `page-${Date.now().toString(36)}`;
  state.pages.push({ id, label: `Page ${state.pages.length + 1}`, icon: '◆', tiles: [] });
  state.activePage = id;
  saveLayout();
  renderRail();
  renderHeaderMeta();
  renderGrid();
};
document.getElementById('btnRenamePage').onclick = () => {
  const page = currentPage();
  const name = prompt('Page name:', page.label);
  if (name && name.trim()) {
    page.label = name.trim().slice(0, 16);
    saveLayout();
    renderRail();
    renderHeaderMeta();
  }
};
document.getElementById('btnDeletePage').onclick = () => {
  if (state.pages.length <= 1) return toast('Keep at least one page');
  if (!confirm(`Delete page "${currentPage().label}"?`)) return;
  state.pages = state.pages.filter((p) => p.id !== state.activePage);
  state.activePage = state.pages[0].id;
  saveLayout();
  renderRail();
  renderHeaderMeta();
  renderGrid();
};
document.getElementById('btnResetLayout').onclick = () => {
  if (!confirm('Reset all pages and tiles back to defaults?')) return;
  state.pages = structuredClone(DEFAULT_GRID_PAGES);
  state.activePage = state.pages[0].id;
  saveLayout();
  renderRail();
  renderHeaderMeta();
  renderGrid();
  toast('Layout reset');
};

// Cleaning mode: blocks touches so you can wipe the screen (hold 2 s to exit)
const lockOverlay = document.getElementById('touchLockOverlay');
const unlockBtn = document.getElementById('btnUnlockHold');
document.getElementById('btnTouchLock').onclick = () => lockOverlay.classList.remove('hidden');
let holdTimer = null;
let holdStart = 0;
const HOLD_LABEL = 'Hold to exit';
const startHold = () => {
  clearInterval(holdTimer);
  holdStart = Date.now();
  holdTimer = setInterval(() => {
    const pct = Math.min(100, Math.round(((Date.now() - holdStart) / 1800) * 100));
    unlockBtn.textContent = `${HOLD_LABEL} · ${pct}%`;
    if (pct >= 100) {
      clearInterval(holdTimer);
      holdTimer = null;
      lockOverlay.classList.add('hidden');
      unlockBtn.textContent = HOLD_LABEL;
    }
  }, 50);
};
const endHold = () => { clearInterval(holdTimer); holdTimer = null; unlockBtn.textContent = HOLD_LABEL; };
unlockBtn.onpointerdown = startHold;
unlockBtn.onpointerup = endHold;
unlockBtn.onpointerleave = endHold;
unlockBtn.onpointercancel = endHold;
window.addEventListener('blur', endHold);

/* ---------------- Live WebSocket feed (surgical partial updates) ---------------- */

let wsRetryMs = 1000;
function connectWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.onopen = () => {
    wsRetryMs = 1000;
    const wasOff = document.body.classList.contains('offline');
    document.body.classList.remove('offline');
    if (wasOff) {
      renderHeaderMeta();
      refreshStatus({ soft: true }).catch(() => {});
    }
  };
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'snapshot') {
        ingestSnapshot(msg.data);
      } else if (msg.type === 'telemetry') {
        if (!state.snapshot) return;
        state.snapshot.telemetry = msg.data.telemetry;
        state.snapshot.health = { ...state.snapshot.health, ...msg.data.health };
        state.snapshot.sonora = msg.data.sonora;
        state.history.push({
          cpuLoadPct: msg.data.telemetry?.cpu?.loadPct ?? 0,
          gpuLoadPct: msg.data.telemetry?.gpus?.[0]?.loadPct ?? 0,
          pingMs: msg.data.telemetry?.network?.pingMs ?? null,
        });
        if (state.history.length > 120) state.history.shift();
        renderHeaderMeta();
        renderTilesInSet(TELEMETRY_WIDGETS);
        refreshArtwork();
      } else if (msg.type === 'desk') {
        if (!state.snapshot) return;
        state.snapshot.desk = msg.data;
        renderTilesInSet(SYNCED_DATA_WIDGETS);
      } else if (msg.type === 'photos') {
        if (!state.snapshot) return;
        state.snapshot.photos = msg.data;
        renderTile('photo-frame');
      } else if (msg.type === 'obs') {
        if (!state.snapshot) return;
        state.snapshot.obs = msg.data;
        renderTile('obs-controller');
      } else if (msg.type === 'customWidgets') {
        if (!state.snapshot) return;
        state.snapshot.customWidgets = msg.data;
        renderTile('custom-slot');
      } else if (msg.type === 'uiState') {
        if (!state.snapshot) return;
        const prevPages = JSON.stringify(state.pages);
        state.snapshot.uiState = msg.data;
        applyTheme(msg.data?.theme, msg.data?.customTheme);
        applyLayoutClass(msg.data?.layoutMode);
        if (validPages(msg.data?.gridPages) && JSON.stringify(msg.data.gridPages) !== prevPages && !state.editMode) {
          state.pages = normalizePages(msg.data.gridPages);
          renderRail();
          renderGrid();
        }
      } else if (msg.type === 'alert') {
        toast(`⚠ ${msg.data?.label || 'Health alert'}${msg.data?.value ? `: ${msg.data.value}` : ''}`);
      } else if (msg.type === 'preset') {
        if (msg.data?.defaultPage && state.pages.some((p) => p.id === msg.data.defaultPage)) {
          state.activePage = msg.data.defaultPage;
        }
        refreshStatus().catch(() => {});
      } else if (['hardware', 'macros', 'geometry', 'sonora'].includes(msg.type)) {
        refreshStatus({ soft: true }).catch(() => {});
      }
    } catch {}
  };
  ws.onclose = () => {
    document.body.classList.add('offline');
    renderHeaderMeta();
    const wait = wsRetryMs;
    wsRetryMs = Math.min(15000, Math.round(wsRetryMs * 1.8));
    setTimeout(connectWs, wait);
  };
}

/* ---------------- Clocks, timers & animation loop ---------------- */

function tickSecond() {
  const now = new Date();
  const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  document.getElementById('clockPill').textContent = timeStr;
  const ambClock = document.getElementById('ambientHudClock');
  if (ambClock) ambClock.textContent = timeStr;
  if (!PREVIEW) {
    tickDeskWidgets({
      api,
      setDesk: (snap) => { if (state.snapshot) state.snapshot.desk = snap; },
      toast,
      renderTile,
    });
    tickExtraWidgets({ getSnapshot: () => state.snapshot, toast, renderTile });
    checkIdleAndRotation();
  }
  if (state.screensaverOn) updateScreensaverInfo(now);
  if (state.timerRunning && state.timerSec > 0) {
    state.timerSec -= 1;
    document.querySelectorAll('[data-timer-display]').forEach((d) => {
      d.textContent = `${String(Math.floor(state.timerSec / 60)).padStart(2, '0')}:${String(state.timerSec % 60).padStart(2, '0')}`;
    });
    if (state.timerSec === 0) {
      state.timerRunning = false;
      toast('⏰ Focus session done');
      renderTile('focus-notes');
    }
  }
}
tickSecond();
setInterval(tickSecond, 1000);

// Weather / calendar / AQI / feeds refresh in the background on the server
setInterval(() => { if (!renderHeld() && !state.editMode && !document.hidden) refreshStatus({ soft: true }).catch(() => {}); }, 30000);

let lastFrameAt = 0;
function animLoop(now) {
  requestAnimationFrame(animLoop);
  if (document.hidden) return;
  const pwr = state.snapshot?.hardware?.readable?.powerMode;
  if (pwr && pwr !== 'on') return;
  if (PREVIEW && now - lastFrameAt < 66) return;
  lastFrameAt = now;
  const nowSec = now / 1000;
  try {
    if (state.screensaverOn) {
      drawScreensaver(nowSec);
      return;
    }
    const rawPeak = Number(state.snapshot?.telemetry?.audio?.peak ?? state.snapshot?.audio?.default?.peak);
    const targetPeak = Number.isFinite(rawPeak) && rawPeak > 0.01 ? Math.min(1, rawPeak) : 0.32;
    state.vizPeak += (targetPeak - state.vizPeak) * 0.18;
    document.querySelectorAll('[data-passive-viz]').forEach((c) => {
      drawPassiveAudioViz(c, state.vizMode, nowSec, state.vizPeak, themeColors.accent, themeColors.accent2);
    });
    drawExtraCanvases(now);
    drawDeskCanvases(nowSec, {
      onBreakerEnd: (score) => {
        api('POST', '/api/desk/scores', { game: 'breaker', score })
          .then((snap) => { if (state.snapshot) state.snapshot.desk = snap; })
          .catch(() => {});
      },
    });
  } catch {}
}
requestAnimationFrame(animLoop);

if (window.xeneonShell?.onToggleTouchLock) {
  window.xeneonShell.onToggleTouchLock(() => lockOverlay.classList.toggle('hidden'));
}

/* ---------------- Screensaver, page rotation, swipe & keyboard ---------------- */

const ssOverlay = document.getElementById('screensaverOverlay');
const ssPhotos = [document.getElementById('ssPhotoA'), document.getElementById('ssPhotoB')];
const ss = { photoIdx: -1, photoSwapAt: 0, front: 0, savedScene: null };

function screensaverPrefs() {
  return state.snapshot?.uiState?.screensaver || { idleMin: 0, scene: 'starfield', showClock: true };
}

function usePhotoScene() {
  return screensaverPrefs().scene === 'photos' && (state.snapshot?.photos || []).length > 0;
}

function showNextScreensaverPhoto() {
  const photos = state.snapshot?.photos || [];
  if (!photos.length) return;
  ss.photoIdx = photos.length === 1 ? 0 : (ss.photoIdx + 1 + Math.floor(Math.random() * (photos.length - 1))) % photos.length;
  const incoming = ssPhotos[1 - ss.front];
  const outgoing = ssPhotos[ss.front];
  incoming.onload = () => {
    incoming.classList.remove('kb-a', 'kb-b');
    void incoming.offsetWidth;
    incoming.classList.add('visible', Math.random() > 0.5 ? 'kb-a' : 'kb-b');
    outgoing.classList.remove('visible');
    ss.front = 1 - ss.front;
  };
  incoming.src = `/photos/${encodeURIComponent(photos[ss.photoIdx].name)}`;
  ss.photoSwapAt = Date.now() + 12000;
}

function startScreensaver() {
  if (state.screensaverOn) return;
  state.screensaverOn = true;
  const prefs = screensaverPrefs();
  ssOverlay.classList.toggle('photo-mode', usePhotoScene());
  ssOverlay.classList.toggle('no-clock', prefs.showClock === false);
  if (usePhotoScene()) {
    showNextScreensaverPhoto();
  } else {
    ss.savedScene = ambientArt.scene;
    ambientArt.setScene(prefs.scene === 'photos' ? 'starfield' : prefs.scene);
  }
  updateScreensaverInfo(new Date());
  ssOverlay.classList.remove('hidden');
}

function stopScreensaver() {
  if (!state.screensaverOn) return;
  state.screensaverOn = false;
  ssOverlay.classList.add('hidden');
  ssPhotos.forEach((img) => img.classList.remove('visible', 'kb-a', 'kb-b'));
  if (ss.savedScene) ambientArt.setScene(ss.savedScene);
  ss.savedScene = null;
  state.lastActivity = Date.now();
}

function updateScreensaverInfo(now) {
  document.getElementById('ssClock').textContent = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  document.getElementById('ssDate').textContent = now.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  const s = state.snapshot || {};
  const parts = [];
  const m = s.telemetry?.media;
  if (m?.playing && m.title) parts.push(`♫ ${m.title}${m.artist ? ` — ${m.artist}` : ''}`);
  const w = s.uiState?.weatherCache;
  if (w && w.temp !== undefined) parts.push(`${w.temp}${w.tempUnit || '°'} ${w.condition || ''}`.trim());
  const upcoming = [...(s.desk?.localEvents || []), ...(s.uiState?.calendarCache || [])]
    .filter((e) => e.startIso && new Date(e.startIso) > now)
    .sort((a, b) => a.startIso.localeCompare(b.startIso))[0];
  if (upcoming) parts.push(`Next: ${upcoming.summary} at ${new Date(upcoming.startIso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
  document.getElementById('ssLine').textContent = parts.join('   ·   ');
  if (usePhotoScene() && Date.now() >= ss.photoSwapAt) showNextScreensaverPhoto();
}

function drawScreensaver(nowSec) {
  if (usePhotoScene()) return;
  ambientArt.draw(document.getElementById('ssCanvas'), nowSec);
}

function overlaysOpen() {
  return !galleryOverlay.classList.contains('hidden')
    || !ambientOverlay.classList.contains('hidden')
    || !lockOverlay.classList.contains('hidden');
}

function checkIdleAndRotation() {
  if (state.screensaverOn || state.editMode || overlaysOpen()) return;
  const idleMs = Date.now() - state.lastActivity;
  const idleMin = Number(screensaverPrefs().idleMin) || 0;
  if (idleMin > 0 && idleMs >= idleMin * 60000) {
    startScreensaver();
    return;
  }
  const cycleSec = Number(state.snapshot?.uiState?.autoCycleSec) || 0;
  if (cycleSec > 0 && state.pages.length > 1 && idleMs >= 20000 && Date.now() - state.lastPageChange >= cycleSec * 1000) {
    goToPage(1);
  }
}

ssOverlay.addEventListener('click', stopScreensaver);
document.getElementById('clockPill').onclick = startScreensaver;
for (const ev of ['pointerdown', 'keydown', 'wheel']) {
  document.addEventListener(ev, () => { state.lastActivity = Date.now(); }, { passive: true, capture: true });
}

// Swipe left/right anywhere on the grid to change pages (skips sliders, inputs, games, and art canvases)
const swipe = { x: 0, y: 0, t: 0, active: false };
const stripGrid = document.getElementById('stripGrid');
stripGrid.addEventListener('pointerdown', (e) => {
  swipe.active = !state.editMode && !e.target.closest('input, textarea, select, canvas, iframe, .pf-stage');
  swipe.x = e.clientX;
  swipe.y = e.clientY;
  swipe.t = Date.now();
});
stripGrid.addEventListener('pointerup', (e) => {
  if (!swipe.active) return;
  swipe.active = false;
  const dx = e.clientX - swipe.x;
  const dy = e.clientY - swipe.y;
  if (Math.abs(dx) > 140 && Math.abs(dy) < 70 && Date.now() - swipe.t < 700) goToPage(dx < 0 ? 1 : -1);
});

// Keyboard shortcuts (handy with a keyboard or a macro pad)
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (state.screensaverOn) { stopScreensaver(); e.preventDefault(); return; }
  const k = e.key;
  if (k === 'Escape') {
    if (!galleryOverlay.classList.contains('hidden')) galleryOverlay.classList.add('hidden');
    else if (!ambientOverlay.classList.contains('hidden')) ambientOverlay.classList.add('hidden');
    else if (state.editMode) setEditMode(false);
    return;
  }
  if (overlaysOpen()) return;
  if (k === 'ArrowRight' || k === 'PageDown') goToPage(1);
  else if (k === 'ArrowLeft' || k === 'PageUp') goToPage(-1);
  else if (/^[1-9]$/.test(k) && state.pages[Number(k) - 1]) goToPage(state.pages[Number(k) - 1].id);
  else if (k === 'e' || k === 'E') setEditMode(!state.editMode);
  else if (k === 'a' || k === 'A') openGallery();
  else if (k === 's' || k === 'S') startScreensaver();
  else return;
  e.preventDefault();
});

// In the desktop app, Settings opens Control Center in its own window instead of navigating the Edge.
const controlLink = document.querySelector('a.rail-btn[href="/control"]');
if (controlLink) {
  controlLink.addEventListener('click', (e) => {
    if (window.xeneonShell?.openControlCenter) {
      e.preventDefault();
      window.xeneonShell.openControlCenter();
    }
  });
}

// Temporarily allow keyboard focus on the Edge when tapping a text input.
const isTextField = (el) => {
  if (!el || el.nodeType !== 1) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA') return true;
  if (el.isContentEditable) return true;
  if (tag !== 'INPUT') return false;
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  return !['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file', 'hidden'].includes(type);
};
document.addEventListener('focusin', (e) => {
  if (isTextField(e.target)) window.xeneonShell?.setKeyboardMode?.(true);
});
document.addEventListener('focusout', () => {
  setTimeout(() => {
    if (!isTextField(document.activeElement)) window.xeneonShell?.setKeyboardMode?.(false);
  }, 0);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && isTextField(e.target)) {
    e.target.blur();
    window.xeneonShell?.setKeyboardMode?.(false);
  }
});

loadLayoutLocal();
refreshStatus().then(connectWs).catch((e) => { toast(e.message); connectWs(); });
