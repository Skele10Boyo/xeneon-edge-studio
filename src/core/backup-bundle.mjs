/**
 * Full Studio Backup & Restore bundle generator and validator.
 * Explicitly strips secrets (tokens, passwords, private ICS/webhook URLs) and
 * transient caches while preserving user secrets already stored on restore.
 */
import { InputError } from './errors.mjs';

export const BACKUP_SCHEMA = 'edge-studio-backup-v1';

const SECRET_INTEGRATION_FIELDS = ['homeAssistantToken', 'obsPassword', 'icsUrl', 'webhookUrl'];

export function createBackupBundle({ version = '1.4.0', uiState = {}, presets, macros, schedule, deskApps, health } = {}) {
  const safeIntegrations = { ...(uiState.integrations || {}) };
  for (const key of SECRET_INTEGRATION_FIELDS) delete safeIntegrations[key];

  const safeUiState = { ...uiState, integrations: safeIntegrations };
  delete safeUiState.weatherCache;
  delete safeUiState.calendarCache;
  delete safeUiState.calendarError;

  const customPresets = presets ? presets.listPresets().filter((p) => !p.builtin) : [];
  const macroPages = macros ? macros.getPages() : [];
  const scheduleRules = schedule ? schedule.list().rules : [];
  const deskSnap = deskApps ? deskApps.getSnapshot() : {};
  const desk = {
    todos: deskSnap.todos || [],
    habits: deskSnap.habits || [],
    snippets: deskSnap.snippets || [],
    counters: deskSnap.counters || [],
    localEvents: deskSnap.localEvents || [],
    countdowns: deskSnap.countdowns || [],
    arcade: deskSnap.arcade || { breakerBest: 0, reflexBestMs: null },
    feedConfig: deskSnap.feedConfig || { activeTab: 'steam', customRssUrl: '' },
    marketConfig: deskSnap.marketConfig || { coins: [] },
  };
  const alertRules = health ? health.rules.map((r) => ({ id: r.id, threshold: r.threshold, enabled: r.enabled !== false })) : [];

  return {
    schema: BACKUP_SCHEMA,
    version,
    exportedAt: new Date().toISOString(),
    uiState: safeUiState,
    customPresets,
    macros: macroPages,
    schedule: scheduleRules,
    desk,
    alertRules,
  };
}

