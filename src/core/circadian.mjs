/**
 * Circadian Display Sync — smoothly transitions Xeneon Edge white balance (Kelvin)
 * and optional backlight between daytime and nighttime values following local sunrise/sunset.
 */
import { MIN_KELVIN, MAX_KELVIN } from './kelvin-rgb.mjs';

export const DEFAULT_CIRCADIAN = Object.freeze({
  enabled: false,
  dayKelvin: 6500,
  nightKelvin: 3800,
  adjustBacklight: false,
  dayBacklight: 80,
  nightBacklight: 25,
  transitionMin: 60,
});

function clampInt(raw, min, max, fallback) {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeCircadian(raw = {}) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    enabled: Boolean(r.enabled),
    dayKelvin: clampInt(r.dayKelvin, MIN_KELVIN, MAX_KELVIN, DEFAULT_CIRCADIAN.dayKelvin),
    nightKelvin: clampInt(r.nightKelvin, MIN_KELVIN, MAX_KELVIN, DEFAULT_CIRCADIAN.nightKelvin),
    adjustBacklight: Boolean(r.adjustBacklight),
    dayBacklight: clampInt(r.dayBacklight, 5, 100, DEFAULT_CIRCADIAN.dayBacklight),
    nightBacklight: clampInt(r.nightBacklight, 5, 100, DEFAULT_CIRCADIAN.nightBacklight),
    transitionMin: clampInt(r.transitionMin, 15, 180, DEFAULT_CIRCADIAN.transitionMin),
  };
}

function parseHm(iso, fallbackMin, fallbackLabel) {
  if (iso) {
    const m = String(iso).match(/T(\d{2}):(\d{2})/);
    if (m) {
      const h = Number(m[1]);
      const mi = Number(m[2]);
      if (h >= 0 && h < 24 && mi >= 0 && mi < 60) {
        return { minutes: h * 60 + mi, label: `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}` };
      }
    }
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) {
      const h = d.getHours();
      const mi = d.getMinutes();
      return { minutes: h * 60 + mi, label: `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}` };
    }
  }
  return { minutes: fallbackMin, label: fallbackLabel };
}

function cosineRamp(x) {
  const t = Math.max(0, Math.min(1, x));
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

/**
 * Computes smooth circadian white-balance (Kelvin) and optional backlight target.
 */
export function computeCircadianTarget(rawCfg, { now = new Date(), sunriseIso = null, sunsetIso = null } = {}) {
  const cfg = sanitizeCircadian(rawCfg);
  const rise = parseHm(sunriseIso, 6 * 60 + 30, '06:30');
  const set = parseHm(sunsetIso, 19 * 60 + 30, '19:30');
  const riseMin = rise.minutes;
  const setMin = Math.max(riseMin + cfg.transitionMin + 1, set.minutes);
  const half = cfg.transitionMin / 2;
  const curMin = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;

  let dayFactor = 0;
  let phase = 'night';

  if (curMin >= riseMin - half && curMin <= riseMin + half) {
    dayFactor = cosineRamp((curMin - (riseMin - half)) / cfg.transitionMin);
    phase = 'sunrise';
  } else if (curMin > riseMin + half && curMin < setMin - half) {
    dayFactor = 1;
    phase = 'day';
  } else if (curMin >= setMin - half && curMin <= setMin + half) {
    dayFactor = 1 - cosineRamp((curMin - (setMin - half)) / cfg.transitionMin);
    phase = 'sunset';
  } else {
    dayFactor = 0;
    phase = 'night';
  }

  const rawK = cfg.nightKelvin + (cfg.dayKelvin - cfg.nightKelvin) * dayFactor;
  const kelvin = Math.max(MIN_KELVIN, Math.min(MAX_KELVIN, Math.round(rawK / 50) * 50));
  const backlight = cfg.adjustBacklight
    ? Math.max(5, Math.min(100, Math.round(cfg.nightBacklight + (cfg.dayBacklight - cfg.nightBacklight) * dayFactor)))
    : null;

  return {
    phase,
    dayFactor: Number(dayFactor.toFixed(3)),
    kelvin,
    backlight,
    sunrise: rise.label,
    sunset: set.label,
  };
}

export class CircadianController {
  constructor() {
    this.lastApplied = null; // { kelvin, backlight, at }
  }

  reset() {
    this.lastApplied = null;
  }

  async applyIfDue({ config, now = new Date(), sunriseIso = null, sunsetIso = null, hw, skip = false, force = false } = {}) {
    const cfg = sanitizeCircadian(config);
    const target = computeCircadianTarget(cfg, { now, sunriseIso, sunsetIso });
    if (!force && (!cfg.enabled || skip || !hw)) {
      return { applied: false, reason: !cfg.enabled ? 'disabled' : skip ? 'skipped' : 'no-hw', target };
    }
    if (!hw) return { applied: false, reason: 'no-hw', target };

    const prev = this.lastApplied;
    const needKelvin = force || !prev || Math.abs(target.kelvin - prev.kelvin) >= 100;
    const needBacklight = cfg.adjustBacklight && target.backlight !== null && (
      force || !prev || prev.backlight === null || Math.abs(target.backlight - prev.backlight) >= 3
    );

    if (!needKelvin && !needBacklight) {
      return { applied: false, reason: 'within-threshold', target };
    }

    if (needKelvin) await hw.setKelvin(target.kelvin);
    if (needBacklight) await hw.setSetting('backlight', target.backlight);
    this.lastApplied = {
      kelvin: needKelvin ? target.kelvin : (prev?.kelvin ?? target.kelvin),
      backlight: cfg.adjustBacklight ? (needBacklight ? target.backlight : (prev?.backlight ?? target.backlight)) : null,
      at: new Date().toISOString(),
    };
    return {
      applied: true,
      kelvinChanged: needKelvin,
      backlightChanged: needBacklight,
      target,
      lastApplied: { ...this.lastApplied },
    };
  }
}
