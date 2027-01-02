#!/usr/bin/env node
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { APP_DEFAULTS } from '../src/core/sonora-coexistence.mjs';
import { READABLE_SETTINGS, MENU_ONLY_MAP } from '../src/core/protocol-spec.mjs';

export const MIN_CLI_KELVIN = 2500;
export const MAX_CLI_KELVIN = 9500;
export const REPORT_FORMATS = Object.freeze(['html', 'markdown', 'json']);
export const VALID_GET_KEYS = Object.freeze([
  ...Object.keys(READABLE_SETTINGS),
  'estimatedKelvin',
  'powerMode',
  'presetLabel',
  ...Object.keys(MENU_ONLY_MAP),
]);
export const VALID_SET_KEYS = Object.freeze([
  'kelvin',
  ...Object.keys(READABLE_SETTINGS),
  ...Object.keys(MENU_ONLY_MAP),
]);

export function parseVal(v) {
  if (/^-?\d+$/.test(v)) return Number(v);
  return v;
}

export function isConnectionError(err) {
  return err?.cause?.code === 'ECONNREFUSED' || /fetch failed|ECONNREFUSED/i.test(String(err?.message || ''));
}

export function validateKelvinArg(raw) {
  if (raw === undefined || raw === '' || !/^\d+$/.test(String(raw))) {
    throw new Error(`Usage: xeneon-ctl kelvin <${MIN_CLI_KELVIN}-${MAX_CLI_KELVIN}> (whole number)`);
  }
  const k = Number(raw);
  if (!Number.isInteger(k) || k < MIN_CLI_KELVIN || k > MAX_CLI_KELVIN) {
    throw new Error(`Color temperature must be a whole number between ${MIN_CLI_KELVIN} and ${MAX_CLI_KELVIN} (got ${raw})`);
  }
  return k;
}

export function validateReportFormat(format = 'markdown') {
  if (!REPORT_FORMATS.includes(format)) {
    throw new Error(`Invalid report format "${format}". Use one of: ${REPORT_FORMATS.join(', ')}`);
  }
  return format;
}

export function validateGetKey(key) {
  if (!key) throw new Error('Which setting? e.g. xeneon-ctl get backlight');
  if (!VALID_GET_KEYS.includes(key)) {
    throw new Error(`Unknown setting "${key}". Valid settings: ${VALID_GET_KEYS.join(', ')}`);
  }
  return key;
}

export function validateSetKey(key, rawValue) {
  if (!key || rawValue === undefined) throw new Error('Usage: xeneon-ctl set <setting> <value>');
  if (!VALID_SET_KEYS.includes(key)) {
    throw new Error(`Unknown setting "${key}". Valid settings: ${VALID_SET_KEYS.join(', ')}`);
  }
  return key;
}

