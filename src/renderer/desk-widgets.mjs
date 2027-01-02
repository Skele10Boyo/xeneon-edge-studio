import { AMBIENT_LAYERS, SOUNDBOARD_PADS, soundEngine } from './sound-engine.mjs';
import { AMBIENT_SCENES, ambientArt } from './ambient-art.mjs';
import { esc, fmtMmSs, tileHdr, emptyState as emptyBox, themeColors, safeHex, confirmTap } from './ui-common.mjs';

export const DESK_SYNC_WIDGETS = new Set([
  'todo-checklist',
  'clipboard-snippets',
  'tally-counters',
  'ics-calendar',
  'live-feeds',
  'air-daylight',
]);

const fmtStopwatch = (ms) => {
  const tenths = Math.floor(Math.max(0, ms) / 100);
  const t = tenths % 10;
  const totalSec = Math.floor(tenths / 10);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600);
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${t}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${t}`;
};

const CLOCK_MODES = ['digital', 'analog', 'flip', 'daypct'];
const CLOCK_LABELS = { digital: 'Digital', analog: 'Analog', flip: 'Flip', daypct: 'Day %' };

const local = {
  clockMode: 'digital',
  chronoTab: 'timers',
  timers: [],
  swRunning: false,
  swAccumMs: 0,
  swStartedAt: 0,
  swLaps: [],
  pomoPhase: 'focus',
  pomoRemainingSec: 25 * 60,
  pomoRunning: false,
  pomoCompleted: 0,
  worldOffsetHours: 0,
  snipCategory: 'All',
  snipAdding: false,
  copiedSnipId: null,
  calcTab: 'calc',
  calcExpr: '',
  calcResult: '0',
  calcHistory: [],
  convKind: 'temp',
  convVal: '72',
  feedTab: null,
  rssEditing: false,
  soundTab: 'sounds',
  counterAdding: false,
  arcadeTab: 'decide',
  coinResult: 'HEADS',
  coinSpinning: false,
  diceResult: '—',
  pickItems: 'Take a stretch, Grab water, Queue one more, Ship it',
  pickResult: '',
  reflexPhase: 'idle', // idle | wait | go | result | early
  reflexStartAt: 0,
  reflexMs: null,
  reflexTimer: null,
};

const breaker = {
  active: false,
  score: 0,
  lives: 3,
  paddleX: 0.5,
  bx: 0.5,
  by: 0.72,
  vx: 0.009,
  vy: -0.011,
  bricks: [],
  status: 'ready', // ready | play | won | over
  _bound: new WeakSet(),
};

function resetBreaker(play = false) {
  breaker.score = 0;
  breaker.lives = 3;
  breaker.bx = 0.5;
  breaker.by = 0.74;
  breaker.vx = (Math.random() > 0.5 ? 1 : -1) * 0.009;
  breaker.vy = -0.012;
  breaker.bricks = [];
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 8; c++) {
      breaker.bricks.push({ r, c, alive: true });
    }
  }
  breaker.status = play ? 'play' : 'ready';
}
resetBreaker(false);

function loadPrefs() {
  try {
    const cm = localStorage.getItem('edgeStudio.clockMode');
    if (CLOCK_MODES.includes(cm)) local.clockMode = cm;
    const pi = localStorage.getItem('edgeStudio.pickItems');
    if (pi) local.pickItems = pi;
  } catch {}
}
loadPrefs();

/** Safe pure-JS recursive-descent arithmetic evaluator (supports + - * / % ( ) and unary +/-). */
export function evaluateExpression(raw) {
  const src = String(raw || '').replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/\s+/g, '');
  if (!src) return 0;
  if (!/^[0-9+\-*/%.()]+$/.test(src)) throw new Error('Invalid characters');
  let i = 0;
  const peek = () => src[i];
  const eat = () => src[i++];

  function parseNumber() {
    let start = i;
    while (i < src.length && /[0-9.]/.test(src[i])) i++;
    const tok = src.slice(start, i);
    if (!tok || tok === '.') throw new Error('Expected number');
    const n = Number(tok);
    if (!Number.isFinite(n)) throw new Error('Invalid number');
    return n;
  }

  function parsePrimary() {
    if (peek() === '(') {
      eat();
      const val = parseExpr();
      if (eat() !== ')') throw new Error('Missing )');
      return val;
    }
    return parseNumber();
  }

  function parseUnary() {
    if (peek() === '+') { eat(); return parseUnary(); }
    if (peek() === '-') { eat(); return -parseUnary(); }
    return parsePrimary();
  }

  function parseTerm() {
    let v = parseUnary();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = eat();
      const r = parseUnary();
      if (op === '*') v *= r;
      else if (op === '/') { if (r === 0) throw new Error('Divide by 0'); v /= r; }
      else v %= r;
    }
    return v;
  }

  function parseExpr() {
    let v = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = eat();
      const r = parseTerm();
      v = op === '+' ? v + r : v - r;
    }
    return v;
  }

  const out = parseExpr();
  if (i !== src.length) throw new Error('Unexpected token');
  if (!Number.isFinite(out)) throw new Error('Out of range');
  return Math.round(out * 1e9) / 1e9;
}

const CONVERTERS = {
  temp: { label: '°F ↔ °C', a: '°F', b: '°C', fwd: (v) => ((v - 32) * 5) / 9, rev: (v) => (v * 9) / 5 + 32 },
  len: { label: 'in ↔ cm', a: 'in', b: 'cm', fwd: (v) => v * 2.54, rev: (v) => v / 2.54 },
  wt: { label: 'lb ↔ kg', a: 'lb', b: 'kg', fwd: (v) => v * 0.45359237, rev: (v) => v / 0.45359237 },
  dist: { label: 'mi ↔ km', a: 'mi', b: 'km', fwd: (v) => v * 1.609344, rev: (v) => v / 1.609344 },
  base: { label: 'DEC ↔ HEX', a: 'DEC', b: 'HEX' },
};

function fmtConv(n) {
  return Number.isFinite(n) ? (Math.round(n * 100) / 100).toString() : '—';
}

function getZoneParts(date, timeZone) {
  const opts = { hour12: false, hour: '2-digit', minute: '2-digit', weekday: 'short' };
  if (timeZone) opts.timeZone = timeZone;
  const parts = new Intl.DateTimeFormat('en-US', opts).formatToParts(date);
  const hour24 = Number(parts.find((p) => p.type === 'hour')?.value || 0) % 24;
  const min = parts.find((p) => p.type === 'minute')?.value || '00';
  const wk = parts.find((p) => p.type === 'weekday')?.value || '';
  const ampm = hour24 >= 12 ? 'PM' : 'AM';
  const h12 = hour24 % 12 || 12;
  const status = hour24 >= 9 && hour24 < 18 ? 'work' : hour24 >= 18 && hour24 < 22 ? 'eve' : 'night';
  const statusLabel = status === 'work' ? 'Work' : status === 'eve' ? 'Eve' : 'Night';
  return { time: `${h12}:${min} ${ampm}`, wk, status, statusLabel };
}

function parseLocalHm(iso) {
  if (!iso) return null;
  const m = String(iso).match(/T(\d{2}):(\d{2})/);
  if (m) return { h: Number(m[1]), m: Number(m[2]), label: (() => {
    const h = Number(m[1]);
    return `${h % 12 || 12}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`;
  })() };
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return { h: d.getHours(), m: d.getMinutes(), label: d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) };
}

function daylightArcSvg(sunriseIso, sunsetIso) {
  const now = new Date();
  const rise = parseLocalHm(sunriseIso) || { h: 6, m: 30, label: '6:30 AM' };
  const set = parseLocalHm(sunsetIso) || { h: 19, m: 30, label: '7:30 PM' };
  const isFallback = !sunriseIso || !sunsetIso;
  const riseMin = rise.h * 60 + rise.m;
  const setMin = Math.max(riseMin + 60, set.h * 60 + set.m);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const frac = Math.max(0, Math.min(1, (nowMin - riseMin) / (setMin - riseMin)));
  const isDay = nowMin >= riseMin && nowMin <= setMin;
  const angle = Math.PI * (1 - frac);
  const cx = 110;
  const cy = 62;
  const rx = 86;
  const ry = 46;
  const sx = (cx + rx * Math.cos(angle)).toFixed(1);
  const sy = (cy - ry * Math.sin(angle)).toFixed(1);
  return `
    <div class="daylight-wrap">
      <svg viewBox="0 0 220 72" class="daylight-svg" aria-label="Daylight arc">
        <line x1="16" y1="${cy}" x2="204" y2="${cy}" stroke="rgba(148,163,184,.35)" stroke-dasharray="4 4"/>
        <path d="M ${cx - rx} ${cy} A ${rx} ${ry} 0 0 1 ${cx + rx} ${cy}" fill="none" stroke="rgba(148,163,184,.28)" stroke-width="3"/>
        ${isDay ? `<path d="M ${cx - rx} ${cy} A ${rx} ${ry} 0 0 1 ${sx} ${sy}" fill="none" stroke="var(--accent)" stroke-width="3.5" stroke-linecap="round"/>` : ''}
        <circle cx="${sx}" cy="${sy}" r="6" fill="${isDay ? 'var(--accent)' : 'var(--accent-2)'}"/>
      </svg>
      <div class="kv-row sub-num" style="font-size:11px;">
        <span>↑ ${esc(rise.label)}</span>
        <span>${isFallback ? 'Approx.' : isDay ? `${Math.round(frac * 100)}% day` : 'Night'}</span>
        <span>↓ ${esc(set.label)}</span>
      </div>
    </div>`;
}

export function renderDeskWidget(widgetId, rowSpan, s) {
  const desk = s.desk || {};
  const t = s.telemetry || {};

  switch (widgetId) {
    case 'big-clock': {
      const now = new Date();
      const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const dateStr = now.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
      const dayPct = (((now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400) * 100).toFixed(1);
      const hh = String(now.getHours() % 12 || 12).padStart(2, '0');
      const mm = String(now.getMinutes()).padStart(2, '0');
      const ss = String(now.getSeconds()).padStart(2, '0');
      const ap = now.getHours() >= 12 ? 'PM' : 'AM';
      const faceBtn = `<button class="btn btn-xs" data-clock-cycle="1" title="Switch clock style">${CLOCK_LABELS[local.clockMode]}</button>`;
      let body = '';
      if (local.clockMode === 'analog') {
        body = `<canvas data-analog-clock="1" class="analog-canvas"></canvas><div class="sub-num" data-clock-date>${esc(dateStr)}</div>`;
      } else if (local.clockMode === 'flip') {
        body = `<div class="flip-row"><div class="flip-card" data-flip-h>${hh}</div><span class="flip-sep">:</span><div class="flip-card" data-flip-m>${mm}</div><div class="flip-sub"><span data-flip-s>${ss}</span><span data-flip-ap>${ap}</span></div></div><div class="sub-num" data-clock-date>${esc(dateStr)}</div>`;
      } else if (local.clockMode === 'daypct') {
        body = `<div class="clock-big mono" data-clock-big>${esc(timeStr)}</div><div class="sub-num" data-clock-date>${esc(dateStr)}</div><div class="bar" style="width:88%;margin-top:4px;"><i data-day-bar style="width:${dayPct}%"></i></div><div class="sub-num" data-day-pct style="font-size:11px;">${dayPct}% of day elapsed</div>`;
      } else {
        body = `<div class="clock-big mono" data-clock-big>${esc(timeStr)}</div><div class="sub-num" data-clock-date>${esc(dateStr)}</div>${t.uptimeSec ? `<div class="sub-num" style="font-size:11px;">PC uptime ${Math.floor(t.uptimeSec / 86400)}d ${Math.floor((t.uptimeSec % 86400) / 3600)}h</div>` : ''}`;
      }
      return `${tileHdr('Clock', faceBtn)}<div class="tile-body clock-tile">${body}</div>`;
    }

    case 'ics-calendar': {
      const ics = s.uiState?.calendarCache || [];
      const locals = (desk.localEvents || []).map((e) => {
        const ms = new Date(e.startIso).getTime();
        return { ...e, isLocal: true, startsInMinutes: Math.round((ms - Date.now()) / 60000) };
      });
      const merged = [
        ...locals,
        ...ics.map((e) => ({ ...e, isLocal: false })),
      ].sort((a, b) => String(a.startIso || a.start || '').localeCompare(String(b.startIso || b.start || '')));
      const fmtWhen = (e) => {
        if (e.allDay) {
          if (e.activeNow || e.startsInMinutes <= 0) return 'Today · All day';
          const d = new Date(e.startIso || e.start);
          return Number.isNaN(d.getTime()) ? 'All day' : `${d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} · All day`;
        }
        if (e.startsInMinutes <= 0) return 'now';
        if (e.startsInMinutes < 60) return `in ${e.startsInMinutes}m`;
        const d = new Date(e.startIso || e.start);
        return Number.isNaN(d.getTime()) ? '' : d.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
      };
      return `
        ${tileHdr('Agenda', merged.length ? `${merged.length} upcoming` : '')}
        <div class="tile-body">
          <form class="inline-form" data-ev-form="1">
            <input class="input-sm" name="summary" placeholder="Reminder…" maxlength="80" style="flex:1;min-width:0;">
            <input class="input-sm" name="time" type="time" style="width:92px;">
            <button class="btn btn-xs primary" type="submit">Add</button>
          </form>
          <div class="scroll-list">
            ${merged.length ? merged.slice(0, rowSpan > 1 ? 6 : 3).map((e) => `
              <div class="event ${e.startsInMinutes <= 15 ? 'soon' : ''}">
                <div class="kv-row">
                  <span class="event-title">${esc(e.summary)}</span>
                  ${e.isLocal ? `<button class="btn btn-xs danger" data-ev-del="${esc(e.id)}" title="Delete">✕</button>` : ''}
                </div>
                <div class="sub-num" style="font-size:11px;">${esc(fmtWhen(e))}${e.location ? ` · ${esc(e.location)}` : ''}</div>
              </div>`).join('')
              : emptyBox('Add a quick reminder above, or paste an ICS link in Control Center → Settings.')}
          </div>
        </div>`;
    }

    case 'todo-checklist': {
      const todos = [...(desk.todos || [])].sort((a, b) => Number(b.pinned) - Number(a.pinned) || Number(a.done) - Number(b.done));
      const habits = desk.habits || [];
      const doneCount = todos.filter((x) => x.done).length;
      return `
        ${tileHdr('Tasks & Habits', doneCount ? `<button class="btn btn-xs" data-todo-clear="1">Clear done (${doneCount})</button>` : `${todos.length} items`)}
        <div class="tile-body">
          ${habits.length ? `<div class="habit-row">${habits.map((h) => `
            <button class="habit-pill ${h.count >= h.goal ? 'goal' : ''}" data-habit-inc="${esc(h.id)}" data-habit-reset="${esc(h.id)}" title="Tap to add · right-click to reset">
              <span>${esc(h.icon)} ${esc(h.label)}</span><strong>${h.count}/${h.goal}</strong>
            </button>`).join('')}</div>` : ''}
          <form class="inline-form" data-todo-form="1">
            <input class="input-sm" name="text" placeholder="Add a task…" maxlength="140" style="flex:1;min-width:0;">
            <button class="btn btn-xs primary" type="submit">+</button>
          </form>
          <div class="scroll-list">
            ${todos.length ? todos.map((td) => `
              <div class="todo-item ${td.done ? 'done' : ''} ${td.pinned ? 'pinned' : ''}">
                <input type="checkbox" data-todo-tog="${esc(td.id)}" ${td.done ? 'checked' : ''}>
                <span class="todo-text">${esc(td.text)}</span>
                <button class="btn btn-xs ${td.pinned ? 'active' : ''}" data-todo-pin="${esc(td.id)}" title="Pin">★</button>
                <button class="btn btn-xs danger" data-todo-del="${esc(td.id)}" title="Delete">✕</button>
              </div>`).join('')
              : emptyBox('All caught up.')}
          </div>
        </div>`;
    }

    case 'chrono-timers': {
      const tabs = [['timers', 'Timers'], ['stopwatch', 'Stopwatch'], ['pomo', 'Pomodoro']];
      const swMs = local.swAccumMs + (local.swRunning ? Date.now() - local.swStartedAt : 0);
      let body = '';
      if (local.chronoTab === 'stopwatch') {
        body = `
          <div class="chrono-readout mono" data-sw-readout>${fmtStopwatch(swMs)}</div>
          <div class="ctrl-grid-3">
            <button class="btn primary" data-sw-act="toggle">${local.swRunning ? 'Pause' : 'Start'}</button>
            <button class="btn" data-sw-act="lap">Lap</button>
            <button class="btn" data-sw-act="reset">Reset</button>
          </div>
          <div class="scroll-list">
            ${local.swLaps.slice().reverse().map((l, idx) => `<div class="chip"><span>Lap ${local.swLaps.length - idx}</span><strong class="mono">${fmtStopwatch(l)}</strong></div>`).join('')}
          </div>`;
      } else if (local.chronoTab === 'pomo') {
        const dots = [0, 1, 2, 3].map((i) => `<span class="pomo-dot ${i < (local.pomoCompleted % 4) ? 'on' : ''}"></span>`).join('');
        body = `
          <div class="kv-row"><span class="badge-chip ${local.pomoPhase === 'focus' ? '' : 'warn'}">${local.pomoPhase === 'focus' ? 'Focus' : 'Break'}</span><span class="pomo-dots">${dots}</span></div>
          <div class="chrono-readout mono" data-pomo-readout>${fmtMmSs(local.pomoRemainingSec)}</div>
          <div class="ctrl-grid-3">
            <button class="btn primary" data-pomo-act="toggle">${local.pomoRunning ? 'Pause' : 'Start'}</button>
            <button class="btn" data-pomo-act="skip">Switch</button>
            <button class="btn" data-pomo-act="reset">Reset</button>
          </div>
          <div class="sub-num" style="text-align:center;font-size:11px;">Completing Focus chimes &amp; adds +1 to your Focus habit.</div>`;
      } else {
        body = `
          <div class="chip-bar">
            ${[[1, '+1m'], [4, '+4m Tea'], [10, '+10m'], [15, '+15m'], [45, '+45m']].map(([m, l]) => `<button class="btn btn-xs" data-tmr-add="${m}" data-tmr-lbl="${esc(l.replace(/^\+\d+m\s*/, '') || `${m}m`)}">${l}</button>`).join('')}
          </div>
          <form class="inline-form" data-tmr-form="1">
            <input class="input-sm" name="label" placeholder="Label" style="flex:1;min-width:0;">
            <input class="input-sm" name="mins" type="number" min="0.5" max="180" step="0.5" value="5" style="width:58px;">
            <button class="btn btn-xs primary" type="submit">Start</button>
          </form>
          <div class="scroll-list">
            ${local.timers.length ? local.timers.map((tm) => {
              const pct = Math.max(0, Math.min(100, (tm.remainingSec / tm.totalSec) * 100));
              return `<div class="timer-row" data-tmr-id="${esc(tm.id)}">
                <div class="kv-row"><span>${esc(tm.label)}</span><span class="mono" data-tmr-val="${esc(tm.id)}">${fmtMmSs(tm.remainingSec)}</span></div>
                <div class="bar"><i data-tmr-bar="${esc(tm.id)}" style="width:${pct}%"></i></div>
                <div class="kv-row">
                  <button class="btn btn-xs" data-tmr-tog="${esc(tm.id)}">${tm.running ? 'Pause' : 'Resume'}</button>
                  <button class="btn btn-xs danger" data-tmr-del="${esc(tm.id)}">Remove</button>
                </div>
              </div>`;
            }).join('') : emptyBox('Tap a preset or start up to 4 concurrent timers.')}
          </div>`;
      }
      return `${tileHdr('Chrono', `<div class="mini-tabs">${tabs.map(([k, l]) => `<button class="btn btn-xs ${local.chronoTab === k ? 'active' : ''}" data-chrono-tab="${k}">${l}</button>`).join('')}</div>`)}<div class="tile-body">${body}</div>`;
    }

    case 'world-clocks-planner': {
      const targetDate = new Date(Date.now() + local.worldOffsetHours * 3600000);
      const localParts = getZoneParts(targetDate, undefined);
      const zones = s.uiState?.integrations?.worldClocks || ['America/Los_Angeles', 'America/New_York', 'Europe/London', 'Asia/Tokyo'];
      const offsetLabel = local.worldOffsetHours === 0 ? 'Now' : `${local.worldOffsetHours > 0 ? '+' : ''}${local.worldOffsetHours}h from now`;
      return `
        ${tileHdr('World Clocks', `<span class="mono">${esc(offsetLabel)}</span> ${local.worldOffsetHours !== 0 ? '<button class="btn btn-xs" data-wc-reset="1">Now</button>' : ''}`)}
        <div class="tile-body">
          <div class="slider-row" style="grid-template-columns:56px 1fr 48px;">
            <span>Shift</span>
            <input type="range" min="-12" max="12" step="0.5" value="${local.worldOffsetHours}" data-wc-slider="1">
            <span class="val" data-wc-off>${local.worldOffsetHours > 0 ? '+' : ''}${local.worldOffsetHours}h</span>
          </div>
          <div class="scroll-list" data-wc-list>
            <div class="wc-row is-local">
              <span class="wc-city">Local</span>
              <span class="wc-badge ${localParts.status}">${localParts.statusLabel}</span>
              <span class="mono wc-time">${esc(localParts.wk)} ${esc(localParts.time)}</span>
            </div>
            ${zones.slice(0, 6).map((z) => {
              let parts = { time: '—', wk: '', status: 'night', statusLabel: '—' };
              try { parts = getZoneParts(targetDate, z); } catch {}
              const city = z.split('/').pop().replaceAll('_', ' ');
              return `<div class="wc-row">
                <span class="wc-city">${esc(city)}</span>
                <span class="wc-badge ${parts.status}">${parts.statusLabel}</span>
                <span class="mono wc-time">${esc(parts.wk)} ${esc(parts.time)}</span>
              </div>`;
            }).join('')}
          </div>
        </div>`;
    }

    case 'air-daylight': {
      const aq = desk.airQuality;
      const w = s.uiState?.weatherCache;
      const pillCls = aq?.level === 'ok' ? 'ok' : aq?.level === 'crit' ? 'crit' : aq?.level === 'warn' ? 'warn' : '';
      return `
        ${tileHdr('Air Quality & Daylight', aq ? `<span class="pill ${pillCls}" style="padding:1px 8px;font-size:10px;">US AQI ${aq.usAqi ?? '—'} · ${esc(aq.label)}</span>` : '')}
        <div class="tile-body air-grid">
          <div class="air-metrics">
            ${aq ? `
              <div class="chip"><span>PM2.5</span><strong class="mono">${aq.pm25 ?? '—'} µg/m³</strong></div>
              <div class="chip"><span>PM10</span><strong class="mono">${aq.pm10 ?? '—'} µg/m³</strong></div>
              <div class="chip"><span>UV Index</span><strong class="mono">${aq.uvIndex ?? w?.uvMax ?? '—'}</strong></div>`
              : emptyBox(desk.airQualityError ? `AQI unavailable: ${esc(desk.airQualityError)}` : 'Air quality loads with your weather city.')}
          </div>
          ${daylightArcSvg(w?.sunrise, w?.sunset)}
        </div>`;
    }

    case 'clipboard-snippets': {
      const all = desk.snippets || [];
      const cats = ['All', 'Symbols', 'Text', 'Dev'];
      const filtered = local.snipCategory === 'All' ? all : all.filter((x) => x.category === local.snipCategory);
      return `
        ${tileHdr('Snippets', `<button class="btn btn-xs" data-snip-add-tog="1">${local.snipAdding ? 'Close' : '+ New'}</button>`)}
        <div class="tile-body">
          <div class="chip-bar">
            ${cats.map((c) => `<button class="btn btn-xs ${local.snipCategory === c ? 'active' : ''}" data-snip-cat="${c}">${c}</button>`).join('')}
          </div>
          ${local.snipAdding ? `
            <form class="snip-form" data-snip-form="1">
              <div class="inline-form">
                <input class="input-sm" name="label" placeholder="Name" maxlength="32" style="flex:1;min-width:0;">
                <select class="select-sm" name="category"><option>Symbols</option><option selected>Text</option><option>Dev</option></select>
              </div>
              <div class="inline-form">
                <input class="input-sm" name="text" placeholder="Text to copy…" style="flex:1;min-width:0;">
                <button class="btn btn-xs primary" type="submit">Save</button>
              </div>
            </form>` : ''}
          <div class="snip-grid scroll-list">
            ${filtered.length ? filtered.map((sn) => `
              <div class="snip-card ${local.copiedSnipId === sn.id ? 'copied' : ''}">
                <button class="snip-copy" data-snip-copy="${esc(sn.id)}" title="${esc(sn.text)}">
                  <strong>${local.copiedSnipId === sn.id ? 'Copied ✓' : esc(sn.label)}</strong>
                  <span class="sub-num mono">${esc(sn.text)}</span>
                </button>
                <button class="btn btn-xs danger" data-snip-del="${esc(sn.id)}" title="Delete">✕</button>
              </div>`).join('') : emptyBox('No snippets in this category.')}
          </div>
        </div>`;
    }

    case 'quick-calc': {
      const modeTabs = `<div class="mini-tabs"><button class="btn btn-xs ${local.calcTab === 'calc' ? 'active' : ''}" data-calc-tab="calc">Calc</button><button class="btn btn-xs ${local.calcTab === 'conv' ? 'active' : ''}" data-calc-tab="conv">Convert</button></div>`;
      if (local.calcTab === 'conv') {
        const num = Number(local.convVal);
        const cfg = CONVERTERS[local.convKind];
        let outA = '—';
        let outB = '—';
        if (local.convKind === 'base') {
          const dec = parseInt(local.convVal, 10);
          const hex = parseInt(local.convVal, 16);
          outA = Number.isFinite(dec) ? `0x${dec.toString(16).toUpperCase()}` : '—';
          outB = Number.isFinite(hex) ? String(hex) : '—';
        } else if (local.convVal !== '' && Number.isFinite(num)) {
          outA = `${fmtConv(cfg.fwd(num))} ${cfg.b}`;
          outB = `${fmtConv(cfg.rev(num))} ${cfg.a}`;
        }
        return `${tileHdr('Converter', modeTabs)}
          <div class="tile-body">
            <div class="chip-bar">${Object.entries(CONVERTERS).map(([k, v]) => `<button class="btn btn-xs ${local.convKind === k ? 'active' : ''}" data-conv-kind="${k}">${v.label}</button>`).join('')}</div>
            <input class="input-sm mono" data-conv-input="1" value="${esc(local.convVal)}" placeholder="Enter value…" style="font-size:16px;text-align:right;">
            <div class="conv-results">
              <div class="chip"><span>${local.convKind === 'base' ? 'DEC → HEX' : `${cfg.a} → ${cfg.b}`}</span><strong class="mono">${esc(outA)}</strong></div>
              <div class="chip"><span>${local.convKind === 'base' ? 'HEX → DEC' : `${cfg.b} → ${cfg.a}`}</span><strong class="mono">${esc(outB)}</strong></div>
            </div>
          </div>`;
      }
      const keys = ['C', '(', ')', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '0', '.', '⌫', '='];
      return `${tileHdr('Calculator', modeTabs)}
        <div class="tile-body calc-body">
          <button class="calc-display" data-calc-copy="1" title="Tap result to copy">
            <span class="sub-num mono">${esc(local.calcExpr || ' ')}</span>
            <strong class="mono">${esc(local.calcResult)}</strong>
          </button>
          ${local.calcHistory.length ? `<div class="calc-tape sub-num mono">${local.calcHistory.slice(0, 3).map((h) => esc(h)).join(' · ')}</div>` : ''}
          <div class="calc-pad">
            ${keys.map((k) => `<button class="calc-key ${k === '=' ? 'eq' : ['+', '−', '×', '÷'].includes(k) ? 'op' : ''}" data-calc-k="${k}">${k}</button>`).join('')}
          </div>
        </div>`;
    }

    case 'live-feeds': {
      const feeds = desk.feeds || {};
      const active = local.feedTab || desk.feedConfig?.activeTab || 'steam';
      const cur = feeds[active] || { items: [], error: null };
      const rssUrl = desk.feedConfig?.customRssUrl || '';
      const tabs = [['steam', 'Steam'], ['hn', 'Tech News'], ['rss', 'RSS']];
      let content = '';
      if (active === 'rss' && (!rssUrl || local.rssEditing)) {
        content = `<form class="inline-form" data-rss-form="1">
          <input class="input-sm" name="url" value="${esc(rssUrl)}" placeholder="https://example.com/feed.xml" style="flex:1;min-width:0;">
          <button class="btn btn-xs primary" type="submit">Save</button>
        </form>`;
      }
      if (cur.error) {
        content += emptyBox(`Couldn't load feed: ${esc(cur.error)}`);
      } else if (cur.items?.length) {
        content += `<div class="scroll-list">${cur.items.slice(0, 10).map((it) => {
          if (active === 'steam') {
            return `<button class="feed-row" data-feed-open="${esc(it.url)}">
              <span class="feed-title">${esc(it.title)}</span>
              <span class="deal-tag">-${Number(it.discountPct)}%</span>
              <span class="mono" style="font-size:11px;">${esc(it.finalPrice)}</span>
            </button>`;
          }
          return `<button class="feed-row" data-feed-open="${esc(it.url)}">
            <span class="feed-title">${esc(it.title)}</span>
            <span class="sub-num" style="font-size:10px;white-space:nowrap;">${active === 'hn' ? `▲${it.points} · ` : ''}${esc(it.host || '')}</span>
          </button>`;
        }).join('')}</div>`;
      } else if (active !== 'rss' || rssUrl) {
        content += emptyBox('Press ↻ to load items.');
      }
      const rssEditBtn = active === 'rss' && rssUrl ? `<button class="btn btn-xs" data-rss-edit="1">URL</button>` : '';
      return `${tileHdr('Feeds', `<div class="mini-tabs">${tabs.map(([k, l]) => `<button class="btn btn-xs ${active === k ? 'active' : ''}" data-feed-tab="${k}">${l}</button>`).join('')}${rssEditBtn}<button class="btn btn-xs" data-feed-refresh="1" title="Refresh">↻</button></div>`)}<div class="tile-body">${content}</div>`;
    }

    case 'soundpad-ambient': {
      const tabs = `<div class="mini-tabs"><button class="btn btn-xs ${local.soundTab === 'sounds' ? 'active' : ''}" data-snd-tab="sounds">Focus Sounds</button><button class="btn btn-xs ${local.soundTab === 'pads' ? 'active' : ''}" data-snd-tab="pads">Soundpad</button></div>`;
      if (local.soundTab === 'pads') {
        const clip = soundEngine.getCustomClipName();
        return `${tileHdr('Audio Pad', tabs)}
          <div class="tile-body">
            <div class="sound-pads">
              ${SOUNDBOARD_PADS.map((p) => { const pc = safeHex(p.color, '#38bdf8'); return `<button class="deck-key pad-key" style="border-color:${pc}66;box-shadow:inset 0 0 18px ${pc}22" data-snd-pad="${p.id}"><span class="d-ico">${p.icon}</span><span>${p.label}</span></button>`; }).join('')}
            </div>
            <div class="inline-form">
              <label class="btn btn-xs" style="cursor:pointer;">Load clip<input type="file" accept="audio/*" data-snd-file="1" hidden></label>
              ${clip ? `<button class="btn btn-xs primary" data-snd-clip="1" style="flex:1;overflow:hidden;text-overflow:ellipsis;">▶ ${esc(clip)}</button>` : '<span class="sub-num" style="font-size:11px;">Optional local audio clip</span>'}
            </div>
          </div>`;
      }
      return `${tileHdr('Focus Sounds', tabs)}
        <div class="tile-body">
          <div class="chip-bar">
            <button class="btn btn-xs" data-snd-preset="rainy-study">Rainy Study</button>
            <button class="btn btn-xs" data-snd-preset="deep-brown">Deep Focus</button>
            <button class="btn btn-xs" data-snd-preset="night-drone">Night Drone</button>
            <button class="btn btn-xs danger" data-snd-preset="off">Off</button>
          </div>
          <div class="snd-sliders">
            ${AMBIENT_LAYERS.map((l) => `<div class="slider-row" style="grid-template-columns:68px 1fr 34px;">
              <span>${l.icon} ${l.label}</span>
              <input type="range" min="0" max="100" value="${soundEngine.levels[l.id] || 0}" data-snd-layer="${l.id}">
              <span class="val">${soundEngine.levels[l.id] || 0}</span>
            </div>`).join('')}
          </div>
        </div>`;
    }

    case 'tally-counters': {
      const counters = desk.counters || [];
      return `
        ${tileHdr('Counters', `<button class="btn btn-xs" data-ct-add-tog="1">${local.counterAdding ? 'Close' : '+ Add'}</button>`)}
        <div class="tile-body">
          ${local.counterAdding ? `
            <form class="inline-form" data-ct-form="1">
              <input class="input-sm" name="icon" value="⭐" maxlength="4" style="width:40px;text-align:center;">
              <input class="input-sm" name="label" placeholder="Name" maxlength="20" style="flex:1;min-width:0;">
              <button class="btn btn-xs primary" type="submit">Add</button>
            </form>` : ''}
          <div class="counter-grid ${rowSpan === 1 ? 'compact' : ''}">
            ${counters.map((c) => {
              const col = safeHex(c.color, '#38bdf8');
              return `
              <div class="counter-card" style="border-color:${col}55;">
                <div class="kv-row" style="width:100%;">
                  <span class="ct-label">${esc(c.icon)} ${esc(c.label)}</span>
                  <span style="display:flex;gap:3px;flex-shrink:0;">
                    <button class="btn btn-xs" data-ct-reset="${esc(c.id)}" title="Reset to 0">↺</button>
                    ${counters.length > 1 ? `<button class="btn btn-xs danger" data-ct-del="${esc(c.id)}" title="Delete counter">✕</button>` : ''}
                  </span>
                </div>
                <div class="ct-val mono" style="color:${col};">${c.value}</div>
                <div class="ct-btns">
                  <button class="btn btn-xs" data-ct-step="${esc(c.id)}" data-delta="-${c.step || 1}">−</button>
                  <button class="btn btn-xs primary" data-ct-step="${esc(c.id)}" data-delta="${c.step || 1}">+</button>
                </div>
              </div>`;
            }).join('')}
          </div>
        </div>`;
    }

    case 'desk-arcade': {
      const tabs = [['decide', 'Decide'], ['reflex', 'Reflex'], ['breaker', 'Breaker']];
      let body = '';
      if (local.arcadeTab === 'reflex') {
        const best = desk.arcade?.reflexBestMs;
        const msg = local.reflexPhase === 'wait' ? 'Wait for green…'
          : local.reflexPhase === 'go' ? 'TAP NOW!'
          : local.reflexPhase === 'early' ? 'Too soon! Tap to retry.'
          : local.reflexPhase === 'result' ? `${local.reflexMs} ms — Tap to go again`
          : 'Tap to test your reaction time';
        body = `
          <button class="reflex-pad ${local.reflexPhase}" data-reflex-tap="1">
            <span class="reflex-msg">${msg}</span>
            <span class="sub-num mono">${best == null ? 'No best yet' : `Best: ${best} ms`}</span>
          </button>`;
      } else if (local.arcadeTab === 'breaker') {
        body = `
          <div class="kv-row sub-num" style="font-size:11px;">
            <span data-brk-hud>Score ${breaker.score} · Lives ${breaker.lives}</span>
            <span class="mono">Best ${desk.arcade?.breakerBest || 0}</span>
            <button class="btn btn-xs primary" data-brk-start="1">${breaker.status === 'play' ? 'Restart' : 'Play'}</button>
          </div>
          <canvas data-breaker-canvas="1" class="breaker-canvas"></canvas>`;
      } else {
        body = `
          <div class="decide-row">
            <button class="coin-btn ${local.coinSpinning ? 'spin' : ''}" data-flip-coin="1">
              <span>${esc(local.coinResult)}</span><small>Flip coin</small>
            </button>
            <div class="dice-box">
              <div class="dice-readout mono">${esc(local.diceResult)}</div>
              <div class="chip-bar" style="justify-content:center;">
                ${['d6', '2d6', 'd20', 'd100'].map((d) => `<button class="btn btn-xs" data-roll="${d}">${d}</button>`).join('')}
              </div>
            </div>
          </div>
          <div class="inline-form">
            <input class="input-sm" data-pick-input="1" value="${esc(local.pickItems)}" placeholder="Comma-separated choices…" style="flex:1;min-width:0;">
            <button class="btn btn-xs primary" data-pick-go="1">Pick</button>
          </div>
          ${local.pickResult ? `<div class="chip" style="justify-content:center;font-weight:700;color:var(--accent);">${esc(local.pickResult)}</div>` : ''}`;
      }
      return `${tileHdr('Desk Toys', `<div class="mini-tabs">${tabs.map(([k, l]) => `<button class="btn btn-xs ${local.arcadeTab === k ? 'active' : ''}" data-arc-tab="${k}">${l}</button>`).join('')}</div>`)}<div class="tile-body">${body}</div>`;
    }

    case 'ambient-canvas':
      return `
        ${tileHdr('Ambient Art', `<button class="btn btn-xs primary" data-ambient-full="1">⛶ Full screen</button>`)}
        <div class="tile-body" style="gap:6px;">
          <div class="chip-bar">${AMBIENT_SCENES.map((sc) => `<button class="btn btn-xs ${ambientArt.scene === sc.id ? 'active' : ''}" data-amb-scene="${sc.id}">${sc.label}</button>`).join('')}</div>
          <canvas data-ambient-canvas="1" class="ambient-tile-canvas"></canvas>
        </div>`;

    default:
      return null;
  }
}

