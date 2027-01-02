/**
 * v1.3 widgets: Photo Frame, Countdowns, Break Buddy (wellness reminders + breathing),
 * and Crypto Ticker. Same contract as desk-widgets.mjs:
 *   renderExtraWidget(id, rowSpan, snapshot) → markup string, or null if not ours
 *   bindExtraHandlers(ctx), tickExtraWidgets(ctx) once per second, drawExtraCanvases(nowSec) per frame.
 */
import { soundEngine } from './sound-engine.mjs';
import { esc, tileHdr, emptyState, fmtMmSs, fmtUsd, daysUntil, themeColors, safeHex, confirmTap } from './ui-common.mjs';

export const EXTRA_SYNC_WIDGETS = new Set(['countdowns', 'market-ticker']);

const PHOTO_INTERVALS = [10, 30, 60, 300];

/* Break Buddy reminders. `habit` links "Done" to the matching daily habit counter. */
const BREAK_KINDS = [
  { id: 'eyes', icon: '👀', label: 'Eye break', tip: 'Look at something 20 ft away for 20 seconds.', defaultMin: 20, habit: null },
  { id: 'stretch', icon: '🧍', label: 'Stretch', tip: 'Stand up, roll your shoulders, stretch your back.', defaultMin: 50, habit: 'hb-stretch' },
  { id: 'water', icon: '💧', label: 'Water', tip: 'Have a glass of water.', defaultMin: 60, habit: 'hb-water' },
];
const BREATH_PATTERNS = {
  box: { label: 'Box 4-4-4-4', phases: [['Breathe in', 4], ['Hold', 4], ['Breathe out', 4], ['Hold', 4]] },
  calm: { label: 'Calm 4-7-8', phases: [['Breathe in', 4], ['Hold', 7], ['Breathe out', 8]] },
  easy: { label: 'Easy 5-5', phases: [['Breathe in', 5], ['Breathe out', 5]] },
};

const local = {
  photoIdx: 0,
  photoInterval: 30,
  photoPaused: false,
  photoShuffle: false,
  photoElapsed: 0,
  cdAdding: false,
  breakTab: 'remind',
  breaks: Object.fromEntries(BREAK_KINDS.map((k) => [k.id, { on: k.id !== 'water', everyMin: k.defaultMin, leftSec: k.defaultMin * 60, due: false }])),
  breathPattern: 'box',
  breathRunning: false,
  breathStart: 0,
  breathCycles: 0,
  marketEditing: false,
};

function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem('edgeStudio.extras.v1') || '{}');
    if (PHOTO_INTERVALS.includes(p.photoInterval)) local.photoInterval = p.photoInterval;
    local.photoShuffle = Boolean(p.photoShuffle);
    if (BREATH_PATTERNS[p.breathPattern]) local.breathPattern = p.breathPattern;
    for (const k of BREAK_KINDS) {
      const saved = p.breaks?.[k.id];
      if (!saved) continue;
      const b = local.breaks[k.id];
      b.on = Boolean(saved.on);
      if ([10, 15, 20, 30, 45, 50, 60, 90, 120].includes(saved.everyMin)) b.everyMin = saved.everyMin;
      b.leftSec = b.everyMin * 60;
    }
  } catch {}
}
function savePrefs() {
  try {
    localStorage.setItem('edgeStudio.extras.v1', JSON.stringify({
      photoInterval: local.photoInterval,
      photoShuffle: local.photoShuffle,
      breathPattern: local.breathPattern,
      breaks: Object.fromEntries(Object.entries(local.breaks).map(([id, b]) => [id, { on: b.on, everyMin: b.everyMin }])),
    }));
  } catch {}
}
loadPrefs();

const photoUrl = (name) => `/photos/${encodeURIComponent(name)}`;

function nextPhotoIndex(count, dir = 1) {
  if (count <= 1) return 0;
  if (local.photoShuffle && dir > 0) {
    let n = local.photoIdx;
    while (n === local.photoIdx) n = Math.floor(Math.random() * count);
    return n;
  }
  return (local.photoIdx + dir + count) % count;
}

