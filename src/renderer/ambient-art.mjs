/**
 * Multi-touch / pointer-reactive Canvas ambient art engine.
 * Supports 5 scenes usable inline inside a dashboard tile or full-screen on the 2560x720 strip.
 */

export const AMBIENT_SCENES = Object.freeze([
  { id: 'starfield', label: 'Starfield' },
  { id: 'orbs', label: 'Orbs' },
  { id: 'rain', label: 'Rain' },
  { id: 'synthgrid', label: 'Grid' },
  { id: 'ripples', label: 'Ripples' },
]);

function makeStars(n = 110) {
  return Array.from({ length: n }, () => ({
    x: Math.random() * 2 - 1,
    y: Math.random() * 2 - 1,
    z: Math.random(),
  }));
}

function makeOrbs(n = 9) {
  return Array.from({ length: n }, (_, i) => ({
    x: Math.random(),
    y: Math.random(),
    vx: (Math.random() - 0.5) * 0.0022,
    vy: (Math.random() - 0.5) * 0.0022,
    r: 0.14 + (i % 3) * 0.07,
    alt: i % 2 === 1,
  }));
}

function makeDrops(n = 75) {
  return Array.from({ length: n }, () => ({
    x: Math.random(),
    y: Math.random(),
    len: 0.05 + Math.random() * 0.1,
    speed: 0.008 + Math.random() * 0.015,
    alpha: 0.18 + Math.random() * 0.45,
  }));
}

export class AmbientArtController {
  constructor() {
    this.scene = 'starfield';
    this.pointer = { x: 0.5, y: 0.5, down: false };
    this.stars = makeStars(120);
    this.orbs = makeOrbs(9);
    this.drops = makeDrops(80);
    this.ripples = [];
    this.gridPhase = 0;
    this._bound = new WeakSet();
  }

  setScene(scene) {
    if (AMBIENT_SCENES.some((s) => s.id === scene)) this.scene = scene;
  }

  bindCanvas(canvas) {
    if (!canvas || this._bound.has(canvas)) return;
    this._bound.add(canvas);
    const updatePos = (e) => {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      this.pointer.x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      this.pointer.y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    };
    canvas.addEventListener('pointermove', (e) => {
      updatePos(e);
      if (this.scene === 'ripples' && (this.pointer.down || Math.random() < 0.25)) {
        this.spawnRipple(this.pointer.x, this.pointer.y);
      }
    });
    canvas.addEventListener('pointerdown', (e) => {
      this.pointer.down = true;
      updatePos(e);
      this.spawnRipple(this.pointer.x, this.pointer.y);
    });
    const up = () => { this.pointer.down = false; };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointerleave', up);
  }

  spawnRipple(x, y) {
    this.ripples.push({ x, y, r: 0.01, alpha: 0.9, alt: Math.random() > 0.5 });
    if (this.ripples.length > 24) this.ripples.shift();
  }

