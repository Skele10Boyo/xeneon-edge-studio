import { HID_CONSTANTS, MENU_ONLY_MAP } from './protocol-spec.mjs';
import { SafetyRefusedError } from './frame-gate.mjs';

export const OSD_MENU = Object.freeze([
  Object.freeze({
    name: 'Picture',
    entries: Object.freeze([
      Object.freeze({ name: 'Brightness', isReset: false }),
      Object.freeze({ name: 'Contrast', isReset: false }),
      Object.freeze({ name: 'Sharpness', isReset: false }),
      Object.freeze({ name: 'Effect', isReset: false }),
    ]),
  }),
  Object.freeze({
    name: 'Colour',
    entries: Object.freeze([
      Object.freeze({ name: 'Temperature', isReset: false }),
      Object.freeze({ name: 'R', isReset: false }),
      Object.freeze({ name: 'G', isReset: false }),
      Object.freeze({ name: 'B', isReset: false }),
      Object.freeze({ name: 'Saturation', isReset: false }),
    ]),
  }),
  Object.freeze({
    name: 'Display',
    entries: Object.freeze([
      Object.freeze({ name: 'Low Blue Light', isReset: false }),
      Object.freeze({ name: 'Aspect', isReset: false }),
      Object.freeze({ name: 'DCR', isReset: false }),
      Object.freeze({ name: 'Rotate', isReset: false }),
      Object.freeze({ name: 'OD', isReset: false }),
    ]),
  }),
  Object.freeze({
    name: 'Audio',
    entries: Object.freeze([
      Object.freeze({ name: 'Volume', isReset: false }),
      Object.freeze({ name: 'Mute', isReset: false }),
      Object.freeze({ name: 'Audio Source', isReset: false }),
    ]),
  }),
  Object.freeze({
    name: 'Misc',
    entries: Object.freeze([
      Object.freeze({ name: 'Language', isReset: false }),
      Object.freeze({ name: 'Menu Time', isReset: false }),
      Object.freeze({ name: 'OSD H Position', isReset: false }),
      Object.freeze({ name: 'OSD V Position', isReset: false }),
      Object.freeze({ name: 'Reset', isReset: true }),
    ]),
  }),
]);

export const PICTURE_PAGE = 0;
export const MISC_PAGE = 4;
export const DCR_PICTURE_FIRST_ENTRY = 2;

export const KEY_TO_SELECTOR = Object.freeze({
  select: HID_CONSTANTS.KEY_SELECT,
  right: HID_CONSTANTS.KEY_RIGHT,
  left: HID_CONSTANTS.KEY_LEFT,
  back: HID_CONSTANTS.KEY_BACK,
});

export const OPEN_KEYS = Object.freeze(['back', 'back', 'back', 'select']);
export const CLOSE_KEYS = Object.freeze(['back', 'back', 'back']);

export function pressOsdKeyInModel(state, key) {
  if (!Object.hasOwn(KEY_TO_SELECTOR, key)) {
    throw new SafetyRefusedError(`Unknown OSD key '${key}'`, 'OSD_KEY_INVALID');
  }
  const s = { ...state };
  if (key === 'back') {
    if (s.level === 'editing') return { ...s, level: 'entries' };
    if (s.level === 'entries') return { ...s, level: 'pages', entry: null };
    if (s.level === 'pages') return { ...s, level: 'closed', page: null, entry: null, resetTouched: false };
    return s;
  }

  if (key === 'select') {
    if (s.level === 'closed') {
      return { ...s, level: 'pages', page: PICTURE_PAGE, entry: null, resetTouched: false };
    }
    if (s.level === 'pages') {
      const firstEntry = s.page === PICTURE_PAGE && s.dcr ? DCR_PICTURE_FIRST_ENTRY : 0;
      const onReset = Boolean(OSD_MENU[s.page]?.entries[firstEntry]?.isReset);
      return {
        ...s,
        level: 'entries',
        entry: firstEntry,
        resetTouched: s.resetTouched || onReset,
      };
    }
    if (s.level === 'entries') {
      const entry = OSD_MENU[s.page]?.entries[s.entry];
      if (entry?.isReset) {
        return { ...s, level: 'closed', page: null, entry: null, resetTouched: true };
      }
      return { ...s, level: 'editing' };
    }
    if (s.level === 'editing') {
      return { ...s, level: 'entries' };
    }
    return s;
  }

  // left / right
  const dir = key === 'right' ? 1 : -1;
  if (s.level === 'closed') {
    throw new SafetyRefusedError(`Cannot send '${key}' while OSD menu is closed`, 'OSD_CLOSED');
  }
  if (s.level === 'pages') {
    const nextPage = (s.page + dir + OSD_MENU.length) % OSD_MENU.length;
    return { ...s, page: nextPage };
  }
  if (s.level === 'entries') {
    const entries = OSD_MENU[s.page].entries;
    const nextEntry = (s.entry + dir + entries.length) % entries.length;
    const onReset = Boolean(entries[nextEntry]?.isReset);
    return { ...s, entry: nextEntry, resetTouched: s.resetTouched || onReset };
  }
  return s;
}

