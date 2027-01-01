/**
 * Procedural Web Audio focus soundscape mixer & 8-pad soundboard.
 * Lazy-initializes AudioContext strictly on user gestures so headless/autoplay stays silent.
 */

export const AMBIENT_LAYERS = Object.freeze([
  { id: 'rain', label: 'Rain', icon: '🌧' },
  { id: 'brown', label: 'Brown', icon: '🌊' },
  { id: 'pink', label: 'Pink', icon: '🍃' },
  { id: 'vinyl', label: 'Vinyl', icon: '📻' },
  { id: 'drone', label: 'Drone', icon: '〰' },
]);

export const SOUNDBOARD_PADS = Object.freeze([
  { id: 'chime', label: 'Chime', icon: '🔔', color: '#38bdf8' },
  { id: 'horn', label: 'Horn', icon: '📯', color: '#f59e0b' },
  { id: 'rimshot', label: 'Rimshot', icon: '🥁', color: '#f43f5e' },
  { id: 'coin', label: 'Coin', icon: '🪙', color: '#facc15' },
  { id: 'powerup', label: 'Power', icon: '⚡', color: '#a855f7' },
  { id: 'success', label: 'Clear', icon: '✅', color: '#10b981' },
  { id: 'buzzer', label: 'Buzz', icon: '❌', color: '#ef4444' },
  { id: 'gong', label: 'Gong', icon: '🧘', color: '#14b8a6' },
]);

export const AMBIENT_PRESETS = Object.freeze({
  'rainy-study': { rain: 55, vinyl: 28, brown: 15, pink: 0, drone: 0 },
  'deep-brown': { rain: 0, vinyl: 0, brown: 65, pink: 20, drone: 0 },
  'night-drone': { rain: 20, vinyl: 0, brown: 0, pink: 10, drone: 48 },
  off: { rain: 0, vinyl: 0, brown: 0, pink: 0, drone: 0 },
});

function createNoiseBuffer(ctx, kind, durationSec = 3) {
  const len = Math.floor(ctx.sampleRate * durationSec);
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let lastOut = 0;
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    if (kind === 'brown') {
      data[i] = (lastOut + 0.02 * white) / 1.02;
      lastOut = data[i];
      data[i] *= 3.2;
    } else if (kind === 'pink') {
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    } else if (kind === 'vinyl') {
      const crackle = Math.random() < 0.0022 ? (Math.random() * 2 - 1) * 0.7 : 0;
      const hiss = white * 0.04;
      data[i] = crackle + hiss;
    } else {
      data[i] = white * 0.5;
    }
  }
  return buf;
}