function countdownPhrase(days) {
  if (days === null) return '';
  if (days === 0) return 'Today!';
  if (days === 1) return 'Tomorrow';
  if (days > 1) return `${days} days`;
  return days === -1 ? 'Yesterday' : `${-days} days ago`;
}

function agoLabel(iso) {
  if (!iso) return '';
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (!Number.isFinite(min)) return '';
  return min < 1 ? 'just now' : min < 60 ? `${min}m ago` : `${Math.round(min / 60)}h ago`;
}

export function renderExtraWidget(widgetId, rowSpan, s) {
  const desk = s.desk || {};
  switch (widgetId) {
    case 'photo-frame': {
      const photos = s.photos || [];
      if (!photos.length) {
        return `${tileHdr('Photo Frame')}<div class="tile-body">${emptyState('Add pictures in <b>Control Center → Widgets → Photos</b>. They play here as a slideshow.')}</div>`;
      }
      if (local.photoIdx >= photos.length) local.photoIdx = 0;
      const cur = photos[local.photoIdx];
      return `
        ${tileHdr('Photo Frame', `<span class="mono">${local.photoIdx + 1}/${photos.length}</span>`)}
        <div class="tile-body pf-body">
          <div class="pf-stage" data-pf-stage>
            <img class="pf-img" data-pf-img src="${photoUrl(cur.name)}" alt="${esc(cur.name)}" draggable="false">
            <div class="pf-controls">
              <button class="btn btn-xs" data-pf="prev" title="Previous">◀</button>
              <button class="btn btn-xs" data-pf="pause" title="Pause/Play">${local.photoPaused ? '▶' : '⏸'}</button>
              <button class="btn btn-xs" data-pf="next" title="Next">▶</button>
              <button class="btn btn-xs ${local.photoShuffle ? 'active' : ''}" data-pf="shuffle" title="Shuffle">🔀</button>
              <button class="btn btn-xs" data-pf="interval" title="Change speed">${local.photoInterval >= 60 ? `${local.photoInterval / 60}m` : `${local.photoInterval}s`}</button>
            </div>
          </div>
        </div>`;
    }

    case 'countdowns': {
      const items = (desk.countdowns || [])
        .map((c) => ({ ...c, days: daysUntil(c.date) }))
        .filter((c) => c.days !== null && c.days >= -1)
        .sort((a, b) => a.days - b.days);
      const head = items[0];
      const rest = items.slice(1, rowSpan > 1 ? 7 : 3);
      const form = local.cdAdding ? `
        <div class="cd-form">
          <input class="input-sm" data-cd-label placeholder="What's coming up?" maxlength="28">
          <input class="input-sm" type="date" data-cd-date>
          <button class="btn btn-xs primary" data-cd-save="1">Add</button>
        </div>` : '';
      return `
        ${tileHdr('Countdowns', `<button class="btn btn-xs" data-cd-toggle="1">${local.cdAdding ? 'Close' : '+ Add'}</button>`)}
        <div class="tile-body cd-body">
          ${form}
          ${head ? `<div class="cd-hero">
              <span class="cd-ico">${esc(head.icon)}</span>
              <span class="cd-days">${head.days <= 0 ? '🎉' : head.days}</span>
              <span class="cd-meta"><strong>${esc(head.label)}</strong><span class="sub-num">${head.days > 1 ? 'days to go' : esc(countdownPhrase(head.days))} · ${new Date(`${head.date}T12:00`).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}</span></span>
              <button class="btn btn-xs cd-del" data-cd-del="${esc(head.id)}" title="Remove">✕</button>
            </div>` : (local.cdAdding ? '' : emptyState('Count down to launches, trips, birthdays — tap + Add.'))}
          ${rest.length ? `<div class="cd-chips">${rest.map((c) => `<span class="chip cd-chip"><span>${esc(c.icon)} ${esc(c.label)}</span><strong>${esc(countdownPhrase(c.days))}</strong><button class="cd-x" data-cd-del="${esc(c.id)}" title="Remove">✕</button></span>`).join('')}</div>` : ''}
        </div>`;
    }

    case 'break-buddy': {
      const tabs = [['remind', 'Reminders'], ['breathe', 'Breathe']];
      const tabBar = `<div class="mini-tabs">${tabs.map(([k, l]) => `<button class="btn btn-xs ${local.breakTab === k ? 'active' : ''}" data-bb-tab="${k}">${l}</button>`).join('')}</div>`;
      if (local.breakTab === 'breathe') {
        const pat = BREATH_PATTERNS[local.breathPattern];
        return `
          ${tileHdr('Break Buddy', tabBar)}
          <div class="tile-body bb-breathe">
            <canvas class="bb-canvas" data-breath-canvas></canvas>
            <div class="bb-side">
              <div class="bb-phase" data-breath-phase>${local.breathRunning ? '' : 'Ready'}</div>
              <div class="sub-num" data-breath-cycles>${local.breathCycles ? `${local.breathCycles} cycle${local.breathCycles === 1 ? '' : 's'}` : pat.label}</div>
              <div class="bb-pats">${Object.entries(BREATH_PATTERNS).map(([k, p]) => `<button class="btn btn-xs ${local.breathPattern === k ? 'active' : ''}" data-breath-pat="${k}">${esc(p.label)}</button>`).join('')}</div>
              <button class="btn primary btn-xs" data-breath-toggle="1">${local.breathRunning ? 'Stop' : 'Start'}</button>
            </div>
          </div>`;
      }
      const rows = BREAK_KINDS.map((k) => {
        const b = local.breaks[k.id];
        const pct = b.on ? Math.max(0, Math.min(100, (b.leftSec / (b.everyMin * 60)) * 100)) : 0;
        return `<div class="bb-row ${b.due ? 'due' : ''} ${b.on ? '' : 'off'}">
          <button class="bb-ico" data-bb-toggle="${k.id}" title="${b.on ? 'Turn off' : 'Turn on'}">${k.icon}</button>
          <div class="bb-info">
            <div class="kv-row"><strong>${esc(k.label)}</strong><span class="mono sub-num" data-bb-left="${k.id}">${b.on ? (b.due ? 'Now' : fmtMmSs(b.leftSec)) : 'Off'}</span></div>
            ${b.due ? `<div class="sub-num">${esc(k.tip)}</div>` : `<div class="bar"><i data-bb-bar="${k.id}" style="width:${pct}%"></i></div>`}
          </div>
          ${b.due
            ? `<button class="btn btn-xs primary" data-bb-done="${k.id}">Done</button><button class="btn btn-xs" data-bb-snooze="${k.id}">+5m</button>`
            : `<button class="btn btn-xs" data-bb-every="${k.id}" title="Change interval">${b.everyMin}m</button>`}
        </div>`;
      }).join('');
      return `${tileHdr('Break Buddy', tabBar)}<div class="tile-body bb-body">${rows}</div>`;
    }

    case 'market-ticker': {
      const mk = desk.markets || { items: [] };
      const items = (mk.items || []).slice(0, rowSpan > 1 ? 6 : 3);
      const coins = (desk.marketConfig?.coins || []).join(', ');
      const meta = `<span class="sub-num">${esc(agoLabel(mk.fetchedAt))}</span><button class="btn btn-xs" data-mk-edit="1" title="Choose coins">✎</button><button class="btn btn-xs" data-mk-refresh="1" title="Refresh">↻</button>`;
      const editor = local.marketEditing ? `
        <div class="cd-form">
          <input class="input-sm" data-mk-coins value="${esc(coins)}" placeholder="bitcoin, ethereum, solana">
          <button class="btn btn-xs primary" data-mk-save="1">Save</button>
        </div>
        <div class="sub-num">Use CoinGecko ids (the name in coingecko.com/en/coins/<b>bitcoin</b>). Up to 8.</div>` : '';
      const body = items.length
        ? `<div class="mk-list ${rowSpan > 1 ? '' : 'mk-row1'}">${items.map((c) => {
          const up = (c.changePct ?? 0) >= 0;
          return `<div class="mk-item">
              <div class="mk-top"><strong>${esc(c.symbol)}</strong><span class="mk-chg ${up ? 'up' : 'down'}">${c.changePct == null ? '' : `${up ? '▲' : '▼'} ${Math.abs(c.changePct).toFixed(2)}%`}</span></div>
              <div class="mk-price mono">${esc(fmtUsd(c.price))}</div>
              <canvas class="mk-spark" data-mk-spark="${esc(c.id)}" data-up="${up ? 1 : 0}"></canvas>
            </div>`;
        }).join('')}</div>`
        : emptyState(mk.error ? `Prices unavailable: ${esc(mk.error)}` : 'Loading prices…');
      return `${tileHdr('Crypto Ticker', meta)}<div class="tile-body">${editor}${body}${mk.error && items.length ? `<div class="sub-num">⚠ ${esc(mk.error)}</div>` : ''}</div>`;
    }

    default:
      return null;
  }
}