function openedState(dcrActive) {
  return {
    level: 'pages',
    page: PICTURE_PAGE,
    entry: null,
    dcr: Boolean(dcrActive),
    resetTouched: false,
  };
}

function walkChecked(initialState, keys) {
  let state = initialState;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key === 'select' && state.level === 'entries') {
      const entry = OSD_MENU[state.page]?.entries[state.entry];
      if (entry?.isReset) {
        throw new SafetyRefusedError(
          `Key #${i + 1} (select) would trigger Misc > Reset`,
          'OSD_RESET_RISK',
        );
      }
    }
    if (state.level === 'closed' && (key === 'left' || key === 'right')) {
      throw new SafetyRefusedError(
        `Key #${i + 1} (${key}) reached closed menu with unknown effect`,
        'OSD_CLOSED_DRIFT',
      );
    }
    state = pressOsdKeyInModel(state, key);
  }
  return state;
}

export function verifySingleLostKeySafety(keys, dcrActive = false) {
  const fullRun = [...keys, ...CLOSE_KEYS];
  // Check baseline path first (never enter Misc page or hit Reset)
  let base = openedState(dcrActive);
  for (let i = 0; i < fullRun.length; i += 1) {
    const key = fullRun[i];
    if (key === 'select' && base.level === 'pages' && base.page === MISC_PAGE) {
      throw new SafetyRefusedError(
        `Planned OSD sequence enters Misc page at key #${i + 1}`,
        'OSD_MISC_FORBIDDEN',
      );
    }
    if (key === 'select' && base.level === 'entries' && OSD_MENU[base.page]?.entries[base.entry]?.isReset) {
      throw new SafetyRefusedError(
        `Planned OSD sequence selects Reset at key #${i + 1}`,
        'OSD_RESET_REFUSED',
      );
    }
    base = pressOsdKeyInModel(base, key);
  }

  // Exhaustive single-lost-key simulation across every key in fullRun
  for (let lost = 0; lost < fullRun.length; lost += 1) {
    const variant = fullRun.filter((_, idx) => idx !== lost);
    try {
      walkChecked(openedState(dcrActive), variant);
    } catch (err) {
      throw new SafetyRefusedError(
        `Single-lost-key safety check failed when dropping key #${lost + 1} (${fullRun[lost]}): ${err.message}`,
        'OSD_LOST_KEY_UNSAFE',
      );
    }
  }
  return true;
}

