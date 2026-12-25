export function drawSparkline(canvas, values, { color = '#f59e0b', max = 100, secondary = null, color2 = '#38bdf8' } = {}) {
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(120, Math.floor(rect.width || 240));
  const h = Math.max(40, Math.floor(rect.height || 64));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Subtle horizontal guide lines
  ctx.strokeStyle = 'rgba(148,163,184,0.12)';
  ctx.lineWidth = 1;
  for (let i = 1; i <= 2; i += 1) {
    const gy = (h / 3) * i;
    ctx.beginPath();
    ctx.moveTo(0, gy);
    ctx.lineTo(w, gy);
    ctx.stroke();
  }

  const plot = (arr, stroke, fillAlpha) => {
    if (!arr || arr.length < 2) return;
    const peak = Math.max(max, ...arr, 1);
    ctx.beginPath();
    arr.forEach((v, i) => {
      const x = (i / (arr.length - 1)) * w;
      const y = h - 4 - (Math.max(0, v) / peak) * (h - 10);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    if (fillAlpha > 0) {
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.globalAlpha = fillAlpha;
      ctx.fillStyle = stroke;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  };

  plot(values, color, 0.16);
  if (secondary) plot(secondary, color2, 0.08);
}

export function drawRadialGauge(canvas, score, color = '#10b981') {
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const size = 96;
  if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
    canvas.width = size * dpr;
    canvas.height = size * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);

  const cx = size / 2;
  const cy = size / 2;
  const r = 38;
  const start = Math.PI * 0.75;
  const span = Math.PI * 1.5;

  ctx.lineWidth = 9;
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(148,163,184,0.18)';
  ctx.beginPath();
  ctx.arc(cx, cy, r, start, start + span);
  ctx.stroke();

  const pct = Math.max(0, Math.min(1, (Number(score) || 0) / 100));
  ctx.strokeStyle = color;
  ctx.beginPath();
  ctx.arc(cx, cy, r, start, start + span * pct);
  ctx.stroke();

  const cs = getComputedStyle(canvas);
  const textCol = cs.getPropertyValue('--text').trim() || '#eef2f7';
  const mutedCol = cs.getPropertyValue('--muted').trim() || '#8b98ae';
  ctx.fillStyle = textCol;
  ctx.font = '800 22px Inter, Segoe UI, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(Math.round(score ?? 0)), cx, cy - 2);
  ctx.fillStyle = mutedCol;
  ctx.font = '700 9px Inter, Segoe UI, sans-serif';
  ctx.fillText('HEALTH', cx, cy + 16);
}

export function drawPassiveAudioViz(canvas, mode = 'spectrum', t = 0, peak = 0.35, accent = '#f59e0b', accent2 = '#38bdf8') {
  if (!canvas) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(160, Math.floor(rect.width || 300));
  const h = Math.max(70, Math.floor(rect.height || 100));
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  if (mode === 'oscilloscope') {
    ctx.beginPath();
    for (let x = 0; x < w; x += 2) {
      const p = x / w;
      const env = Math.sin(p * Math.PI);
      const y = h / 2 + (Math.sin(p * 18 + t * 5) * 0.55 + Math.sin(p * 42 - t * 8) * 0.25) * env * (h * 0.42) * Math.max(0.25, peak * 1.8);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = accent2;
    ctx.lineWidth = 2.2;
    ctx.stroke();
    return;
  }

  if (mode === 'vectorscope') {
    const cx = w / 2;
    const cy = h / 2;
    const r = Math.min(w, h) * 0.38;
    ctx.strokeStyle = 'rgba(148,163,184,0.18)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i <= 90; i += 1) {
      const a = (i / 90) * Math.PI * 2;
      const amp = (0.55 + 0.35 * Math.sin(a * 5 + t * 3)) * Math.max(0.3, peak * 1.7);
      const x = cx + Math.sin(a * 2 + t * 1.7) * r * amp;
      const y = cy + Math.cos(a * 3 - t * 1.2) * r * amp;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = accent;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    return;
  }

  // Spectrum bars (default)
  const bars = 28;
  const gap = 3;
  const bw = (w - gap * (bars - 1)) / bars;
  for (let i = 0; i < bars; i += 1) {
    const norm = i / bars;
    const energy = (Math.sin(t * 3.8 + i * 0.55) * 0.5 + 0.5) * 0.72 + (Math.cos(t * 6.1 - i * 0.9) * 0.5 + 0.5) * 0.28;
    const tilt = 1 - norm * 0.45;
    const bh = Math.max(4, energy * tilt * Math.max(0.35, peak * 1.8) * (h - 10));
    const grad = ctx.createLinearGradient(0, h, 0, h - bh);
    grad.addColorStop(0, accent2);
    grad.addColorStop(1, accent);
    ctx.fillStyle = grad;
    ctx.fillRect(i * (bw + gap), h - bh - 3, bw, bh);
  }
}
