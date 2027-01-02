/**
 * Small helpers shared by the dashboard (cockpit), desk widgets, and Control Center.
 * Keep this dependency-free: it is loaded directly by the browser as an ES module.
 */

const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** HTML-escape any value before putting it into markup. */
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ESC_MAP[c]);

/** Fixed-digit number, or an em dash when the value is missing. */
export const num = (v, digits = 0) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v).toFixed(digits) : '—');

/** Seconds → m:ss */
export const fmtTime = (sec) => {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  return `${m}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
};

/** Seconds → mm:ss (rounded up, never negative) */
export const fmtMmSs = (sec) => {
  const s = Math.max(0, Math.ceil(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** Standard tile header. `title` and `meta` are trusted markup (escape dynamic parts first). */
export function tileHdr(title, meta = '') {
  return `<div class="tile-hdr"><span class="tile-title">${title}</span>${meta ? `<span class="tile-meta">${meta}</span>` : ''}</div>`;
}

/** Centered hint text for widgets with nothing to show yet. */
export function emptyState(text) {
  return `<div class="empty-state">${text}</div>`;
}

/** Shows a short message in the page's #toast element. */
export function toast(msg, ms = 2600) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

/** JSON API call. Resolves with `data` from `{ ok, data }` responses; throws with the server's error text. */
export async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    const json = await res.json();
    if (!res.ok || json.ok === false) throw new Error(json.error || `HTTP ${res.status}`);
    return json.data ?? json;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/** Wraps an async handler so any error becomes a toast instead of an unhandled rejection. */
export const run = (fn) => async (...args) => {
  try {
    return await fn(...args);
  } catch (e) {
    toast(e.message);
    return undefined;
  }
};

/** Compact money formatting for tickers ($48.2K, $1,576, $0.0821). */
export function fmtUsd(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  if (n >= 100000) return `$${(n / 1000).toFixed(1)}K`;
  if (n >= 1000) return `$${n.toLocaleString('en-US', { maximumFractionDigits: 0 })}`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  return `$${n.toPrecision(3)}`;
}

/** Returns `v` when it is a `#rrggbb` colour, otherwise `fallback` (safe to append a 2-digit alpha). */
export function safeHex(v, fallback = '#f59e0b') {
  const s = String(v ?? '').trim();
  return /^#[0-9a-f]{6}$/i.test(s) ? s : fallback;
}

/**
 * Theme colours read once per theme change (reading computed styles every animation frame is costly).
 * Call `refreshThemeColors()` after the theme changes; canvases read `themeColors`.
 */
export const themeColors = { accent: '#f59e0b', accent2: '#38bdf8', text: '#e5e7eb', muted: '#94a3b8', card: '#111827' };
export function refreshThemeColors() {
  const cs = getComputedStyle(document.body);
  themeColors.accent = safeHex(cs.getPropertyValue('--accent'), '#f59e0b');
  themeColors.accent2 = safeHex(cs.getPropertyValue('--accent-2'), '#38bdf8');
  themeColors.text = cs.getPropertyValue('--text').trim() || '#e5e7eb';
  themeColors.muted = cs.getPropertyValue('--muted').trim() || '#94a3b8';
  themeColors.card = cs.getPropertyValue('--card').trim() || '#111827';
  themeColors.version = (themeColors.version || 0) + 1;
  return themeColors;
}

/**
 * Two-tap confirm for destructive buttons: the first tap turns the button into "Sure?" for 3 s,
 * the second tap (within that time) returns true. Fires a `confirm-armed` event on document so the
 * dashboard can pause background redraws while the user decides.
 */
export function confirmTap(btn, label = 'Sure?') {
  if (!btn) return true;
  if (btn.dataset.armed === '1') {
    clearTimeout(btn._confirmT);
    delete btn.dataset.armed;
    return true;
  }
  btn.dataset.armed = '1';
  btn.dataset.origText = btn.textContent;
  btn.textContent = label;
  btn.classList.add('armed');
  document.dispatchEvent(new CustomEvent('confirm-armed'));
  btn._confirmT = setTimeout(() => {
    delete btn.dataset.armed;
    btn.textContent = btn.dataset.origText ?? btn.textContent;
    btn.classList.remove('armed');
  }, 3000);
  return false;
}

/** Downloads a Blob as a file and frees its object URL afterwards. */
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/** Whole days from today until an ISO `YYYY-MM-DD` date (negative when past). */
export function daysUntil(isoDay, now = new Date()) {
  const target = new Date(`${isoDay}T00:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target - today) / 86400000);
}

/**
 * Throttles an async callback so at most one call is in flight and calls are spaced
 * at least `waitMs` apart, coalescing intermediate calls to the latest arguments.
 */
export function throttleAsync(fn, waitMs = 120) {
  let inFlight = false;
  let lastRunAt = 0;
  let timer = null;
  let pendingArgs = null;

  const flush = () => {
    timer = null;
    if (inFlight || pendingArgs === null) return;
    const elapsed = Date.now() - lastRunAt;
    if (elapsed < waitMs) {
      timer = setTimeout(flush, waitMs - elapsed);
      return;
    }
    const args = pendingArgs;
    pendingArgs = null;
    inFlight = true;
    lastRunAt = Date.now();
    Promise.resolve()
      .then(() => fn(...args))
      .catch(() => {})
      .finally(() => {
        inFlight = false;
        if (pendingArgs !== null) {
          const wait = Math.max(0, waitMs - (Date.now() - lastRunAt));
          timer = setTimeout(flush, wait);
        }
      });
  };

  return (...args) => {
    pendingArgs = args;
    if (inFlight || timer) return;
    const elapsed = Date.now() - lastRunAt;
    if (elapsed >= waitMs) flush();
    else timer = setTimeout(flush, waitMs - elapsed);
  };
}