function showPhoto(photos, idx) {
  local.photoIdx = idx;
  local.photoElapsed = 0;
  const cur = photos[idx];
  if (!cur) return;
  document.querySelectorAll('[data-pf-img]').forEach((img) => {
    img.classList.add('pf-fade');
    setTimeout(() => {
      img.onload = () => img.classList.remove('pf-fade');
      img.onerror = () => img.classList.remove('pf-fade');
      img.src = photoUrl(cur.name);
      img.alt = cur.name;
    }, 350);
  });
  document.querySelectorAll('.tile[data-widget="photo-frame"] .tile-meta .mono').forEach((el) => { el.textContent = `${idx + 1}/${photos.length}`; });
}

export function bindExtraHandlers({ api, toast, getSnapshot, setDesk, renderTile }) {
  const on = (sel, fn) => document.querySelectorAll(sel).forEach((el) => {
    el.onclick = async (ev) => {
      ev.stopPropagation();
      try { await fn(el); } catch (e) { toast(e.message); }
    };
  });

  // Photo Frame
  on('[data-pf]', (btn) => {
    const photos = getSnapshot()?.photos || [];
    const act = btn.dataset.pf;
    if (act === 'prev') showPhoto(photos, nextPhotoIndex(photos.length, -1));
    else if (act === 'next') showPhoto(photos, nextPhotoIndex(photos.length, 1));
    else {
      if (act === 'pause') local.photoPaused = !local.photoPaused;
      if (act === 'shuffle') local.photoShuffle = !local.photoShuffle;
      if (act === 'interval') local.photoInterval = PHOTO_INTERVALS[(PHOTO_INTERVALS.indexOf(local.photoInterval) + 1) % PHOTO_INTERVALS.length];
      savePrefs();
      renderTile('photo-frame');
    }
  });

  // Countdowns
  on('[data-cd-toggle]', () => { local.cdAdding = !local.cdAdding; renderTile('countdowns'); });
  on('[data-cd-save]', async (btn) => {
    const host = btn.closest('.tile');
    const label = host.querySelector('[data-cd-label]')?.value.trim();
    const date = host.querySelector('[data-cd-date]')?.value;
    if (!label || !date) return toast('Add a name and a date');
    setDesk(await api('POST', '/api/desk/countdowns', { action: 'add', label, date }));
    local.cdAdding = false;
    renderTile('countdowns');
  });
  on('[data-cd-del]', async (btn) => {
    if (!confirmTap(btn, '?')) return;
    setDesk(await api('POST', '/api/desk/countdowns', { action: 'delete', id: btn.dataset.cdDel }));
    renderTile('countdowns');
  });

  // Break Buddy
  on('[data-bb-tab]', (btn) => { local.breakTab = btn.dataset.bbTab; renderTile('break-buddy'); });
  on('[data-bb-toggle]', (btn) => {
    const b = local.breaks[btn.dataset.bbToggle];
    b.on = !b.on;
    b.due = false;
    b.leftSec = b.everyMin * 60;
    savePrefs();
    renderTile('break-buddy');
  });
  on('[data-bb-every]', (btn) => {
    const b = local.breaks[btn.dataset.bbEvery];
    const steps = [10, 15, 20, 30, 45, 50, 60, 90, 120];
    b.everyMin = steps[(steps.indexOf(b.everyMin) + 1) % steps.length];
    b.leftSec = b.everyMin * 60;
    b.on = true;
    savePrefs();
    renderTile('break-buddy');
  });
  on('[data-bb-done]', async (btn) => {
    const kind = BREAK_KINDS.find((k) => k.id === btn.dataset.bbDone);
    const b = local.breaks[kind.id];
    b.due = false;
    b.leftSec = b.everyMin * 60;
    renderTile('break-buddy');
    if (kind.habit && (getSnapshot()?.desk?.habits || []).some((h) => h.id === kind.habit)) {
      setDesk(await api('POST', '/api/desk/habits', { action: 'increment', id: kind.habit, delta: 1 }));
      renderTile('todo-checklist');
    }
    toast(`Nice — ${kind.label.toLowerCase()} logged`);
  });
  on('[data-bb-snooze]', (btn) => {
    const b = local.breaks[btn.dataset.bbSnooze];
    b.due = false;
    b.leftSec = 5 * 60;
    renderTile('break-buddy');
  });
  on('[data-breath-pat]', (btn) => {
    local.breathPattern = btn.dataset.breathPat;
    local.breathCycles = 0;
    local.breathStart = performance.now();
    savePrefs();
    renderTile('break-buddy');
  });
  on('[data-breath-toggle]', () => {
    local.breathRunning = !local.breathRunning;
    local.breathStart = performance.now();
    local.breathCycles = 0;
    renderTile('break-buddy');
  });

  // Crypto Ticker
  on('[data-mk-edit]', () => { local.marketEditing = !local.marketEditing; renderTile('market-ticker'); });
  on('[data-mk-refresh]', async () => {
    toast('Refreshing prices…');
    setDesk(await api('POST', '/api/desk/markets', { refresh: true }));
    renderTile('market-ticker');
  });
  on('[data-mk-save]', async (btn) => {
    const coins = btn.closest('.tile').querySelector('[data-mk-coins]')?.value || '';
    setDesk(await api('POST', '/api/desk/markets', { coins }));
    local.marketEditing = false;
    renderTile('market-ticker');
  });
}

