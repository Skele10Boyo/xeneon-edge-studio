/**
 * Tanner Helland Planckian blackbody approximation for 2000K-10000K
 * calibrated to exact lossless 0..255 RGB hardware gains on the Xeneon Edge.
 */

export const MIN_KELVIN = 2000;
export const MAX_KELVIN = 10000;

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

export function kelvinToRgbGains(kelvin, maxGain = 255) {
  const k = clamp(Number(kelvin) || 6500, MIN_KELVIN, MAX_KELVIN);
  const t = k / 100;
  let r;
  let g;
  let b;

  // Red
  if (t <= 66) {
    r = 255;
  } else {
    r = 329.698727446 * Math.pow(t - 60, -0.1332047592);
  }

  // Green
  if (t <= 66) {
    g = 99.4708025861 * Math.log(t) - 161.1195681661;
  } else {
    g = 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  }

  // Blue
  if (t >= 66) {
    b = 255;
  } else if (t <= 19) {
    b = 0;
  } else {
    b = 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  }

  // Anchor 6500K cleanly to unity white balance for monitor gain sliders
  if (Math.abs(k - 6500) <= 50) {
    const gScale = clamp(Number(maxGain) || 255, 1, 255);
    return { red: Math.round(gScale), green: Math.round(gScale), blue: Math.round(gScale) };
  }

  r = clamp(r, 0, 255);
  g = clamp(g, 0, 255);
  b = clamp(b, 0, 255);

  const peak = Math.max(r, g, b, 1);
  const targetMax = clamp(Number(maxGain) || 255, 1, 255);
  const scale = targetMax / peak;

  return {
    red: Math.round(clamp(r * scale, 0, 255)),
    green: Math.round(clamp(g * scale, 0, 255)),
    blue: Math.round(clamp(b * scale, 0, 255)),
  };
}

export function estimateKelvinFromRgb({ red, green, blue }) {
  const peak = Math.max(red, green, blue, 1);
  const nr = (red / peak) * 255;
  const ng = (green / peak) * 255;
  const nb = (blue / peak) * 255;

  let bestK = 6500;
  let bestErr = Infinity;
  for (let k = MIN_KELVIN; k <= MAX_KELVIN; k += 100) {
    const cand = kelvinToRgbGains(k, 255);
    const err =
      (cand.red - nr) * (cand.red - nr) +
      (cand.green - ng) * (cand.green - ng) +
      (cand.blue - nb) * (cand.blue - nb);
    if (err < bestErr) {
      bestErr = err;
      bestK = k;
    }
  }
  return bestK;
}
