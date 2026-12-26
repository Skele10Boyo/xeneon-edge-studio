import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { VirtualXeneonDevice } from './virtual-xeneon-device.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WIN_DAEMON_PATH = path.resolve(__dirname, '..', 'native', 'win-xeneon-daemon.ps1');

function execCmd(cmd, args, timeout = 2500) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => {
      resolve({ ok: !err, stdout: String(stdout || '') });
    });
  });
}

function sampleCpuTimes() {
  const cpus = os.cpus();
  return cpus.map((c) => {
    const t = c.times;
    const total = t.user + t.nice + t.sys + t.idle + t.irq;
    return { idle: t.idle, total };
  });
}

/**
 * Cross-platform hardware & telemetry bridge.
 * - On Windows 11: spawns persistent win-xeneon-daemon.ps1 JSON-RPC bridge
 *   with automatic fallback to VirtualXeneonDevice if hardware is unplugged.
 * - On Linux/macOS (dev/CI): uses real host OS metrics (/proc, /sys, df, ps)
 *   paired with VirtualXeneonDevice for full protocol verification.
 */
export class PlatformBridge {
  constructor(opts = {}) {
    this.virtualDevice = opts.virtualDevice || new VirtualXeneonDevice();
    this.forceVirtual = Boolean(opts.forceVirtual);
    this.mode = 'virtual';
    // nativeHost = the Windows helper daemon is running (audio, media, telemetry work even if the Edge is unplugged)
    this.nativeHost = false;
    this._psProc = null;
    this._prevWinNet = null;
    this._prevProcCpu = new Map();
    this._rpcSeq = 0;
    this._pending = new Map();
    this._stdoutBuf = '';
    this._prevCpu = sampleCpuTimes();
    this._lastNet = null;
    this._lastNetAt = 0;
        this._touchState = { noActivate: true, cursorGuard: true, digimonMapped: true };
  }

  async init() {
    if (process.platform === 'win32' && !this.forceVirtual && fs.existsSync(WIN_DAEMON_PATH)) {
      try {
        await this._startWinDaemon();
        const probe = await this._rpc('hid_probe', {}, 20000);
        this.nativeHost = true;
        if (probe?.hidConnected || probe?.ddcConnected) {
          this.mode = 'win32-native';
        }
      } catch {
        this.mode = 'virtual';
      }
    }
    return { mode: this.mode, nativeHost: this.nativeHost, platform: process.platform };
  }

