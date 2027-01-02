import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function escapeHtml(s) {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function buildSvgSparkline(values, color = '#f59e0b', maxHint = 100) {
  const w = 520;
  const h = 90;
  if (!values.length) {
    return `<svg viewBox="0 0 ${w} ${h}" class="spark"><text x="12" y="50" fill="#8892a6">No samples collected</text></svg>`;
  }
  const max = Math.max(maxHint, ...values, 1);
  const min = 0;
  const pts = values.map((v, i) => {
    const x = values.length === 1 ? w : (i / (values.length - 1)) * w;
    const y = h - 8 - ((v - min) / (max - min)) * (h - 16);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const area = `0,${h} ${pts.join(' ')} ${w},${h}`;
  return `<svg viewBox="0 0 ${w} ${h}" class="spark" role="img" aria-label="Telemetry chart">
    <polygon points="${area}" fill="${color}" fill-opacity="0.16" />
    <polyline points="${pts.join(' ')}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" />
  </svg>`;
}

export const DEFAULT_ALERT_RULES = Object.freeze([
  { id: 'cpu-temp-high', metric: 'cpuTempC', op: '>', threshold: 88, severity: 'critical', label: 'CPU Thermal Spike', cooldownMs: 60000 },
  { id: 'gpu-temp-high', metric: 'gpuTempC', op: '>', threshold: 84, severity: 'warning', label: 'GPU Thermal Warning', cooldownMs: 60000 },
  { id: 'ram-high', metric: 'ramUsedPct', op: '>', threshold: 90, severity: 'warning', label: 'Memory Pressure', cooldownMs: 90000 },
  { id: 'disk-free-low', metric: 'minDiskFreePct', op: '<', threshold: 10, severity: 'warning', label: 'Low Disk Space', cooldownMs: 300000 },
  { id: 'smart-wear-high', metric: 'maxDiskWearPct', op: '>', threshold: 75, severity: 'critical', label: 'SSD Wear / Endurance Alert', cooldownMs: 600000 },
  { id: 'net-loss-high', metric: 'lossPct', op: '>', threshold: 5, severity: 'warning', label: 'Network Packet Loss', cooldownMs: 60000 },
]);

export class HealthMonitor extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.historyCapacity = opts.historyCapacity ?? 3600;
    this.dataDir = opts.dataDir || null;
    this.historyFile = this.dataDir ? path.join(this.dataDir, 'health-history.jsonl') : null;
    this.rules = opts.rules ? structuredClone(opts.rules) : structuredClone(DEFAULT_ALERT_RULES);

    this.history = [];
    this.activeAlerts = new Map();
    this.alertLog = [];
    this._lastFiredAt = new Map();
    this.latest = null;
    this._sinceFlush = 0;
    this._pendingLines = [];
    this._flushing = false;
    this._dirEnsured = false;
    this.peaks = {
      cpuTempC: 0,
      gpuTempC: 0,
      cpuLoadPct: 0,
      gpuLoadPct: 0,
      ramUsedPct: 0,
      maxPowerW: 0,
      maxPingMs: 0,
    };
  }

  /** Reset recorded session peak telemetry values. */
  resetPeaks() {
    const m = this.latest?.metrics || null;
    this.peaks = {
      cpuTempC: m?.cpuTempC ?? 0,
      gpuTempC: m?.gpuTempC ?? 0,
      cpuLoadPct: m?.cpuLoadPct ?? 0,
      gpuLoadPct: m?.gpuLoadPct ?? 0,
      ramUsedPct: m?.ramUsedPct ?? 0,
      maxPowerW: m?.gpuPowerW ?? 0,
      maxPingMs: m?.pingMs ?? 0,
    };
    return { ...this.peaks };
  }

  /** Update alert thresholds / enable flags from the Settings UI. */
  updateRules(patches = []) {
    for (const patch of patches) {
      const rule = this.rules.find((r) => r.id === patch.id);
      if (!rule) continue;
      if (Number.isFinite(Number(patch.threshold))) rule.threshold = Number(patch.threshold);
      if (patch.enabled !== undefined) rule.enabled = Boolean(patch.enabled);
    }
    return this.rules.map((r) => ({ ...r }));
  }

  _extractMetrics(snap) {
    const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
    const cpuTempC = num(snap?.cpu?.tempC);
    const cpuLoadPct = Number(snap?.cpu?.loadPct ?? 0);
    const ramUsedPct = Number(snap?.memory?.usedPct ?? 0);
    const gpu0 = snap?.gpus?.[0] || {};
    const gpuTempC = num(gpu0.tempC);
    const gpuLoadPct = Number(gpu0.loadPct ?? 0);
    const gpuPowerW = Number(gpu0.powerW ?? 0);
    const disks = Array.isArray(snap?.disks) ? snap.disks : [];
    const minDiskFreePct = disks.length ? Math.min(...disks.map((d) => Number(d.freePct ?? 50))) : 50;
    const maxDiskWearPct = disks.length ? Math.max(...disks.map((d) => Number(d.wearPct ?? 0))) : 0;
    const totalReadErrors = disks.reduce((sum, d) => sum + Number(d.readErrors ?? 0), 0);
    const unhealthyDisks = disks.filter((d) => d.healthStatus && String(d.healthStatus).toLowerCase() !== 'healthy').length;
    const net = snap?.network || {};
    const pingMs = num(net.pingMs);
    const jitterMs = num(net.jitterMs);
    const lossPct = Number(net.lossPct ?? 0);

    return {
      cpuTempC,
      cpuLoadPct,
      ramUsedPct,
      gpuTempC,
      gpuLoadPct,
      gpuPowerW,
      minDiskFreePct,
      maxDiskWearPct,
      totalReadErrors,
      unhealthyDisks,
      pingMs,
      jitterMs,
      lossPct,
    };
  }

  _computeScore(m) {
    let thermal = 100;
    if (m.cpuTempC !== null && m.cpuTempC > 65) thermal -= (m.cpuTempC - 65) * 1.9;
    if (m.gpuTempC !== null && m.gpuTempC > 65) thermal -= (m.gpuTempC - 65) * 1.6;
    thermal = clamp(Math.round(thermal), 0, 100);

    let memory = 100;
    if (m.ramUsedPct > 70) memory -= (m.ramUsedPct - 70) * 2.5;
    memory = clamp(Math.round(memory), 0, 100);

    let storage = 100;
    if (m.minDiskFreePct < 20) storage -= (20 - m.minDiskFreePct) * 2.8;
    if (m.maxDiskWearPct > 30) storage -= (m.maxDiskWearPct - 30) * 0.9;
    storage -= m.totalReadErrors * 3.5;
    storage -= m.unhealthyDisks * 28;
    storage = clamp(Math.round(storage), 0, 100);

    let network = 100;
    if (m.lossPct > 0) network -= m.lossPct * 6;
    if (m.jitterMs !== null && m.jitterMs > 10) network -= (m.jitterMs - 10) * 1.2;
    if (m.pingMs !== null && m.pingMs > 60) network -= (m.pingMs - 60) * 0.35;
    network = clamp(Math.round(network), 0, 100);

    let compute = 100;
    if (m.cpuLoadPct > 85) compute -= (m.cpuLoadPct - 85) * 2.0;
    if (m.gpuLoadPct > 95) compute -= (m.gpuLoadPct - 95) * 1.5;
    compute = clamp(Math.round(compute), 0, 100);

    const score = Math.round(thermal * 0.28 + storage * 0.24 + memory * 0.18 + network * 0.15 + compute * 0.15);
    const grade = score >= 90 ? 'Optimal' : score >= 75 ? 'Good' : score >= 55 ? 'Watch' : 'Critical';
    return {
      score,
      grade,
      subScores: { thermal, storage, memory, network, compute },
    };
  }

  _buildRecommendations(m, subScores) {
    const recs = [];
    if (subScores.thermal < 75) recs.push('Temperatures are running high — check case airflow, fan curves, and dust filters.');
    if (m.maxDiskWearPct > 50 || m.totalReadErrors > 0 || m.unhealthyDisks > 0) {
      recs.push('Back up critical files immediately and verify SMART endurance/read-error counters on aging storage drives.');
    }
    if (m.minDiskFreePct < 15) recs.push('Free up space on nearly full drives — SSDs slow down and wear faster when almost full.');
    if (subScores.memory < 75) recs.push('Close or restart memory-heavy apps (see the Top Processes tile) to avoid slowdowns from paging.');
    if (subScores.network < 75) recs.push('Check Ethernet/Wi-Fi link stability, router QoS, or ISP packet loss.');
    if (!recs.length) recs.push('Everything looks healthy: temperatures, memory, storage, and network are all in normal ranges.');
    return recs;
  }

  ingest(snapshot) {
    const ts = snapshot.timestamp || Date.now();
    const m = this._extractMetrics(snapshot);
    const scored = this._computeScore(m);

    this.peaks.cpuTempC = Math.max(this.peaks.cpuTempC, m.cpuTempC ?? 0);
    this.peaks.gpuTempC = Math.max(this.peaks.gpuTempC, m.gpuTempC ?? 0);
    this.peaks.cpuLoadPct = Math.max(this.peaks.cpuLoadPct, m.cpuLoadPct);
    this.peaks.gpuLoadPct = Math.max(this.peaks.gpuLoadPct, m.gpuLoadPct);
    this.peaks.ramUsedPct = Math.max(this.peaks.ramUsedPct, m.ramUsedPct);
    this.peaks.maxPowerW = Math.max(this.peaks.maxPowerW, m.gpuPowerW);
    this.peaks.maxPingMs = Math.max(this.peaks.maxPingMs, m.pingMs ?? 0);

    const newAlerts = [];
    for (const rule of this.rules) {
      const val = m[rule.metric];
      const triggered = rule.enabled !== false && val !== null && val !== undefined
        && (rule.op === '>' ? val > rule.threshold : val < rule.threshold);
      if (triggered) {
        const alertObj = {
          id: rule.id,
          label: rule.label,
          severity: rule.severity,
          metric: rule.metric,
          value: val,
          threshold: rule.threshold,
          timestamp: ts,
        };
        this.activeAlerts.set(rule.id, alertObj);
        const lastAt = this._lastFiredAt.get(rule.id) || 0;
        if (ts - lastAt >= rule.cooldownMs) {
          this._lastFiredAt.set(rule.id, ts);
          this.alertLog.unshift(alertObj);
          if (this.alertLog.length > 200) this.alertLog.length = 200;
          newAlerts.push(alertObj);
          this.emit('alert', alertObj);
        }
      } else {
        this.activeAlerts.delete(rule.id);
      }
    }

    const entry = {
      ts,
      score: scored.score,
      grade: scored.grade,
      subScores: scored.subScores,
      metrics: m,
      snapshot,
    };
    this.latest = entry;
    this.history.push({
      ts,
      score: scored.score,
      cpuLoadPct: m.cpuLoadPct,
      cpuTempC: m.cpuTempC,
      gpuLoadPct: m.gpuLoadPct,
      gpuTempC: m.gpuTempC,
      ramUsedPct: m.ramUsedPct,
      gpuPowerW: m.gpuPowerW,
      rxKbps: Number(snapshot?.network?.rxKbps ?? 0),
      txKbps: Number(snapshot?.network?.txKbps ?? 0),
      pingMs: m.pingMs,
      lossPct: m.lossPct,
    });
    if (this.history.length > this.historyCapacity) this.history.shift();

    this._sinceFlush += 1;
    if (this.historyFile) {
      this._pendingLines.push(JSON.stringify(this.history[this.history.length - 1]));
      if (this._pendingLines.length > 100) this._pendingLines.splice(0, this._pendingLines.length - 100);
      if (this._sinceFlush >= 10) {
        this._sinceFlush = 0;
        this._flushHistoryAsync();
      }
    }

    return {
      score: scored.score,
      grade: scored.grade,
      subScores: scored.subScores,
      metrics: m,
      alerts: [...this.activeAlerts.values()],
      newAlerts,
      recommendations: this._buildRecommendations(m, scored.subScores),
    };
  }

  _flushHistoryAsync() {
    if (!this.historyFile || this._flushing || !this._pendingLines.length) return;
    this._flushing = true;
    const chunk = `${this._pendingLines.join('\n')}\n`;
    this._pendingLines = [];
    const file = this.historyFile;
    (async () => {
      try {
        if (!this._dirEnsured) {
          await fs.promises.mkdir(path.dirname(file), { recursive: true });
          this._dirEnsured = true;
        }
        try {
          const st = await fs.promises.stat(file);
          if (st.size > 5 * 1024 * 1024) {
            await fs.promises.rename(file, `${file}.1`);
          }
        } catch {
          // File may not exist yet
        }
        await fs.promises.appendFile(file, chunk);
      } catch {
        // Non-fatal
      } finally {
        this._flushing = false;
      }
    })();
  }

  getSummary() {
    if (!this.latest) {
      return {
        score: 100,
        grade: 'Optimal',
        subScores: { thermal: 100, storage: 100, memory: 100, network: 100, compute: 100 },
        alerts: [],
        alertLog: [],
        peaks: this.peaks,
        samples: 0,
        recommendations: ['Awaiting first telemetry sample.'],
      };
    }
    return {
      score: this.latest.score,
      grade: this.latest.grade,
      subScores: this.latest.subScores,
      metrics: this.latest.metrics,
      alerts: [...this.activeAlerts.values()],
      alertLog: this.alertLog.slice(0, 40),
      peaks: { ...this.peaks },
      samples: this.history.length,
      recommendations: this._buildRecommendations(this.latest.metrics, this.latest.subScores),
      latestSnapshot: this.latest.snapshot,
    };
  }

  getHistory(limit = 180) {
    return this.history.slice(-Math.max(1, Math.min(this.historyCapacity, Number(limit) || 180)));
  }

  generateHealthReport({ format = 'html' } = {}) {
    const summary = this.getSummary();
    const generatedAt = new Date().toISOString();
    const disks = summary.latestSnapshot?.disks || [];
    const gpus = summary.latestSnapshot?.gpus || [];
    const procs = summary.latestSnapshot?.processes || [];

    if (format === 'json') {
      return JSON.stringify({ schema: 'edge-studio-health-report-v1', generatedAt, summary, disks, gpus, processes: procs }, null, 2);
    }

    if (format === 'markdown') {
      const diskRows = disks.map((d) => `| ${d.model} | ${d.healthStatus || 'Unknown'} | ${d.freePct ?? '-'}% | ${d.tempC ?? '-'}°C | ${d.wearPct ?? '-'}% | ${d.readErrors ?? 0} |`).join('\n');
      return [
        '# Edge Studio PC Health Report',
        `- **Generated:** ${generatedAt}`,
        `- **Overall Score:** ${summary.score}/100 (${summary.grade})`,
        `- **Sub-Scores:** Thermal ${summary.subScores.thermal} · Storage ${summary.subScores.storage} · Memory ${summary.subScores.memory} · Network ${summary.subScores.network} · Compute ${summary.subScores.compute}`,
        `- **Samples Analyzed:** ${summary.samples}`,
        '',
        '## Storage & SMART Diagnostics',
        '| Drive | Status | Free | Temp | Wear | Read Errors |',
        '| :--- | :--- | ---: | ---: | ---: | ---: |',
        diskRows || '| None | - | - | - | - | - |',
        '',
        '## Active Alerts',
        summary.alerts.length ? summary.alerts.map((a) => `- [${a.severity.toUpperCase()}] **${a.label}**: ${a.value} (threshold ${a.threshold})`).join('\n') : '- None',
        '',
        '## Recommendations',
        ...summary.recommendations.map((r) => `- ${r}`),
      ].join('\n');
    }

    // Standalone rich HTML report with embedded SVG sparklines
    const hist = this.getHistory(240);
    const cpuChart = buildSvgSparkline(hist.map((h) => h.cpuLoadPct), '#38bdf8', 100);
    const tempChart = buildSvgSparkline(hist.map((h) => h.cpuTempC), '#f59e0b', 100);
    const ramChart = buildSvgSparkline(hist.map((h) => h.ramUsedPct), '#a78bfa', 100);
    const pingChart = buildSvgSparkline(hist.map((h) => h.pingMs), '#10b981', 50);

    const diskHtml = disks.map((d) => `
      <tr>
        <td>${escapeHtml(d.model)}</td>
        <td><span class="badge ${String(d.healthStatus).toLowerCase() === 'healthy' ? 'ok' : 'warn'}">${escapeHtml(d.healthStatus || 'Unknown')}</span></td>
        <td>${d.sizeGb ?? '-'} GB</td>
        <td>${d.freePct ?? '-'}%</td>
        <td>${d.tempC ?? '-'}°C</td>
        <td>${d.wearPct ?? '-'}%</td>
        <td>${d.readErrors ?? 0}</td>
      </tr>`).join('');

    const alertHtml = summary.alerts.length
      ? summary.alerts.map((a) => `<div class="alert ${escapeHtml(a.severity)}"><strong>${escapeHtml(a.label)}</strong> — value ${escapeHtml(a.value)} (threshold ${escapeHtml(a.threshold)})</div>`).join('')
      : '<div class="alert ok">No active warnings or critical faults.</div>';

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Edge Studio PC Health Report</title>
<style>
  body { margin:0; padding:32px; background:#090c12; color:#e6edf7; font-family:Inter,Segoe UI,system-ui,sans-serif; }
  .wrap { max-width:1060px; margin:0 auto; }
  header { display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #1e2636; padding-bottom:20px; margin-bottom:24px; }
  .score { font-size:48px; font-weight:800; color:${summary.score >= 80 ? '#10b981' : summary.score >= 55 ? '#f59e0b' : '#f43f5e'}; }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:16px; margin-bottom:24px; }
  .card { background:#111622; border:1px solid #1f293d; border-radius:14px; padding:16px; }
  .spark { width:100%; height:90px; display:block; }
  table { width:100%; border-collapse:collapse; font-size:14px; }
  th,td { text-align:left; padding:10px 12px; border-bottom:1px solid #1f293d; }
  .badge { padding:3px 9px; border-radius:99px; font-size:12px; font-weight:600; }
  .badge.ok { background:#064e3b; color:#6ee7b7; }
  .badge.warn { background:#7f1d1d; color:#fda4af; }
  .alert { padding:10px 14px; border-radius:10px; margin-bottom:8px; background:#141b2b; border-left:4px solid #38bdf8; }
  .alert.ok { border-color:#10b981; }
  .alert.warning { border-color:#f59e0b; }
  .alert.critical { border-color:#f43f5e; }
  h2 { font-size:16px; letter-spacing:.04em; text-transform:uppercase; color:#94a3b8; margin:0 0 12px; }
</style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1 style="margin:0;font-size:26px;">Edge Studio — PC Health Report</h1>
        <div style="color:#8892a6;margin-top:4px;">Generated ${escapeHtml(generatedAt)} · ${summary.samples} telemetry samples</div>
      </div>
      <div style="text-align:right;">
        <div class="score">${summary.score}<span style="font-size:22px;color:#64748b;">/100</span></div>
        <div style="font-weight:700;color:#cbd5e1;">${escapeHtml(summary.grade)}</div>
      </div>
    </header>
    <div class="grid">
      <div class="card"><h2>Thermal Score</h2><div style="font-size:28px;font-weight:700;">${summary.subScores.thermal}</div><div style="color:#8892a6;">Peak CPU ${summary.peaks.cpuTempC}°C · GPU ${summary.peaks.gpuTempC}°C</div></div>
      <div class="card"><h2>Storage Score</h2><div style="font-size:28px;font-weight:700;">${summary.subScores.storage}</div><div style="color:#8892a6;">${disks.length} monitored volume(s)</div></div>
      <div class="card"><h2>Memory Score</h2><div style="font-size:28px;font-weight:700;">${summary.subScores.memory}</div><div style="color:#8892a6;">Peak RAM ${summary.peaks.ramUsedPct}%</div></div>
      <div class="card"><h2>Network Score</h2><div style="font-size:28px;font-weight:700;">${summary.subScores.network}</div><div style="color:#8892a6;">Peak Ping ${summary.peaks.maxPingMs} ms</div></div>
    </div>
    <div class="grid">
      <div class="card"><h2>CPU Load %</h2>${cpuChart}</div>
      <div class="card"><h2>CPU Temp °C</h2>${tempChart}</div>
      <div class="card"><h2>Memory Used %</h2>${ramChart}</div>
      <div class="card"><h2>Latency ms</h2>${pingChart}</div>
    </div>
    <div class="card" style="margin-bottom:20px;">
      <h2>Storage &amp; SMART Endurance</h2>
      <table><thead><tr><th>Drive</th><th>Health</th><th>Size</th><th>Free %</th><th>Temp</th><th>Wear %</th><th>Read Err</th></tr></thead><tbody>${diskHtml || '<tr><td colspan="7">No disks reported</td></tr>'}</tbody></table>
    </div>
    <div class="card" style="margin-bottom:20px;">
      <h2>Active Alerts</h2>${alertHtml}
    </div>
    <div class="card">
      <h2>Recommendations</h2>
      <ul>${summary.recommendations.map((r) => `<li style="margin:6px 0;">${escapeHtml(r)}</li>`).join('')}</ul>
    </div>
  </div>
</body>
</html>`;
  }
}