export function bindDeskHandlers({ api, toast, getSnapshot, setDesk, renderGrid, renderTile, openAmbientFullscreen }) {
  const on = (sel, ev, fn) => document.querySelectorAll(sel).forEach((el) => {
    el[ev] = async (e) => {
      try { await fn(el, e); } catch (err) { toast(err.message); }
    };
  });
  const callDesk = async (url, body, widget) => {
    const snap = await api('POST', url, body);
    setDesk(snap);
    if (widget) renderTile(widget);
    else renderGrid();
  };

  on('[data-clock-cycle]', 'onclick', () => {
    local.clockMode = CLOCK_MODES[(CLOCK_MODES.indexOf(local.clockMode) + 1) % CLOCK_MODES.length];
    try { localStorage.setItem('edgeStudio.clockMode', local.clockMode); } catch {}
    renderTile('big-clock');
  });

  // Agenda / reminders
  document.querySelectorAll('[data-ev-form]').forEach((form) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const summary = form.summary.value.trim();
      if (!summary) return;
      await callDesk('/api/desk/events', { action: 'add', summary, time: form.time.value }, 'ics-calendar');
      toast('Reminder added');
    };
  });
  on('[data-ev-del]', 'onclick', (b) => {
    if (!confirmTap(b, '?')) return;
    return callDesk('/api/desk/events', { action: 'delete', id: b.dataset.evDel }, 'ics-calendar');
  });

  // Tasks & Habits
  document.querySelectorAll('[data-todo-form]').forEach((form) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const text = form.text.value.trim();
      if (!text) return;
      await callDesk('/api/desk/todos', { action: 'add', text }, 'todo-checklist');
    };
  });
  on('[data-todo-tog]', 'onchange', (c) => callDesk('/api/desk/todos', { action: 'toggle', id: c.dataset.todoTog }, 'todo-checklist'));
  on('[data-todo-pin]', 'onclick', (b) => callDesk('/api/desk/todos', { action: 'pin', id: b.dataset.todoPin }, 'todo-checklist'));
  on('[data-todo-del]', 'onclick', (b) => {
    if (!confirmTap(b, '?')) return;
    return callDesk('/api/desk/todos', { action: 'delete', id: b.dataset.todoDel }, 'todo-checklist');
  });
  on('[data-todo-clear]', 'onclick', (b) => {
    if (!confirmTap(b, 'Sure?')) return;
    return callDesk('/api/desk/todos', { action: 'clear-done' }, 'todo-checklist');
  });
  document.querySelectorAll('[data-habit-inc]').forEach((b) => {
    b.onclick = () => callDesk('/api/desk/habits', { action: 'increment', id: b.dataset.habitInc, delta: 1 }, 'todo-checklist').catch((e) => toast(e.message));
    b.oncontextmenu = (e) => {
      e.preventDefault();
      callDesk('/api/desk/habits', { action: 'reset', id: b.dataset.habitReset }, 'todo-checklist').catch((err) => toast(err.message));
    };
  });

  // Chrono
  on('[data-chrono-tab]', 'onclick', (b) => { local.chronoTab = b.dataset.chronoTab; renderTile('chrono-timers'); });
  on('[data-sw-act]', 'onclick', (b) => {
    const act = b.dataset.swAct;
    if (act === 'toggle') {
      if (local.swRunning) {
        local.swAccumMs += Date.now() - local.swStartedAt;
        local.swRunning = false;
      } else {
        local.swStartedAt = Date.now();
        local.swRunning = true;
      }
    } else if (act === 'lap') {
      const cur = local.swAccumMs + (local.swRunning ? Date.now() - local.swStartedAt : 0);
      if (cur > 0) local.swLaps.push(cur);
    } else {
      local.swRunning = false;
      local.swAccumMs = 0;
      local.swLaps = [];
    }
    renderTile('chrono-timers');
  });
  on('[data-pomo-act]', 'onclick', (b) => {
    const act = b.dataset.pomoAct;
    if (act === 'toggle') local.pomoRunning = !local.pomoRunning;
    else if (act === 'skip') {
      local.pomoRunning = false;
      local.pomoPhase = local.pomoPhase === 'focus' ? 'break' : 'focus';
      local.pomoRemainingSec = (local.pomoPhase === 'focus' ? 25 : 5) * 60;
    } else {
      local.pomoRunning = false;
      local.pomoRemainingSec = (local.pomoPhase === 'focus' ? 25 : 5) * 60;
    }
    renderTile('chrono-timers');
  });
  on('[data-tmr-add]', 'onclick', (b) => {
    if (local.timers.length >= 4) return toast('Max 4 timers at once');
    const sec = Math.max(10, Math.round(Number(b.dataset.tmrAdd) * 60));
    local.timers.push({ id: `tm-${Date.now()}`, label: b.dataset.tmrLbl, totalSec: sec, remainingSec: sec, running: true });
    renderTile('chrono-timers');
  });
  document.querySelectorAll('[data-tmr-form]').forEach((form) => {
    form.onsubmit = (e) => {
      e.preventDefault();
      if (local.timers.length >= 4) return toast('Max 4 timers at once');
      const mins = Math.max(0.5, Number(form.mins.value) || 5);
      const sec = Math.round(mins * 60);
      const label = form.label.value.trim() || `${mins}m timer`;
      local.timers.push({ id: `tm-${Date.now()}`, label, totalSec: sec, remainingSec: sec, running: true });
      renderTile('chrono-timers');
    };
  });
  on('[data-tmr-tog]', 'onclick', (b) => {
    const t = local.timers.find((x) => x.id === b.dataset.tmrTog);
    if (t) t.running = !t.running;
    renderTile('chrono-timers');
  });
  on('[data-tmr-del]', 'onclick', (b) => {
    local.timers = local.timers.filter((x) => x.id !== b.dataset.tmrDel);
    renderTile('chrono-timers');
  });

  // World clocks slider
  document.querySelectorAll('[data-wc-slider]').forEach((inp) => {
    inp.oninput = () => {
      local.worldOffsetHours = Number(inp.value);
      const tile = inp.closest('.tile');
      const offEl = tile?.querySelector('[data-wc-off]');
      if (offEl) offEl.textContent = `${local.worldOffsetHours > 0 ? '+' : ''}${local.worldOffsetHours}h`;
      const meta = tile?.querySelector('.tile-meta .mono');
      if (meta) meta.textContent = local.worldOffsetHours === 0 ? 'Now' : `${local.worldOffsetHours > 0 ? '+' : ''}${local.worldOffsetHours}h from now`;
      const s = getSnapshot();
      const targetDate = new Date(Date.now() + local.worldOffsetHours * 3600000);
      const zones = s?.uiState?.integrations?.worldClocks || ['America/Los_Angeles', 'America/New_York', 'Europe/London', 'Asia/Tokyo'];
      const lp = getZoneParts(targetDate, undefined);
      const list = tile?.querySelector('[data-wc-list]');
      if (list) {
        list.innerHTML = `<div class="wc-row is-local"><span class="wc-city">Local</span><span class="wc-badge ${lp.status}">${lp.statusLabel}</span><span class="mono wc-time">${esc(lp.wk)} ${esc(lp.time)}</span></div>`
          + zones.slice(0, 6).map((z) => {
            let parts = { time: '—', wk: '', status: 'night', statusLabel: '—' };
            try { parts = getZoneParts(targetDate, z); } catch {}
            return `<div class="wc-row"><span class="wc-city">${esc(z.split('/').pop().replaceAll('_', ' '))}</span><span class="wc-badge ${parts.status}">${parts.statusLabel}</span><span class="mono wc-time">${esc(parts.wk)} ${esc(parts.time)}</span></div>`;
          }).join('');
      }
    };
  });
  on('[data-wc-reset]', 'onclick', () => { local.worldOffsetHours = 0; renderTile('world-clocks-planner'); });

  // Snippets
  on('[data-snip-cat]', 'onclick', (b) => { local.snipCategory = b.dataset.snipCat; renderTile('clipboard-snippets'); });
  on('[data-snip-add-tog]', 'onclick', () => { local.snipAdding = !local.snipAdding; renderTile('clipboard-snippets'); });
  document.querySelectorAll('[data-snip-form]').forEach((form) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const label = form.label.value.trim();
      const text = form.text.value;
      if (!label || !text) return toast('Enter a name and text');
      local.snipAdding = false;
      await callDesk('/api/desk/snippets', { action: 'add', label, text, category: form.category.value }, 'clipboard-snippets');
      toast('Snippet saved');
    };
  });
  on('[data-snip-copy]', 'onclick', async (b) => {
    const sn = (getSnapshot()?.desk?.snippets || []).find((x) => x.id === b.dataset.snipCopy);
    if (!sn) return;
    try { await navigator.clipboard?.writeText(sn.text); } catch {}
    await api('POST', '/api/desk/clipboard', { text: sn.text });
    local.copiedSnipId = sn.id;
    toast(`Copied "${sn.label}"`);
    renderTile('clipboard-snippets');
    setTimeout(() => { if (local.copiedSnipId === sn.id) { local.copiedSnipId = null; renderTile('clipboard-snippets'); } }, 1500);
  });
  on('[data-snip-del]', 'onclick', (b) => {
    if (!confirmTap(b, '?')) return;
    return callDesk('/api/desk/snippets', { action: 'delete', id: b.dataset.snipDel }, 'clipboard-snippets');
  });

  // Calculator & Converter
  on('[data-calc-tab]', 'onclick', (b) => { local.calcTab = b.dataset.calcTab; renderTile('quick-calc'); });
  on('[data-conv-kind]', 'onclick', (b) => { local.convKind = b.dataset.convKind; renderTile('quick-calc'); });
  document.querySelectorAll('[data-conv-input]').forEach((inp) => {
    inp.oninput = () => {
      local.convVal = inp.value;
      const pos = inp.selectionStart;
      const tileIdx = inp.closest('.tile')?.dataset.tileIdx;
      renderTile('quick-calc');
      const next = (tileIdx != null ? document.querySelector(`.tile[data-tile-idx="${tileIdx}"] [data-conv-input]`) : null) || document.querySelector('[data-conv-input]');
      if (next) { next.focus(); try { next.setSelectionRange(pos, pos); } catch {} }
    };
  });
  on('[data-calc-k]', 'onclick', (b) => {
    const k = b.dataset.calcK;
    if (k === 'C') { local.calcExpr = ''; local.calcResult = '0'; }
    else if (k === '⌫') { local.calcExpr = local.calcExpr.slice(0, -1); }
    else if (k === '=') {
      try {
        const res = String(evaluateExpression(local.calcExpr));
        if (local.calcExpr) local.calcHistory.unshift(`${local.calcExpr} = ${res}`);
        local.calcHistory = local.calcHistory.slice(0, 3);
        local.calcResult = res;
        local.calcExpr = res;
      } catch (err) {
        local.calcResult = err.message;
      }
    } else {
      local.calcExpr += k;
      try { local.calcResult = String(evaluateExpression(local.calcExpr)); } catch {}
    }
    renderTile('quick-calc');
  });
  on('[data-calc-copy]', 'onclick', async () => {
    try { await navigator.clipboard?.writeText(local.calcResult); } catch {}
    await api('POST', '/api/desk/clipboard', { text: local.calcResult });
    toast(`Copied ${local.calcResult}`);
  });

  // Live Feeds
  on('[data-feed-tab]', 'onclick', async (b) => {
    local.feedTab = b.dataset.feedTab;
    local.rssEditing = false;
    await callDesk('/api/desk/feeds', { activeTab: local.feedTab }, 'live-feeds');
  });
  on('[data-rss-edit]', 'onclick', () => { local.rssEditing = !local.rssEditing; renderTile('live-feeds'); });
  on('[data-feed-refresh]', 'onclick', async () => {
    const tab = local.feedTab || getSnapshot()?.desk?.feedConfig?.activeTab || 'steam';
    await callDesk('/api/desk/feeds', { refresh: true, only: tab }, 'live-feeds');
    toast('Feed refreshed');
  });
  document.querySelectorAll('[data-rss-form]').forEach((form) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      local.rssEditing = false;
      await callDesk('/api/desk/feeds', { activeTab: 'rss', customRssUrl: form.url.value.trim(), refresh: true, only: 'rss' }, 'live-feeds');
      toast('RSS feed saved');
    };
  });
  on('[data-feed-open]', 'onclick', async (b) => {
    const url = b.dataset.feedOpen;
    if (!/^https?:\/\//i.test(url)) return;
    const out = await api('POST', '/api/macros/execute', { action: { type: 'url', url } });
    toast(out?.emulated ? 'Demo mode — would open on PC desktop' : 'Opened on main display');
  });

  // Focus Sounds & Soundpad
  on('[data-snd-tab]', 'onclick', (b) => { local.soundTab = b.dataset.sndTab; renderTile('soundpad-ambient'); });
  on('[data-snd-preset]', 'onclick', (b) => { soundEngine.applyPreset(b.dataset.sndPreset); renderTile('soundpad-ambient'); });
  document.querySelectorAll('[data-snd-layer]').forEach((inp) => {
    inp.oninput = () => {
      soundEngine.setLayer(inp.dataset.sndLayer, Number(inp.value));
      inp.nextElementSibling.textContent = inp.value;
    };
  });
  on('[data-snd-pad]', 'onclick', (b) => {
    soundEngine.playPad(b.dataset.sndPad);
    b.classList.add('pressed');
    setTimeout(() => b.classList.remove('pressed'), 160);
  });
  on('[data-snd-file]', 'onchange', (inp) => {
    const f = inp.files?.[0];
    if (f && soundEngine.loadCustomFile(f)) {
      toast(`Loaded "${f.name}"`);
      renderTile('soundpad-ambient');
    }
  });
  on('[data-snd-clip]', 'onclick', () => soundEngine.playCustomClip());

  // Counters
  on('[data-ct-add-tog]', 'onclick', () => { local.counterAdding = !local.counterAdding; renderTile('tally-counters'); });
  document.querySelectorAll('[data-ct-form]').forEach((form) => {
    form.onsubmit = async (e) => {
      e.preventDefault();
      const label = form.label.value.trim();
      if (!label) return;
      local.counterAdding = false;
      await callDesk('/api/desk/counters', { action: 'add', icon: form.icon.value || '⭐', label }, 'tally-counters');
      toast('Counter added');
    };
  });
  on('[data-ct-step]', 'onclick', (b) => callDesk('/api/desk/counters', { action: 'step', id: b.dataset.ctStep, delta: Number(b.dataset.delta) }, 'tally-counters'));
  on('[data-ct-reset]', 'onclick', (b) => {
    if (!confirmTap(b, '?')) return;
    return callDesk('/api/desk/counters', { action: 'reset', id: b.dataset.ctReset }, 'tally-counters');
  });
  on('[data-ct-del]', 'onclick', async (b) => {
    if (!confirmTap(b, '?')) return;
    await callDesk('/api/desk/counters', { action: 'delete', id: b.dataset.ctDel }, 'tally-counters');
    toast('Counter deleted');
  });

  // Desk Toys & Arcade
  on('[data-arc-tab]', 'onclick', (b) => {
    local.arcadeTab = b.dataset.arcTab;
    renderTile('desk-arcade');
  });
  on('[data-flip-coin]', 'onclick', () => {
    local.coinSpinning = true;
    renderTile('desk-arcade');
    setTimeout(() => {
      local.coinSpinning = false;
      local.coinResult = Math.random() < 0.5 ? 'HEADS' : 'TAILS';
      soundEngine.playPad('coin');
      renderTile('desk-arcade');
    }, 320);
  });
  on('[data-roll]', 'onclick', (b) => {
    const d = b.dataset.roll;
    const roll = (sides) => 1 + Math.floor(Math.random() * sides);
    if (d === '2d6') { const a = roll(6), c = roll(6); local.diceResult = `${a} + ${c} = ${a + c}`; }
    else local.diceResult = `${d}: ${roll(Number(d.slice(1)))}`;
    renderTile('desk-arcade');
  });
  document.querySelectorAll('[data-pick-input]').forEach((inp) => {
    inp.onchange = () => {
      local.pickItems = inp.value;
      try { localStorage.setItem('edgeStudio.pickItems', local.pickItems); } catch {}
    };
  });
  on('[data-pick-go]', 'onclick', (b) => {
    const inp = b.closest('.tile')?.querySelector('[data-pick-input]') || document.querySelector('[data-pick-input]');
    if (inp) local.pickItems = inp.value;
    const items = local.pickItems.split(',').map((x) => x.trim()).filter(Boolean);
    if (!items.length) return toast('Add at least one choice');
    local.pickResult = items[Math.floor(Math.random() * items.length)];
    renderTile('desk-arcade');
  });
  on('[data-reflex-tap]', 'onclick', async () => {
    if (local.reflexPhase === 'wait') {
      clearTimeout(local.reflexTimer);
      local.reflexPhase = 'early';
      soundEngine.playPad('buzzer');
      renderTile('desk-arcade');
      return;
    }
    if (local.reflexPhase === 'go') {
      local.reflexMs = Math.round(performance.now() - local.reflexStartAt);
      local.reflexPhase = 'result';
      soundEngine.playPad('success');
      if (local.reflexMs >= 80 && local.reflexMs < 5000) {
        const snap = await api('POST', '/api/desk/scores', { game: 'reflex', score: local.reflexMs });
        setDesk(snap);
      }
      renderTile('desk-arcade');
      return;
    }
    local.reflexPhase = 'wait';
    renderTile('desk-arcade');
    local.reflexTimer = setTimeout(() => {
      local.reflexPhase = 'go';
      local.reflexStartAt = performance.now();
      renderTile('desk-arcade');
    }, 1200 + Math.random() * 2300);
  });
  on('[data-brk-start]', 'onclick', () => {
    resetBreaker(true);
    renderTile('desk-arcade');
  });

  // Ambient Art
  on('[data-amb-scene]', 'onclick', (b) => {
    ambientArt.setScene(b.dataset.ambScene);
    renderTile('ambient-canvas');
  });
  on('[data-ambient-full]', 'onclick', () => openAmbientFullscreen?.());
}