async function runMain() {
  const args = process.argv.slice(2);
  const wantJson = args.includes('--json');
  const cleanArgs = args.filter((a) => a !== '--json');
  const baseUrl = process.env.XENEON_URL || `http://127.0.0.1:${process.env.XENEON_PORT || APP_DEFAULTS.port}`;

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
    let res;
    try {
      res = await fetch(`${baseUrl}${pathname}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      if (isConnectionError(err)) {
        throw new Error(`Edge Studio isn't running (couldn't reach ${baseUrl}). Start Edge Studio first, or set XENEON_URL.`);
      }
      throw err;
    }
    const text = await res.text();
    if (res.headers.get('content-type')?.includes('application/json')) {
      const parsed = JSON.parse(text);
      if (!res.ok || parsed.ok === false) throw new Error(parsed.error || `HTTP ${res.status}`);
      return Object.hasOwn(parsed, 'data') ? parsed.data : parsed;
    }
    if (!res.ok) throw new Error(text || `HTTP ${res.status}`);
    return text;
  }

  const USAGE = `Usage: xeneon-ctl <command> [options] [--json]

  status                       Full app snapshot (default)
  get <setting>                Read one display setting (e.g. backlight)
  set <setting> <value>        Change a display setting
  kelvin <2500-9500>           Set color temperature (whole number)
  blank | unblank              Turn the Edge panel off / on
  osd <where|open|close|key K> On-screen-menu helpers
  preset list | apply <name>   List or apply presets
  geometry <full|left-dock|right-dock|ribbon|portrait>  Dashboard layout
  sonora status | dock <left-dock|right-dock>  Check Sonora / dock it beside the dashboard
  health summary | report [--format html|markdown|json]
  circadian [status|on|off|apply]  Circadian white-balance & backlight sync
  diagnostics                  Daemon RPC latency, memory & hardware cache stats
  backup export | restore <file>   Export or restore settings bundle (no secrets)
  photos                       List photos used by the Photo Frame & screensaver
  markets [refresh]            Show (or refresh) the crypto ticker prices
  help                         Show this help

Server: ${baseUrl} (override with XENEON_URL or XENEON_PORT)`;

  const cmd = cleanArgs[0] || 'status';
  try {
    if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
      if (wantJson) emit(true, 'help', USAGE);
      else console.log(USAGE);
    } else if (cmd === 'status') {
      emit(true, 'status', await req('GET', '/api/status'));
    } else if (cmd === 'get') {
      const key = validateGetKey(cleanArgs[1]);
      const hw = await req('GET', '/api/hardware/settings');
      const val = Object.hasOwn(hw.readable, key) ? hw.readable[key] : hw.menuOnly[key];
      emit(true, 'get', { setting: key, value: val });
    } else if (cmd === 'set') {
      const key = validateSetKey(cleanArgs[1], cleanArgs[2]);
      const val = parseVal(cleanArgs[2]);
      emit(true, 'set', await req('POST', '/api/hardware/settings', { [key]: val }));
    } else if (cmd === 'kelvin') {
      const k = validateKelvinArg(cleanArgs[1]);
      emit(true, 'kelvin', await req('POST', '/api/hardware/kelvin', { kelvin: k }));
    } else if (cmd === 'blank') {
      emit(true, 'blank', await req('POST', '/api/hardware/power', { action: 'blank' }));
    } else if (cmd === 'unblank') {
      emit(true, 'unblank', await req('POST', '/api/hardware/power', { action: 'unblank' }));
    } else if (cmd === 'osd') {
      const sub = cleanArgs[1] || 'where';
      if (sub === 'key') {
        if (!cleanArgs[2]) throw new Error('Usage: xeneon-ctl osd key <left|right|up|down|select|back>');
        emit(true, 'osd key', await req('POST', '/api/osd/action', { action: 'key', key: cleanArgs[2] }));
      } else {
        emit(true, `osd ${sub}`, await req('POST', '/api/osd/action', { action: sub }));
      }
    } else if (cmd === 'preset') {
      const sub = cleanArgs[1] || 'list';
      if (sub === 'apply') {
        if (!cleanArgs[2]) throw new Error('Usage: xeneon-ctl preset apply <name>');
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
        const format = validateReportFormat(fi >= 0 ? cleanArgs[fi + 1] : 'markdown');
        emit(true, 'health report', await req('POST', '/api/health/report', { format }));
      } else {
        emit(true, 'health summary', await req('GET', '/api/health/summary'));
      }
    } else if (cmd === 'circadian') {
      const sub = cleanArgs[1] || 'status';
      if (sub === 'on') emit(true, 'circadian on', await req('POST', '/api/circadian', { enabled: true, applyNow: true }));
      else if (sub === 'off') emit(true, 'circadian off', await req('POST', '/api/circadian', { enabled: false }));
      else if (sub === 'apply') emit(true, 'circadian apply', await req('POST', '/api/circadian', { applyNow: true }));
      else emit(true, 'circadian status', await req('GET', '/api/circadian'));
    } else if (cmd === 'diagnostics') {
      emit(true, 'diagnostics', await req('GET', '/api/diagnostics'));
    } else if (cmd === 'backup') {
      const sub = cleanArgs[1] || 'export';
      if (sub === 'export') {
        emit(true, 'backup export', await req('GET', '/api/backup'));
      } else if (sub === 'restore') {
        const file = cleanArgs[2];
        if (!file) throw new Error('Usage: xeneon-ctl backup restore <backup.json>');
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        emit(true, 'backup restore', await req('POST', '/api/backup/restore', parsed));
      } else {
        throw new Error('Usage: xeneon-ctl backup <export|restore <file>>');
      }
    } else if (cmd === 'photos') {
      emit(true, 'photos', await req('GET', '/api/photos'));
    } else if (cmd === 'markets') {
      const desk = cleanArgs[1] === 'refresh'
        ? await req('POST', '/api/desk/markets', { refresh: true })
        : (await req('GET', '/api/status')).desk;
      emit(true, 'markets', desk?.markets ?? null);
    } else {
      emit(false, cmd, null, `Unknown command.\n${USAGE}`);
      process.exitCode = 2;
    }
  } catch (err) {
    emit(false, cmd, null, err.message);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMain();
}
