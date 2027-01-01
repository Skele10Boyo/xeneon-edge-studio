import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { writeJsonAtomic, readJsonSafe } from './json-store.mjs';
import { InputError } from './errors.mjs';

export const DEFAULT_MACRO_PAGES = Object.freeze([
  {
    id: 'core',
    name: 'Main',
    tiles: [
      { id: 't-preset-game', label: 'Gaming', icon: '⚡', color: '#f59e0b', action: { type: 'preset', preset: 'competitive-gaming' } },
      { id: 't-preset-work', label: 'Deep Work', icon: '◐', color: '#38bdf8', action: { type: 'preset', preset: 'deep-work' } },
      { id: 't-preset-night', label: 'Night', icon: '☾', color: '#8b5cf6', action: { type: 'preset', preset: 'cinema-stealth' } },
      { id: 't-mic-mute', label: 'Mic Mute', icon: '🎙', color: '#f43f5e', action: { type: 'mic-mute' } },
      { id: 't-lock', label: 'Lock PC', icon: '🔒', color: '#94a3b8', action: { type: 'system', command: 'lock' } },
      { id: 't-snip', label: 'Screenshot', icon: '✂', color: '#22d3ee', action: { type: 'system', command: 'screenshot' } },
      { id: 't-taskmgr', label: 'Task Manager', icon: '▤', color: '#10b981', action: { type: 'system', command: 'task-manager' } },
      { id: 't-blank', label: 'Screen Off', icon: '⏻', color: '#64748b', action: { type: 'blank' } },
    ],
  },
]);

export const MACRO_ACTION_TYPES = Object.freeze([
  { type: 'preset', label: 'Apply preset', fields: ['preset'] },
  { type: 'system', label: 'Windows action', fields: ['command'] },
  { type: 'launch', label: 'Open app or file', fields: ['path', 'args'] },
  { type: 'url', label: 'Open website', fields: ['url'] },
  { type: 'media', label: 'Media key', fields: ['command'] },
  { type: 'volume', label: 'Volume step', fields: ['delta'] },
  { type: 'mic-mute', label: 'Toggle mic mute', fields: [] },
  { type: 'kelvin', label: 'White balance', fields: ['kelvin'] },
  { type: 'hardware', label: 'Display setting', fields: ['setting', 'value'] },
  { type: 'blank', label: 'Edge screen off', fields: [] },
  { type: 'unblank', label: 'Edge screen on', fields: [] },
  { type: 'obs', label: 'OBS command', fields: ['command', 'scene'] },
  { type: 'ha-toggle', label: 'Home Assistant toggle', fields: ['entity'] },
  { type: 'sonora-dock', label: 'Dock Sonora beside dashboard', fields: ['side'] },
  { type: 'webhook', label: 'Call webhook', fields: ['url'] },
  { type: 'health-report', label: 'Export health report', fields: [] },
]);

/** Fixed Windows actions — each maps to a known executable + args (no user-supplied shell strings). */
export const SYSTEM_COMMANDS = Object.freeze({
  lock: { label: 'Lock PC', exe: 'rundll32.exe', args: ['user32.dll,LockWorkStation'] },
  screenshot: { label: 'Snipping Tool', exe: 'explorer.exe', args: ['ms-screenclip:'] },
  'task-manager': { label: 'Task Manager', exe: 'taskmgr.exe', args: [] },
  'file-explorer': { label: 'File Explorer', exe: 'explorer.exe', args: [] },
  calculator: { label: 'Calculator', exe: 'calc.exe', args: [] },
  'display-settings': { label: 'Display settings', exe: 'explorer.exe', args: ['ms-settings:display'] },
  'sound-settings': { label: 'Sound settings', exe: 'explorer.exe', args: ['ms-settings:sound'] },
  'volume-mixer': { label: 'Volume mixer', exe: 'explorer.exe', args: ['ms-settings:apps-volume'] },
  'night-light': { label: 'Night light settings', exe: 'explorer.exe', args: ['ms-settings:nightlight'] },
  'focus-assist': { label: 'Do not disturb', exe: 'explorer.exe', args: ['ms-settings:quiethours'] },
});

const URL_RE = /^(https?:\/\/|steam:\/\/|discord:\/\/|spotify:|ms-settings:)/i;

