import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { writeJsonAtomic, readJsonSafe } from './json-store.mjs';
import { InputError } from './errors.mjs';

export const BUILTIN_PRESETS = Object.freeze([
  {
    name: 'battlestation',
    label: 'Everyday',
    builtin: true,
    description: 'Balanced 6500K color, full-width dashboard with system stats, media, and deck.',
    theme: 'obsidian-ember',
    layoutMode: 'full',
    defaultPage: 'system',
    hardware: {
      backlight: 80,
      contrast: 52,
      brightness: 50,
      sharpness: 2,
      preset: 'user',
      kelvin: 6500,
      effect: 'standard',
      saturation: 52,
      'low-blue-light': 0,
      aspect: 'full',
      dcr: 'off',
      overdrive: 'off',
    },
    autoApps: [],
  },
  {
    name: 'competitive-gaming',
    label: 'Competitive Gaming',
    builtin: true,
    description: 'Overdrive on, crisp sharpness, Game picture mode, and clear performance stats.',
    theme: 'cyber-yellow',
    layoutMode: 'full',
    defaultPage: 'gaming',
    hardware: {
      backlight: 95,
      contrast: 60,
      brightness: 55,
      sharpness: 3,
      preset: 'user',
      kelvin: 6800,
      effect: 'game',
      saturation: 58,
      'low-blue-light': 0,
      aspect: 'full',
      dcr: 'off',
      overdrive: 'on',
    },
    autoApps: ['cs2.exe', 'valorant.exe', 'valorant-win64-shipping.exe', 'r5apex.exe', 'overwatch.exe', 'helldivers2.exe'],
  },
  {
    name: 'sonora-companion',
    label: 'Sonora Split View',
    builtin: true,
    description: 'Places the dashboard on the left half (1280x720) so Sonora fits beside it on the right.',
    theme: 'sonora-champagne',
    layoutMode: 'left-dock',
    defaultPage: 'audio',
    hardware: {
      backlight: 72,
      contrast: 55,
      brightness: 50,
      sharpness: 2,
      preset: 'user',
      kelvin: 6000,
      effect: 'movie',
      saturation: 54,
      'low-blue-light': 2,
      aspect: 'full',
      dcr: 'off',
      overdrive: 'off',
    },
    autoApps: ['sonora.exe'],
  },
  {
    name: 'deep-work',
    label: 'Deep Work',
    builtin: true,
    description: 'Warm 5000K low-glare display with calendar, clocks, weather, and focus timer.',
    theme: 'arctic-daylight',
    layoutMode: 'full',
    defaultPage: 'productivity',
    hardware: {
      backlight: 55,
      contrast: 48,
      brightness: 45,
      sharpness: 2,
      preset: 'user',
      kelvin: 5000,
      effect: 'standard',
      saturation: 46,
      'low-blue-light': 4,
      aspect: 'full',
      dcr: 'off',
      overdrive: 'off',
    },
    autoApps: ['code.exe', 'devenv.exe', 'rider64.exe', 'obsidian.exe'],
  },
  {
    name: 'cinema-stealth',
    label: 'Night',
    builtin: true,
    description: 'Dim, warm 3600K backlight with strong blue-light filtering for dark rooms.',
    theme: 'catppuccin-mocha',
    layoutMode: 'ribbon',
    defaultPage: 'audio',
    hardware: {
      backlight: 18,
      contrast: 46,
      brightness: 38,
      sharpness: 1,
      preset: 'user',
      kelvin: 3600,
      effect: 'movie',
      saturation: 48,
      'low-blue-light': 8,
      aspect: 'full',
      dcr: 'off',
      overdrive: 'off',
    },
    autoApps: ['mpv.exe', 'vlc.exe', 'netflix.exe'],
  },
  {
    name: 'thermal-triage',
    label: 'PC Health Check',
    builtin: true,
    description: 'High-contrast view focused on CPU/GPU temperatures, drive health, and top processes.',
    theme: 'phosphor-crt',
    layoutMode: 'full',
    defaultPage: 'system',
    hardware: {
      backlight: 90,
      contrast: 65,
      brightness: 55,
      sharpness: 3,
      preset: 'user',
      kelvin: 6500,
      effect: 'vivid',
      saturation: 50,
      'low-blue-light': 0,
      aspect: 'full',
      dcr: 'off',
      overdrive: 'off',
    },
    autoApps: ['hwinfo64.exe', 'cinebench.exe', '3dmark.exe'],
  },
]);

