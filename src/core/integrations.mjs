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

const WMO_LABELS = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Rime fog',
  51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
  80: 'Showers', 81: 'Showers', 82: 'Violent showers', 85: 'Snow showers', 86: 'Snow showers',
  95: 'Thunderstorm', 96: 'Thunderstorm, hail', 99: 'Thunderstorm, hail',
};

export function describeWeatherCode(code) {
  return WMO_LABELS[Number(code)] || 'Unknown';
}

export async function geocodeCity(name, fetchImpl = fetch) {
  const q = String(name || '').trim();
  if (!q) throw new Error('City name required');
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=1&language=en&format=json`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`Geocoding HTTP ${res.status}`);
  const data = await res.json();
  const hit = data.results?.[0];
  if (!hit) throw new Error(`No location found for "${q}"`);
  return {
    lat: hit.latitude,
    lon: hit.longitude,
    city: [hit.name, hit.admin1, hit.country_code].filter(Boolean).join(', '),
    timezone: hit.timezone || null,
  };
}

export async function fetchOpenMeteoWeather(lat = 47.6062, lon = -122.3321, units = 'imperial', fetchImpl = fetch) {
  const metric = units === 'metric';
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}`
    + '&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m'
    + '&daily=temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max,sunrise,sunset,uv_index_max&forecast_days=3&timezone=auto'
    + `&temperature_unit=${metric ? 'celsius' : 'fahrenheit'}&wind_speed_unit=${metric ? 'kmh' : 'mph'}`;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`);
  const data = await res.json();
  const c = data.current || {};
  const d = data.daily || {};
  const daily = (d.time || []).map((day, i) => ({
    date: day,
    hi: Math.round(d.temperature_2m_max?.[i]),
    lo: Math.round(d.temperature_2m_min?.[i]),
    code: d.weather_code?.[i] ?? 0,
    label: describeWeatherCode(d.weather_code?.[i]),
    rainPct: d.precipitation_probability_max?.[i] ?? null,
    sunrise: d.sunrise?.[i] || null,
    sunset: d.sunset?.[i] || null,
    uvMax: d.uv_index_max?.[i] ?? null,
  }));
  return {
    temp: Math.round(c.temperature_2m),
    feelsLike: Math.round(c.apparent_temperature ?? c.temperature_2m),
    humidityPct: c.relative_humidity_2m ?? null,
    wind: Math.round(c.wind_speed_10m ?? 0),
    weatherCode: c.weather_code ?? 0,
    condition: describeWeatherCode(c.weather_code),
    units: metric ? 'metric' : 'imperial',
    tempUnit: metric ? '°C' : '°F',
    windUnit: metric ? 'km/h' : 'mph',
    sunrise: daily[0]?.sunrise || null,
    sunset: daily[0]?.sunset || null,
    uvMax: daily[0]?.uvMax ?? null,
    daily,
    fetchedAt: new Date().toISOString(),
  };
}

function haBase(url) {
  const base = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) throw new Error('Home Assistant URL must start with http:// or https://');
  return base;
}

export async function callHomeAssistant({ url, token }, domain, service, data = {}, fetchImpl = fetch) {
  if (!url || !token) throw new Error('Home Assistant URL and token are required');
  const endpoint = `${haBase(url)}/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`;
  const res = await fetchImpl(endpoint, {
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

/**
 * Reads live states for the configured entity ids. Unknown entities are returned as 'unavailable'
 * so one typo does not break the whole tile.
 */
export async function fetchHomeAssistantStates({ url, token }, entityIds = [], fetchImpl = fetch) {
  if (!url || !token) throw new Error('Home Assistant URL and token are required');
  const base = haBase(url);
  const ids = [...new Set(entityIds.map((e) => String(e).trim()).filter(Boolean))].slice(0, 24);
  return Promise.all(ids.map(async (id) => {
    try {
      const res = await fetchImpl(`${base}/api/states/${encodeURIComponent(id)}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return { id, name: id, state: 'unavailable', kind: id.split('.')[0], error: `HTTP ${res.status}` };
      const j = await res.json();
      return {
        id,
        name: j.attributes?.friendly_name || id,
        state: String(j.state),
        kind: id.split('.')[0],
        unit: j.attributes?.unit_of_measurement || null,
      };
    } catch (e) {
      return { id, name: id, state: 'unavailable', kind: id.split('.')[0], error: e.message };
    }
  }));
}

const TOGGLEABLE = new Set(['light', 'switch', 'fan', 'input_boolean', 'automation', 'media_player', 'cover', 'scene', 'script']);

export async function toggleHomeAssistantEntity(cfg, entityId, fetchImpl = fetch) {
  const domain = String(entityId).split('.')[0];
  if (!TOGGLEABLE.has(domain)) throw new Error(`Entity ${entityId} is read-only`);
  if (domain === 'scene' || domain === 'script') {
    return callHomeAssistant(cfg, domain, 'turn_on', { entity_id: entityId }, fetchImpl);
  }
  if (domain === 'cover') return callHomeAssistant(cfg, 'cover', 'toggle', { entity_id: entityId }, fetchImpl);
  if (domain === 'media_player') return callHomeAssistant(cfg, 'media_player', 'media_play_pause', { entity_id: entityId }, fetchImpl);
  return callHomeAssistant(cfg, 'homeassistant', 'toggle', { entity_id: entityId }, fetchImpl);
}

export function formatWebhookPayload(url, payload) {
  const alert = payload?.alert || {};
  const text = payload?.text
    || `⚠ ${alert.label || 'PC health alert'}: ${alert.value ?? ''}${alert.message ? ` — ${alert.message}` : ''} (${payload?.source || 'edge-studio'})`;
  const u = String(url);
  if (/discord(app)?\.com\/api\/webhooks\//i.test(u)) {
    return { body: JSON.stringify({ content: text, username: 'Edge Studio' }), contentType: 'application/json' };
  }
  if (/hooks\.slack\.com\//i.test(u)) {
    return { body: JSON.stringify({ text }), contentType: 'application/json' };
  }
  if (/ntfy\.sh\//i.test(u)) {
    return { body: text, contentType: 'text/plain; charset=utf-8' };
  }
  return { body: JSON.stringify({ ...payload, text }), contentType: 'application/json' };
}

export async function sendAlertWebhook(url, payload, fetchImpl = fetch) {
  if (!url) return { sent: false, reason: 'No webhook URL configured' };
  const { body, contentType } = formatWebhookPayload(url, payload);
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body,
    signal: AbortSignal.timeout(4000),
  });
  return { sent: res.ok, status: res.status };
}
