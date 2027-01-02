import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { writeJsonAtomic, readJsonSafe } from './json-store.mjs';

import {
  HID_CONSTANTS,
  VCP_CODES,
  COLOR_PRESETS,
  COLOR_PRESET_LABELS,
  POWER_MODES,
  READABLE_SETTINGS,
  MENU_ONLY_SETTINGS,
  MENU_ONLY_MAP,
} from './protocol-spec.mjs';
import {
  SafetyRefusedError,
  buildHidReadFrame,
  buildHidWriteFrame,
  parseHidParamsReply,
  parseHidFirmwareReply,
  parseHidAngleReply,
} from './frame-gate.mjs';
import { kelvinToRgbGains, estimateKelvinFromRgb, MIN_KELVIN, MAX_KELVIN } from './kelvin-rgb.mjs';
import {
  OPEN_KEYS,
  CLOSE_KEYS,
  KEY_TO_SELECTOR,
  planMenuSettingEdit,
  OsdSessionTracker,
} from './osd-navigator.mjs';

function sleep(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

function lookupSymbolic(names, value) {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  const s = String(value).trim().toLowerCase();
  if (Object.hasOwn(names, s)) return names[s];
  if (/^0x[0-9a-f]{1,2}$/.test(s)) return Number.parseInt(s.slice(2), 16);
  throw new SafetyRefusedError(
    `Invalid symbolic value '${value}'. Valid: ${Object.keys(names).join(', ')}`,
    'INVALID_VALUE',
  );
}

function formatSymbolic(names, raw) {
  const hit = Object.entries(names).find(([, code]) => code === raw);
  return hit ? hit[0] : `0x${Number(raw).toString(16).padStart(2, '0')}`;
}

export class HardwareController extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.bridge = opts.bridge;
    this.dataDir = opts.dataDir || null;
    this.keySpacingMs = opts.keySpacingMs ?? HID_CONSTANTS.KEY_SPACING_MS;
    this.rememberedFile = this.dataDir ? path.join(this.dataDir, 'remembered-osd.json') : null;
    this.osd = new OsdSessionTracker();

    // Single-writer promise queue prevents interleaved HID/DDC I/O
    this._queue = Promise.resolve();
    this._lastKeyAt = 0;
    this.statusCacheTtlMs = opts.statusCacheTtlMs ?? 2000;
    this.ddcSpacingMs = opts.ddcSpacingMs ?? 35;
    this._readableCache = null;
    this._readableCacheAt = 0;
    this._cachedFirmware = null;
    this._lastProbe = null;

    this.remembered = Object.fromEntries(MENU_ONLY_SETTINGS.map((s) => [s.name, s.defaultValue]));
    this._loadRemembered();

    this.idlePolicy = {
      enabled: false,
      dimAfterSec: 0,
      dimBacklight: 12,
      blankAfterSec: 0,
    };
    this._idleState = 'active'; // active | dimmed | blanked
    this._manualBlank = false;
    this._savedBacklight = null;
    this.autoRotateEnabled = false;
    this.lastAngle = { angleCode: 0, degrees: 0, orientation: 'landscape' };
  }

  _loadRemembered() {
    if (!this.rememberedFile) return;
    try {
      const parsed = readJsonSafe(this.rememberedFile, undefined);
      for (const s of MENU_ONLY_SETTINGS) {
        if (Object.hasOwn(parsed, s.name)) this.remembered[s.name] = parsed[s.name];
      }
    } catch {
      // Fresh defaults
    }
  }

  _saveRemembered() {
    if (!this.rememberedFile) return;
    try {
      writeJsonAtomic(this.rememberedFile, this.remembered);
    } catch {
      // Non-fatal
    }
  }

  _enqueue(fn) {
    const run = this._queue.then(fn, fn);
    this._queue = run.catch(() => {});
    return run;
  }

  _cloneReadable(r) {
    if (!r) return null;
    return { ...r, storedUserGains: r.storedUserGains ? { ...r.storedUserGains } : undefined };
  }

  _isReadableCacheFresh() {
    return Boolean(this._readableCache && (Date.now() - this._readableCacheAt) < this.statusCacheTtlMs);
  }

  _invalidateReadableCache() {
    this._readableCache = null;
    this._readableCacheAt = 0;
  }

  async _readAllReadableUnsafe() {
    const paramsReply = await this.bridge.transactHid(buildHidReadFrame(HID_CONSTANTS.CMD_READ_PARAMS));
    const hidParams = parseHidParamsReply(paramsReply);
    const spacing = this.bridge?.mode === 'win32-native' ? this.ddcSpacingMs : 0;
    const vcpCodes = [
      VCP_CODES.BACKLIGHT,
      VCP_CODES.CONTRAST,
      VCP_CODES.SHARPNESS,
      VCP_CODES.COLOR_PRESET,
      VCP_CODES.OSD_LANGUAGE,
      VCP_CODES.POWER_MODE,
      VCP_CODES.USER_GAIN_RED,
      VCP_CODES.USER_GAIN_GREEN,
      VCP_CODES.USER_GAIN_BLUE,
    ];
    const replies = [];
    for (let i = 0; i < vcpCodes.length; i += 1) {
      if (i > 0 && spacing > 0) await sleep(spacing);
      replies.push(await this.bridge.readVcp(vcpCodes[i]));
    }
    const [backlightVcp, contrastVcp, sharpnessVcp, presetVcp, langVcp, powerVcp, uRed, uGreen, uBlue] = replies;

    const presetRaw = presetVcp.current;
    const snapshot = {
      backlight: backlightVcp.current,
      contrast: contrastVcp.current,
      brightness: hidParams.brightness,
      sharpness: sharpnessVcp.current,
      presetRaw,
      preset: formatSymbolic(READABLE_SETTINGS.preset.names, presetRaw),
      presetLabel: COLOR_PRESET_LABELS[presetRaw] || `0x${presetRaw.toString(16)}`,
      languageRaw: langVcp.current,
      language: formatSymbolic(READABLE_SETTINGS.language.names, langVcp.current),
      powerModeRaw: powerVcp.current,
      powerMode: formatSymbolic(POWER_MODES, powerVcp.current),
      red: hidParams.red,
      green: hidParams.green,
      blue: hidParams.blue,
      estimatedKelvin: estimateKelvinFromRgb(hidParams),
      storedUserGains: { red: uRed.current, green: uGreen.current, blue: uBlue.current },
    };
    this._readableCache = snapshot;
    this._readableCacheAt = Date.now();
    return this._cloneReadable(snapshot);
  }

  async _sendOsdKeyUnsafe(key) {
    const waitMs = Math.max(0, this.keySpacingMs - (Date.now() - this._lastKeyAt));
    if (waitMs > 0) await sleep(waitMs);
    const selector = KEY_TO_SELECTOR[key];
    await this.bridge.transactHid(buildHidWriteFrame(HID_CONSTANTS.GROUP_OSD_KEY, selector, 0x00));
    this._lastKeyAt = Date.now();
  }

  async _sendOsdSequenceUnsafe(keys) {
    for (const k of keys) {
      await this._sendOsdKeyUnsafe(k);
    }
  }

  async getStatus({ force = false } = {}) {
    return this._enqueue(async () => {
      if (!force && this._lastProbe && this._isReadableCacheFresh()) {
        return {
          probe: this._lastProbe,
          firmware: this._cachedFirmware || HID_CONSTANTS.DEFAULT_FIRMWARE,
          angle: this.lastAngle,
          readable: this._cloneReadable(this._readableCache),
          menuOnly: { ...this.remembered },
          osd: this.osd.where(),
          idlePolicy: { ...this.idlePolicy },
          idleState: this._idleState,
          autoRotateEnabled: this.autoRotateEnabled,
          timestamp: Date.now(),
          cached: true,
        };
      }
      const probe = await this.bridge.probe();
      this._lastProbe = probe;
      let firmware = this._cachedFirmware || HID_CONSTANTS.DEFAULT_FIRMWARE;
      if (force || !this._cachedFirmware || !probe?.hidConnected) {
        try {
          firmware = parseHidFirmwareReply(await this.bridge.transactHid(buildHidReadFrame(HID_CONSTANTS.CMD_READ_FIRMWARE)));
          if (probe?.hidConnected) this._cachedFirmware = firmware;
        } catch {
          firmware = probe?.hidConnected ? (this._cachedFirmware || 'unknown') : 'unknown';
          if (!probe?.hidConnected) this._cachedFirmware = null;
        }
      }
      let angle = this.lastAngle;
      try {
        angle = parseHidAngleReply(await this.bridge.transactHid(buildHidReadFrame(HID_CONSTANTS.CMD_READ_ANGLE)));
        this.lastAngle = angle;
      } catch {
        // Keep last known angle
      }
      const readable = await this._readAllReadableUnsafe();
      return {
        probe,
        firmware,
        angle,
        readable,
        menuOnly: { ...this.remembered },
        osd: this.osd.where(),
        idlePolicy: { ...this.idlePolicy },
        idleState: this._idleState,
        autoRotateEnabled: this.autoRotateEnabled,
        timestamp: Date.now(),
      };
    });
  }

  async getSetting(name) {
    if (Object.hasOwn(MENU_ONLY_MAP, name)) {
      return {
        setting: name,
        value: this.remembered[name],
        channel: 'osd-menu-only',
        verifiable: false,
      };
    }
    const def = READABLE_SETTINGS[name];
    if (!def) {
      throw new SafetyRefusedError(`Unknown setting '${name}'`, 'UNKNOWN_SETTING');
    }
    const status = await this.getStatus();
    return {
      setting: name,
      value: status.readable[name],
      channel: def.readChannel,
      verifiable: true,
    };
  }

  async _setReadableUnsafe(name, rawValue) {
    const def = READABLE_SETTINGS[name];
    let promotedToUserPreset = false;
    if (def.requiresUserPreset) {
      const currentPresetRaw = this._isReadableCacheFresh()
        ? this._readableCache.presetRaw
        : (await this.bridge.readVcp(VCP_CODES.COLOR_PRESET)).current;
      if (currentPresetRaw !== COLOR_PRESETS.user) {
        await this.bridge.writeVcp(VCP_CODES.COLOR_PRESET, COLOR_PRESETS.user);
        promotedToUserPreset = true;
        if (this._readableCache) {
          this._readableCache.presetRaw = COLOR_PRESETS.user;
          this._readableCache.preset = formatSymbolic(READABLE_SETTINGS.preset.names, COLOR_PRESETS.user);
          this._readableCache.presetLabel = COLOR_PRESET_LABELS[COLOR_PRESETS.user] || 'User';
        }
      }
    }

    let numeric;
    if (def.symbolic) {
      numeric = lookupSymbolic(def.names, rawValue);
    } else {
      numeric = Number(rawValue);
      if (!Number.isInteger(numeric) || numeric < def.min || numeric > def.max) {
        throw new SafetyRefusedError(
          `${name} must be an integer ${def.min}..${def.max}, got ${rawValue}`,
          'VALUE_RANGE',
        );
      }
    }

    if (def.writeChannel === 'ddc') {
      await this.bridge.writeVcp(def.vcpCode, numeric);
    } else if (def.hidSlider !== undefined) {
      await this.bridge.transactHid(buildHidWriteFrame(HID_CONSTANTS.GROUP_SLIDER, def.hidSlider, numeric));
    } else if (def.hidGain !== undefined) {
      await this.bridge.transactHid(buildHidWriteFrame(HID_CONSTANTS.GROUP_GAIN, def.hidGain, numeric));
    }

    // Targeted single-channel readback avoids full 9-VCP I2C sweeps on every slider tick
    let after;
    if (promotedToUserPreset || !this._readableCache) {
      after = await this._readAllReadableUnsafe();
    } else if (def.writeChannel === 'ddc') {
      const vcp = await this.bridge.readVcp(def.vcpCode);
      if (def.symbolic) {
        this._readableCache[`${name}Raw`] = vcp.current;
        this._readableCache[name] = formatSymbolic(def.names, vcp.current);
        if (name === 'preset') {
          this._readableCache.presetLabel = COLOR_PRESET_LABELS[vcp.current] || `0x${vcp.current.toString(16)}`;
        }
      } else {
        this._readableCache[name] = vcp.current;
      }
      this._readableCacheAt = Date.now();
      after = this._readableCache;
    } else {
      const hidParams = parseHidParamsReply(await this.bridge.transactHid(buildHidReadFrame(HID_CONSTANTS.CMD_READ_PARAMS)));
      this._readableCache.brightness = hidParams.brightness;
      this._readableCache.red = hidParams.red;
      this._readableCache.green = hidParams.green;
      this._readableCache.blue = hidParams.blue;
      this._readableCache.estimatedKelvin = estimateKelvinFromRgb(hidParams);
      this._readableCacheAt = Date.now();
      after = this._readableCache;
    }

    const readbackRaw = def.symbolic ? after[`${name}Raw`] : after[name];
    const verified = readbackRaw === numeric;
    return {
      setting: name,
      requested: def.symbolic ? formatSymbolic(def.names, numeric) : numeric,
      readback: def.symbolic ? after[name] : readbackRaw,
      readbackRaw,
      channel: def.writeChannel,
      verified,
      promotedToUserPreset,
    };
  }

  async _setMenuOnlyUnsafe(name, targetValue) {
    const dcrActive = this.remembered.dcr === 'on';
    const current = this.remembered[name];
    const plan = planMenuSettingEdit(name, targetValue, current, dcrActive);
    if (plan.noop) {
      return {
        setting: name,
        value: plan.target,
        channel: 'osd-menu-only',
        verifiable: false,
        collateralChecked: true,
        collateralRestored: [],
        keysSent: 0,
      };
    }

    // Snapshot readable settings before entering OSD so any 1% dropped key collateral drift is healed
    const before = await this._readAllReadableUnsafe();

    try {
      await this._sendOsdSequenceUnsafe(OPEN_KEYS);
      this.osd.recordOpen(dcrActive);
      await this._sendOsdSequenceUnsafe(plan.keys);
    } finally {
      await this._sendOsdSequenceUnsafe(CLOSE_KEYS);
      this.osd.recordClose();
    }

    // Collateral check & restore
    const after = await this._readAllReadableUnsafe();
    const restored = [];
    for (const key of ['backlight', 'contrast', 'brightness', 'sharpness']) {
      if (after[key] !== before[key]) {
        await this._setReadableUnsafe(key, before[key]);
        restored.push({ setting: key, driftedTo: after[key], restoredTo: before[key] });
      }
    }

    this.remembered[name] = plan.target;
    this._saveRemembered();

    return {
      setting: name,
      value: plan.target,
      channel: 'osd-menu-only',
      verifiable: false,
      collateralChecked: true,
      collateralRestored: restored,
      keysSent: OPEN_KEYS.length + plan.keys.length + CLOSE_KEYS.length,
    };
  }

  async setSetting(name, value) {
    return this._enqueue(async () => {
      let res;
      if (Object.hasOwn(READABLE_SETTINGS, name)) {
        res = await this._setReadableUnsafe(name, value);
      } else if (Object.hasOwn(MENU_ONLY_MAP, name)) {
        res = await this._setMenuOnlyUnsafe(name, value);
      } else {
        throw new SafetyRefusedError(`Unknown setting '${name}'`, 'UNKNOWN_SETTING');
      }
      this.emit('change', res);
      return res;
    });
  }

  async setKelvin(kelvin, maxGain = 255) {
    return this._enqueue(async () => {
      const rawK = Number(kelvin);
      if (kelvin === '' || kelvin === null || kelvin === undefined || !Number.isFinite(rawK)) {
        throw new SafetyRefusedError(`Invalid kelvin value '${kelvin}'`, 'INVALID_KELVIN');
      }
      const clampedK = Math.round(Math.max(MIN_KELVIN, Math.min(MAX_KELVIN, rawK)));
      const gains = kelvinToRgbGains(clampedK, maxGain);
      const currentPresetRaw = this._isReadableCacheFresh()
        ? this._readableCache.presetRaw
        : (await this.bridge.readVcp(VCP_CODES.COLOR_PRESET)).current;
      let promotedToUserPreset = false;
      if (currentPresetRaw !== COLOR_PRESETS.user) {
        await this.bridge.writeVcp(VCP_CODES.COLOR_PRESET, COLOR_PRESETS.user);
        promotedToUserPreset = true;
        if (this._readableCache) {
          this._readableCache.presetRaw = COLOR_PRESETS.user;
          this._readableCache.preset = formatSymbolic(READABLE_SETTINGS.preset.names, COLOR_PRESETS.user);
          this._readableCache.presetLabel = COLOR_PRESET_LABELS[COLOR_PRESETS.user] || 'User';
        }
      }
      await this.bridge.transactHid(buildHidWriteFrame(HID_CONSTANTS.GROUP_GAIN, HID_CONSTANTS.GAIN_RED, gains.red));
      await this.bridge.transactHid(buildHidWriteFrame(HID_CONSTANTS.GROUP_GAIN, HID_CONSTANTS.GAIN_GREEN, gains.green));
      await this.bridge.transactHid(buildHidWriteFrame(HID_CONSTANTS.GROUP_GAIN, HID_CONSTANTS.GAIN_BLUE, gains.blue));
      let after;
      if (promotedToUserPreset || !this._readableCache) {
        after = await this._readAllReadableUnsafe();
      } else {
        const hidParams = parseHidParamsReply(await this.bridge.transactHid(buildHidReadFrame(HID_CONSTANTS.CMD_READ_PARAMS)));
        this._readableCache.brightness = hidParams.brightness;
        this._readableCache.red = hidParams.red;
        this._readableCache.green = hidParams.green;
        this._readableCache.blue = hidParams.blue;
        this._readableCache.estimatedKelvin = estimateKelvinFromRgb(hidParams);
        this._readableCacheAt = Date.now();
        after = this._readableCache;
      }
      const verified = after.red === gains.red && after.green === gains.green && after.blue === gains.blue;
      const result = {
        kelvin: clampedK,
        gains,
        readback: { red: after.red, green: after.green, blue: after.blue },
        promotedToUserPreset,
        verified,
      };
      this.emit('change', { setting: 'kelvin', ...result });
      return result;
    });
  }

  async applyBatch(settingsObj = {}) {
    return this._enqueue(async () => {
      const results = [];
      // Deterministic order: preset first, then backlight/contrast/brightness/sharpness/language, then RGB/kelvin, then menu-only
      const entries = Object.entries(settingsObj).filter(([, v]) => v !== undefined && v !== null);
      for (const [k, v] of entries) {
        if (k === 'kelvin') {
          if (v === '' || !Number.isFinite(Number(v))) {
            throw new SafetyRefusedError(`Invalid kelvin value '${v}'`, 'INVALID_KELVIN');
          }
        } else if (!Object.hasOwn(READABLE_SETTINGS, k) && !Object.hasOwn(MENU_ONLY_MAP, k)) {
          throw new SafetyRefusedError(`Unknown setting '${k}'`, 'UNKNOWN_SETTING');
        }
      }
      const priority = (k) => {
        if (k === 'preset') return 0;
        if (Object.hasOwn(READABLE_SETTINGS, k) && !READABLE_SETTINGS[k].requiresUserPreset) return 1;
        if (k === 'kelvin' || ['red', 'green', 'blue'].includes(k)) return 2;
        if (k === 'dcr') return 4; // Set DCR last so earlier Picture edits stay predictable
        return 3;
      };
      entries.sort(([a], [b]) => priority(a) - priority(b));

      for (const [k, v] of entries) {
        if (k === 'kelvin') {
          const gains = kelvinToRgbGains(Math.round(Math.max(MIN_KELVIN, Math.min(MAX_KELVIN, Number(v)))));
          await this._setReadableUnsafe('preset', 'user');
          for (const ch of ['red', 'green', 'blue']) {
            results.push(await this._setReadableUnsafe(ch, gains[ch]));
          }
        } else if (Object.hasOwn(READABLE_SETTINGS, k)) {
          results.push(await this._setReadableUnsafe(k, v));
        } else if (Object.hasOwn(MENU_ONLY_MAP, k)) {
          results.push(await this._setMenuOnlyUnsafe(k, v));
        }
      }
      this.emit('change', { batch: true, results });
      return { ok: true, results };
    });
  }

  async blank(mode = 'standby') {
    return this._enqueue(async () => {
      const code = mode === 'off' ? POWER_MODES.off : POWER_MODES.standby;
      await this.bridge.writeVcp(VCP_CODES.POWER_MODE, code);
      this._idleState = 'blanked';
      this._manualBlank = true;
      if (this._readableCache) {
        this._readableCache.powerModeRaw = code;
        this._readableCache.powerMode = formatSymbolic(POWER_MODES, code);
        this._readableCacheAt = Date.now();
      }
      this.emit('change', { setting: 'powerMode', value: mode });
      return { ok: true, powerMode: mode, code };
    });
  }

  async unblank() {
    return this._enqueue(async () => {
      await this.bridge.writeVcp(VCP_CODES.POWER_MODE, POWER_MODES.on);
      this._idleState = 'active';
      this._manualBlank = false;
      if (this._readableCache) {
        this._readableCache.powerModeRaw = POWER_MODES.on;
        this._readableCache.powerMode = 'on';
        this._readableCacheAt = Date.now();
      }
      this.emit('change', { setting: 'powerMode', value: 'on' });
      return { ok: true, powerMode: 'on', code: POWER_MODES.on };
    });
  }

  async setRotation(degrees) {
    const deg = Number(degrees);
    if (![0, 90, 180, 270].includes(deg)) {
      throw new SafetyRefusedError(`Rotation must be 0, 90, 180, or 270, got ${degrees}`, 'INVALID_VALUE');
    }
    return this._enqueue(async () => {
      const res = await this.bridge.setDisplayRotation(deg);
      const ok = res?.ok !== false;
      if (ok && (deg === 0 || deg === 180)) {
        this.remembered.rotate = String(deg);
        this._saveRemembered();
      }
      this.emit('change', { setting: 'rotation', value: deg, ok });
      return { ...res, ok, degrees: deg };
    });
  }

  async osdOpen(opts = {}) {
    return this._enqueue(async () => {
      const dcr = opts.dcr ?? (this.remembered.dcr === 'on');
      await this._sendOsdSequenceUnsafe(OPEN_KEYS);
      this.osd.recordOpen(dcr);
      this._invalidateReadableCache();
      return { ok: true, keysSent: [...OPEN_KEYS], where: this.osd.where() };
    });
  }

  async osdClose() {
    return this._enqueue(async () => {
      await this._sendOsdSequenceUnsafe(CLOSE_KEYS);
      this.osd.recordClose();
      this._invalidateReadableCache();
      return { ok: true, keysSent: [...CLOSE_KEYS], where: this.osd.where() };
    });
  }

  async osdPress(key, opts = {}) {
    return this._enqueue(async () => {
      const repeat = Math.max(1, Math.min(50, Number(opts.repeat) || 1));
      for (let i = 0; i < repeat; i += 1) {
        this.osd.assertCanSend(key, opts);
        await this._sendOsdKeyUnsafe(key);
        this.osd.recordKey(key);
      }
      this._invalidateReadableCache();
      return { ok: true, key, repeat, where: this.osd.where() };
    });
  }

  osdWhere() {
    return this.osd.where();
  }

  async pollOrientation() {
    return this._enqueue(async () => {
      const reply = await this.bridge.transactHid(buildHidReadFrame(HID_CONSTANTS.CMD_READ_ANGLE));
      const angle = parseHidAngleReply(reply);
      const changed = angle.angleCode !== this.lastAngle.angleCode;
      this.lastAngle = angle;
      if (changed) this.emit('angle', angle);
      return { ...angle, changed };
    });
  }

  setIdlePolicy(policy = {}) {
    this.idlePolicy = {
      enabled: policy.enabled ?? (Number(policy.dimAfterSec) > 0 || Number(policy.blankAfterSec) > 0),
      dimAfterSec: Math.max(0, Number(policy.dimAfterSec) || 0),
      dimBacklight: Math.max(0, Math.min(100, Number(policy.dimBacklight ?? 12))),
      blankAfterSec: Math.max(0, Number(policy.blankAfterSec) || 0),
    };
    return { ...this.idlePolicy };
  }

  async onActivity(idleMs) {
    const p = this.idlePolicy;
    if (!p.enabled || this._manualBlank) return { action: 'none', state: this._idleState };
    const idleSec = idleMs / 1000;

    if (p.blankAfterSec > 0 && idleSec >= p.blankAfterSec) {
      if (this._idleState !== 'blanked') {
        await this._enqueue(async () => {
          if (this._savedBacklight == null) {
            const bl = await this.bridge.readVcp(VCP_CODES.BACKLIGHT);
            this._savedBacklight = bl.current;
          }
          await this.bridge.writeVcp(VCP_CODES.POWER_MODE, POWER_MODES.standby);
          this._idleState = 'blanked';
          if (this._readableCache) {
            this._readableCache.powerModeRaw = POWER_MODES.standby;
            this._readableCache.powerMode = 'standby';
            this._readableCacheAt = Date.now();
          }
        });
        return { action: 'blanked', state: this._idleState };
      }
      return { action: 'none', state: this._idleState };
    }

    if (p.dimAfterSec > 0 && idleSec >= p.dimAfterSec) {
      if (this._idleState === 'active') {
        await this._enqueue(async () => {
          const bl = await this.bridge.readVcp(VCP_CODES.BACKLIGHT);
          this._savedBacklight = bl.current;
          await this.bridge.writeVcp(VCP_CODES.BACKLIGHT, p.dimBacklight);
          this._idleState = 'dimmed';
          if (this._readableCache) {
            this._readableCache.backlight = p.dimBacklight;
            this._readableCacheAt = Date.now();
          }
        });
        return { action: 'dimmed', state: this._idleState };
      }
      return { action: 'none', state: this._idleState };
    }

    // Active again: wake and restore backlight
    if (this._idleState !== 'active') {
      const restore = this._savedBacklight;
      await this._enqueue(async () => {
        if (this._idleState === 'blanked') {
          await this.bridge.writeVcp(VCP_CODES.POWER_MODE, POWER_MODES.on);
        }
        if (restore != null) {
          await this.bridge.writeVcp(VCP_CODES.BACKLIGHT, restore);
        }
        if (this._readableCache) {
          this._readableCache.powerModeRaw = POWER_MODES.on;
          this._readableCache.powerMode = 'on';
          if (restore != null) this._readableCache.backlight = restore;
          this._readableCacheAt = Date.now();
        }
        this._savedBacklight = null;
        this._idleState = 'active';
      });
      return { action: 'restored', state: this._idleState, backlight: restore };
    }
    return { action: 'none', state: this._idleState };
  }
}
