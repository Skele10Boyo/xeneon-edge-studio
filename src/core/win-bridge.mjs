import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { VirtualXeneonDevice } from './virtual-xeneon-device.mjs';
import { nativeScriptPath } from './app-paths.mjs';
import { validateVcpWrite } from './frame-gate.mjs';

const WIN_DAEMON_PATH = nativeScriptPath('win-xeneon-daemon.ps1');

// Daemon supervision tuning
const STDERR_RING_CHARS = 4000;
const RESTART_MAX_ATTEMPTS = 6;
const RESTART_BASE_DELAY_MS = 1000;
const RESTART_MAX_DELAY_MS = 30000;
const REPROBE_INTERVAL_MS = 10000;

/**
 * Resolve Windows PowerShell 5.1 by absolute path so a hijacked PATH / CWD
 * cannot substitute another powershell.exe. Falls back to PATH lookup.
 */
export function resolvePowerShellPath(env = process.env, exists = fs.existsSync) {
  const root = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
  const full = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    if (exists(full)) return full;
  } catch {
    // fall through
  }
  return 'powershell.exe';
}

/** Parse one nvidia-smi CSV field: "[N/A]", "N/A", "" -> null; otherwise a finite number or null. */
export function parseSmiNumber(field) {
  const s = String(field ?? '').trim();
  if (!s || /n\/a|not supported|unknown|err/i.test(s)) return null;
  const n = Number.parseFloat(s.replace(/[^0-9.+-]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function execCmd(cmd, args, timeout = 2500) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) => {
      resolve({ ok: !err, stdout: String(stdout || ''), code: err?.code || null });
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
    // Daemon supervision state
    this._powershellPath = null;
    this._lastStderr = '';
    this._lastProbe = null;
    this._stopping = false;
    this._daemonWanted = false; // true once the daemon has initialised successfully at least once
    this._restartAttempts = 0;
    this._restartTimer = null;
    this._reprobeTimer = null;
    this._reprobing = false;
    this._lastWinRates = { rxKbps: 0, txKbps: 0 };
    this._rpcStats = { calls: 0, errors: 0, timeouts: 0, lastMs: 0, avgMs: 0 };
    this._telemetryInFlight = null;
    this._hasNvidiaSmi = null;
    this._posixDiskCache = null;
    this._posixDiskAt = 0;
    this._posixPsCache = null;
    this._posixPsAt = 0;
    this._posixGpuCache = null;
    this._posixGpuAt = 0;
  }

  async init() {
    if (process.platform === 'win32' && !this.forceVirtual && fs.existsSync(WIN_DAEMON_PATH)) {
      this._stopping = false;
      try {
        await this._startWinDaemon();
        const probe = await this._rpc('hid_probe', {}, 20000);
        this.nativeHost = true;
        this._daemonWanted = true;
        this._restartAttempts = 0;
        this._applyProbe(probe);
        this._startReprobe();
      } catch {
        // Init failed: do not leave a half-initialised PowerShell process running.
        this.mode = 'virtual';
        this.nativeHost = false;
        this._daemonWanted = false;
        this._killDaemon();
      }
    }
    return { mode: this.mode, nativeHost: this.nativeHost, platform: process.platform };
  }

  _appendStderr(text) {
    if (!text) return;
    this._lastStderr = (this._lastStderr + text).slice(-STDERR_RING_CHARS);
  }

  _rejectAllPending(err) {
    const pending = [...this._pending.values()];
    this._pending.clear();
    for (const p of pending) p.reject(err);
  }

  _startWinDaemon() {
    return new Promise((resolve, reject) => {
      let settled = false;
      const done = (fn, arg) => { if (!settled) { settled = true; fn(arg); } };
      if (!this._powershellPath) this._powershellPath = resolvePowerShellPath();
      let ps;
      try {
        ps = spawn(
          this._powershellPath,
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WIN_DAEMON_PATH],
          { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
        );
      } catch (err) {
        done(reject, err);
        return;
      }
      this._psProc = ps;
      this._stdoutBuf = '';
      // A dead daemon must never crash Node with EPIPE on write.
      ps.stdin.on('error', () => {});
      // StringDecoder-backed decoding keeps multi-byte UTF-8 sequences intact across chunks.
      ps.stdout.setEncoding('utf8');
      ps.stdout.on('data', (chunk) => {
        if (this._psProc !== ps) return;
        this._stdoutBuf += chunk;
        if (this._stdoutBuf.length > 4 * 1024 * 1024) {
          this._stdoutBuf = '';
          this._appendStderr('\n[bridge] stdout buffer exceeded 4 MB; reset\n');
          this._rejectAllPending(new Error('Win32 daemon stdout buffer overflow'));
          return;
        }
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
      // Always drain stderr (a full pipe would block the daemon) and keep the tail for diagnostics.
      ps.stderr.setEncoding('utf8');
      ps.stderr.on('data', (chunk) => this._appendStderr(chunk));
      ps.on('error', (err) => {
        this._appendStderr(`\n[spawn error] ${err?.message || err}\n`);
        if (this._psProc === ps) {
          this._psProc = null;
          this._rejectAllPending(new Error(`Win32 daemon failed: ${err?.message || err}`));
          if (settled && !this._stopping && this._daemonWanted) this._scheduleRestart();
        }
        done(reject, err);
      });
      ps.on('exit', (code, signal) => {
        if (this._psProc !== ps) return; // stale process (already replaced or shut down)
        this._psProc = null;
        this._stdoutBuf = '';
        this._rejectAllPending(new Error(`Win32 daemon exited (${signal || `code ${code}`})`));
        done(reject, new Error('Win32 daemon exited during startup'));
        if (!this._stopping && this._daemonWanted) this._scheduleRestart();
      });
      // Give PowerShell a moment to compile embedded C# on first command
      setTimeout(() => done(resolve), 250);
    });
  }

  _killDaemon() {
    const ps = this._psProc;
    this._psProc = null;
    this._stdoutBuf = '';
    if (ps) {
      try { ps.stdin.end(); } catch {}
      try { ps.kill(); } catch {}
    }
    this._rejectAllPending(new Error('Win32 daemon stopped'));
  }

  _scheduleRestart() {
    if (this._restartTimer || this._stopping || !this._daemonWanted) return;
    if (this._restartAttempts >= RESTART_MAX_ATTEMPTS) {
      // Give up: keep the app usable on the emulator instead of hammering PowerShell.
      this._appendStderr(`\n[supervisor] daemon restart abandoned after ${this._restartAttempts} attempts\n`);
      this._daemonWanted = false;
      this.nativeHost = false;
      this.mode = 'virtual';
      this._stopReprobe();
      return;
    }
    const delay = Math.min(RESTART_MAX_DELAY_MS, RESTART_BASE_DELAY_MS * 2 ** this._restartAttempts);
    this._restartAttempts += 1;
    this._restartTimer = setTimeout(async () => {
      this._restartTimer = null;
      if (this._stopping || !this._daemonWanted) return;
      try {
        await this._startWinDaemon();
        const probe = await this._rpc('hid_probe', {}, 20000);
        this._restartAttempts = 0;
        this._applyProbe(probe);
      } catch {
        // Kill a live-but-broken daemon; its exit handler reschedules. Otherwise reschedule directly.
        if (this._psProc) this._psProc.kill();
        else this._scheduleRestart();
      }
    }, delay);
    this._restartTimer.unref?.();
  }

  _applyProbe(probe) {
    this._lastProbe = probe || null;
    this.mode = probe?.hidConnected || probe?.ddcConnected ? 'win32-native' : 'virtual';
  }

  _startReprobe() {
    if (this._reprobeTimer) return;
    this._reprobeTimer = setInterval(() => { this._reprobe().catch(() => {}); }, REPROBE_INTERVAL_MS);
    this._reprobeTimer.unref?.();
  }

  _stopReprobe() {
    if (this._reprobeTimer) clearInterval(this._reprobeTimer);
    this._reprobeTimer = null;
  }

  /** Re-run hid_probe so an Edge plugged in late (or unplugged) flips mode between win32-native and virtual. */
  async _reprobe() {
    if (this._reprobing || this._stopping || !this._psProc) return;
    this._reprobing = true;
    try {
      const probe = await this._rpc('hid_probe', {}, 15000);
      this._restartAttempts = 0;
      this._applyProbe(probe);
    } finally {
      this._reprobing = false;
    }
  }

  _rpc(method, params = {}, timeoutMs = 8000) {
    const proc = this._psProc;
    if (!proc) {
      const why = this._restartTimer ? ' (restarting)' : '';
      return Promise.reject(new Error(`Win32 daemon not running${why}`));
    }
    if (!proc.stdin || proc.stdin.destroyed || !proc.stdin.writable) {
      return Promise.reject(new Error('Win32 daemon stdin is closed'));
    }
    const id = ++this._rpcSeq;
    const startedAt = performance.now();
    const recordLatency = (isError = false, isTimeout = false) => {
      const ms = Number((performance.now() - startedAt).toFixed(2));
      this._rpcStats.calls += 1;
      this._rpcStats.lastMs = ms;
      this._rpcStats.avgMs = Number((this._rpcStats.calls === 1 ? ms : this._rpcStats.avgMs * 0.8 + ms * 0.2).toFixed(2));
      if (isError) this._rpcStats.errors += 1;
      if (isTimeout) this._rpcStats.timeouts += 1;
    };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(id);
        recordLatency(true, true);
        reject(new Error(`RPC timeout for ${method}`));
      }, timeoutMs);
      this._pending.set(id, {
        resolve: (val) => { clearTimeout(timer); recordLatency(false, false); resolve(val); },
        reject: (err) => { clearTimeout(timer); recordLatency(true, false); reject(err); },
      });
      try {
        proc.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
      } catch (err) {
        const p = this._pending.get(id);
        this._pending.delete(id);
        if (p) p.reject(err);
      }
    });
  }

  async shutdown() {
    this._stopping = true;
    this._daemonWanted = false;
    if (this._restartTimer) clearTimeout(this._restartTimer);
    this._restartTimer = null;
    this._stopReprobe();
    this._killDaemon();
  }

  /** Supervisor state for diagnostics screens / bug reports. */
  diagnostics() {
    return {
      mode: this.mode,
      nativeHost: this.nativeHost,
      daemonRunning: Boolean(this._psProc),
      powershellPath: this._powershellPath,
      restartAttempts: this._restartAttempts,
      restarting: Boolean(this._restartTimer),
      rpcStats: { ...this._rpcStats },
      lastProbe: this._lastProbe,
      lastStderr: this._lastStderr,
    };
  }

  async probe() {
    if (this.mode === 'win32-native') {
      try {
        const probe = await this._rpc('hid_probe');
        this._applyProbe(probe);
        return { ...probe, lastStderr: this._lastStderr };
      } catch (err) {
        return {
          hidConnected: false,
          ddcConnected: false,
          touchConnected: false,
          icueRunning: false,
          mode: 'win32-native',
          daemonRunning: Boolean(this._psProc),
          error: err?.message || String(err),
          note: 'Windows helper daemon is unavailable; hardware calls will fail until it restarts.',
          lastStderr: this._lastStderr,
        };
      }
    }
    const virtualProbe = {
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
    if (this.nativeHost || this._lastStderr) virtualProbe.lastStderr = this._lastStderr;
    return virtualProbe;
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
      // Same safety gate as the emulator: refuse factory reset, input switching, out-of-range values.
      validateVcpWrite(code, value, opts);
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
      const state = await this._rpc('audio_get_sessions');
      const micMuted = Boolean(state?.micMuted ?? state?.default?.micMuted);
      return {
        ...state,
        micMuted,
        default: state?.default ? { ...state.default, micMuted } : state?.default,
      };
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
    if (
      !Number.isInteger(num) ||
      num <= 4 ||
      num === process.pid ||
      num === process.ppid ||
      (this._psProc && num === this._psProc.pid)
    ) {
      throw new Error(`Refusing invalid or protected PID ${pid}`);
    }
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
      if (this._telemetryInFlight) return this._telemetryInFlight;
      this._telemetryInFlight = (async () => {
        let raw = {};
        try {
          raw = await this._rpc('telemetry_snapshot', {}, 10000);
        } catch {
          // Daemon down/restarting: still return Node-side CPU/uptime instead of failing the poll.
          raw = {};
        }
        return this._normalizeWinTelemetry(raw || {});
      })();
      try {
        return await this._telemetryInFlight;
      } finally {
        this._telemetryInFlight = null;
      }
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

    // The daemon only samples adapter counters on "heavy" ticks; between them keep the last computed rate.
    let { rxKbps, txKbps } = this._lastWinRates;
    const rx = raw.net ? Number(raw.net.rxBytes) : Number.NaN;
    const tx = raw.net ? Number(raw.net.txBytes) : Number.NaN;
    if (Number.isFinite(rx) && Number.isFinite(tx)) {
      if (this._prevWinNet) {
        const dt = Math.max(0.2, (now - this._prevWinNet.at) / 1000);
        rxKbps = Math.max(0, Math.round(((rx - this._prevWinNet.rx) * 8) / 1000 / dt));
        txKbps = Math.max(0, Math.round(((tx - this._prevWinNet.tx) * 8) / 1000 / dt));
      }
      this._prevWinNet = { rx, tx, at: now };
      this._lastWinRates = { rxKbps, txKbps };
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
    if (disks[0] && raw.systemVolume) {
      Object.assign(disks[0], { freePct: raw.systemVolume.freePct, usedGb: raw.systemVolume.usedGb });
    } else if (!disks.length && raw.systemVolume) {
      disks.push({
        model: 'System Drive',
        mediaType: 'SSD',
        healthStatus: 'Healthy',
        sizeGb: null,
        freePct: raw.systemVolume.freePct,
        usedGb: raw.systemVolume.usedGb,
      });
    }
    const osTotalGb = Number((os.totalmem() / 1073741824).toFixed(2));
    const osUsedGb = Number(((os.totalmem() - os.freemem()) / 1073741824).toFixed(2));
    const osUsedPct = Number((((os.totalmem() - os.freemem()) / os.totalmem()) * 100).toFixed(1));
    const memory = raw.memory?.totalGb ? raw.memory : { totalGb: osTotalGb, usedGb: osUsedGb, usedPct: osUsedPct };

    return {
      timestamp: now,
      platform: 'win32',
      uptimeSec: Math.round(os.uptime()),
      hostname: os.hostname(),
      cpu: {
        model: os.cpus()[0]?.model?.trim() || 'CPU',
        cores,
        // Prefer Node's per-core average (cheap, same tick); daemon value only as a fallback.
        loadPct: Number(Number(perCore.length ? avg : (raw.cpu?.loadPct ?? 0)).toFixed(1)),
        perCore,
        freqGhz: Number(((os.cpus()[0]?.speed || 0) / 1000).toFixed(2)),
        tempC: raw.sensors?.cpuTempC ?? null,
      },
      memory,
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

    // Disk usage via built-in statfsSync (fallback to df only if unavailable)
    const nowMs = Date.now();
    let diskFreePct = this._posixDiskCache?.diskFreePct ?? 62;
    let diskTotalGb = this._posixDiskCache?.diskTotalGb ?? 200;
    let diskUsedGb = this._posixDiskCache?.diskUsedGb ?? 76;
    if (!this._posixDiskCache || nowMs - this._posixDiskAt >= 10000) {
      let readOk = false;
      try {
        if (typeof fs.statfsSync === 'function') {
          const st = fs.statfsSync('/');
          const totalBytes = st.bsize * st.blocks;
          const availBytes = st.bsize * st.bavail;
          if (totalBytes > 0) {
            diskTotalGb = Number((totalBytes / 1073741824).toFixed(1));
            diskUsedGb = Number(((totalBytes - availBytes) / 1073741824).toFixed(1));
            diskFreePct = Number(((availBytes / totalBytes) * 100).toFixed(1));
            readOk = true;
          }
        }
      } catch {
        // Fallback to df below
      }
      if (!readOk) {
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
      }
      this._posixDiskCache = { diskTotalGb, diskUsedGb, diskFreePct };
      this._posixDiskAt = nowMs;
    }

    // Processes (cached 4s to avoid spawning ps every tick)
    let processes = this._posixPsCache || [];
    if (!this._posixPsCache || nowMs - this._posixPsAt >= 4000) {
      const fresh = [];
      try {
        // `--sort` is GNU procps only; macOS/BSD ps rejects it, so only run it on Linux.
        const res = process.platform === 'linux'
          ? await execCmd('ps', ['-eo', 'pid,pcpu,pmem,comm', '--sort=-pcpu'], 1000)
          : { ok: false, stdout: '' };
        if (res.ok) {
          for (const line of res.stdout.trim().split('\n').slice(1, 9)) {
            const m = line.trim().match(/^(\d+)\s+([\d.]+)\s+([\d.]+)\s+(.+)$/);
            if (m) {
              fresh.push({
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
      processes = fresh;
      this._posixPsCache = fresh;
      this._posixPsAt = nowMs;
    }

    // GPU: detect nvidia-smi presence once and cache samples for 4s
    let gpus = this._posixGpuCache || [];
    if (this._hasNvidiaSmi !== false && (!this._posixGpuCache || nowMs - this._posixGpuAt >= 4000)) {
      const freshGpus = [];
      try {
        const smi = await execCmd('nvidia-smi', ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw,fan.speed', '--format=csv,noheader,nounits'], 1500);
        if (smi.ok) {
          this._hasNvidiaSmi = true;
          for (const line of smi.stdout.trim().split('\n')) {
            const c = line.split(',').map((x) => x.trim());
            if (c.length >= 7) freshGpus.push({ name: c[0], loadPct: parseSmiNumber(c[1]), vramUsedMb: parseSmiNumber(c[2]), vramTotalMb: parseSmiNumber(c[3]), tempC: parseSmiNumber(c[4]), powerW: parseSmiNumber(c[5]), fanPct: parseSmiNumber(c[6]) });
          }
        } else if (smi.code === 'ENOENT' || this._hasNvidiaSmi === null) {
          this._hasNvidiaSmi = false;
        }
      } catch {
        if (this._hasNvidiaSmi === null) this._hasNvidiaSmi = false;
      }
      gpus = freshGpus;
      this._posixGpuCache = freshGpus;
      this._posixGpuAt = nowMs;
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