  draw(canvas, nowSec) {
    if (!canvas) return;
    this.bindCanvas(canvas);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(120, Math.floor((canvas.clientWidth || 320) * dpr));
    const h = Math.max(80, Math.floor((canvas.clientHeight || 160) * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    const cs = getComputedStyle(document.body);
    const ac = cs.getPropertyValue('--accent').trim() || '#f59e0b';
    const ac2 = cs.getPropertyValue('--accent-2').trim() || '#38bdf8';

    ctx.fillStyle = '#06090f';
    ctx.fillRect(0, 0, w, h);

    if (this.scene === 'starfield') {
      const cx = w * this.pointer.x;
      const cy = h * this.pointer.y;
      const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.55);
      core.addColorStop(0, `${ac2}28`);
      core.addColorStop(0.4, `${ac}12`);
      core.addColorStop(1, 'transparent');
      ctx.fillStyle = core;
      ctx.fillRect(0, 0, w, h);
      const speed = this.pointer.down ? 0.032 : 0.012;
      for (const s of this.stars) {
        const pz = s.z;
        s.z -= speed;
        if (s.z <= 0.04) {
          s.x = Math.random() * 2 - 1;
          s.y = Math.random() * 2 - 1;
          s.z = 1;
        }
        const x1 = cx + (s.x / s.z) * w * 0.48;
        const y1 = cy + (s.y / s.z) * h * 0.68;
        const x0 = cx + (s.x / Math.min(1, pz + 0.03)) * w * 0.48;
        const y0 = cy + (s.y / Math.min(1, pz + 0.03)) * h * 0.68;
        const bright = Math.max(0.28, 1 - s.z * 0.85);
        ctx.strokeStyle = bright > 0.72 ? ac : ac2;
        ctx.globalAlpha = bright;
        ctx.lineWidth = Math.max(1.4, bright * 3.0 * dpr);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    } else if (this.scene === 'orbs') {
      ctx.globalCompositeOperation = 'lighter';
      for (const o of this.orbs) {
        const dx = this.pointer.x - o.x;
        const dy = this.pointer.y - o.y;
        o.vx += dx * 0.000035 * (this.pointer.down ? 4 : 1);
        o.vy += dy * 0.000035 * (this.pointer.down ? 4 : 1);
        o.vx *= 0.992;
        o.vy *= 0.992;
        o.x += o.vx;
        o.y += o.vy;
        if (o.x < 0 || o.x > 1) o.vx *= -1;
        if (o.y < 0 || o.y > 1) o.vy *= -1;
        const gx = o.x * w;
        const gy = o.y * h;
        const rad = o.r * Math.min(w, h);
        const grad = ctx.createRadialGradient(gx, gy, 0, gx, gy, rad);
        grad.addColorStop(0, o.alt ? ac2 : ac);
        grad.addColorStop(1, 'transparent');
        ctx.globalAlpha = 0.42;
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(gx, gy, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
    } else if (this.scene === 'rain') {
      const slant = (this.pointer.x - 0.5) * 0.08 * w;
      for (const d of this.drops) {
        d.y += d.speed * (this.pointer.down ? 1.8 : 1);
        if (d.y > 1.1) {
          d.y = -0.1;
          d.x = Math.random();
        }
        const x = d.x * w;
        const y = d.y * h;
        ctx.strokeStyle = d.alpha > 0.45 ? ac2 : '#cbd5e1';
        ctx.globalAlpha = d.alpha;
        ctx.lineWidth = 1.4 * dpr;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + slant * d.len, y + d.len * h);
        ctx.stroke();
      }
      this._drawRipples(ctx, w, h, ac, ac2, dpr);
      ctx.globalAlpha = 1;
    } else if (this.scene === 'synthgrid') {
      const horizonY = h * (0.34 + this.pointer.y * 0.16);
      const sunX = w * (0.3 + this.pointer.x * 0.4);
      const sunR = Math.min(w, h) * 0.24;
      const sg = ctx.createLinearGradient(0, horizonY - sunR, 0, horizonY);
      sg.addColorStop(0, ac);
      sg.addColorStop(1, ac2);
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.arc(sunX, horizonY, sunR, Math.PI, 0);
      ctx.fill();

      ctx.strokeStyle = ac2;
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1.4 * dpr;
      this.gridPhase = (this.gridPhase + (this.pointer.down ? 0.04 : 0.018)) % 1;
      for (let i = -8; i <= 8; i++) {
        ctx.beginPath();
        ctx.moveTo(sunX + i * w * 0.025, horizonY);
        ctx.lineTo(sunX + i * w * 0.18, h);
        ctx.stroke();
      }
      for (let r = 0; r < 10; r++) {
        const p = (r + this.gridPhase) / 10;
        const y = horizonY + Math.pow(p, 2.2) * (h - horizonY);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      ctx.strokeStyle = ac;
      ctx.globalAlpha = 0.9;
      ctx.beginPath();
      ctx.moveTo(0, horizonY);
      ctx.lineTo(w, horizonY);
      ctx.stroke();
      ctx.globalAlpha = 1;
    } else {
      if (this.ripples.length === 0 && Math.floor(nowSec * 1.4) !== this._lastAuto) {
        this._lastAuto = Math.floor(nowSec * 1.4);
        this.spawnRipple(0.2 + Math.random() * 0.6, 0.25 + Math.random() * 0.5);
      }
      this._drawRipples(ctx, w, h, ac, ac2, dpr);
    }
  }

  _drawRipples(ctx, w, h, ac, ac2, dpr) {
    const scale = Math.max(w, h) * 0.45;
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.r += 0.012;
      rp.alpha -= 0.014;
      if (rp.alpha <= 0) {
        this.ripples.splice(i, 1);
        continue;
      }
      ctx.strokeStyle = rp.alt ? ac : ac2;
      ctx.globalAlpha = rp.alpha;
      ctx.lineWidth = 2.2 * dpr;
      ctx.beginPath();
      ctx.arc(rp.x * w, rp.y * h, rp.r * scale, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }
}

export const ambientArt = new AmbientArtController();