export class PresetEngine extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.hardwareController = opts.hardwareController;
    this.dataDir = opts.dataDir || null;
    this.presetsFile = this.dataDir ? path.join(this.dataDir, 'presets.json') : null;
    this.journalFile = this.dataDir ? path.join(this.dataDir, 'preset-journal.json') : null;

    this.customPresets = new Map();
    this._loadCustom();

    this.activePresetName = 'battlestation';
    this.lastJournal = null;
    this.autoSwitchEnabled = true;
    this.manualOverrideExe = null;
    this._lastForegroundExe = null;
    this._autoApplying = false;
    this.onAutoApply = opts.onAutoApply || null;
    this.circadianEnabled = false;
  }

  _loadCustom() {
    if (!this.presetsFile) return;
    try {
      const arr = readJsonSafe(this.presetsFile, undefined);
      if (Array.isArray(arr)) {
        for (const p of arr) {
          if (p?.name) this.customPresets.set(p.name, { ...p, builtin: false });
        }
      }
    } catch {
      // Fresh start
    }
  }

  _saveCustom() {
    if (!this.presetsFile) return;
    try {
      writeJsonAtomic(this.presetsFile, [...this.customPresets.values()]);
    } catch {
      // Non-fatal
    }
  }

  _saveJournal(journal) {
    this.lastJournal = journal;
    if (!this.journalFile) return;
    try {
      writeJsonAtomic(this.journalFile, journal);
    } catch {
      // Non-fatal
    }
  }

  listPresets() {
    return [
      ...BUILTIN_PRESETS.map((p) => structuredClone(p)),
      ...[...this.customPresets.values()].map((p) => structuredClone(p)),
    ];
  }

  getPreset(name) {
    const builtin = BUILTIN_PRESETS.find((p) => p.name === name);
    if (builtin) return structuredClone(builtin);
    const custom = this.customPresets.get(name);
    return custom ? structuredClone(custom) : null;
  }

  savePreset(name, spec) {
    const slug = String(name || spec?.name || '').trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-');
    if (!slug) throw new Error('Preset name is required');
    if (BUILTIN_PRESETS.some((b) => b.name === slug)) {
      throw new Error(`Cannot overwrite built-in preset '${slug}'. Choose a new name.`);
    }
    const preset = {
      name: slug,
      label: spec.label || slug,
      description: spec.description || 'Custom user preset',
      builtin: false,
      theme: spec.theme || 'obsidian-ember',
      layoutMode: spec.layoutMode || 'full',
      defaultPage: spec.defaultPage || 'system',
      hardware: { ...(spec.hardware || {}) },
      autoApps: Array.isArray(spec.autoApps) ? spec.autoApps.map((a) => String(a).toLowerCase()) : [],
    };
    this.customPresets.set(slug, preset);
    this._saveCustom();
    this.emit('updated', this.listPresets());
    return preset;
  }

  deletePreset(name) {
    if (!this.customPresets.has(name)) {
      throw new Error(`Custom preset '${name}' not found`);
    }
    this.customPresets.delete(name);
    this._saveCustom();
    this.emit('updated', this.listPresets());
    return { deleted: name };
  }

  exportPreset(name) {
    const p = this.getPreset(name);
    if (!p) throw new InputError(`Preset '${name}' not found`, 404);
    return JSON.stringify({ schema: 'edge-studio-preset-v1', exportedAt: new Date().toISOString(), preset: p }, null, 2);
  }

  importPreset(jsonStr) {
    const parsed = typeof jsonStr === 'string' ? JSON.parse(jsonStr) : jsonStr;
    const preset = parsed?.preset || parsed;
    if (!preset?.name) throw new Error('Invalid preset JSON payload');
    const uniqueName = BUILTIN_PRESETS.some((b) => b.name === preset.name)
      ? `${preset.name}-copy`
      : preset.name;
    return this.savePreset(uniqueName, { ...preset, name: uniqueName });
  }

  async applyPreset(name, opts = {}) {
    const preset = this.getPreset(name);
    if (!preset) throw new Error(`Preset '${name}' not found`);
    const source = opts.source || 'manual';

    let beforeStatus = null;
    if (this.hardwareController) {
      beforeStatus = await this.hardwareController.getStatus();
    }

    const journal = {
      preset: name,
      source,
      startedAt: Date.now(),
      before: beforeStatus?.readable || null,
      status: 'applying',
    };

    try {
      if (this.hardwareController && preset.hardware) {
        await this.hardwareController.applyBatch(preset.hardware);
      }
      this.activePresetName = name;
      if (source === 'manual' && this._lastForegroundExe) {
        this.manualOverrideExe = this._lastForegroundExe;
      }
      journal.status = 'applied';
      journal.finishedAt = Date.now();
      this._saveJournal(journal);
      this.emit('applied', { preset, source, journal });
      return { ok: true, preset, source, journal };
    } catch (err) {
      journal.status = 'rolling-back';
      journal.error = err.message;
      if (this.hardwareController && beforeStatus?.readable) {
        try {
          const rb = beforeStatus.readable;
          await this.hardwareController.applyBatch({
            preset: rb.preset,
            backlight: rb.backlight,
            contrast: rb.contrast,
            brightness: rb.brightness,
            sharpness: rb.sharpness,
            red: rb.red,
            green: rb.green,
            blue: rb.blue,
          });
          journal.rolledBack = true;
        } catch (rbErr) {
          journal.rolledBack = false;
          journal.rollbackError = rbErr.message;
        }
      }
      journal.finishedAt = Date.now();
      this._saveJournal(journal);
      throw err;
    }
  }

  async cyclePreset() {
    const all = this.listPresets();
    const idx = all.findIndex((p) => p.name === this.activePresetName);
    const next = all[(idx + 1) % all.length];
    return this.applyPreset(next.name, { source: 'hotkey' });
  }

  async evaluateForegroundRule(exeName) {
    if (!this.autoSwitchEnabled || !exeName) return { switched: false, reason: 'disabled-or-empty' };
    const norm = String(exeName).trim().toLowerCase();
    const exeChanged = norm !== this._lastForegroundExe;
    this._lastForegroundExe = norm;

    if (exeChanged && this.manualOverrideExe && this.manualOverrideExe !== norm) {
      this.manualOverrideExe = null;
    }
    if (this.manualOverrideExe === norm) {
      return { switched: false, reason: 'manual-override-active', exe: norm };
    }

    const match = this.listPresets().find((p) => (p.autoApps || []).some((a) => a.toLowerCase() === norm));
    if (!match) return { switched: false, reason: 'no-rule-match', exe: norm };
    if (match.name === this.activePresetName) return { switched: false, reason: 'already-active', exe: norm };
    if (this._autoApplying) return { switched: false, reason: 'busy', exe: norm };

    this._autoApplying = true;
    try {
      if (this.onAutoApply) await this.onAutoApply(match.name, `auto-app:${norm}`);
      else await this.applyPreset(match.name, { source: `auto-app:${norm}` });
    } finally {
      this._autoApplying = false;
    }
    return { switched: true, preset: match.name, exe: norm };
  }

  evaluateCircadianSchedule(date = new Date()) {
    const hour = date.getHours() + date.getMinutes() / 60;
    if (hour >= 22 || hour < 6.5) return 'cinema-stealth';
    if (hour >= 6.5 && hour < 12) return 'deep-work';
    return 'battlestation';
  }
}