export function tickDeskWidgets({ api, setDesk, toast, renderTile }) {
  const now = new Date();
  const bigStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  document.querySelectorAll('[data-clock-big]').forEach((el) => { el.textContent = bigStr; });
  const fhNodes = document.querySelectorAll('[data-flip-h]');
  if (fhNodes.length) {
    const hh = String(now.getHours() % 12 || 12).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = String(now.getSeconds()).padStart(2, '0');
    const ap = now.getHours() >= 12 ? 'PM' : 'AM';
    fhNodes.forEach((el) => { el.textContent = hh; });
    document.querySelectorAll('[data-flip-m]').forEach((el) => { el.textContent = mm; });
    document.querySelectorAll('[data-flip-s]').forEach((el) => { el.textContent = ss; });
    document.querySelectorAll('[data-flip-ap]').forEach((el) => { el.textContent = ap; });
  }
  const dayBars = document.querySelectorAll('[data-day-bar]');
  if (dayBars.length) {
    const pct = (((now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds()) / 86400) * 100).toFixed(1);
    dayBars.forEach((el) => { el.style.width = `${pct}%`; });
    document.querySelectorAll('[data-day-pct]').forEach((el) => { el.textContent = `${pct}% of day elapsed`; });
  }

  let finishedTimer = null;
  for (const tm of local.timers) {
    if (!tm.running || tm.remainingSec <= 0) continue;
    tm.remainingSec = Math.max(0, tm.remainingSec - 1);
    document.querySelectorAll(`[data-tmr-val="${tm.id}"]`).forEach((val) => { val.textContent = fmtMmSs(tm.remainingSec); });
    document.querySelectorAll(`[data-tmr-bar="${tm.id}"]`).forEach((bar) => { bar.style.width = `${(tm.remainingSec / tm.totalSec) * 100}%`; });
    if (tm.remainingSec === 0) finishedTimer = tm;
  }
  if (finishedTimer) {
    local.timers = local.timers.filter((x) => x.id !== finishedTimer.id);
    soundEngine.playPad('chime');
    toast(`⏰ ${finishedTimer.label} done`);
    renderTile('chrono-timers');
  }

  if (local.pomoRunning && local.pomoRemainingSec > 0) {
    local.pomoRemainingSec -= 1;
    document.querySelectorAll('[data-pomo-readout]').forEach((pr) => { pr.textContent = fmtMmSs(local.pomoRemainingSec); });
    if (local.pomoRemainingSec === 0) {
      soundEngine.playPad('success');
      if (local.pomoPhase === 'focus') {
        local.pomoCompleted += 1;
        local.pomoPhase = 'break';
        local.pomoRemainingSec = 5 * 60;
        toast('Pomodoro done — take a 5 min break');
        api('POST', '/api/desk/habits', { action: 'increment', id: 'hb-focus', delta: 1 }).then(setDesk).catch(() => {});
      } else {
        local.pomoPhase = 'focus';
        local.pomoRemainingSec = 25 * 60;
        toast('Break over — ready to focus');
      }
      local.pomoRunning = false;
      renderTile('chrono-timers');
    }
  }
}

