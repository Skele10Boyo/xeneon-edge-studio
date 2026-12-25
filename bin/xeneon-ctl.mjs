#!/usr/bin/env node
import { SOVEREIGN_DEFAULTS } from '../src/core/sonora-coexistence.mjs';

const args = process.argv.slice(2);
const wantJson = args.includes('--json');
const cleanArgs = args.filter((a) => a !== '--json');
const baseUrl = process.env.XENEON_URL || `http://127.0.0.1:${process.env.XENEON_PORT || SOVEREIGN_DEFAULTS.port}`;

function emit(ok, command, data, error = null) {
  if (wantJson) {
    console.log(JSON.stringify({ ok, command, data, error }));
    return;
  }
  if (!ok) {
    console.error(`Error [${command}]: ${error}`);
    return;
  }
  if (typeof data === 'string') {
    console.log(data);
    return;
  }
  console.log(JSON.stringify(data, null, 2));
}

async function req(method, pathname, body) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (res.headers.get('content-type')?.includes('application/json')) {
    const parsed = JSON.parse(text);
    if (!res.ok || !parsed.ok) throw new Error(parsed.error || `HTTP ${res.status}`);
    return parsed.data;
  }
  if (!res.ok) throw new Error(text || `HTTP ${res.status}`);
  return text;
}

function parseVal(v) {
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}

const cmd = cleanArgs[0] || 'status';
try {
  if (cmd === 'status') {
    emit(true, 'status', await req('GET', '/api/status'));
  } else if (cmd === 'get') {
    const key = cleanArgs[1];
    const hw = await req('GET', '/api/hardware/settings');
    const val = Object.hasOwn(hw.readable, key) ? hw.readable[key] : hw.menuOnly[key];
    emit(true, 'get', { setting: key, value: val });
  } else if (cmd === 'set') {
    const key = cleanArgs[1];
    const val = parseVal(cleanArgs[2]);
    emit(true, 'set', await req('POST', '/api/hardware/settings', { [key]: val }));
  } else if (cmd === 'kelvin') {
    const k = Number(cleanArgs[1]);
    emit(true, 'kelvin', await req('POST', '/api/hardware/kelvin', { kelvin: k }));
  } else if (cmd === 'blank') {
    emit(true, 'blank', await req('POST', '/api/hardware/power', { action: 'blank' }));
  } else if (cmd === 'unblank') {
    emit(true, 'unblank', await req('POST', '/api/hardware/power', { action: 'unblank' }));
  } else if (cmd === 'osd') {
    const sub = cleanArgs[1] || 'where';
    if (sub === 'key') {
      emit(true, 'osd key', await req('POST', '/api/osd/action', { action: 'key', key: cleanArgs[2] }));
    } else {
      emit(true, `osd ${sub}`, await req('POST', '/api/osd/action', { action: sub }));
    }
  } else if (cmd === 'preset') {
    const sub = cleanArgs[1] || 'list';
    if (sub === 'apply') {
      emit(true, 'preset apply', await req('POST', '/api/presets/apply', { name: cleanArgs[2], source: 'cli' }));
    } else {
      emit(true, 'preset list', await req('GET', '/api/presets'));
    }
  } else if (cmd === 'geometry') {
    emit(true, 'geometry', await req('POST', '/api/geometry', { mode: cleanArgs[1] || 'full' }));
  } else if (cmd === 'sonora') {
    const sub = cleanArgs[1] || 'status';
    if (sub === 'dock') {
      emit(true, 'sonora dock', await req('POST', '/api/sonora/dock', { side: cleanArgs[2] || 'left-dock' }));
    } else {
      emit(true, 'sonora status', await req('GET', '/api/sonora'));
    }
  } else if (cmd === 'health') {
    const sub = cleanArgs[1] || 'summary';
    if (sub === 'report') {
      const fi = cleanArgs.indexOf('--format');
      const format = fi >= 0 ? cleanArgs[fi + 1] : 'markdown';
      emit(true, 'health report', await req('POST', '/api/health/report', { format }));
    } else {
      emit(true, 'health summary', await req('GET', '/api/health/summary'));
    }
  } else {
    emit(false, cmd, null, 'Usage: xeneon-ctl <status|get|set|kelvin|blank|unblank|osd|preset|geometry|sonora|health> [--json]');
    process.exitCode = 2;
  }
} catch (err) {
  emit(false, cmd, null, err.message);
  process.exitCode = 1;
}
