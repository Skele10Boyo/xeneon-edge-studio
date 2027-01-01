import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic, readJsonSafe } from './json-store.mjs';
import { normalizeTile } from './macro-runner.mjs';
import { InputError } from './errors.mjs';

/**
 * Time-of-day automation: e.g. "21:30 every day → Night preset" or
 * "08:00 weekdays → backlight 80". Rules reuse macro actions so anything a deck key
 * can do can also be scheduled.
 */
export const DEFAULT_SCHEDULE = Object.freeze([
  { id: 'evening-warm', label: 'Evening warm-up', time: '20:30', days: [], enabled: false, action: { type: 'kelvin', kelvin: 4200 } },
  { id: 'night-dim', label: 'Night dim', time: '23:00', days: [], enabled: false, action: { type: 'hardware', setting: 'backlight', value: 25 } },
  { id: 'morning', label: 'Morning reset', time: '07:30', days: [1, 2, 3, 4, 5], enabled: false, action: { type: 'preset', preset: 'battlestation' } },
]);

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function validateRule(rule) {
  if (!rule || typeof rule !== 'object') throw new InputError('Rule must be an object');
  if (!TIME_RE.test(String(rule.time || ''))) throw new InputError(`Invalid time "${rule.time}" (use HH:MM, 24h)`);
  const days = Array.isArray(rule.days) ? rule.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6) : [];
  if (!rule.action?.type) throw new InputError('Rule needs an action');
  const action = normalizeTile({ action: rule.action }).action;
  return {
    id: String(rule.id || `rule-${Math.random().toString(36).slice(2, 8)}`),
    label: String(rule.label || rule.time).slice(0, 60),
    time: rule.time,
    days: [...new Set(days)].sort(),
    enabled: rule.enabled !== false,
    action,
  };
}

export class Scheduler {
  constructor(opts = {}) {
    this.file = opts.dataDir ? path.join(opts.dataDir, 'schedule.json') : null;
    this.execute = opts.execute || (async () => ({ ok: true }));
    this.rules = structuredClone(DEFAULT_SCHEDULE);
    this.lastFired = new Map();
    this.log = [];
    this._timer = null;
    this._load();
  }

  _load() {
    if (!this.file) return;
    try {
      const parsed = readJsonSafe(this.file, undefined);
      if (Array.isArray(parsed)) this.rules = parsed.map(validateRule);
    } catch {
      // defaults
    }
  }

  _save() {
    if (!this.file) return;
    try {
      writeJsonAtomic(this.file, this.rules);
    } catch {
      // non-fatal
    }
  }

  list() {
    return { rules: structuredClone(this.rules), log: this.log.slice(-20) };
  }

  setRules(rules) {
    if (!Array.isArray(rules)) throw new InputError('Rules must be an array');
    this.rules = rules.slice(0, 50).map(validateRule);
    this._save();
    return this.list();
  }

  async tick(now = new Date()) {
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const dayKey = now.toDateString();
    const fired = [];
    for (const rule of this.rules) {
      if (!rule.enabled || rule.time !== hhmm) continue;
      if (rule.days.length && !rule.days.includes(now.getDay())) continue;
      const key = `${dayKey} ${hhmm}`;
      if (this.lastFired.get(rule.id) === key) continue;
      this.lastFired.set(rule.id, key);
      try {
        const result = await this.execute(rule.action, rule);
        this.log.push({ at: now.toISOString(), id: rule.id, label: rule.label, ok: true });
        fired.push({ id: rule.id, ok: true, result });
      } catch (e) {
        this.log.push({ at: now.toISOString(), id: rule.id, label: rule.label, ok: false, error: e.message });
        fired.push({ id: rule.id, ok: false, error: e.message });
      }
    }
    if (this.log.length > 100) this.log.splice(0, this.log.length - 100);
    return fired;
  }

  start(intervalMs = 20000) {
    this.stop();
    this._timer = setInterval(() => this.tick().catch(() => {}), intervalMs);
    this._timer.unref?.();
  }

  stop() {
    clearInterval(this._timer);
    this._timer = null;
  }
}