  _startWinDaemon() {
    return new Promise((resolve, reject) => {
      const ps = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WIN_DAEMON_PATH],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
      );
      this._psProc = ps;
      ps.stdout.on('data', (chunk) => {
        this._stdoutBuf += chunk.toString('utf8');
        let idx;
        while ((idx = this._stdoutBuf.indexOf('\n')) >= 0) {
          const line = this._stdoutBuf.slice(0, idx).trim();
          this._stdoutBuf = this._stdoutBuf.slice(idx + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line);
            const p = this._pending.get(msg.id);
            if (!p) continue;
            this._pending.delete(msg.id);
            if (msg.ok) p.resolve(msg.result);
            else p.reject(new Error(msg.error || 'Win32 daemon error'));
          } catch {
            // Ignore stray lines
          }
        }
      });
      ps.on('error', reject);
      ps.on('exit', () => {
        for (const [, p] of this._pending) p.reject(new Error('Win32 daemon exited'));
        this._pending.clear();
        this._psProc = null;
      });
      // Give PowerShell a moment to compile embedded C# on first command
      setTimeout(() => resolve(), 250);
    });
  }

  _rpc(method, params = {}, timeoutMs = 8000) {
    if (!this._psProc) return Promise.reject(new Error('Win32 daemon not running'));
    const id = ++this._rpcSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        reject(new Error(`RPC timeout for ${method}`));
      }, timeoutMs);
      this._pending.set(id, {
        resolve: (val) => { clearTimeout(timer); resolve(val); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      this._psProc.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  async shutdown() {
    if (this._psProc) {
      try { this._psProc.stdin.end(); } catch {}
      try { this._psProc.kill(); } catch {}
      this._psProc = null;
    }
  }

  async probe() {
    if (this.mode === 'win32-native') {
      return this._rpc('hid_probe');
    }
    return {
      hidConnected: true,
      ddcConnected: true,
      touchConnected: true,
      icueRunning: false,
      mode: 'virtual',
      serial: this.virtualDevice.serial,
      firmware: this.virtualDevice.firmware,
      note: process.platform === 'win32'
        ? 'No physical Xeneon Edge detected; using firmware 20250714V1 emulator.'
        : 'Running on Linux/POSIX host with live OS telemetry + firmware 20250714V1 emulator.',
    };
  }

  async transactHid(frame) {
    if (this.mode === 'win32-native') {
      const res = await this._rpc('hid_transact', {
        frameBase64: Buffer.from(frame).toString('base64'),
        timeoutMs: 3000,
      });
      return Buffer.from(res.frameBase64, 'base64');
    }
    return this.virtualDevice.transactHid(frame);
  }

  async readVcp(code) {
    if (this.mode === 'win32-native') {
      return this._rpc('ddc_read', { code });
    }
    return this.virtualDevice.readVcp(code);
  }

  async writeVcp(code, value, opts = {}) {
    if (this.mode === 'win32-native') {
      return this._rpc('ddc_write', { code, value });
    }
    return this.virtualDevice.writeVcp(code, value, opts);
  }

  async getCapabilities() {
    if (this.mode === 'win32-native') {
      const r = await this._rpc('ddc_capabilities');
      return r.capabilities || '';
    }
    return this.virtualDevice.getCapabilitiesString();
  }

  async setDisplayRotation(degrees) {
    if (this.mode === 'win32-native') return this._rpc('display_set_rotation', { degrees });
    const map = { 0: 0, 90: 1, 180: 2, 270: 3 };
    this.virtualDevice.setSimulatedAngle(map[degrees] ?? 0);
    return { ok: true, degrees, emulated: true };
  }

  async getTouchDiagnostics() {
    if (this.nativeHost) {
      const digimon = await this._rpc('touch_inspect_digimon');
      return { ...this._touchState, digimon };
    }
    return {
      ...this._touchState,
      digimon: {
        path: 'HKLM:\\SOFTWARE\\Microsoft\\Wisp\\Pen\\Digimon',
        edgeMapped: true,
        bindingsCount: 1,
        bindings: [{ key: '20-HID\\VID_27C0&PID_0859', target: 'DISPLAY\\CRXED00\\5&1AD3DD84&0&UID512' }],
        simulated: true,
      },
    };
  }

  async setTouchGuard({ noActivate, cursorGuard, rect }) {
    if (typeof noActivate === 'boolean') this._touchState.noActivate = noActivate;
    if (typeof cursorGuard === 'boolean') this._touchState.cursorGuard = cursorGuard;
    if (this.nativeHost && rect) {
      await this._rpc('touch_set_cursor_guard', { enable: this._touchState.cursorGuard, rect });
    }
    return { ...this._touchState };
  }

  async setWindowNoActivate(hwnd, enable) {
    if (this.nativeHost && hwnd) {
      return this._rpc('touch_set_noactivate', { hwnd, enable });
    }
    return { ok: true, emulated: true, enable };
  }

  async snapExternalWindow(processName, bounds) {
    if (this.nativeHost) {
      return this._rpc('window_snap_external', { processName, ...bounds });
    }
    return { ok: true, emulated: true, processName, bounds };
  }

  async getAudioState() {
    if (this.nativeHost) {
      return this._rpc('audio_get_sessions');
    }
    return this._virtualAudioState();
  }

  _virtualAudioState() {
    if (!this._audio) {
      this._audio = {
        default: {
          name: 'Demo Output Device',
          id: '{0.0.0.00000000}.{sonora-dsp-bridge}',
          volume: 74,
          muted: false,
          peak: 0.31,
          sonoraDspActive: false,
        },
        micMuted: false,
        sessions: [
          { id: 'sonora', name: 'Sonora.exe', volume: 90, muted: false, isSonora: true },
          { id: 'spotify', name: 'Spotify', volume: 68, muted: false },
          { id: 'discord', name: 'Discord', volume: 82, muted: false },
          { id: 'browser', name: 'Chrome / Media', volume: 55, muted: false },
        ],
      };
    }
    const wave = Math.abs(Math.sin(Date.now() / 600)) * 0.45 + 0.12;
    this._audio.default.peak = this._audio.default.muted ? 0 : Number(wave.toFixed(3));
    return structuredClone(this._audio);
  }

  async setMasterVolume(volume) {
    const v = Math.max(0, Math.min(100, Math.round(Number(volume) || 0)));
    if (this.nativeHost) return this._rpc('audio_set_master_volume', { volume: v });
    this._virtualAudioState();
    this._audio.default.volume = v;
    return { ok: true, volume: v };
  }

  async setSessionVolume(sessionId, volume, muted) {
    if (this.nativeHost) {
      return this._rpc('audio_set_session', {
        id: sessionId,
        volume: volume !== undefined ? Math.max(0, Math.min(100, Math.round(Number(volume) || 0))) : undefined,
        muted,
      });
    }
    this._virtualAudioState();
    const s = this._audio.sessions.find((item) => item.id === sessionId);
    if (s) {
      if (volume !== undefined) s.volume = Math.max(0, Math.min(100, Math.round(Number(volume) || 0)));
      if (muted !== undefined) s.muted = Boolean(muted);
    }
    return { ok: true, session: s || null };
  }

  async sendMediaTransport(action) {
    const allowed = new Set(['prev', 'toggle', 'next']);
    if (!allowed.has(action)) throw new Error(`Invalid media action '${action}'`);
    if (this.nativeHost) {
      return this._rpc('media_transport', { action });
    }
    this._mediaPlaying = this._mediaPlaying ?? true;
    if (action === 'toggle') this._mediaPlaying = !this._mediaPlaying;
    return { ok: true, action, playing: this._mediaPlaying, emulated: true };
  }

  async terminateProcess(pid) {
    const num = Number(pid);
    if (!Number.isInteger(num) || num <= 4) throw new Error(`Refusing invalid or protected PID ${pid}`);
    if (this.nativeHost) {
      return this._rpc('process_terminate', { pid: num });
    }
    return { ok: true, pid: num, emulated: true };
  }

  async toggleMicMute() {
    if (this.nativeHost) return this._rpc('audio_toggle_mic_mute');
    this._virtualAudioState();
    this._audio.micMuted = !this._audio.micMuted;
    return { ok: true, muted: this._audio.micMuted };
  }

  async toggleMasterMute() {
    if (this.nativeHost) return this._rpc('audio_toggle_master_mute');
    this._virtualAudioState();
    this._audio.default.muted = !this._audio.default.muted;
    return { ok: true, muted: this._audio.default.muted };
  }

  async collectTelemetry() {
    if (this.nativeHost) {
      const raw = await this._rpc('telemetry_snapshot', {}, 10000);
      return this._normalizeWinTelemetry(raw);
    }
    return this._collectPosixTelemetry();
  }

  async getNowPlayingArtwork() {
    if (!this.nativeHost) return null;
    try {
      const r = await this._rpc('media_artwork', {}, 5000);
      return r?.base64 ? { mime: r.mime || 'image/png', data: Buffer.from(r.base64, 'base64') } : null;
    } catch {
      return null;
    }
  }

  async setClipboardText(text) {
    const str = String(text ?? '').slice(0, 16000);
    if (this.nativeHost) return this._rpc('clipboard_set', { text: str });
    this._lastClipboard = str;
    return { ok: true, length: str.length, emulated: true };
  }

  /** Fills gaps in the PowerShell snapshot with Node-side math (per-core load, rates, per-process CPU%). */
  _normalizeWinTelemetry(raw = {}) {
    const now = Date.now();
    const curCpu = sampleCpuTimes();
    const perCore = curCpu.map((c, idx) => {
      const p = this._prevCpu[idx] || c;
      const dTotal = Math.max(1, c.total - p.total);
      const dIdle = Math.max(0, c.idle - p.idle);
      return Number((((dTotal - dIdle) / dTotal) * 100).toFixed(1));
    });
    this._prevCpu = curCpu;
    const avg = perCore.length ? perCore.reduce((a, b) => a + b, 0) / perCore.length : 0;
    const cores = curCpu.length || 1;

    let rxKbps = 0;
    let txKbps = 0;
    const rx = Number(raw.net?.rxBytes);
    const tx = Number(raw.net?.txBytes);
    if (Number.isFinite(rx) && Number.isFinite(tx)) {
      if (this._prevWinNet) {
        const dt = Math.max(0.2, (now - this._prevWinNet.at) / 1000);
        rxKbps = Math.max(0, Math.round(((rx - this._prevWinNet.rx) * 8) / 1000 / dt));
        txKbps = Math.max(0, Math.round(((tx - this._prevWinNet.tx) * 8) / 1000 / dt));
      }
      this._prevWinNet = { rx, tx, at: now };
    }

    const nextProc = new Map();
    const processes = (raw.processes || []).map((p) => {
      const prev = this._prevProcCpu.get(p.pid);
      let cpuPct = null;
      if (prev && Number.isFinite(p.cpuSec)) {
        const dt = Math.max(0.2, (now - prev.at) / 1000);
        cpuPct = Number(Math.max(0, ((p.cpuSec - prev.cpuSec) / dt / cores) * 100).toFixed(1));
      }
      nextProc.set(p.pid, { cpuSec: p.cpuSec, at: now });
      return { ...p, cpuPct };
    });
    this._prevProcCpu = nextProc;

    const gpus = Array.isArray(raw.gpus) ? raw.gpus : (raw.gpus ? [raw.gpus] : []);
    const disks = Array.isArray(raw.disks) ? raw.disks : (raw.disks ? [raw.disks] : []);
    if (disks[0] && raw.systemVolume) Object.assign(disks[0], { freePct: raw.systemVolume.freePct, usedGb: raw.systemVolume.usedGb });

    return {
      timestamp: now,
      platform: 'win32',
      uptimeSec: Math.round(os.uptime()),
      hostname: os.hostname(),
      cpu: {
        model: os.cpus()[0]?.model?.trim() || 'CPU',
        cores,
        loadPct: Number(Number(raw.cpu?.loadPct ?? avg).toFixed(1)),
        perCore,
        freqGhz: Number(((os.cpus()[0]?.speed || 0) / 1000).toFixed(2)),
        tempC: raw.sensors?.cpuTempC ?? null,
      },
      memory: raw.memory || {},
      gpus,
      disks,
      fans: raw.sensors?.fans || [],
      sensorSource: raw.sensors?.source || null,
      network: { rxKbps, txKbps },
      processes,
      foregroundExe: raw.foregroundExe || null,
      idleMs: raw.idleMs ?? 0,
      sonora: raw.sonora || {},
      audio: raw.audio || {},
      media: raw.media && raw.media.title ? raw.media : null,
    };
  }

  async _collectPosixTelemetry() {
    const curCpu = sampleCpuTimes();
    const perCore = curCpu.map((c, idx) => {
      const p = this._prevCpu[idx] || c;
      const dTotal = Math.max(1, c.total - p.total);
      const dIdle = Math.max(0, c.idle - p.idle);
      return Number((((dTotal - dIdle) / dTotal) * 100).toFixed(1));
    });
    this._prevCpu = curCpu;
    const avgLoad = perCore.length
      ? Number((perCore.reduce((a, b) => a + b, 0) / perCore.length).toFixed(1))
      : 0;

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;
    const totalGb = Number((totalMem / 1073741824).toFixed(2));
    const usedGb = Number((usedMem / 1073741824).toFixed(2));
    const usedPct = Number(((usedMem / totalMem) * 100).toFixed(1));

    // Read Linux thermal zones if exposed
    let cpuTempC = null;
    try {
      const tz = fs.readFileSync('/sys/class/thermal/thermal_zone0/temp', 'utf8').trim();
      const parsed = Number(tz) / 1000;
      if (parsed > 10 && parsed < 115) cpuTempC = Number(parsed.toFixed(1));
    } catch {
      // no thermal sensor exposed
    }

    // Read /proc/net/dev rates
    let rxKbps = 0;
    let txKbps = 0;
    try {
      const netRaw = fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2);
      let rx = 0;
      let tx = 0;
      for (const line of netRaw) {
        const parts = line.trim().split(/[\s:]+/);
        if (parts.length < 11 || parts[0] === 'lo') continue;
        rx += Number(parts[1]) || 0;
        tx += Number(parts[9]) || 0;
      }
      const now = Date.now();
      if (this._lastNet && now > this._lastNetAt) {
        const dt = (now - this._lastNetAt) / 1000;
        rxKbps = Number((Math.max(0, rx - this._lastNet.rx) * 8 / 1000 / dt).toFixed(1));
        txKbps = Number((Math.max(0, tx - this._lastNet.tx) * 8 / 1000 / dt).toFixed(1));
      }
      this._lastNet = { rx, tx };
      this._lastNetAt = now;
    } catch {
      // Fallback
    }

    // Disk usage via df
    let diskFreePct = 62;
    let diskTotalGb = 200;
    let diskUsedGb = 76;
    try {
      const res = await execCmd('df', ['-k', '/'], 1000);
      if (res.ok) {
        const lines = res.stdout.trim().split('\n');
        const cols = (lines[1] || '').trim().split(/\s+/);
        if (cols.length >= 5) {
          diskTotalGb = Number(((Number(cols[1]) || 0) / 1048576).toFixed(1));
          diskUsedGb = Number(((Number(cols[2]) || 0) / 1048576).toFixed(1));
          diskFreePct = Number((100 - (parseFloat(cols[4]) || 0)).toFixed(1));
        }
      }
    } catch {
      // Non-fatal
    }

    // Processes
    const processes = [];
    try {
      const res = await execCmd('ps', ['-eo', 'pid,pcpu,pmem,comm', '--sort=-pcpu'], 1000);
      if (res.ok) {
        for (const line of res.stdout.trim().split('\n').slice(1, 9)) {
          const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+([\d.]+)\s+(.+)$/);
          if (m) {
            processes.push({
              pid: Number(m[1]),
              cpuPct: Number(m[2]),
              ramMb: Number(((Number(m[3]) / 100) * totalGb * 1024).toFixed(1)),
              name: path.basename(m[4]),
            });
          }
        }
      }
    } catch {
      // Non-fatal
    }

    // GPU: only report real numbers (nvidia-smi when present); otherwise leave empty
    const gpus = [];
    try {
      const smi = await execCmd('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,fan.speed', '--format=csv,noheader,nounits'], 1500);
      if (smi.ok) {
        for (const line of smi.stdout.trim().split('\n')) {
          const c = line.split(',').map((x) => x.trim());
          if (c.length >= 7) gpus.push({ name: c[0], loadPct: Number(c[1]), vramUsedMb: Number(c[2]), vramTotalMb: Number(c[3]), tempC: Number(c[4]), powerW: Number(c[5]) || null, fanPct: Number(c[6]) || null });
        }
      }
    } catch {
      // no NVIDIA GPU
    }
    const audio = this._virtualAudioState();

    return {
      timestamp: Date.now(),
      platform: process.platform,
      uptimeSec: Math.round(os.uptime()),
      hostname: os.hostname(),
      cpu: {
        model: os.cpus()[0]?.model?.trim() || 'Multi-Core Processor',
        cores: curCpu.length,
        loadPct: avgLoad,
        perCore,
        freqGhz: Number(((os.cpus()[0]?.speed || 3800) / 1000).toFixed(2)),
        tempC: cpuTempC,
      },
      memory: {
        usedPct,
        usedGb,
        totalGb,
      },
      gpus,
      disks: [
        {
          model: 'System Volume (/)',
          mediaType: 'Volume',
          healthStatus: 'Healthy',
          sizeGb: diskTotalGb,
          usedGb: diskUsedGb,
          freePct: diskFreePct,
          tempC: null,
          wearPct: null,
          readErrors: 0,
        },
      ],
      network: {
        rxKbps,
        txKbps,
      },
      processes,
      foregroundExe: null,
      idleMs: 0,
      sonora: {
        running: false,
        dspActive: audio.default.sonoraDspActive,
        defaultOutput: audio.default.name,
      },
      audio: {
        ...audio.default,
        micMuted: audio.micMuted,
      },
      media: null,
    };
  }
}