export function tickExtraWidgets({ getSnapshot, toast, renderTile }) {
  // Photo slideshow
  const photos = getSnapshot()?.photos || [];
  if (photos.length > 1 && !local.photoPaused && document.querySelector('[data-pf-img]')) {
    local.photoElapsed += 1;
    if (local.photoElapsed >= local.photoInterval) showPhoto(photos, nextPhotoIndex(photos.length, 1));
  }

  // Break reminders keep counting even when the tile isn't on screen
  let newlyDue = null;
  for (const k of BREAK_KINDS) {
    const b = local.breaks[k.id];
    if (!b.on || b.due) continue;
    b.leftSec = Math.max(0, b.leftSec - 1);
    document.querySelectorAll(`[data-bb-left="${k.id}"]`).forEach((left) => { left.textContent = fmtMmSs(b.leftSec); });
    document.querySelectorAll(`[data-bb-bar="${k.id}"]`).forEach((bar) => { bar.style.width = `${(b.leftSec / (b.everyMin * 60)) * 100}%`; });
    if (b.leftSec === 0) { b.due = true; newlyDue = k; }
  }
  if (newlyDue) {
    soundEngine.playPad('chime');
    toast(`${newlyDue.icon} ${newlyDue.label} time — ${newlyDue.tip}`, 6000);
    renderTile('break-buddy');
  }
}

