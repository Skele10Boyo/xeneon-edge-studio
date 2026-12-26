import net from 'node:net';

/**
 * Measures real network latency by timing TCP handshakes (no ICMP / admin rights needed).
 * Keeps a rolling window per target to derive average, jitter, and packet-loss estimates.
 */
export const DEFAULT_PROBE_TARGETS = Object.freeze([
  { id: 'internet', label: 'Cloudflare', host: '1.1.1.1', port: 443 },
  { id: 'dns', label: 'Google DNS', host: '8.8.8.8', port: 53 },
]);

export function tcpPing(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const started = process.hrtime.bigint();
    const sock = net.connect({ host, port });
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      try { sock.destroy(); } catch {}
      resolve(ok ? Number(ms.toFixed(1)) : null);
    };
    sock.setTimeout(timeoutMs, () => finish(false));
    sock.once('connect', () => finish(true));
    sock.once('error', () => finish(false));
  });
}

export function summarizeSamples(samples) {
  const ok = samples.filter((s) => typeof s === 'number');
  const lossPct = samples.length ? Number((((samples.length - ok.length) / samples.length) * 100).toFixed(1)) : 0;
  if (!ok.length) return { avgMs: null, minMs: null, maxMs: null, jitterMs: null, lossPct, samples: samples.length };
  const avg = ok.reduce((a, b) => a + b, 0) / ok.length;
  let jitter = 0;
  for (let i = 1; i < ok.length; i += 1) jitter += Math.abs(ok[i] - ok[i - 1]);
  jitter = ok.length > 1 ? jitter / (ok.length - 1) : 0;
  return {
    avgMs: Number(avg.toFixed(1)),
    minMs: Math.min(...ok),
    maxMs: Math.max(...ok),
    jitterMs: Number(jitter.toFixed(1)),
    lossPct,
    samples: samples.length,
  };
}

export class NetworkProbe {
  constructor(opts = {}) {
    this.targets = (opts.targets || DEFAULT_PROBE_TARGETS).map((t) => ({ ...t }));
    this.window = opts.window ?? 20;
    this.timeoutMs = opts.timeoutMs ?? 1500;
    this.pingFn = opts.pingFn || tcpPing;
    this.samples = new Map(this.targets.map((t) => [t.id, []]));
    this.lastRunAt = 0;
  }

  setTargets(targets) {
    if (!Array.isArray(targets) || !targets.length) return;
    this.targets = targets
      .filter((t) => t && t.host && Number(t.port) > 0)
      .slice(0, 4)
      .map((t, i) => ({ id: t.id || `t${i}`, label: t.label || t.host, host: String(t.host), port: Number(t.port) }));
    this.samples = new Map(this.targets.map((t) => [t.id, []]));
  }

  async sampleOnce() {
    await Promise.all(this.targets.map(async (t) => {
      const ms = await this.pingFn(t.host, t.port, this.timeoutMs);
      const arr = this.samples.get(t.id) || [];
      arr.push(ms);
      while (arr.length > this.window) arr.shift();
      this.samples.set(t.id, arr);
    }));
    this.lastRunAt = Date.now();
    return this.getSummary();
  }

  getSummary() {
    const results = this.targets.map((t) => ({ ...t, ...summarizeSamples(this.samples.get(t.id) || []) }));
    const primary = results[0] || {};
    return {
      checkedAt: this.lastRunAt || null,
      primaryMs: primary.avgMs ?? null,
      jitterMs: primary.jitterMs ?? null,
      lossPct: primary.lossPct ?? 0,
      targets: results,
    };
  }
}
