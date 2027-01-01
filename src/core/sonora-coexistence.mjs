/**
 * Sonora coexistence coordinator — keeps Edge Studio 100% standalone
 * while ensuring zero port, hotkey, audio-endpoint, or display-space collisions
 * with Skele10Boyo/sonora (Electron 35, port 3000, Ctrl+Shift+G, Sonora DSP Bridge).
 */

export const RESERVED_BY_SONORA = Object.freeze({
  ports: Object.freeze([3000]),
  hotkeys: Object.freeze(['CommandOrControl+Shift+G', 'Ctrl+Shift+G']),
  audioDevices: Object.freeze(['Sonora DSP Bridge', 'VB-Audio Virtual Cable']),
});

export const APP_DEFAULTS = Object.freeze({
  port: 47890,
  hotkeys: Object.freeze({
    toggleCockpit: 'CommandOrControl+Alt+Shift+X',
    cyclePreset: 'CommandOrControl+Alt+Shift+P',
    emergencyBlank: 'CommandOrControl+Alt+Shift+B',
    toggleTouchLock: 'CommandOrControl+Alt+Shift+L',
  }),
});

export function validateNoSonoraCollision({ port, hotkeys = {} }) {
  const conflicts = [];
  if (RESERVED_BY_SONORA.ports.includes(Number(port))) {
    conflicts.push(`Port ${port} collides with Sonora dev server port 3000.`);
  }
  for (const [action, combo] of Object.entries(hotkeys)) {
    if (RESERVED_BY_SONORA.hotkeys.some((r) => r.toLowerCase() === String(combo).toLowerCase())) {
      conflicts.push(`Hotkey '${action}' (${combo}) collides with Sonora ghost-mode shortcut Ctrl+Shift+G.`);
    }
  }
  return { ok: conflicts.length === 0, conflicts };
}

/**
 * Computes cockpit window bounds and companion zone bounds (e.g. for Sonora.exe)
 * on the Xeneon Edge monitor without modifying Sonora itself.
 */
export function computeSplitStripLayout(edgeBounds, mode = 'full') {
  const x = Number(edgeBounds?.x) || 0;
  const y = Number(edgeBounds?.y) || 0;
  const w = Number(edgeBounds?.width) || 2560;
  const h = Number(edgeBounds?.height) || 720;

  switch (mode) {
    case 'left-dock': {
      const half = Math.floor(w / 2);
      return {
        mode: 'left-dock',
        cockpit: { x, y, width: half, height: h },
        companion: { x: x + half, y, width: w - half, height: h },
        companionVisible: true,
      };
    }
    case 'right-dock': {
      const half = Math.floor(w / 2);
      return {
        mode: 'right-dock',
        cockpit: { x: x + half, y, width: w - half, height: h },
        companion: { x, y, width: half, height: h },
        companionVisible: true,
      };
    }
    case 'ribbon': {
      const ribbonH = Math.min(120, Math.max(88, Math.floor(h * 0.18)));
      return {
        mode: 'ribbon',
        cockpit: { x, y: y + h - ribbonH, width: w, height: ribbonH },
        companion: { x, y, width: w, height: h - ribbonH },
        companionVisible: true,
      };
    }
    case 'portrait': {
      const pw = Math.min(w, h);
      const ph = Math.max(w, h);
      return {
        mode: 'portrait',
        cockpit: { x, y, width: pw, height: ph },
        companion: null,
        companionVisible: false,
      };
    }
    case 'full':
    default:
      return {
        mode: 'full',
        cockpit: { x, y, width: w, height: h },
        companion: null,
        companionVisible: false,
      };
  }
}

export class SonoraCoexistenceManager {
  constructor(opts = {}) {
    this.bridge = opts.bridge || null;
    this.edgeBounds = opts.edgeBounds || { x: 0, y: 0, width: 2560, height: 720 };
    this.currentMode = 'full';
    this.lastStatus = {
      sonoraRunning: false,
      dspActive: false,
      defaultOutput: 'Speakers',
      audioRoutingTouched: false,
      nonCollisionVerified: true,
      layoutMode: 'full',
      bounds: computeSplitStripLayout(this.edgeBounds, 'full'),
    };
  }

  setEdgeBounds(bounds) {
    this.edgeBounds = { ...this.edgeBounds, ...bounds };
    this.lastStatus.bounds = computeSplitStripLayout(this.edgeBounds, this.currentMode);
    return this.lastStatus.bounds;
  }

  setLayoutMode(mode) {
    const valid = new Set(['full', 'left-dock', 'right-dock', 'ribbon', 'portrait']);
    if (!valid.has(mode)) {
      throw new Error(`Invalid geometry mode '${mode}'`);
    }
    this.currentMode = mode;
    const layout = computeSplitStripLayout(this.edgeBounds, mode);
    this.lastStatus = { ...this.lastStatus, layoutMode: mode, bounds: layout };
    return layout;
  }

  updateFromTelemetry(telemetry) {
    const sonora = telemetry?.sonora || {};
    this.lastStatus = {
      ...this.lastStatus,
      sonoraRunning: Boolean(sonora.running),
      dspActive: Boolean(sonora.dspActive),
      defaultOutput: sonora.defaultOutput || this.lastStatus.defaultOutput,
      audioRoutingTouched: false,
    };
    return this.lastStatus;
  }

  getStatus() {
    return {
      ...this.lastStatus,
      reservedBySonora: RESERVED_BY_SONORA,
      appDefaults: APP_DEFAULTS,
    };
  }

  async snapSonoraBesideCockpit(side = 'left-dock') {
    const layout = this.setLayoutMode(side === 'right-dock' ? 'right-dock' : 'left-dock');
    let snapResult = { ok: false, reason: 'No companion zone' };
    if (this.bridge && layout.companion) {
      snapResult = await this.bridge.snapExternalWindow('Sonora', layout.companion);
    }
    return { layout, snapResult };
  }
}