function isPreview() {
  return typeof document !== 'undefined' && document.documentElement?.classList.contains('preview');
}

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.levels = { rain: 0, brown: 0, pink: 0, vinyl: 0, drone: 0 };
    this._nodes = new Map();
    this._customUrl = null;
    this._customName = '';
    this._customAudio = null;
    this._suspendTimer = null;
    this._padBusyUntil = 0;
  }

  _scheduleIdleSuspend() {
    clearTimeout(this._suspendTimer);
    if (this.anyActive() || !this.ctx) return;
    const wait = Math.max(700, this._padBusyUntil - Date.now());
    this._suspendTimer = setTimeout(() => {
      this._suspendTimer = null;
      if (!this.anyActive() && Date.now() >= this._padBusyUntil && this.ctx?.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
    }, wait);
  }

  _ensureCtx() {
    if (isPreview()) return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) this.ctx = new AudioCtx();
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  }

  _buildLayer(id) {
    const ctx = this._ensureCtx();
    if (!ctx) return null;
    if (this._nodes.has(id)) return this._nodes.get(id);
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(ctx.destination);

    if (id === 'drone') {
      const o1 = ctx.createOscillator();
      const o2 = ctx.createOscillator();
      const lp = ctx.createBiquadFilter();
      o1.type = 'sine';
      o2.type = 'triangle';
      o1.frequency.value = 110;
      o2.frequency.value = 164.81;
      lp.type = 'lowpass';
      lp.frequency.value = 320;
      o1.connect(lp);
      o2.connect(lp);
      lp.connect(gain);
      o1.start();
      o2.start();
      const entry = { gain, stop: () => { try { o1.stop(); o2.stop(); } catch {} } };
      this._nodes.set(id, entry);
      return entry;
    }

    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, id === 'rain' ? 'white' : id, 3);
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    if (id === 'rain') {
      filter.type = 'bandpass';
      filter.frequency.value = 1200;
      filter.Q.value = 0.55;
    } else if (id === 'brown') {
      filter.type = 'lowpass';
      filter.frequency.value = 420;
    } else if (id === 'pink') {
      filter.type = 'lowpass';
      filter.frequency.value = 1800;
    } else {
      filter.type = 'highpass';
      filter.frequency.value = 900;
    }
    src.connect(filter);
    filter.connect(gain);
    src.start();
    const entry = { gain, stop: () => { try { src.stop(); } catch {} } };
    this._nodes.set(id, entry);
    return entry;
  }

  setLayer(id, pct) {
    if (isPreview() || !(id in this.levels)) return;
    const clamped = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    this.levels[id] = clamped;
    if (clamped > 0) clearTimeout(this._suspendTimer);
    if (clamped === 0 && !this._nodes.has(id)) {
      this._scheduleIdleSuspend();
      return;
    }
    const node = this._buildLayer(id);
    if (!node || !this.ctx) return;
    const scale = id === 'drone' ? 0.14 : id === 'vinyl' ? 0.25 : 0.36;
    node.gain.gain.setTargetAtTime((clamped / 100) * scale, this.ctx.currentTime, 0.08);
    if (!this.anyActive()) this._scheduleIdleSuspend();
  }

  applyPreset(name) {
    const p = AMBIENT_PRESETS[name];
    if (!p) return;
    for (const [k, v] of Object.entries(p)) this.setLayer(k, v);
  }

  stopAll() {
    this.applyPreset('off');
  }

  anyActive() {
    return Object.values(this.levels).some((v) => v > 0);
  }

  getCustomClipName() {
    return this._customName;
  }

  loadCustomFile(file) {
    if (!file) return false;
    if (this._customUrl) URL.revokeObjectURL(this._customUrl);
    this._customUrl = URL.createObjectURL(file);
    this._customName = String(file.name || 'Custom clip').slice(0, 28);
    this._customAudio = new Audio(this._customUrl);
    return true;
  }

  playCustomClip() {
    if (isPreview() || !this._customAudio) return false;
    this._customAudio.currentTime = 0;
    this._customAudio.play().catch(() => {});
    return true;
  }

  playPad(id) {
    if (isPreview()) return;
    const ctx = this._ensureCtx();
    if (!ctx) return;
    this._padBusyUntil = Date.now() + 2200;
    this._scheduleIdleSuspend();
    const now = ctx.currentTime;
    const tone = (freq, start, dur, type = 'sine', peak = 0.18, endFreq = null) => {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + start);
      if (endFreq != null) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + start + dur);
      g.gain.setValueAtTime(0.0001, now + start);
      g.gain.linearRampToValueAtTime(peak, now + start + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur + 0.02);
    };

    switch (id) {
      case 'chime':
        tone(587.33, 0, 0.55, 'sine', 0.16);
        tone(880, 0.09, 0.65, 'sine', 0.14);
        break;
      case 'horn':
        tone(220, 0, 0.14, 'sawtooth', 0.09);
        tone(277.18, 0.0, 0.14, 'sawtooth', 0.08);
        tone(220, 0.18, 0.35, 'sawtooth', 0.1);
        tone(277.18, 0.18, 0.35, 'sawtooth', 0.09);
        break;
      case 'rimshot': {
        tone(180, 0, 0.09, 'triangle', 0.2, 70);
        tone(140, 0.16, 0.08, 'triangle', 0.18, 60);
        const src = ctx.createBufferSource();
        src.buffer = createNoiseBuffer(ctx, 'white', 0.35);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.18, now + 0.32);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.62);
        src.connect(g);
        g.connect(ctx.destination);
        src.start(now + 0.32);
        break;
      }
      case 'coin':
        tone(987.77, 0, 0.09, 'square', 0.08);
        tone(1318.5, 0.07, 0.28, 'square', 0.08);
        break;
      case 'powerup':
        [330, 392, 523.25, 659.25, 783.99].forEach((f, i) => tone(f, i * 0.055, 0.16, 'triangle', 0.12));
        break;
      case 'success':
        tone(523.25, 0, 0.22, 'triangle', 0.15);
        tone(659.25, 0.1, 0.22, 'triangle', 0.15);
        tone(783.99, 0.2, 0.42, 'triangle', 0.16);
        break;
      case 'buzzer':
        tone(135, 0, 0.38, 'sawtooth', 0.12, 95);
        tone(128, 0, 0.38, 'square', 0.07, 88);
        break;
      case 'gong':
        tone(98, 0, 1.8, 'sine', 0.22, 92);
        tone(196, 0, 1.4, 'triangle', 0.08, 184);
        tone(293.66, 0, 1.1, 'sine', 0.05, 282);
        break;
      default:
        break;
    }
  }
}

export const soundEngine = new SoundEngine();
