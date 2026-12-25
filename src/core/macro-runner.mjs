import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const DEFAULT_MACRO_PAGES = Object.freeze([
  {
    id: 'core',
    name: 'Desk Deck',
    tiles: [
      { id: 't-preset-game', label: 'Gaming', icon: '⚡', color: '#f59e0b', action: { type: 'preset', preset: 'competitive-gaming' } },
      { id: 't-preset-work', label: 'Deep Work', icon: '◐', color: '#38bdf8', action: { type: 'preset', preset: 'deep-work' } },
      { id: 't-preset-night', label: 'Night', icon: '☾', color: '#8b5cf6', action: { type: 'preset', preset: 'cinema-stealth' } },
      { id: 't-sonora-dock', label: 'Dock Sonora', icon: '♫', color: '#e6c48a', action: { type: 'sonora-dock', side: 'left-dock' } },
      { id: 't-mic-mute', label: 'Mic Mute', icon: '🎙', color: '#f43f5e', action: { type: 'mic-mute' } },
      { id: 't-blank', label: 'Screen Off', icon: '⏻', color: '#64748b', action: { type: 'blank' } },
      { id: 't-obs-rec', label: 'OBS Rec', icon: '●', color: '#ef4444', action: { type: 'obs', command: 'toggle-record' } },
      { id: 't-report', label: 'Health PDF', icon: '✚', color: '#10b981', action: { type: 'health-report' } },
    ],
  },
]);

export class MacroRunner {
  constructor(opts = {}) {
    this.dataDir = opts.dataDir || null;
    this.file = this.dataDir ? path.join(this.dataDir, 'macros.json') : null;
    this.handlers = opts.handlers || {};
    this.pages = structuredClone(DEFAULT_MACRO_PAGES);
    this._load();
  }

  _load() {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (Array.isArray(parsed) && parsed.length) this.pages = parsed;
    } catch {
      // Defaults
    }
  }

  _save() {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.pages, null, 2));
    } catch {
      // Non-fatal
    }
  }

  getPages() {
    return structuredClone(this.pages);
  }

  savePages(pages) {
    if (!Array.isArray(pages)) throw new Error('Macro pages must be an array');
    this.pages = pages;
    this._save();
    return this.getPages();
  }

  async executeMacro(action = {}) {
    const type = action.type;
    if (type === 'preset' && this.handlers.applyPreset) {
      return this.handlers.applyPreset(action.preset);
    }
    if (type === 'sonora-dock' && this.handlers.dockSonora) {
      return this.handlers.dockSonora(action.side || 'left-dock');
    }
    if (type === 'mic-mute' && this.handlers.toggleMicMute) {
      return this.handlers.toggleMicMute();
    }
    if (type === 'blank' && this.handlers.blankDisplay) {
      return this.handlers.blankDisplay();
    }
    if (type === 'unblank' && this.handlers.unblankDisplay) {
      return this.handlers.unblankDisplay();
    }
    if (type === 'obs' && this.handlers.obsCommand) {
      return this.handlers.obsCommand(action.command, action.scene);
    }
    if (type === 'hardware' && this.handlers.setHardware) {
      return this.handlers.setHardware(action.setting, action.value);
    }
    if (type === 'shell' && process.platform === 'win32' && action.command) {
      return new Promise((resolve) => {
        execFile('powershell.exe', ['-NoProfile', '-Command', String(action.command)], { timeout: 8000, windowsHide: true }, (err, stdout, stderr) => {
          resolve({ ok: !err, stdout: String(stdout || '').slice(0, 500), stderr: String(stderr || '').slice(0, 500) });
        });
      });
    }
    if (type === 'webhook' && action.url) {
      const res = await fetch(action.url, { method: action.method || 'POST', signal: AbortSignal.timeout(4000) });
      return { ok: res.ok, status: res.status };
    }
    return { ok: true, type, dispatched: true };
  }
}