function drawAnalogClock(canvas) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const size = Math.max(80, Math.min(canvas.clientWidth || 160, canvas.clientHeight || 160));
  const px = Math.floor(size * dpr);
  if (canvas.width !== px || canvas.height !== px) {
    canvas.width = px;
    canvas.height = px;
  }
  const ctx = canvas.getContext('2d');
  const fg = themeColors.text || '#eef2f7';
  const mu = themeColors.muted || '#8b98ae';
  const ac = themeColors.accent || '#f59e0b';
  const r = px * 0.44;
  ctx.clearRect(0, 0, px, px);
  ctx.save();
  ctx.translate(px / 2, px / 2);

  ctx.strokeStyle = mu;
  ctx.globalAlpha = 0.4;
  ctx.lineWidth = 2 * dpr;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.globalAlpha = 1;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2 - Math.PI / 2;
    const inner = i % 3 === 0 ? r * 0.78 : r * 0.87;
    ctx.strokeStyle = i % 3 === 0 ? fg : mu;
    ctx.lineWidth = (i % 3 === 0 ? 2.5 : 1.3) * dpr;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
    ctx.lineTo(Math.cos(a) * (r * 0.95), Math.sin(a) * (r * 0.95));
    ctx.stroke();
  }

  const now = new Date();
  const sec = now.getSeconds() + now.getMilliseconds() / 1000;
  const min = now.getMinutes() + sec / 60;
  const hr = (now.getHours() % 12) + min / 60;
  const hand = (angle, len, width, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width * dpr;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(angle) * len, Math.sin(angle) * len);
    ctx.stroke();
  };
  hand((hr / 12) * Math.PI * 2 - Math.PI / 2, r * 0.5, 4, fg);
  hand((min / 60) * Math.PI * 2 - Math.PI / 2, r * 0.72, 2.8, fg);
  hand((sec / 60) * Math.PI * 2 - Math.PI / 2, r * 0.82, 1.5, ac);
  ctx.fillStyle = ac;
  ctx.beginPath();
  ctx.arc(0, 0, 3.5 * dpr, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawBreaker(canvas, hooks) {
  if (!breaker._bound.has(canvas)) {
    breaker._bound.add(canvas);
    const move = (e) => {
      const r = canvas.getBoundingClientRect();
      if (!r.width) return;
      breaker.paddleX = Math.max(0.11, Math.min(0.89, (e.clientX - r.left) / r.width));
    };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerdown', (e) => {
      move(e);
      if (breaker.status !== 'play') resetBreaker(true);
    });
  }
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(160, Math.floor((canvas.clientWidth || 300) * dpr));
  const h = Math.max(90, Math.floor((canvas.clientHeight || 160) * dpr));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext('2d');
  const ac = themeColors.accent || '#f59e0b';
  const ac2 = themeColors.accent2 || '#38bdf8';
  const fg = themeColors.text || '#eef2f7';

  if (breaker.status === 'play') {
    breaker.bx += breaker.vx;
    breaker.by += breaker.vy;
    if (breaker.bx <= 0.02 || breaker.bx >= 0.98) breaker.vx *= -1;
    if (breaker.by <= 0.04) breaker.vy = Math.abs(breaker.vy);
    const pLeft = breaker.paddleX - 0.11;
    const pRight = breaker.paddleX + 0.11;
    if (breaker.by >= 0.87 && breaker.by <= 0.94 && breaker.vy > 0 && breaker.bx >= pLeft && breaker.bx <= pRight) {
      const hit = (breaker.bx - breaker.paddleX) / 0.11;
      breaker.vx = hit * 0.014;
      breaker.vy = -Math.max(0.01, Math.abs(breaker.vy));
    }
    for (const br of breaker.bricks) {
      if (!br.alive) continue;
      const x0 = 0.04 + br.c * 0.116;
      const y0 = 0.1 + br.r * 0.11;
      if (breaker.bx >= x0 && breaker.bx <= x0 + 0.106 && breaker.by >= y0 && breaker.by <= y0 + 0.085) {
        br.alive = false;
        breaker.vy *= -1;
        breaker.score += 10;
        soundEngine.playPad('coin');
        document.querySelectorAll('[data-brk-hud]').forEach((hud) => { hud.textContent = `Score ${breaker.score} · Lives ${breaker.lives}`; });
        break;
      }
    }
    if (breaker.bricks.every((b) => !b.alive)) {
      breaker.status = 'won';
      soundEngine.playPad('success');
      hooks?.onBreakerEnd?.(breaker.score);
    } else if (breaker.by > 1.02) {
      breaker.lives -= 1;
      if (breaker.lives <= 0) {
        breaker.status = 'over';
        soundEngine.playPad('buzzer');
        hooks?.onBreakerEnd?.(breaker.score);
      } else {
        breaker.bx = 0.5;
        breaker.by = 0.72;
        breaker.vy = -0.011;
      }
      document.querySelectorAll('[data-brk-hud]').forEach((hud) => { hud.textContent = `Score ${breaker.score} · Lives ${breaker.lives}`; });
    }
  }

  ctx.fillStyle = '#070b12';
  ctx.fillRect(0, 0, w, h);
  for (const br of breaker.bricks) {
    if (!br.alive) continue;
    ctx.fillStyle = br.r % 2 === 0 ? ac : ac2;
    ctx.globalAlpha = 0.9 - br.r * 0.12;
    ctx.fillRect((0.04 + br.c * 0.116) * w, (0.1 + br.r * 0.11) * h, 0.104 * w, 0.08 * h);
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = fg;
  ctx.fillRect((breaker.paddleX - 0.11) * w, 0.9 * h, 0.22 * w, 0.045 * h);
  ctx.fillStyle = ac;
  ctx.beginPath();
  ctx.arc(breaker.bx * w, breaker.by * h, Math.max(4, h * 0.032), 0, Math.PI * 2);
  ctx.fill();

  if (breaker.status !== 'play') {
    ctx.fillStyle = 'rgba(7,11,18,0.55)';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = fg;
    ctx.font = `700 ${Math.round(13 * dpr)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    const msg = breaker.status === 'won' ? `You cleared it! Score ${breaker.score}`
      : breaker.status === 'over' ? `Game over · Score ${breaker.score}`
      : 'Tap or drag paddle to play';
    ctx.fillText(msg, w / 2, h * 0.62);
  }
}

export function deskNeedsAnim() {
  return Boolean(
    (local.swRunning && document.querySelector('[data-sw-readout]'))
    || document.querySelector('[data-analog-clock], [data-ambient-canvas], [data-breaker-canvas]')
  );
}

export function drawDeskCanvases(nowSec, hooks) {
  if (local.swRunning) {
    const swTxt = fmtStopwatch(local.swAccumMs + (Date.now() - local.swStartedAt));
    document.querySelectorAll('[data-sw-readout]').forEach((sw) => { sw.textContent = swTxt; });
  }
  document.querySelectorAll('[data-analog-clock]').forEach((analog) => drawAnalogClock(analog));
  document.querySelectorAll('[data-ambient-canvas]').forEach((ambTile) => ambientArt.draw(ambTile, nowSec));
  const ambFull = document.getElementById('ambientFullscreenCanvas');
  if (ambFull && !ambFull.closest('.hidden')) ambientArt.draw(ambFull, nowSec);
  document.querySelectorAll('[data-breaker-canvas]').forEach((brk) => drawBreaker(brk, hooks));
}
