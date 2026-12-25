/**
 * Pure Node.js 22 external desk integrations:
 * Open-Meteo weather, RFC-5545 .ics calendar parser, Home Assistant REST, and Alert Webhooks.
 */

function parseIcsDate(raw) {
  const clean = String(raw || '').trim();
  const m = clean.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?/);
  if (!m) return null;
  const [, y, mo, d, h = '00', mi = '00', s = '00', z] = m;
  if (z === 'Z') {
    return new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)));
  }
  return new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
}

export function parseIcsCalendar(icsText, now = new Date(), maxEvents = 8) {
  const unfolded = String(icsText || '').replace(/\r?\n[ \t]/g, '');
  const blocks = unfolded.split('BEGIN:VEVENT').slice(1);
  const nowMs = now.getTime();
  const events = [];

  for (const block of blocks) {
    const body = block.split('END:VEVENT')[0] || '';
    const lines = body.split(/\r?\n/);
    let summary = 'Untitled Event';
    let location = '';
    let start = null;
    let end = null;
    for (const line of lines) {
      if (line.startsWith('SUMMARY:')) summary = line.slice(8).trim();
      else if (line.startsWith('LOCATION:')) location = line.slice(9).trim();
      else if (line.startsWith('DTSTART')) start = parseIcsDate(line.split(':').slice(1).join(':'));
      else if (line.startsWith('DTEND')) end = parseIcsDate(line.split(':').slice(1).join(':'));
    }
    if (!start) continue;
    const endMs = end ? end.getTime() : start.getTime() + 3600000;
    if (endMs < nowMs) continue;
    events.push({
      summary,
      location,
      startIso: start.toISOString(),
      endIso: new Date(endMs).toISOString(),
      startsInMinutes: Math.max(0, Math.round((start.getTime() - nowMs) / 60000)),
      activeNow: start.getTime() <= nowMs && endMs >= nowMs,
    });
  }

  events.sort((a, b) => a.startIso.localeCompare(b.startIso));
  return events.slice(0, maxEvents);
}

export async function fetchOpenMeteoWeather(lat = 47.6062, lon = -122.3321) {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&temperature_unit=fahrenheit&wind_speed_unit=mph`;
  const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const data = await res.json();
  const c = data.current || {};
  return {
    tempF: Math.round(c.temperature_2m ?? 62),
    humidityPct: c.relative_humidity_2m ?? 50,
    windMph: Math.round(c.wind_speed_10m ?? 6),
    weatherCode: c.weather_code ?? 0,
    fetchedAt: new Date().toISOString(),
  };
}

export async function callHomeAssistant({ url, token }, domain, service, data = {}) {
  if (!url || !token) throw new Error('Home Assistant URL and token are required');
  const endpoint = `${String(url).replace(/\/+$/, '')}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`Home Assistant HTTP ${res.status}`);
  return res.json();
}

export async function sendAlertWebhook(url, payload) {
  if (!url) return { sent: false, reason: 'No webhook URL configured' };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(4000),
  });
  return { sent: res.ok, status: res.status };
}
