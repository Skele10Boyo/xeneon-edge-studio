import fs from 'node:fs';
import path from 'node:path';
import { InputError } from './errors.mjs';
import { writeJsonAtomic, readJsonSafe } from './json-store.mjs';

export function todayKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function describeAqi(usAqi) {
  const n = Number(usAqi);
  if (usAqi === null || usAqi === undefined || !Number.isFinite(n)) {
    return { label: 'Unavailable', level: 'muted' };
  }
  if (n <= 50) return { label: 'Good', level: 'ok' };
  if (n <= 100) return { label: 'Moderate', level: 'warn' };
  if (n <= 150) return { label: 'Sensitive groups', level: 'warn' };
  return { label: 'Unhealthy', level: 'crit' };
}

export async function fetchAirQuality(lat = 47.6062, lon = -122.3321, fetchImpl = fetch) {
  const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&current=us_aqi,european_aqi,pm2_5,pm10,uv_index`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(4500) });
  if (!res.ok) throw new Error(`Air Quality HTTP ${res.status}`);
  const data = await res.json();
  const c = data.current || {};
  const usAqi = c.us_aqi ?? null;
  return {
    usAqi: usAqi == null ? null : Math.round(Number(usAqi)),
    euAqi: c.european_aqi == null ? null : Math.round(Number(c.european_aqi)),
    pm25: c.pm2_5 == null ? null : Number(Number(c.pm2_5).toFixed(1)),
    pm10: c.pm10 == null ? null : Number(Number(c.pm10).toFixed(1)),
    uvIndex: c.uv_index == null ? null : Number(Number(c.uv_index).toFixed(1)),
    ...describeAqi(usAqi),
    fetchedAt: new Date().toISOString(),
  };
}

function fmtUsdCents(cents) {
  const n = Number(cents);
  if (!Number.isFinite(n)) return '$0.00';
  return `$${(n / 100).toFixed(2)}`;
}

export async function fetchSteamDeals(fetchImpl = fetch) {
  const res = await fetchImpl('https://store.steampowered.com/api/featuredcategories?cc=us&l=english', {
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) throw new Error(`Steam HTTP ${res.status}`);
  const data = await res.json();
  const items = data?.specials?.items || [];
  const seen = new Set();
  const out = [];
  for (const it of items) {
    const id = Number(it?.id);
    const discountPct = Number(it?.discount_percent || 0);
    if (!Number.isInteger(id) || id <= 0 || discountPct <= 0 || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      title: String(it.name || '').trim() || `App ${id}`,
      discountPct,
      finalPrice: fmtUsdCents(it.final_price),
      originalPrice: fmtUsdCents(it.original_price),
      url: `https://store.steampowered.com/app/${id}`,
      steamUri: `steam://store/${id}`,
    });
    if (out.length >= 12) break;
  }
  return out;
}

function safeHost(rawUrl) {
  try {
    return new URL(rawUrl).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

export async function fetchHackerNewsTop(fetchImpl = fetch) {
  const res = await fetchImpl('https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=12', {
    signal: AbortSignal.timeout(4500),
  });
  if (!res.ok) throw new Error(`HN HTTP ${res.status}`);
  const data = await res.json();
  return (data?.hits || []).slice(0, 12).map((h) => {
    const id = String(h.objectID || '');
    const raw = String(h.url || '').trim();
    const url = /^https?:\/\//i.test(raw) ? raw : `https://news.ycombinator.com/item?id=${encodeURIComponent(id)}`;
    return {
      id,
      title: String(h.title || '').trim() || 'Untitled story',
      points: Number(h.points || 0),
      comments: Number(h.num_comments || 0),
      url,
      host: safeHost(url),
    };
  });
}

function unwrapCdata(str) {
  return String(str || '').replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/i, '$1');
}

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'");
}