export function validateAndApplyBackup(bundle, deps = {}) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle) || bundle.schema !== BACKUP_SCHEMA) {
    throw new InputError(`Invalid backup file (expected ${BACKUP_SCHEMA})`);
  }

  const {
    uiState,
    sanitizeUiStatePatch,
    sanitizeScreensaver,
    sanitizeAutoCycle,
    sanitizeCircadian,
    sanitizePerformance,
    sanitizePingTargets,
    presets,
    macros,
    scheduler,
    deskApps,
    health,
    hw,
  } = deps;

  const counts = { presets: 0, macroPages: 0, scheduleRules: 0, todos: 0, counters: 0, countdowns: 0 };

  // 1. Validate & apply safe uiState fields while preserving local secrets
  if (bundle.uiState && typeof bundle.uiState === 'object' && uiState) {
    const src = bundle.uiState;
    if (sanitizeUiStatePatch) Object.assign(uiState, sanitizeUiStatePatch(src));
    if (src.screensaver && sanitizeScreensaver) uiState.screensaver = sanitizeScreensaver(src.screensaver);
    if ('autoCycleSec' in src && sanitizeAutoCycle) uiState.autoCycleSec = sanitizeAutoCycle(src.autoCycleSec);
    if (src.circadian && sanitizeCircadian) uiState.circadian = sanitizeCircadian(src.circadian);
    if (src.performance && sanitizePerformance) uiState.performance = sanitizePerformance(src.performance);
    if (src.idlePolicy && typeof src.idlePolicy === 'object' && hw) {
      uiState.idlePolicy = hw.setIdlePolicy(src.idlePolicy);
    }
    if (typeof src.autoSwitchEnabled === 'boolean' && presets) {
      presets.autoSwitchEnabled = src.autoSwitchEnabled;
      uiState.autoSwitchEnabled = src.autoSwitchEnabled;
    }
    if (src.integrations && typeof src.integrations === 'object') {
      const incoming = { ...src.integrations };
      for (const k of SECRET_INTEGRATION_FIELDS) delete incoming[k];
      if (incoming.pingTargets !== undefined && sanitizePingTargets) {
        incoming.pingTargets = sanitizePingTargets(incoming.pingTargets);
      }
      const allowedNonSecret = [
        'weatherLat', 'weatherLon', 'weatherCity', 'weatherUnits',
        'worldClocks', 'homeAssistantUrl', 'homeAssistantEntities',
        'obsEnabled', 'obsHost', 'obsPort', 'pingTargets',
      ];
      const next = {};
      for (const k of allowedNonSecret) {
        if (k in incoming) next[k] = incoming[k];
      }
      if (next.weatherUnits !== undefined) next.weatherUnits = next.weatherUnits === 'metric' ? 'metric' : 'imperial';
      if (next.obsPort !== undefined) {
        const p = Number(next.obsPort);
        if (Number.isInteger(p) && p >= 1 && p <= 65535) next.obsPort = p;
        else delete next.obsPort;
      }
      if (Array.isArray(next.worldClocks)) {
        next.worldClocks = next.worldClocks.map((z) => String(z).trim()).filter((z) => {
          try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return true; } catch { return false; }
        }).slice(0, 6);
      }
      if (Array.isArray(next.homeAssistantEntities)) {
        next.homeAssistantEntities = next.homeAssistantEntities
          .map((e) => String(e).trim())
          .filter((e) => /^[a-z_]+\.[a-z0-9_]+$/i.test(e))
          .slice(0, 24);
      }
      uiState.integrations = { ...(uiState.integrations || {}), ...next };
    }
  }

  // 2. Restore custom presets
  if (Array.isArray(bundle.customPresets) && presets) {
    for (const p of bundle.customPresets) {
      if (!p || typeof p !== 'object' || !p.name) continue;
      try {
        presets.savePreset(p.name, p);
        counts.presets += 1;
      } catch {
        // Skip built-in name collisions or invalid entries
      }
    }
  }

  // 3. Restore macro deck pages
  if (Array.isArray(bundle.macros) && bundle.macros.length && macros) {
    const saved = macros.savePages(bundle.macros);
    counts.macroPages = saved.length;
  }

  // 4. Restore schedule rules
  if (Array.isArray(bundle.schedule) && scheduler) {
    const saved = scheduler.setRules(bundle.schedule);
    counts.scheduleRules = saved.rules.length;
  }

  // 5. Restore alert rules
  if (Array.isArray(bundle.alertRules) && health && uiState) {
    health.updateRules(bundle.alertRules);
    uiState.alertRules = health.rules.map((r) => ({ id: r.id, threshold: r.threshold, enabled: r.enabled !== false }));
  }

  // 6. Restore desk state & re-sync OBS counter files
  if (bundle.desk && typeof bundle.desk === 'object' && deskApps) {
    const d = bundle.desk;
    if (Array.isArray(d.todos)) deskApps.state.todos = d.todos.slice(0, 60);
    if (Array.isArray(d.habits)) deskApps.state.habits = d.habits.slice(0, 10);
    if (Array.isArray(d.snippets)) deskApps.state.snippets = d.snippets.slice(0, 40);
    if (Array.isArray(d.counters)) deskApps.state.counters = d.counters.slice(0, 12);
    if (Array.isArray(d.localEvents)) deskApps.state.localEvents = d.localEvents.slice(0, 30);
    if (Array.isArray(d.countdowns)) deskApps.state.countdowns = d.countdowns.slice(0, 12);
    if (d.arcade && typeof d.arcade === 'object') {
      deskApps.state.arcade = { ...deskApps.state.arcade, ...d.arcade };
    }
    if (d.feedConfig && typeof d.feedConfig === 'object') {
      deskApps.state.feedConfig = {
        activeTab: ['steam', 'hn', 'rss'].includes(d.feedConfig.activeTab) ? d.feedConfig.activeTab : 'steam',
        customRssUrl: /^https?:\/\//i.test(String(d.feedConfig.customRssUrl || '')) ? String(d.feedConfig.customRssUrl) : '',
      };
    }
    if (d.marketConfig && Array.isArray(d.marketConfig.coins)) {
      try { deskApps.updateMarketConfig({ coins: d.marketConfig.coins }); } catch {}
    }
    deskApps._rolloverHabitsIfNeeded();
    deskApps._syncAllCounterFiles();
    deskApps._save();
    counts.todos = deskApps.state.todos.length;
    counts.counters = deskApps.state.counters.length;
    counts.countdowns = deskApps.state.countdowns.length;
  }

  return counts;
}