export function planMenuSettingEdit(settingName, targetValue, currentValue, dcrActive = false) {
  const def = MENU_ONLY_MAP[settingName];
  if (!def) {
    throw new SafetyRefusedError(
      `Setting '${settingName}' is not an automated menu-only setting (Misc entries are forbidden).`,
      'OSD_SETTING_FORBIDDEN',
    );
  }
  const pageIdx = OSD_MENU.findIndex((p) => p.name === def.page);
  if (pageIdx < 0 || pageIdx === MISC_PAGE) {
    throw new SafetyRefusedError(`Setting '${settingName}' lives on the forbidden Misc page.`, 'OSD_MISC_FORBIDDEN');
  }
  const entryIdx = OSD_MENU[pageIdx].entries.findIndex((e) => e.name === def.entry);
  if (entryIdx < 0 || OSD_MENU[pageIdx].entries[entryIdx].isReset) {
    throw new SafetyRefusedError(`Setting '${settingName}' targets a forbidden OSD entry.`, 'OSD_RESET_REFUSED');
  }

  // Validate and normalize target value
  let normalizedTarget;
  let normalizedCurrent = currentValue;
  if (def.kind === 'slider') {
    const n = Number(targetValue);
    if (!Number.isInteger(n) || n < def.min || n > def.max) {
      throw new SafetyRefusedError(
        `${settingName} must be an integer ${def.min}..${def.max}, got ${targetValue}`,
        'OSD_VALUE_RANGE',
      );
    }
    normalizedTarget = n;
  } else {
    const lower = String(targetValue).trim().toLowerCase();
    const match = def.options.find((opt) => opt.toLowerCase() === lower);
    if (!match) {
      throw new SafetyRefusedError(
        `${settingName} must be one of [${def.options.join(', ')}], got '${targetValue}'`,
        'OSD_VALUE_RANGE',
      );
    }
    normalizedTarget = match;
    if (normalizedCurrent == null || !def.options.includes(String(normalizedCurrent).toLowerCase())) {
      normalizedCurrent = def.defaultValue;
    } else {
      normalizedCurrent = String(normalizedCurrent).toLowerCase();
    }
  }

  // Build navigation path: forward `right` only across pages, then `select` into page
  const pathKeys = [];
  for (let i = 0; i < pageIdx; i += 1) pathKeys.push('right');
  pathKeys.push('select');

  let cursor = walkChecked(openedState(dcrActive), pathKeys);
  const entryCount = OSD_MENU[pageIdx].entries.length;
  let steps = 0;
  while (cursor.entry !== entryIdx && steps <= entryCount) {
    pathKeys.push('right');
    cursor = pressOsdKeyInModel(cursor, 'right');
    steps += 1;
  }
  if (cursor.entry !== entryIdx) {
    throw new SafetyRefusedError(`Could not reach ${def.page} > ${def.entry} from initial cursor`, 'OSD_UNREACHABLE');
  }
  pathKeys.push('select'); // Enter editing mode

  let valueKeys = [];
  if (def.kind === 'slider') {
    // Clamp against hardware stop, then step to exact value (cheaper end wins)
    const span = def.max - def.min + 1;
    const up = normalizedTarget - def.min;
    const down = def.max - normalizedTarget;
    if (up > down) {
      valueKeys = [...Array(span).fill('right'), ...Array(down).fill('left')];
    } else {
      valueKeys = [...Array(span).fill('left'), ...Array(up).fill('right')];
    }
  } else {
    if (normalizedTarget === normalizedCurrent) {
      return {
        setting: def.name,
        target: normalizedTarget,
        current: normalizedCurrent,
        noop: true,
        pathKeys: [],
        valueKeys: [],
        keys: [],
      };
    }
    const size = def.options.length;
    const curIdx = def.options.indexOf(normalizedCurrent);
    const tgtIdx = def.options.indexOf(normalizedTarget);
    const fwd = (tgtIdx - curIdx + size) % size;
    const bwd = size - fwd;
    valueKeys = fwd <= bwd ? Array(fwd).fill('right') : Array(bwd).fill('left');
  }

  const keys = [...pathKeys, ...valueKeys];
  verifySingleLostKeySafety(keys, dcrActive);

  return {
    setting: def.name,
    target: normalizedTarget,
    current: normalizedCurrent,
    noop: false,
    pathKeys,
    valueKeys,
    keys,
  };
}

export class OsdSessionTracker {
  constructor(opts = {}) {
    this.now = opts.now || (() => Date.now());
    this.maxAgeMs = opts.maxAgeMs ?? HID_CONSTANTS.MENU_AUTO_CLOSE_MS;
    this.state = {
      level: 'unknown',
      page: null,
      entry: null,
      dcr: false,
      resetTouched: false,
      lastKeyTime: null,
      unknownReason: 'OSD session has not been opened yet',
    };
  }