function drawPriceSpark(canvas, values, up) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const r = canvas.getBoundingClientRect();
  const w = Math.max(40, Math.floor(r.width));
  const h = Math.max(14, Math.floor(r.height));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (!values || values.length < 2) return;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const color = up ? '#10b981' : '#f43f5e';
  ctx.beginPath();
  values.forEach((v, i) => {
    const x = (i / (values.length - 1)) * w;
    const y = h - 2 - ((v - min) / span) * (h - 4);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.globalAlpha = 0.14;
  ctx.fillStyle = color;
  ctx.fill();
  ctx.globalAlpha = 1;
}

/** Draws price sparklines and idle breathing circle once after each render (they don't animate). */
export function drawExtraStatic(getSnapshot) {
  const items = getSnapshot()?.desk?.markets?.items || [];
  document.querySelectorAll('[data-mk-spark]').forEach((cv) => {
    const c = items.find((x) => x.id === cv.dataset.mkSpark);
    if (c) drawPriceSpark(cv, c.spark, cv.dataset.up === '1');
  });
  if (!local.breathRunning && document.querySelector('[data-breath-canvas]')) {
    drawExtraCanvases(performance.now());
  }
}

export function extraNeedsAnim() {
  return Boolean(local.breathRunning && document.querySelector('[data-breath-canvas]'));
}

function drawBreath(canvas, now) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const r = canvas.getBoundingClientRect();
  const w = Math.max(60, Math.floor(r.width));
  const h = Math.max(60, Math.floor(r.height));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const accent = safeHex(themeColors.accent, '#f59e0b');
  const tile = canvas.closest('.tile') || document;
  const pat = BREATH_PATTERNS[local.breathPattern];
  const total = pat.phases.reduce((a, [, s]) => a + s, 0);
  let level = 0.35;
  let phaseLabel = 'Ready';
  let phaseLeft = 0;
  if (local.breathRunning) {
    const elapsed = (now - local.breathStart) / 1000;
    const cycles = Math.floor(elapsed / total);
    if (cycles !== local.breathCycles) {
      local.breathCycles = cycles;
    }
    const cycEl = tile.querySelector('[data-breath-cycles]');
    const cycTxt = local.breathCycles ? `${local.breathCycles} cycle${local.breathCycles === 1 ? '' : 's'}` : pat.label;
    if (cycEl && cycEl.textContent !== cycTxt) cycEl.textContent = cycTxt;
    let t = elapsed % total;
    let prevLevel = 0;
    for (const [label, secs] of pat.phases) {
      const target = label === 'Breathe in' ? 1 : label === 'Breathe out' ? 0 : prevLevel;
      if (t < secs) {
        const k = t / secs;
        const ease = 0.5 - Math.cos(Math.PI * k) / 2;
        level = prevLevel + (target - prevLevel) * ease;
        phaseLabel = label;
        phaseLeft = Math.ceil(secs - t);
        break;
      }
      t -= secs;
      prevLevel = target;
    }
  }
  const el = tile.querySelector('[data-breath-phase]');
  const txt = local.breathRunning ? `${phaseLabel} · ${phaseLeft}` : 'Ready';
  if (el && el.textContent !== txt) el.textContent = txt;

  const cx = w / 2;
  const cy = h / 2;
  const maxR = Math.min(w, h) / 2 - 4;
  const rad = maxR * (0.38 + 0.62 * level);
  const g = ctx.createRadialGradient(cx, cy, rad * 0.1, cx, cy, rad);
  g.addColorStop(0, `${accent}cc`);
  g.addColorStop(1, `${accent}14`);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = `${accent}55`;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
  ctx.stroke();
}

export function drawExtraCanvases(now) {
  document.querySelectorAll('[data-breath-canvas]').forEach((bc) => drawBreath(bc, now));
}