function cleanXmlText(raw) {
  const unwrapped = unwrapCdata(raw);
  const decoded = decodeXmlEntities(unwrapped);
  return decoded.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function extractTag(block, tagName) {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = block.match(re);
  return m ? m[1] : '';
}

function extractLink(block) {
  const atomAlt = block.match(/<link\b[^>]*\brel=["']alternate["'][^>]*\bhref=["']([^"']+)["'][^>]*\/?>/i);
  if (atomAlt) return decodeXmlEntities(unwrapCdata(atomAlt[1])).trim();
  const atomAny = block.match(/<link\b[^>]*\bhref=["']([^"']+)["'][^>]*\/?>/i);
  if (atomAny) return decodeXmlEntities(unwrapCdata(atomAny[1])).trim();
  return decodeXmlEntities(unwrapCdata(extractTag(block, 'link'))).trim();
}

export function parseRssOrAtom(xmlText, maxItems = 12) {
  const xml = String(xmlText || '');
  const rssBlocks = xml.match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
  const blocks = rssBlocks.length ? rssBlocks : (xml.match(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi) || []);
  const out = [];
  for (const block of blocks) {
    const title = cleanXmlText(extractTag(block, 'title')) || 'Untitled';
    const rawUrl = extractLink(block);
    if (!/^https?:\/\//i.test(rawUrl)) continue;
    const pub = cleanXmlText(extractTag(block, 'pubDate') || extractTag(block, 'published') || extractTag(block, 'updated'));
    out.push({
      title,
      url: rawUrl,
      host: safeHost(rawUrl),
      publishedAt: pub || null,
    });
    if (out.length >= maxItems) break;
  }
  return out;
}

async function readTextLimited(res, maxBytes = 2 * 1024 * 1024) {
  if (!res.body?.getReader) {
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('Feed response too large');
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
      throw new Error('Feed response too large');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function fetchCustomRss(url, fetchImpl = fetch) {
  const target = String(url || '').trim();
  if (!/^https?:\/\//i.test(target)) throw new InputError('RSS feed URL must start with http:// or https://');
  const res = await fetchImpl(target, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`RSS HTTP ${res.status}`);
  return parseRssOrAtom(await readTextLimited(res, 2 * 1024 * 1024));
}

export const DEFAULT_MARKET_COINS = Object.freeze(['bitcoin', 'ethereum', 'solana', 'dogecoin']);

/** Normalizes a user list of CoinGecko coin ids ("bitcoin, ethereum") into a safe array. */
export function normalizeCoinIds(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,]+/);
  const out = [];
  for (const item of list) {
    const id = String(item || '').trim().toLowerCase();
    if (/^[a-z0-9-]{1,40}$/.test(id) && !out.includes(id)) out.push(id);
  }
  return out.slice(0, 8);
}

function downsample(values, points = 42) {
  const arr = (values || []).filter((v) => Number.isFinite(v));
  if (arr.length <= points) return arr;
  const step = arr.length / points;
  return Array.from({ length: points }, (_, i) => arr[Math.min(arr.length - 1, Math.floor(i * step))]);
}

/** Live crypto prices with 24h change and a 7-day sparkline (CoinGecko public API, no key). */
export async function fetchMarkets(coinIds = DEFAULT_MARKET_COINS, fetchImpl = fetch) {
  const ids = normalizeCoinIds(coinIds);
  if (!ids.length) return [];
  const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&ids=${encodeURIComponent(ids.join(','))}&sparkline=true&price_change_percentage=24h`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
  if (res.status === 429) throw new Error('Price service is busy — will retry shortly');
  if (!res.ok) throw new Error(`Prices HTTP ${res.status}`);
  const json = await res.json();
  if (!Array.isArray(json)) throw new Error('Unexpected price data');
  const order = new Map(ids.map((id, i) => [id, i]));
  return json
    .map((c) => ({
      id: String(c.id || ''),
      symbol: String(c.symbol || '').toUpperCase().slice(0, 8),
      name: String(c.name || c.id || '').slice(0, 24),
      price: Number(c.current_price),
      changePct: Number.isFinite(Number(c.price_change_percentage_24h)) ? Number(c.price_change_percentage_24h) : null,
      high24: Number.isFinite(Number(c.high_24h)) ? Number(c.high_24h) : null,
      low24: Number.isFinite(Number(c.low_24h)) ? Number(c.low_24h) : null,
      spark: downsample(c.sparkline_in_7d?.price),
    }))
    .filter((c) => c.id && Number.isFinite(c.price))
    .sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
}

function slugify(name, fallback = 'counter') {
  const s = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return s || fallback;
}

function defaultState(now = new Date()) {
  const day = todayKey(now);
  return {
    todos: [
      { id: 'td-1', text: 'Tap ✦ Apps in the left rail to browse every widget', done: false, pinned: true, createdAt: now.toISOString() },
      { id: 'td-2', text: 'Try the World page time-zone slider or Lounge focus sounds', done: false, pinned: false, createdAt: now.toISOString() },
      { id: 'td-3', text: 'Add your city or calendar in Control Center → Settings', done: false, pinned: false, createdAt: now.toISOString() },
    ],
    habits: [
      { id: 'hb-water', label: 'Water', icon: '💧', count: 0, goal: 8, lastDate: day },
      { id: 'hb-stretch', label: 'Stretch', icon: '🧍', count: 0, goal: 6, lastDate: day },
      { id: 'hb-focus', label: 'Focus', icon: '🎯', count: 0, goal: 4, lastDate: day },
    ],
    snippets: [
      { id: 'sn-arrows', label: 'Arrows & symbols', text: '→ ← ↑ ↓ • — ° ×', category: 'Symbols' },
      { id: 'sn-checks', label: 'Checkmarks', text: '✓ ✗ ⚠ ★', category: 'Symbols' },
      { id: 'sn-shrug', label: 'Shrug', text: '¯\\_(ツ)_/¯', category: 'Text' },
      { id: 'sn-git', label: 'Git status', text: 'git status -sb', category: 'Dev' },
      { id: 'sn-local', label: 'Localhost', text: 'http://127.0.0.1:3000', category: 'Dev' },
      { id: 'sn-note', label: 'Action note', text: '- [ ] Follow up: ', category: 'Text' },
    ],
    counters: [
      { id: 'ct-wins', slug: 'wins', label: 'Wins', icon: '🏆', color: '#10b981', value: 0, step: 1 },
      { id: 'ct-deaths', slug: 'deaths', label: 'Deaths', icon: '💀', color: '#f43f5e', value: 0, step: 1 },
      { id: 'ct-coffee', slug: 'coffee', label: 'Coffee', icon: '☕', color: '#f59e0b', value: 0, step: 1 },
    ],
    localEvents: [],
    arcade: { breakerBest: 0, reflexBestMs: null },
    feedConfig: { activeTab: 'steam', customRssUrl: '' },
    countdowns: [
      { id: 'cd-newyear', label: 'New Year', icon: '🎆', date: `${now.getFullYear() + 1}-01-01` },
    ],
    marketConfig: { coins: [...DEFAULT_MARKET_COINS] },
  };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function makeId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export class DeskAppsManager {
  constructor(opts = {}) {
    this.dataDir = opts.dataDir || null;
    this.file = this.dataDir ? path.join(this.dataDir, 'desk-apps.json') : null;
    this.countersDir = this.dataDir ? path.join(this.dataDir, 'counters') : null;
    this.fetchImpl = opts.fetchImpl || fetch;
    this.nowFn = opts.nowFn || (() => new Date());
    this.state = defaultState(this.nowFn());
    this.airQuality = null;
    this.airQualityError = null;
    this.feeds = {
      steam: { items: [], error: null, fetchedAt: null },
      hn: { items: [], error: null, fetchedAt: null },
      rss: { items: [], error: null, fetchedAt: null },
    };
    this.markets = { items: [], error: null, fetchedAt: null };
    this._load();
    this._rolloverHabitsIfNeeded();
    this._syncAllCounterFiles();
  }

  _load() {
    if (!this.file) return;
    try {
      const saved = readJsonSafe(this.file, undefined);
      const def = defaultState(this.nowFn());
      if (saved && typeof saved === 'object') {
        this.state = {
          todos: Array.isArray(saved.todos) ? saved.todos : def.todos,
          habits: Array.isArray(saved.habits) ? saved.habits : def.habits,
          snippets: Array.isArray(saved.snippets) ? saved.snippets : def.snippets,
          counters: Array.isArray(saved.counters) ? saved.counters : def.counters,
          localEvents: Array.isArray(saved.localEvents) ? saved.localEvents : [],
          arcade: { ...def.arcade, ...(saved.arcade || {}) },
          feedConfig: { ...def.feedConfig, ...(saved.feedConfig || {}) },
          countdowns: Array.isArray(saved.countdowns) ? saved.countdowns.filter((c) => c && ISO_DAY.test(c.date)) : def.countdowns,
          marketConfig: {
            coins: saved.marketConfig?.coins ? normalizeCoinIds(saved.marketConfig.coins) : def.marketConfig.coins,
          },
        };
      }
    } catch {
      // Keep defaults on unreadable JSON
    }
  }

  _save() {
    if (!this.file) return;
    try {
      writeJsonAtomic(this.file, this.state);
    } catch {
      // Non-fatal
    }
  }

  _writeCounterFile(counter) {
    if (!this.countersDir || !counter) return;
    try {
      fs.mkdirSync(this.countersDir, { recursive: true });
      const slug = slugify(counter.slug || counter.label || counter.id);
      fs.writeFileSync(path.join(this.countersDir, `${slug}.txt`), `${counter.value}\n`, 'utf8');
    } catch {
      // Non-fatal
    }
  }

  _syncAllCounterFiles() {
    for (const c of this.state.counters) this._writeCounterFile(c);
  }

  _rolloverHabitsIfNeeded() {
    const today = todayKey(this.nowFn());
    let changed = false;
    for (const h of this.state.habits) {
      if (h.lastDate !== today) {
        h.count = 0;
        h.lastDate = today;
        changed = true;
      }
    }
    if (changed) this._save();
  }

  getSnapshot() {
    this._rolloverHabitsIfNeeded();
    return {
      ...structuredClone(this.state),
      airQuality: this.airQuality ? { ...this.airQuality } : null,
      airQualityError: this.airQualityError,
      feeds: structuredClone(this.feeds),
      markets: structuredClone(this.markets),
      countersDir: this.countersDir,
    };
  }

  mutateTodos(body = {}) {
    const action = String(body.action || '');
    if (action === 'add') {
      const text = String(body.text || '').trim().slice(0, 140);
      if (!text) throw new InputError('Task text required');
      this.state.todos.unshift({
        id: makeId('td'),
        text,
        done: false,
        pinned: Boolean(body.pinned),
        createdAt: this.nowFn().toISOString(),
      });
      this.state.todos = this.state.todos.slice(0, 60);
    } else if (action === 'toggle') {
      const item = this.state.todos.find((t) => t.id === body.id);
      if (item) item.done = !item.done;
    } else if (action === 'pin') {
      const item = this.state.todos.find((t) => t.id === body.id);
      if (item) item.pinned = !item.pinned;
    } else if (action === 'delete') {
      this.state.todos = this.state.todos.filter((t) => t.id !== body.id);
    } else if (action === 'clear-done') {
      this.state.todos = this.state.todos.filter((t) => !t.done);
    } else {
      throw new InputError(`Unknown todo action "${action}"`);
    }
    this._save();
    return this.getSnapshot();
  }

  mutateHabits(body = {}) {
    this._rolloverHabitsIfNeeded();
    const action = String(body.action || '');
    const today = todayKey(this.nowFn());
    if (action === 'increment') {
      const h = this.state.habits.find((x) => x.id === body.id);
      if (h) {
        const delta = Number.isFinite(Number(body.delta)) ? Number(body.delta) : 1;
        h.count = Math.max(0, Math.min(99, h.count + delta));
        h.lastDate = today;
      }
    } else if (action === 'reset') {
      const h = this.state.habits.find((x) => x.id === body.id);
      if (h) {
        h.count = 0;
        h.lastDate = today;
      }
    } else if (action === 'add') {
      const label = String(body.label || '').trim().slice(0, 20);
      if (!label) throw new InputError('Habit label required');
      this.state.habits.push({
        id: makeId('hb'),
        label,
        icon: String(body.icon || '✓').slice(0, 4),
        count: 0,
        goal: Math.max(1, Math.min(99, Number(body.goal) || 4)),
        lastDate: today,
      });
      this.state.habits = this.state.habits.slice(0, 10);
    } else if (action === 'delete') {
      this.state.habits = this.state.habits.filter((x) => x.id !== body.id);
    } else {
      throw new InputError(`Unknown habit action "${action}"`);
    }
    this._save();
    return this.getSnapshot();
  }

  mutateSnippets(body = {}) {
    const action = String(body.action || '');
    if (action === 'add') {
      const label = String(body.label || '').trim().slice(0, 32);
      const text = String(body.text || '').slice(0, 2000);
      if (!label || !text) throw new InputError('Snippet label and text are required');
      this.state.snippets.push({
        id: makeId('sn'),
        label,
        text,
        category: String(body.category || 'Text').trim().slice(0, 16) || 'Text',
      });
      this.state.snippets = this.state.snippets.slice(0, 40);
    } else if (action === 'update') {
      const s = this.state.snippets.find((x) => x.id === body.id);
      if (s) {
        if (body.label !== undefined) s.label = String(body.label).trim().slice(0, 32) || s.label;
        if (body.text !== undefined) s.text = String(body.text).slice(0, 2000);
        if (body.category !== undefined) s.category = String(body.category).trim().slice(0, 16) || s.category;
      }
    } else if (action === 'delete') {
      this.state.snippets = this.state.snippets.filter((x) => x.id !== body.id);
    } else {
      throw new InputError(`Unknown snippet action "${action}"`);
    }
    this._save();
    return this.getSnapshot();
  }

  mutateCounters(body = {}) {
    const action = String(body.action || '');
    if (action === 'step') {
      const c = this.state.counters.find((x) => x.id === body.id);
      if (c) {
        const delta = Number.isFinite(Number(body.delta)) ? Math.round(Number(body.delta)) : (c.step || 1);
        c.value = Math.max(-99999, Math.min(999999, c.value + delta));
        this._writeCounterFile(c);
      }
    } else if (action === 'reset') {
      const c = this.state.counters.find((x) => x.id === body.id);
      if (c) {
        c.value = 0;
        this._writeCounterFile(c);
      }
    } else if (action === 'add') {
      const label = String(body.label || '').trim().slice(0, 24);
      if (!label) throw new InputError('Counter label required');
      const existing = new Set(this.state.counters.map((c) => c.slug));
      let slug = slugify(label);
      if (existing.has(slug)) slug = `${slug}-${this.state.counters.length + 1}`;
      const c = {
        id: makeId('ct'),
        slug,
        label,
        icon: String(body.icon || '🔢').slice(0, 4),
        color: /^#[0-9a-f]{6}$/i.test(body.color || '') ? body.color : '#38bdf8',
        value: 0,
        step: Math.max(1, Math.min(100, Math.round(Number(body.step) || 1))),
      };
      this.state.counters.push(c);
      this.state.counters = this.state.counters.slice(0, 12);
      this._writeCounterFile(c);
    } else if (action === 'delete') {
      const target = this.state.counters.find((x) => x.id === body.id);
      this.state.counters = this.state.counters.filter((x) => x.id !== body.id);
      if (target && this.countersDir) {
        const slug = slugify(target.slug || target.label || target.id);
        const stillUsed = this.state.counters.some((c) => slugify(c.slug || c.label || c.id) === slug);
        if (!stillUsed) {
          try {
            fs.rmSync(path.join(this.countersDir, `${slug}.txt`), { force: true });
          } catch {
            // Non-fatal
          }
        }
      }
    } else {
      throw new InputError(`Unknown counter action "${action}"`);
    }
    this._save();
    return this.getSnapshot();
  }

  mutateEvents(body = {}) {
    const action = String(body.action || '');
    if (action === 'add') {
      const summary = String(body.summary || '').trim().slice(0, 80);
      if (!summary) throw new InputError('Reminder text required');
      let start;
      if (body.startIso) {
        start = new Date(body.startIso);
        if (Number.isNaN(start.getTime())) throw new InputError('Invalid start date');
      } else if (/^\d{1,2}:\d{2}$/.test(String(body.time || ''))) {
        const [hh, mm] = String(body.time).split(':').map(Number);
        const now = this.nowFn();
        start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
        if (start.getTime() < now.getTime() - 60000) start.setDate(start.getDate() + 1);
      } else {
        start = new Date(this.nowFn().getTime() + 60 * 60 * 1000);
      }
      this.state.localEvents.push({
        id: makeId('ev'),
        summary,
        startIso: start.toISOString(),
        location: String(body.location || '').trim().slice(0, 60),
      });
      this.state.localEvents.sort((a, b) => a.startIso.localeCompare(b.startIso));
      this.state.localEvents = this.state.localEvents.slice(0, 30);
    } else if (action === 'delete') {
      this.state.localEvents = this.state.localEvents.filter((e) => e.id !== body.id);
    } else {
      throw new InputError(`Unknown event action "${action}"`);
    }
    this._save();
    return this.getSnapshot();
  }

  recordScore(body = {}) {
    const game = String(body.game || '');
    const score = Math.round(Number(body.score));
    if (!Number.isFinite(score)) throw new InputError('Numeric score required');
    if (game === 'breaker') {
      if (score > (this.state.arcade.breakerBest || 0)) this.state.arcade.breakerBest = score;
    } else if (game === 'reflex') {
      if (score >= 80 && score < 5000) {
        const cur = this.state.arcade.reflexBestMs;
        if (cur === null || score < cur) this.state.arcade.reflexBestMs = score;
      }
    } else {
      throw new InputError(`Unknown game "${game}"`);
    }
    this._save();
    return this.getSnapshot();
  }

  updateFeedConfig(body = {}) {
    if (body.activeTab !== undefined && ['steam', 'hn', 'rss'].includes(body.activeTab)) {
      this.state.feedConfig.activeTab = body.activeTab;
    }
    if (body.customRssUrl !== undefined) {
      const url = String(body.customRssUrl || '').trim();
      if (url && !/^https?:\/\//i.test(url)) throw new InputError('RSS feed URL must start with http:// or https://');
      this.state.feedConfig.customRssUrl = url;
      if (!url) this.feeds.rss = { items: [], error: null, fetchedAt: null };
    }
    this._save();
    return this.getSnapshot();
  }

  mutateCountdowns(body = {}) {
    const action = String(body.action || '');
    if (action === 'add') {
      const label = String(body.label || '').trim().slice(0, 28);
      const date = String(body.date || '').trim();
      if (!label) throw new InputError('Countdown name required');
      if (!ISO_DAY.test(date) || Number.isNaN(new Date(`${date}T00:00`).getTime())) throw new InputError('Pick a valid date');
      this.state.countdowns.push({ id: makeId('cd'), label, icon: String(body.icon || '📅').slice(0, 4), date });
      this.state.countdowns.sort((a, b) => a.date.localeCompare(b.date));
      this.state.countdowns = this.state.countdowns.slice(0, 12);
    } else if (action === 'delete') {
      this.state.countdowns = this.state.countdowns.filter((c) => c.id !== body.id);
    } else {
      throw new InputError(`Unknown countdown action "${action}"`);
    }
    this._save();
    return this.getSnapshot();
  }

  updateMarketConfig(body = {}) {
    if (body.coins !== undefined) {
      const coins = normalizeCoinIds(body.coins);
      if (!coins.length) throw new InputError('Add at least one CoinGecko coin id (e.g. bitcoin)');
      this.state.marketConfig.coins = coins;
      this._save();
    }
    return this.getSnapshot();
  }

  async refreshMarkets() {
    try {
      this.markets = { items: await fetchMarkets(this.state.marketConfig.coins, this.fetchImpl), error: null, fetchedAt: this.nowFn().toISOString() };
    } catch (e) {
      this.markets = { ...this.markets, error: e.message, fetchedAt: this.nowFn().toISOString() };
    }
    return structuredClone(this.markets);
  }

  async refreshAirQuality(lat, lon) {
    try {
      this.airQuality = await fetchAirQuality(lat, lon, this.fetchImpl);
      this.airQualityError = null;
    } catch (e) {
      this.airQualityError = e.message;
    }
    return this.airQuality;
  }

  async refreshFeeds(only) {
    const targets = only ? [only] : ['steam', 'hn', 'rss'];
    const nowIso = this.nowFn().toISOString();
    await Promise.all(targets.map(async (key) => {
      try {
        if (key === 'steam') {
          this.feeds.steam = { items: await fetchSteamDeals(this.fetchImpl), error: null, fetchedAt: nowIso };
        } else if (key === 'hn') {
          this.feeds.hn = { items: await fetchHackerNewsTop(this.fetchImpl), error: null, fetchedAt: nowIso };
        } else if (key === 'rss') {
          const url = this.state.feedConfig.customRssUrl;
          if (!url) {
            this.feeds.rss = { items: [], error: null, fetchedAt: null };
          } else {
            this.feeds.rss = { items: await fetchCustomRss(url, this.fetchImpl), error: null, fetchedAt: nowIso };
          }
        }
      } catch (e) {
        this.feeds[key] = { ...(this.feeds[key] || { items: [] }), error: e.message, fetchedAt: nowIso };
      }
    }));
    return structuredClone(this.feeds);
  }
}