  _isExpired(at) {
    if (this.state.level === 'unknown' || this.state.level === 'closed') return false;
    if (this.state.lastKeyTime == null) return true;
    return at - this.state.lastKeyTime > this.maxAgeMs;
  }

  where(at = this.now()) {
    if (this._isExpired(at)) {
      return {
        known: false,
        level: 'unknown',
        page: null,
        pageName: null,
        entry: null,
        entryName: null,
        onReset: false,
        resetTouched: false,
        dcr: this.state.dcr,
        ageMs: at - this.state.lastKeyTime,
        unknownReason: `Tracked OSD state expired after ${this.maxAgeMs}ms (menu auto-closed)`,
      };
    }
    const known = this.state.level !== 'unknown';
    const pageName = this.state.page != null ? OSD_MENU[this.state.page]?.name ?? null : null;
    const entryObj = this.state.page != null && this.state.entry != null
      ? OSD_MENU[this.state.page]?.entries[this.state.entry] ?? null
      : null;
    return {
      known,
      level: this.state.level,
      page: this.state.page,
      pageName,
      entry: this.state.entry,
      entryName: entryObj?.name ?? null,
      onReset: Boolean(entryObj?.isReset),
      resetTouched: this.state.resetTouched,
      dcr: this.state.dcr,
      ageMs: this.state.lastKeyTime != null ? Math.max(0, at - this.state.lastKeyTime) : null,
      unknownReason: this.state.unknownReason,
    };
  }

  recordOpen(dcrActive = false, at = this.now()) {
    this.state = {
      level: 'pages',
      page: PICTURE_PAGE,
      entry: null,
      dcr: Boolean(dcrActive),
      resetTouched: false,
      lastKeyTime: at,
      unknownReason: null,
    };
  }

  recordClose(at = this.now()) {
    this.state = {
      level: 'closed',
      page: null,
      entry: null,
      dcr: this.state.dcr,
      resetTouched: false,
      lastKeyTime: at,
      unknownReason: null,
    };
  }

  markUnknown(reason) {
    this.state = {
      ...this.state,
      level: 'unknown',
      page: null,
      entry: null,
      resetTouched: false,
      unknownReason: reason,
    };
  }

  assertCanSend(key, opts = {}, at = this.now()) {
    if (!Object.hasOwn(KEY_TO_SELECTOR, key)) {
      throw new SafetyRefusedError(`Unknown OSD key '${key}'`, 'OSD_KEY_INVALID');
    }
    const w = this.where(at);
    if (key === 'back') return; // Always safe to back out
    if (!w.known) {
      throw new SafetyRefusedError(
        `Cannot send '${key}': ${w.unknownReason}. Call osdOpen() first.`,
        'OSD_UNKNOWN_STATE',
      );
    }
    if (w.level === 'closed' && (key === 'left' || key === 'right')) {
      throw new SafetyRefusedError(`Cannot send '${key}' while OSD menu is closed.`, 'OSD_CLOSED');
    }
    if (key === 'select' && w.level === 'entries') {
      if (w.onReset || (w.page === MISC_PAGE && w.resetTouched)) {
        if (opts.confirmReset !== 'RESET') {
          throw new SafetyRefusedError(
            'Refusing SELECT on Misc page while Reset is focused or was touched during this menu session. Pass confirmReset: "RESET" to override.',
            'OSD_RESET_REFUSED',
          );
        }
      }
    }
  }

  recordKey(key, at = this.now()) {
    const w = this.where(at);
    if (!w.known && key !== 'back') {
      this.markUnknown('Key sent from unknown state');
      return;
    }
    if (key === 'back' && !w.known) {
      return;
    }
    const next = pressOsdKeyInModel(
      {
        level: this.state.level,
        page: this.state.page,
        entry: this.state.entry,
        dcr: this.state.dcr,
        resetTouched: this.state.resetTouched,
      },
      key,
    );
    this.state = {
      ...next,
      lastKeyTime: at,
      unknownReason: next.level === 'closed' && this.state.resetTouched && key === 'select'
        ? 'Reset was selected; state must be re-synced'
        : null,
    };
    if (w.onReset && key === 'select') {
      this.markUnknown('Reset was selected; display state is unknown');
    }
  }
}