export function normalizeTile(tile, idx = 0) {
  if (!tile || typeof tile !== 'object') throw new InputError('Tile must be an object');
  const type = tile.action?.type;
  if (!MACRO_ACTION_TYPES.some((t) => t.type === type)) throw new InputError(`Unknown action type "${type}"`);
  if (type === 'system' && !SYSTEM_COMMANDS[tile.action.command]) throw new InputError(`Unknown Windows action "${tile.action.command}"`);
  if (type === 'url' && !URL_RE.test(String(tile.action.url || ''))) throw new InputError('URL must start with http(s)://, steam://, discord://, spotify: or ms-settings:');
  if (type === 'launch' && !String(tile.action.path || '').trim()) throw new InputError('Launch action needs a path');
  if (type === 'webhook' && !/^https?:\/\//i.test(String(tile.action.url || ''))) throw new InputError('Webhook URL must start with http:// or https://');
  return {
    id: String(tile.id || `k-${Date.now().toString(36)}-${idx}`),
    label: String(tile.label || 'Key').slice(0, 24),
    icon: String(tile.icon || '●').slice(0, 4),
    color: /^#[0-9a-f]{6}$/i.test(tile.color || '') ? tile.color : '#38bdf8',
    action: { ...tile.action },
  };
}

export class MacroRunner {
  constructor(opts = {}) {
    this.dataDir = opts.dataDir || null;
    this.file = this.dataDir ? path.join(this.dataDir, 'macros.json') : null;
    this.handlers = opts.handlers || {};
    this.platform = opts.platform || process.platform;
    this.spawnFn = opts.spawnFn || ((exe, args) => {
      const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
      child.on('error', () => {});
      child.unref();
      return { pid: child.pid };
    });
    this.pages = structuredClone(DEFAULT_MACRO_PAGES);
    this._load();
  }

  _load() {
    if (!this.file) return;
    try {
      const parsed = readJsonSafe(this.file, undefined);
      if (Array.isArray(parsed) && parsed.length) this.pages = parsed;
    } catch {
      // Defaults
    }
  }

  _save() {
    if (!this.file) return;
    try {
      writeJsonAtomic(this.file, this.pages);
    } catch {
      // Non-fatal
    }
  }

  getPages() {
    return structuredClone(this.pages);
  }

  savePages(pages) {
    if (!Array.isArray(pages) || !pages.length) throw new InputError('Macro pages must be a non-empty array');
    this.pages = pages.slice(0, 8).map((p, i) => ({
      id: String(p.id || `page-${i}`),
      name: String(p.name || `Page ${i + 1}`).slice(0, 30),
      tiles: (p.tiles || []).slice(0, 24).map((t, j) => normalizeTile(t, j)),
    }));
    this._save();
    return this.getPages();
  }

  resetDefaults() {
    this.pages = structuredClone(DEFAULT_MACRO_PAGES);
    this._save();
    return this.getPages();
  }

  _launch(exe, args) {
    if (this.platform !== 'win32') return { ok: true, emulated: true, exe, args };
    return { ok: true, ...this.spawnFn(exe, args) };
  }

  async executeMacro(action = {}) {
    const type = action.type;
    const h = this.handlers;
    if (type === 'preset' && h.applyPreset) return h.applyPreset(action.preset);
    if (type === 'sonora-dock' && h.dockSonora) return h.dockSonora(action.side || 'left-dock');
    if (type === 'mic-mute' && h.toggleMicMute) return h.toggleMicMute();
    if (type === 'blank' && h.blankDisplay) return h.blankDisplay();
    if (type === 'unblank' && h.unblankDisplay) return h.unblankDisplay();
    if (type === 'obs' && h.obsCommand) return h.obsCommand(action.command, action.scene);
    if (type === 'hardware' && h.setHardware) return h.setHardware(action.setting, action.value);
    if (type === 'kelvin' && h.setKelvin) return h.setKelvin(Number(action.kelvin));
    if (type === 'media' && h.mediaTransport) return h.mediaTransport(action.command || 'toggle');
    if (type === 'volume' && h.adjustVolume) return h.adjustVolume(Number(action.delta) || 0);
    if (type === 'ha-toggle' && h.haToggle) return h.haToggle(action.entity);
    if (type === 'system') {
      const cmd = SYSTEM_COMMANDS[action.command];
      if (!cmd) throw new Error(`Unknown Windows action "${action.command}"`);
      return this._launch(cmd.exe, cmd.args);
    }
    if (type === 'url') {
      if (!URL_RE.test(String(action.url || ''))) throw new Error('Unsupported URL scheme');
      return this._launch('explorer.exe', [String(action.url)]);
    }
    if (type === 'launch') {
      const target = String(action.path || '').trim();
      if (!target) throw new Error('Launch action needs a path');
      const args = Array.isArray(action.args)
        ? action.args.map(String)
        : String(action.args || '').split(' ').filter(Boolean);
      // .exe → run directly; anything else (shortcut, document, folder) → let Explorer open it
      return /\.exe$/i.test(target) ? this._launch(target, args) : this._launch('explorer.exe', [target]);
    }
    if (type === 'webhook' && action.url) {
      const res = await fetch(action.url, { method: action.method || 'POST', signal: AbortSignal.timeout(4000) });
      return { ok: res.ok, status: res.status };
    }
    return { ok: true, type, dispatched: true };
  }
}
