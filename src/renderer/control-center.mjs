import { WIDGET_CATALOG, WIDGET_CATEGORIES, DEFAULT_GRID_PAGES, DECK_TEMPLATES } from './widgets.mjs';
import { esc, toast, api, run, downloadBlob, confirmTap } from './ui-common.mjs';

const state = {
  tab: 'display',
  snapshot: null,
  settings: null,
  types: null,
  deckDraft: null,
  deckPageIdx: 0,
  scheduleDraft: null,
  galleryCategory: 'All',
};

/** A sub-folder of the app's data folder, in the server's path style (\ on Windows). */
function dataSubPath(sub) {
  const dir = state.snapshot?.app?.paths?.dataDir || '.xeneon-data';
  const sep = dir.includes('\\') ? '\\' : '/';
  return `${dir.replace(/[\\/]+$/, '')}${sep}${sub}`;
}

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const SS_SCENES = [['photos', 'My photos'], ['starfield', 'Starfield'], ['orbs', 'Glow orbs'], ['rain', 'Rain'], ['synthgrid', 'Synth grid'], ['ripples', 'Ripples']];

function download(name, text, type) {
  downloadBlob(new Blob([text], { type }), name);
}

function scalePreview() {
  const wrap = document.getElementById('previewWrap');
  const frame = document.getElementById('cockpitPreview');
  if (!wrap || !frame) return;
  frame.style.transform = `scale(${wrap.clientWidth / 2560})`;
}
window.addEventListener('resize', scalePreview);

async function loadSnapshot() {
  const [snap, settings] = await Promise.all([api('GET', '/api/status'), api('GET', '/api/settings')]);
  state.snapshot = snap;
  state.settings = settings;
  if (!state.types) state.types = await api('GET', '/api/macros/types');
  document.body.dataset.theme = snap.uiState?.theme || 'obsidian-ember';
  const probe = snap.hardware?.probe || {};
  const badge = document.getElementById('ccModeBadge');
  badge.textContent = probe.mode === 'virtual' ? 'Demo mode — Edge not detected' : probe.hidConnected ? 'Xeneon Edge connected' : 'Edge not detected';
  badge.className = `badge-chip ${probe.mode !== 'virtual' && probe.hidConnected ? '' : 'warn'}`;
  document.getElementById('ccVersion').textContent = `v${snap.app?.version || ''}`;
  renderTab();
  scalePreview();
}

/* ---------------- Shared: action editor (deck keys + schedule rules) ---------------- */

const HW_SETTINGS = [
  ['backlight', 'Backlight', 0, 100], ['brightness', 'Brightness', 0, 100], ['contrast', 'Contrast', 0, 100],
  ['sharpness', 'Sharpness', 0, 4], ['saturation', 'Saturation', 0, 100], ['low-blue-light', 'Blue-light filter', 0, 10],
];

function actionEditor(action = { type: 'system', command: 'lock' }) {
  const t = state.types || { actions: [], systemCommands: [] };
  const s = state.snapshot;
  const field = (name, inner) => `<label class="af"><span>${name}</span>${inner}</label>`;
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(label)}</option>`;
  let fields = '';
  switch (action.type) {
    case 'preset': fields = field('Preset', `<select data-f="preset">${s.presets.map((p) => opt(p.name, p.label, action.preset)).join('')}</select>`); break;
    case 'system': fields = field('Action', `<select data-f="command">${t.systemCommands.map((c) => opt(c.id, c.label, action.command)).join('')}</select>`); break;
    case 'launch': fields = field('Program, file, or folder', `<input data-f="path" value="${esc(action.path)}" placeholder="C:\\Program Files\\Steam\\steam.exe">`) + field('Arguments', `<input data-f="args" value="${esc(Array.isArray(action.args) ? action.args.join(' ') : action.args)}" placeholder="optional">`); break;
    case 'url':
    case 'webhook': fields = field('URL', `<input data-f="url" value="${esc(action.url)}" placeholder="https://…">`); break;
    case 'media': fields = field('Key', `<select data-f="command">${[['toggle', 'Play / pause'], ['next', 'Next track'], ['prev', 'Previous track']].map(([v, l]) => opt(v, l, action.command)).join('')}</select>`); break;
    case 'volume': fields = field('Change (%)', `<input type="number" data-f="delta" min="-50" max="50" value="${esc(action.delta ?? 10)}">`); break;
    case 'kelvin': fields = field('Kelvin', `<input type="number" data-f="kelvin" min="2500" max="9500" step="100" value="${esc(action.kelvin ?? 6500)}">`); break;
    case 'hardware': fields = field('Setting', `<select data-f="setting">${HW_SETTINGS.map(([v, l]) => opt(v, l, action.setting)).join('')}</select>`) + field('Value', `<input type="number" data-f="value" value="${esc(action.value ?? 50)}">`); break;
    case 'obs': fields = field('Command', `<select data-f="command">${[['toggle-stream', 'Start/stop stream'], ['toggle-record', 'Start/stop recording'], ['save-replay', 'Save replay'], ['scene', 'Switch scene']].map(([v, l]) => opt(v, l, action.command)).join('')}</select>`) + field('Scene', `<input data-f="scene" value="${esc(action.scene)}" list="obsScenes" placeholder="only for Switch scene">`); break;
    case 'ha-toggle': fields = field('Entity', `<input data-f="entity" value="${esc(action.entity)}" list="haEntities" placeholder="light.desk">`); break;
    case 'sonora-dock': fields = field('Sonora goes on the', `<select data-f="side">${[['left-dock', 'Right half'], ['right-dock', 'Left half']].map(([v, l]) => opt(v, l, action.side)).join('')}</select>`); break;
    default: fields = '';
  }
  return `<div class="action-editor">
    <label class="af"><span>Does</span><select data-f="type">${t.actions.map((a) => opt(a.type, a.label, action.type)).join('')}</select></label>
    ${fields}
  </div>`;
}

function readAction(root) {
  const ae = $('.action-editor', root);
  const action = {};
  $$('[data-f]', ae).forEach((el) => {
    const k = el.dataset.f;
    let v = el.value;
    if (['delta', 'kelvin', 'value'].includes(k)) v = Number(v);
    if (v !== '' && v !== undefined) action[k] = v;
  });
  return action;
}

function bindActionTypeChange(root, onChange) {
  $$('.action-editor [data-f="type"]', root).forEach((sel) => {
    sel.onchange = () => onChange(sel.closest('[data-row]'), sel.value);
  });
}

function dataLists() {
  const s = state.snapshot;
  return `<datalist id="obsScenes">${(s.obs?.scenes || []).map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
    <datalist id="haEntities">${(s.smartHome?.entities || []).map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`).join('')}</datalist>`;
}

/* ---------------- Tabs ---------------- */

function tabDisplay(host) {
  const s = state.snapshot;
  const hw = s.hardware.readable || {};
  const mo = s.hardware.menuOnly || {};
  const slider = (label, key, min, max, val, extra = '') => `<div class="slider-row"><span>${label}</span><input type="range" min="${min}" max="${max}" value="${val ?? min}" data-hw="${key}" aria-label="${esc(label)}" ${extra}><span class="val">${val ?? '—'}</span></div>`;
  const sel = (label, key, opts, cur) => `<div class="kv-row"><span>${label}</span><select class="select-sm" data-hw-sel="${key}">${opts.map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`;
  host.innerHTML = `<div class="cc-grid">
    <div class="cc-card">
      <h3>Picture</h3>
      ${slider('Backlight', 'backlight', 0, 100, hw.backlight)}
      ${slider('Brightness', 'brightness', 0, 100, hw.brightness)}
      ${slider('Contrast', 'contrast', 0, 100, hw.contrast)}
      ${slider('Sharpness', 'sharpness', 0, 4, hw.sharpness)}
      <div class="slider-row"><span>White balance</span><input type="range" min="2500" max="9500" step="100" value="${hw.estimatedKelvin ?? 6500}" data-kelvin="1" aria-label="White balance"><span class="val">${hw.estimatedKelvin ?? 6500}K</span></div>
      <details><summary class="sub-num">Fine-tune red / green / blue</summary>
        ${slider('Red', 'red', 0, 255, hw.red)}
        ${slider('Green', 'green', 0, 255, hw.green)}
        ${slider('Blue', 'blue', 0, 255, hw.blue)}
      </details>
      <div class="sub-num">Color mode: <strong>${esc(hw.presetLabel || '—')}</strong>. Changing white balance switches the monitor to its User color mode automatically.</div>
    </div>
    <div class="cc-card">
      <h3>Menu settings</h3>
      <div class="sub-num" style="margin-bottom:4px;">These normally require the on-screen menu buttons. Edge Studio navigates the menu for you.</div>
      ${sel('Picture mode', 'effect', [['standard', 'Standard'], ['game', 'Game'], ['movie', 'Movie'], ['photo', 'Photo'], ['vivid', 'Vivid']], mo.effect)}
      ${sel('Aspect ratio', 'aspect', [['full', 'Full'], ['16:9', '16:9'], ['4:3', '4:3']], mo.aspect)}
      ${sel('Audio input', 'audio-source', [['digital', 'Digital'], ['analog', 'Analog']], mo['audio-source'])}
      ${slider('Saturation', 'saturation', 0, 100, mo.saturation)}
      ${slider('Blue-light filter', 'low-blue-light', 0, 10, mo['low-blue-light'])}
      ${slider('Speaker volume', 'volume', 0, 100, mo.volume)}
      <div class="ctrl-grid-3">
        <button class="btn ${mo.overdrive === 'on' ? 'active' : ''}" data-hw-tog="overdrive" data-cur="${esc(mo.overdrive)}">Overdrive: ${mo.overdrive === 'on' ? 'on' : 'off'}</button>
        <button class="btn ${mo.dcr === 'on' ? 'active' : ''}" data-hw-tog="dcr" data-cur="${esc(mo.dcr)}">Dynamic contrast: ${mo.dcr === 'on' ? 'on' : 'off'}</button>
        <button class="btn ${mo.rotate === '180' ? 'active' : ''}" data-hw-tog-rot="1" data-cur="${esc(mo.rotate)}">Flip 180°: ${mo.rotate === '180' ? 'on' : 'off'}</button>
      </div>
    </div>
    <div class="cc-card">
      <h3>Power</h3>
      <div class="ctrl-grid">
        <button class="btn danger" id="ccBlank">Turn Edge screen off</button>
        <button class="btn" id="ccWake">Wake Edge screen</button>
      </div>
      <div class="sub-num">Auto-dim and auto-off when you're away are in <a href="#" data-goto="settings">Settings</a>.</div>
    </div>
    ${(() => {
      const circ = s.circadian || {};
      const cc = circ.config || {};
      const tgt = circ.target || {};
      const curRot = String(mo.rotate ?? '0');
      return `
      <div class="cc-card">
        <div class="kv-row">
          <h3>Circadian Display Sync</h3>
          <label class="switch"><input type="checkbox" id="circOn" ${cc.enabled ? 'checked' : ''}><span></span></label>
        </div>
        <div class="sub-num">Phase: <strong>${esc(tgt.phase || 'day')}</strong> · Target: <strong>${esc(tgt.kelvin ?? 6500)}K</strong>${tgt.backlight != null ? ` · Backlight ${esc(tgt.backlight)}%` : ''}${tgt.sunrise && tgt.sunset ? ` · ${esc(tgt.sunrise)}–${esc(tgt.sunset)}` : ''}</div>
        <div class="form-grid">
          <label class="af"><span>Day Kelvin</span><input type="number" id="circDayK" min="2500" max="9500" step="100" value="${esc(cc.dayKelvin ?? 6500)}"></label>
          <label class="af"><span>Night Kelvin</span><input type="number" id="circNightK" min="2500" max="9500" step="100" value="${esc(cc.nightKelvin ?? 3800)}"></label>
          <label class="af"><span>Transition (min)</span><input type="number" id="circTrans" min="15" max="180" value="${esc(cc.transitionMin ?? 60)}"></label>
        </div>
        <div class="kv-row"><span>Also adjust backlight</span><label class="switch"><input type="checkbox" id="circBlOn" ${cc.adjustBacklight ? 'checked' : ''}><span></span></label></div>
        <div class="form-grid">
          <label class="af"><span>Day backlight (%)</span><input type="number" id="circDayBl" min="5" max="100" value="${esc(cc.dayBacklight ?? 80)}"></label>
          <label class="af"><span>Night backlight (%)</span><input type="number" id="circNightBl" min="5" max="100" value="${esc(cc.nightBacklight ?? 25)}"></label>
        </div>
        <div class="ctrl-grid">
          <button class="btn primary" id="circSave">Save circadian</button>
          <button class="btn" id="circApplyNow">Apply now</button>
        </div>
      </div>
      <div class="cc-card">
        <h3>Windows Display Orientation</h3>
        <div class="sub-num">Rotates the Xeneon Edge output through Windows display settings (0°/180° also updates remembered OSD flip).</div>
        <div class="ctrl-grid" style="grid-template-columns:repeat(4,minmax(0,1fr));">
          ${[0, 180, 90, 270].map((deg) => `<button class="btn ${curRot === String(deg) ? 'active' : ''}" data-rot-deg="${deg}">${deg}°</button>`).join('')}
        </div>
      </div>`;
    })()}
  </div>`;
  $('#ccBlank').onclick = run(async () => { await api('POST', '/api/hardware/power', { action: 'blank' }); toast('Screen off'); });
  $('#ccWake').onclick = run(async () => { await api('POST', '/api/hardware/power', { action: 'unblank' }); toast('Screen on'); });
  const readCircadian = (applyNow = false) => ({
    enabled: $('#circOn').checked,
    dayKelvin: Number($('#circDayK').value),
    nightKelvin: Number($('#circNightK').value),
    transitionMin: Number($('#circTrans').value),
    adjustBacklight: $('#circBlOn').checked,
    dayBacklight: Number($('#circDayBl').value),
    nightBacklight: Number($('#circNightBl').value),
    applyNow,
  });
  $('#circSave').onclick = run(async () => {
    const out = await api('POST', '/api/circadian', readCircadian(false));
    state.snapshot.circadian = { config: out.config, target: out.target, lastApplied: out.lastApplied };
    toast('Circadian settings saved');
    tabDisplay(host);
    bindCommon(host);
  });
  $('#circApplyNow').onclick = run(async () => {
    const out = await api('POST', '/api/circadian', readCircadian(true));
    state.snapshot.circadian = { config: out.config, target: out.target, lastApplied: out.lastApplied };
    toast(`Applied ${out.target?.kelvin ?? 6500}K${out.target?.backlight != null ? ` / ${out.target.backlight}%` : ''}`);
    tabDisplay(host);
    bindCommon(host);
  });
  $$('[data-rot-deg]', host).forEach((btn) => {
    btn.onclick = run(async () => {
      const degrees = Number(btn.dataset.rotDeg);
      const res = await api('POST', '/api/hardware/rotation', { degrees });
      if (res?.hardware) state.snapshot.hardware = res.hardware;
      toast(`Orientation set to ${degrees}°`);
      tabDisplay(host);
      bindCommon(host);
    });
  });
}

function tabTouch(host) {
  const s = state.snapshot;
  const t = s.touch || {};
  const dig = t.digimon || {};
  const son = s.sonora || {};
  host.innerHTML = `<div class="cc-grid">
    <div class="cc-card">
      <h3>Touch</h3>
      <div class="kv-row"><span>Don't steal focus from my game/app when I tap the Edge</span><button class="btn ${t.noActivate ? 'active' : ''}" id="togNoAct">${t.noActivate ? 'On' : 'Off'}</button></div>
      <div class="kv-row"><span>Put my mouse cursor back after a tap</span><button class="btn ${t.cursorGuard ? 'active' : ''}" id="togCursor">${t.cursorGuard ? 'On' : 'Off'}</button></div>
      <div class="kv-row"><span>Touch mapped to the Edge</span><span class="badge-chip ${dig.edgeMapped ? '' : 'warn'}">${dig.edgeMapped ? 'Yes' : 'Needs repair'}</span></div>
      ${dig.edgeMapped ? '' : `<div class="sub-num">If taps land on your main monitor, right-click <code>${esc(s.app?.paths?.touchRepairScript || 'repair-win11-touch-mapping.ps1')}</code> → Run with PowerShell (as admin). It backs up the registry first.</div>`}
    </div>
    <div class="cc-card">
      <h3>Sonora</h3>
      <div class="kv-row"><span>Sonora</span><span class="badge-chip ${son.sonoraRunning ? '' : 'warn'}">${son.sonoraRunning ? 'Running' : 'Not running'}</span></div>
      <div class="kv-row"><span>Output device</span><strong>${esc(son.defaultOutput || '—')}</strong></div>
      <div class="sub-num">Edge Studio never changes your audio routing, uses its own port (47890) and hotkeys (Ctrl+Alt+Shift+X/P/B/L), so it runs fine alongside Sonora.</div>
      <div class="ctrl-grid">
        <button class="btn primary" id="ccDockLeft">Dashboard left, Sonora right</button>
        <button class="btn" id="ccDockFull">Dashboard full width</button>
      </div>
    </div>
  </div>`;
  $('#togNoAct').onclick = run(async () => { await api('POST', '/api/touch', { noActivate: !t.noActivate }); await loadSnapshot(); });
  $('#togCursor').onclick = run(async () => { await api('POST', '/api/touch', { cursorGuard: !t.cursorGuard }); await loadSnapshot(); });
  $('#ccDockLeft').onclick = run(async () => { await api('POST', '/api/sonora/dock', { side: 'left-dock' }); toast('Split layout applied'); await loadSnapshot(); });
  $('#ccDockFull').onclick = run(async () => { await api('POST', '/api/geometry', { mode: 'full' }); toast('Full width'); await loadSnapshot(); });
}

function tabPresets(host) {
  const s = state.snapshot;
  host.innerHTML = `
    <div class="cc-card">
      <div class="kv-row">
        <h3>Presets</h3>
        <div style="display:flex;gap:8px;">
          <button class="btn ${s.autoSwitchEnabled ? 'active' : ''}" id="togAutoSwitch">Switch automatically by app: ${s.autoSwitchEnabled ? 'on' : 'off'}</button>
          <label class="btn" style="cursor:pointer;">Import…<input type="file" id="presetImport" accept=".json,application/json" hidden></label>
        </div>
      </div>
      <div class="cc-grid">${s.presets.map((p) => `
        <div class="cc-card ${s.activePreset === p.name ? 'is-active' : ''}">
          <div class="kv-row"><strong>${esc(p.label)}</strong><span class="tile-meta">${p.builtin ? 'Built-in' : 'Custom'}</span></div>
          <div class="sub-num">${esc(p.description || '')}</div>
          <div class="sub-num">Auto-apply for: ${esc((p.autoApps || []).join(', ') || '—')}</div>
          <div class="ctrl-grid-3">
            <button class="btn ${s.activePreset === p.name ? 'primary' : ''}" data-apply-preset="${esc(p.name)}">${s.activePreset === p.name ? 'Active' : 'Apply'}</button>
            <button class="btn" data-export-preset="${esc(p.name)}">Export</button>
            ${p.builtin ? '<span></span>' : `<button class="btn danger" data-del-preset="${esc(p.name)}">Delete</button>`}
          </div>
        </div>`).join('')}
      </div>
    </div>
    <div class="cc-card">
      <h3>Save current setup as a preset</h3>
      <div class="sub-num">Captures the display settings, theme, and layout you have right now.</div>
      <div class="form-grid">
        <label class="af"><span>Name</span><input id="capLabel" placeholder="e.g. Late night editing"></label>
        <label class="af"><span>Auto-apply when these apps are in front (optional)</span><input id="capApps" placeholder="premiere.exe, resolve.exe"></label>
      </div>
      <button class="btn primary" id="btnCapture">Save preset</button>
    </div>`;
  $('#togAutoSwitch').onclick = run(async () => { await api('POST', '/api/presets/autoswitch', { enabled: !s.autoSwitchEnabled }); await loadSnapshot(); });
  $$('[data-apply-preset]', host).forEach((b) => { b.onclick = run(async () => { await api('POST', '/api/presets/apply', { name: b.dataset.applyPreset, source: 'manual' }); toast('Preset applied'); await loadSnapshot(); }); });
  $$('[data-export-preset]', host).forEach((b) => {
    b.onclick = run(async () => { download(`${b.dataset.exportPreset}.edgepreset.json`, await api('GET', `/api/presets/${encodeURIComponent(b.dataset.exportPreset)}/export`), 'application/json'); });
  });
  $$('[data-del-preset]', host).forEach((b) => {
    b.onclick = run(async () => {
      if (!confirmTap(b, 'Sure?')) return;
      await api('DELETE', `/api/presets/${encodeURIComponent(b.dataset.delPreset)}`);
      toast('Preset deleted');
      await loadSnapshot();
    });
  });
  $('#presetImport').onchange = run(async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await api('POST', '/api/presets', { importJson: await file.text() });
    toast('Preset imported');
    await loadSnapshot();
  });
  $('#btnCapture').onclick = run(async () => {
    const label = $('#capLabel').value.trim();
    if (!label) throw new Error('Give the preset a name');
    const autoApps = $('#capApps').value.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
    await api('POST', '/api/presets/capture', { label, autoApps });
    toast(`Saved "${label}"`);
    await loadSnapshot();
  });
}

function tabHealth(host) {
  const s = state.snapshot;
  const h = s.health;
  const rules = state.settings?.alertRules || [];
  const units = { cpuTempC: '°C', gpuTempC: '°C', ramUsedPct: '%', minDiskFreePct: '% free', maxDiskWearPct: '% wear', lossPct: '% loss', pingMs: 'ms' };
  host.innerHTML = `<div class="cc-grid">
    <div class="cc-card">
      <h3>Health score: ${h.score}/100 (${esc(h.grade)})</h3>
      <div class="kv-row"><span>Temperatures</span><strong>${h.subScores.thermal}</strong></div>
      <div class="kv-row"><span>Storage</span><strong>${h.subScores.storage}</strong></div>
      <div class="kv-row"><span>Memory</span><strong>${h.subScores.memory}</strong></div>
      <div class="kv-row"><span>Network</span><strong>${h.subScores.network}</strong></div>
      <div class="ctrl-grid-3">
        <button class="btn primary" data-exp="html">Save report (HTML)</button>
        <button class="btn" data-exp="markdown">Markdown</button>
        <button class="btn" data-exp="json">JSON</button>
      </div>
    </div>
    <div class="cc-card">
      <h3>Suggestions</h3>
      <ul class="rec-list">${(h.recommendations || []).map((r) => `<li>${esc(r)}</li>`).join('') || '<li>Nothing to fix right now.</li>'}</ul>
    </div>
    <div class="cc-card">
      <h3>Alerts</h3>
      <div class="sub-num">Shown on the Edge and sent to your webhook (Settings) when crossed.</div>
      ${rules.map((r) => `<div class="kv-row rule-row" data-rule="${esc(r.id)}">
        <label style="display:flex;gap:8px;align-items:center;"><input type="checkbox" data-rule-on ${r.enabled ? 'checked' : ''}> ${esc(r.label)}</label>
        <span><span class="sub-num">${r.op === '<' ? 'below' : 'above'}</span> <input type="number" class="input-xs" data-rule-th value="${r.threshold}"> <span class="sub-num">${units[r.metric] || ''}</span></span>
      </div>`).join('')}
      <button class="btn primary" id="saveRules">Save alerts</button>
    </div>
  </div>`;
  $$('[data-exp]', host).forEach((b) => {
    b.onclick = run(async () => {
      const format = b.dataset.exp;
      const text = await api('POST', '/api/health/report', { format });
      download(`pc-health-report.${format === 'markdown' ? 'md' : format}`, typeof text === 'string' ? text : JSON.stringify(text, null, 2), format === 'html' ? 'text/html' : format === 'json' ? 'application/json' : 'text/markdown');
      toast('Report saved');
    });
  });
  $('#saveRules').onclick = run(async () => {
    const alertRules = $$('[data-rule]', host).map((row) => ({ id: row.dataset.rule, enabled: $('[data-rule-on]', row).checked, threshold: Number($('[data-rule-th]', row).value) }));
    state.settings = await api('POST', '/api/settings', { alertRules });
    toast('Alerts saved');
  });
}

function tabDeck(host) {
  if (!state.deckDraft) state.deckDraft = structuredClone(state.snapshot.macros || []);
  const pages = state.deckDraft;
  if (!pages.length) pages.push({ id: 'main', name: 'Main', tiles: [] });
  if (state.deckPageIdx >= pages.length) state.deckPageIdx = 0;
  const page = pages[state.deckPageIdx];
  host.innerHTML = `
    <div class="cc-card">
      <div class="kv-row">
        <h3>Deck</h3>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${pages.map((p, i) => `<button class="btn ${i === state.deckPageIdx ? 'active' : ''}" data-deck-page="${i}">${esc(p.name)}</button>`).join('')}
          <button class="btn" id="deckAddPage">+ Page</button>
        </div>
      </div>
      <div class="form-grid">
        <label class="af"><span>Page name</span><input id="deckPageName" value="${esc(page.name)}"></label>
        <div style="display:flex;gap:6px;align-items:end;flex-wrap:wrap;">
          <select id="deckTplSel" class="select-sm">${DECK_TEMPLATES.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}</select>
          <button class="btn" id="deckAddTpl">+ Template page</button>
          ${pages.length > 1 ? '<button class="btn danger" id="deckDelPage">Delete page</button>' : ''}
        </div>
      </div>
      <div class="key-list">
        ${page.tiles.map((k, i) => `<div class="key-row" data-row="${i}">
          <input class="input-xs" data-k="icon" value="${esc(k.icon)}" maxlength="4" title="Icon (emoji)" style="width:48px;text-align:center;">
          <input data-k="label" value="${esc(k.label)}" maxlength="24" placeholder="Label">
          <input type="color" data-k="color" value="${esc(k.color || '#38bdf8')}" title="Color">
          ${actionEditor(k.action)}
          <div class="key-btns">
            <button class="btn btn-xs" data-key-up="${i}" title="Move up">↑</button>
            <button class="btn btn-xs" data-key-test="${i}" title="Try it">▶</button>
            <button class="btn btn-xs danger" data-key-del="${i}" title="Remove">✕</button>
          </div>
        </div>`).join('') || '<div class="sub-num">No keys on this page yet.</div>'}
      </div>
      <div class="ctrl-grid-3">
        <button class="btn" id="deckAddKey">+ Add key</button>
        <button class="btn primary" id="deckSave">Save deck</button>
        <button class="btn" id="deckReset">Restore default keys</button>
      </div>
      ${dataLists()}
    </div>`;

  const syncFromDom = () => {
    page.name = $('#deckPageName').value.trim() || page.name;
    $$('.key-row', host).forEach((row) => {
      const k = page.tiles[Number(row.dataset.row)];
      k.icon = $('[data-k="icon"]', row).value;
      k.label = $('[data-k="label"]', row).value;
      k.color = $('[data-k="color"]', row).value;
      k.action = readAction(row);
    });
  };
  bindActionTypeChange(host, (row, type) => { syncFromDom(); page.tiles[Number(row.dataset.row)].action = { type }; tabDeck(host); });
  $$('[data-deck-page]', host).forEach((b) => { b.onclick = () => { syncFromDom(); state.deckPageIdx = Number(b.dataset.deckPage); tabDeck(host); }; });
  $('#deckAddPage').onclick = () => { syncFromDom(); pages.push({ id: `page-${Date.now().toString(36)}`, name: `Page ${pages.length + 1}`, tiles: [] }); state.deckPageIdx = pages.length - 1; tabDeck(host); };
  $('#deckAddTpl').onclick = () => {
    syncFromDom();
    const tpl = DECK_TEMPLATES.find((t) => t.id === $('#deckTplSel').value);
    if (!tpl) return;
    pages.push({ id: `${tpl.id}-${Date.now().toString(36)}`, name: tpl.name, tiles: tpl.tiles.map((t, j) => ({ ...structuredClone(t), id: `k-${Date.now().toString(36)}-${j}` })) });
    state.deckPageIdx = pages.length - 1;
    toast(`Added "${tpl.name}" page — click Save deck to keep`);
    tabDeck(host);
  };
  $('#deckDelPage')?.addEventListener('click', (e) => { if (confirmTap(e.currentTarget, 'Sure?')) { pages.splice(state.deckPageIdx, 1); state.deckPageIdx = 0; tabDeck(host); } });
  $('#deckAddKey').onclick = () => { syncFromDom(); page.tiles.push({ label: 'New key', icon: '★', color: '#38bdf8', action: { type: 'system', command: 'calculator' } }); tabDeck(host); };
  $$('[data-key-del]', host).forEach((b) => { b.onclick = () => { syncFromDom(); page.tiles.splice(Number(b.dataset.keyDel), 1); tabDeck(host); }; });
  $$('[data-key-up]', host).forEach((b) => {
    b.onclick = () => { syncFromDom(); const i = Number(b.dataset.keyUp); if (i > 0) [page.tiles[i - 1], page.tiles[i]] = [page.tiles[i], page.tiles[i - 1]]; tabDeck(host); };
  });
  $$('[data-key-test]', host).forEach((b) => {
    b.onclick = run(async () => { syncFromDom(); const k = page.tiles[Number(b.dataset.keyTest)]; await api('POST', '/api/macros/execute', { action: k.action }); toast(`Ran "${k.label}"`); });
  });
  $('#deckSave').onclick = run(async () => {
    syncFromDom();
    const saved = await api('POST', '/api/macros/pages', { pages });
    state.deckDraft = structuredClone(saved);
    state.snapshot.macros = saved;
    toast('Deck saved');
    tabDeck(host);
  });
  $('#deckReset').onclick = run(async (e) => {
    if (!confirmTap(e.currentTarget, 'Sure?')) return;
    const saved = await api('POST', '/api/macros/reset');
    state.deckDraft = structuredClone(saved);
    state.deckPageIdx = 0;
    toast('Default keys restored');
    tabDeck(host);
  });
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function tabSchedule(host) {
  if (!state.scheduleDraft) state.scheduleDraft = structuredClone(state.snapshot.schedule?.rules || []);
  const rules = state.scheduleDraft;
  const log = state.snapshot.schedule?.log || [];
  host.innerHTML = `
    <div class="cc-card">
      <h3>Schedule</h3>
      <div class="sub-num">Run any deck action at a set time — e.g. warm white balance in the evening, dim at night, apply a preset in the morning. No days selected = every day.</div>
      <div class="key-list">
        ${rules.map((r, i) => `<div class="key-row" data-row="${i}">
          <input type="checkbox" data-r="enabled" ${r.enabled ? 'checked' : ''} title="Enabled">
          <input data-r="label" value="${esc(r.label)}" placeholder="Name" style="max-width:160px;">
          <input type="time" data-r="time" value="${esc(r.time)}">
          <div class="days">${DAY_NAMES.map((d, di) => `<label class="day ${r.days.includes(di) ? 'on' : ''}"><input class="sr-only" type="checkbox" data-day="${di}" aria-label="${d}" ${r.days.includes(di) ? 'checked' : ''}>${d[0]}</label>`).join('')}</div>
          ${actionEditor(r.action)}
          <div class="key-btns"><button class="btn btn-xs danger" data-rule-del="${i}">✕</button></div>
        </div>`).join('') || '<div class="sub-num">No scheduled actions.</div>'}
      </div>
      <div class="ctrl-grid">
        <button class="btn" id="schedAdd">+ Add</button>
        <button class="btn primary" id="schedSave">Save schedule</button>
      </div>
      ${log.length ? `<details><summary class="sub-num">Recent runs</summary><ul class="rec-list">${log.slice().reverse().map((l) => `<li>${esc(new Date(l.at || l.ts).toLocaleString())} — ${esc(l.label || l.id)} ${l.ok === false ? `⚠ ${esc(l.error || '')}` : '✓'}</li>`).join('')}</ul></details>` : ''}
      ${dataLists()}
    </div>`;
  const syncFromDom = () => {
    $$('.key-row', host).forEach((row) => {
      const r = rules[Number(row.dataset.row)];
      r.enabled = $('[data-r="enabled"]', row).checked;
      r.label = $('[data-r="label"]', row).value;
      r.time = $('[data-r="time"]', row).value;
      r.days = $$('[data-day]', row).filter((c) => c.checked).map((c) => Number(c.dataset.day));
      r.action = readAction(row);
    });
  };
  $$('.day input', host).forEach((c) => { c.onchange = () => c.closest('.day')?.classList.toggle('on', c.checked); });
  bindActionTypeChange(host, (row, type) => { syncFromDom(); rules[Number(row.dataset.row)].action = { type }; tabSchedule(host); });
  $$('[data-rule-del]', host).forEach((b) => { b.onclick = () => { syncFromDom(); rules.splice(Number(b.dataset.ruleDel), 1); tabSchedule(host); }; });
  $('#schedAdd').onclick = () => { syncFromDom(); rules.push({ label: 'New', time: '21:00', days: [], enabled: true, action: { type: 'kelvin', kelvin: 4500 } }); tabSchedule(host); };
  $('#schedSave').onclick = run(async () => {
    syncFromDom();
    const saved = await api('POST', '/api/schedule', { rules });
    state.snapshot.schedule = saved;
    state.scheduleDraft = structuredClone(saved.rules);
    toast('Schedule saved');
    tabSchedule(host);
  });
}

function tabWidgets(host) {
  const s = state.snapshot;
  const pages = Array.isArray(s.uiState?.gridPages) && s.uiState.gridPages.length
    ? structuredClone(s.uiState.gridPages)
    : structuredClone(DEFAULT_GRID_PAGES);
  const allCats = ['All', ...WIDGET_CATEGORIES];
  const filtered = state.galleryCategory === 'All'
    ? WIDGET_CATALOG
    : WIDGET_CATALOG.filter((w) => w.category === state.galleryCategory);

  host.innerHTML = `
    <div class="cc-card">
      <div class="kv-row" style="flex-wrap:wrap;gap:8px;">
        <h3>Built-in widgets &amp; apps (${WIDGET_CATALOG.length})</h3>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
          <span class="sub-num">Add to page:</span>
          <select id="ccTargetPage" class="select-sm">${pages.map((p) => `<option value="${esc(p.id)}">${esc(p.label)}</option>`).join('')}</select>
        </div>
      </div>
      <div class="chip-bar">
        ${allCats.map((c) => `<button class="btn btn-xs ${state.galleryCategory === c ? 'active' : ''}" data-cc-cat="${esc(c)}">${esc(c)}</button>`).join('')}
      </div>
      <div class="cc-gallery-grid">
        ${filtered.map((w) => `
          <div class="cc-gallery-card">
            <div class="kv-row">
              <strong>${esc(w.icon)} ${esc(w.name)}</strong>
              <span class="sub-num mono" style="font-size:10px;">${w.col}×${w.row}</span>
            </div>
            <div class="sub-num" style="font-size:12px;line-height:1.4;flex:1;">${esc(w.desc)}</div>
            <div class="kv-row">
              <span class="badge-chip" style="font-size:10px;">${esc(w.category)}</span>
              <button class="btn btn-xs primary" data-cc-addw="${esc(w.id)}">+ Add</button>
            </div>
          </div>`).join('')}
      </div>
    </div>
    <div class="cc-grid">
      <div class="cc-card">
        <h3>Your custom widgets</h3>
        ${s.customWidgets.map((w) => `<div class="kv-row"><span><strong>${esc(w.name)}</strong> <span class="badge-chip">${w.type === 'icuewidget' ? 'iCUE widget' : 'HTML'}</span></span><button class="btn danger" data-del-w="${esc(w.id)}">Delete</button></div>`).join('') || '<div class="sub-num">None yet.</div>'}
        <div class="sub-num">Custom widgets appear in the "Custom Widget" tile. They run sandboxed and receive live PC stats.</div>
      </div>
      <div class="cc-card">
        <h3>Add a custom widget</h3>
        <label class="af"><span>Name</span><input id="cwName" placeholder="e.g. GPU badge"></label>
        <label class="af"><span>Type</span><select id="cwType"><option value="native">HTML widget</option><option value="icuewidget">iCUE widget (compatibility mode)</option></select></label>
        <label class="af"><span>Load from file (.html / .icuewidget)</span><input type="file" id="cwFile" accept=".html,.htm,.icuewidget,text/html"></label>
        <label class="af"><span>HTML</span><textarea class="input-sm" id="cwHtml" rows="4" placeholder="<div id='v'>…</div>"></textarea></label>
        <label class="af"><span>JavaScript</span><textarea class="input-sm" id="cwJs" rows="4" placeholder="window.addEventListener('message', e => { if (e.data.type === 'xeneon-telemetry') document.getElementById('v').textContent = Math.round(e.data.payload.cpu.loadPct) + '%'; })"></textarea></label>
        <button class="btn primary" id="btnSaveCw">Save widget</button>
      </div>
    </div>
    <div class="cc-card">
      <div class="kv-row" style="flex-wrap:wrap;gap:8px;">
        <h3>Photos (${(s.photos || []).length})</h3>
        <label class="btn primary" style="cursor:pointer;">+ Add photos<input type="file" id="photoFiles" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden></label>
      </div>
      <div class="sub-num">Used by the Photo Frame widget and the photo screensaver. JPG, PNG, WebP or GIF up to 8 MB each. You can also drop files straight into <code id="photoFolder">.xeneon-data/photos</code>.</div>
      <div class="photo-grid">
        ${(s.photos || []).map((p) => `
          <div class="photo-card">
            <img src="/photos/${encodeURIComponent(p.name)}" alt="" loading="lazy">
            <div class="photo-name" title="${esc(p.name)}">${esc(p.name)}</div>
            <button class="btn btn-xs danger" data-del-photo="${esc(p.name)}">Delete</button>
          </div>`).join('') || '<div class="sub-num">No photos yet.</div>'}
      </div>
    </div>`;

  $$('[data-cc-cat]', host).forEach((b) => { b.onclick = () => { state.galleryCategory = b.dataset.ccCat; tabWidgets(host); }; });
  $$('[data-cc-addw]', host).forEach((b) => {
    b.onclick = run(async () => {
      const def = WIDGET_CATALOG.find((x) => x.id === b.dataset.ccAddw);
      const targetId = $('#ccTargetPage').value;
      const targetPage = pages.find((p) => p.id === targetId) || pages[0];
      if (!def || !targetPage) return;
      targetPage.tiles.push({ id: `t-${Date.now().toString(36)}`, widget: def.id, col: def.col || 4, row: def.row || 2 });
      const ui = await api('POST', '/api/ui-state', { gridPages: pages });
      state.snapshot.uiState = ui;
      toast(`Added ${def.name} to ${targetPage.label}`);
    });
  });

  $('#cwFile').onchange = run(async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    $('#cwHtml').value = await f.text();
    if (!$('#cwName').value) $('#cwName').value = f.name.replace(/\.[^.]+$/, '');
    if (/\.icuewidget$/i.test(f.name)) $('#cwType').value = 'icuewidget';
  });
  $('#btnSaveCw').onclick = run(async () => {
    await api('POST', '/api/widgets/custom', { name: $('#cwName').value || 'Custom widget', type: $('#cwType').value, html: $('#cwHtml').value, js: $('#cwJs').value });
    toast('Widget saved');
    await loadSnapshot();
  });
  $$('[data-del-w]', host).forEach((b) => { b.onclick = run(async () => { if (!confirmTap(b)) return; await api('DELETE', `/api/widgets/custom/${encodeURIComponent(b.dataset.delW)}`); await loadSnapshot(); }); });

  api('GET', '/api/photos').then((d) => { const el = $('#photoFolder'); if (el && d?.folder) el.textContent = d.folder; }).catch(() => {});
  const readAsDataUrl = (file) => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(fr.result);
    fr.onerror = () => reject(new Error(`Could not read ${file.name}`));
    fr.readAsDataURL(file);
  });
  $('#photoFiles').onchange = run(async (e) => {
    const files = [...(e.target.files || [])];
    let added = 0;
    const skipped = [];
    for (const f of files) {
      if (f.size > 8 * 1024 * 1024) { skipped.push(`${f.name} (over 8 MB)`); continue; }
      try {
        await api('POST', '/api/photos', { name: f.name, dataUrl: await readAsDataUrl(f) });
        added += 1;
      } catch (err) { skipped.push(`${f.name} (${err.message})`); }
    }
    toast(skipped.length ? `Added ${added}; skipped ${skipped.join(', ')}` : `Added ${added} photo${added === 1 ? '' : 's'}`, 4000);
    await loadSnapshot();
  });
  $$('[data-del-photo]', host).forEach((b) => {
    b.onclick = run(async () => {
      if (!confirmTap(b)) return;
      await api('DELETE', `/api/photos/${encodeURIComponent(b.dataset.delPhoto)}`);
      toast('Photo removed');
      await loadSnapshot();
    });
  });
}

function tabSettings(host) {
  const st = state.settings || {};
  const i = st.integrations || {};
  const idle = st.idlePolicy || {};
  const status = st.status || {};
  const auto = st.autostart || {};
  const ui = state.snapshot.uiState || {};
  const ss = ui.screensaver || {};
  const statusChip = (ok, okText, badText) => `<span class="badge-chip ${ok ? '' : 'warn'}">${ok ? okText : badText}</span>`;
  host.innerHTML = `<div class="cc-grid settings">
    <div class="cc-card">
      <h3>General</h3>
      <div class="kv-row"><span>Start Edge Studio when I sign in to Windows</span><label class="switch"><input type="checkbox" id="setAutostart" ${auto.enabled ? 'checked' : ''} ${auto.supported ? '' : 'disabled'}><span></span></label></div>
      ${auto.supported ? '' : '<div class="sub-num">Available on Windows.</div>'}
      <h4>When I'm away</h4>
      <div class="kv-row"><span>Dim the Edge</span><label class="switch"><input type="checkbox" id="idleOn" ${idle.enabled ? 'checked' : ''}><span></span></label></div>
      <div class="form-grid">
        <label class="af"><span>Dim after (minutes, 0 = never)</span><input type="number" id="idleDim" min="0" value="${Math.round((idle.dimAfterSec || 0) / 60)}"></label>
        <label class="af"><span>Dim to backlight</span><input type="number" id="idleLevel" min="0" max="100" value="${idle.dimBacklight ?? 12}"></label>
        <label class="af"><span>Screen off after (minutes, 0 = never)</span><input type="number" id="idleBlank" min="0" value="${Math.round((idle.blankAfterSec || 0) / 60)}"></label>
      </div>
    </div>

    <div class="cc-card">
      <h3>Dashboard</h3>
      <div class="form-grid">
        <label class="af"><span>Screensaver after</span><select id="ssIdle">${[0, 2, 5, 10, 15, 30, 60].map((m) => `<option value="${m}" ${Number(ss.idleMin) === m ? 'selected' : ''}>${m ? `${m} min idle` : 'Off'}</option>`).join('')}</select></label>
        <label class="af"><span>Screensaver scene</span><select id="ssScene">${SS_SCENES.map(([v, l]) => `<option value="${v}" ${ss.scene === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="af"><span>Rotate pages when idle</span><select id="autoCycle">${[0, 15, 30, 60, 120, 300].map((sec) => `<option value="${sec}" ${Number(ui.autoCycleSec) === sec ? 'selected' : ''}>${sec ? `every ${sec < 60 ? `${sec} s` : `${sec / 60} min`}` : 'Off'}</option>`).join('')}</select></label>
      </div>
      <div class="kv-row"><span>Show clock &amp; now playing on the screensaver</span><label class="switch"><input type="checkbox" id="ssClockOn" ${ss.showClock !== false ? 'checked' : ''}><span></span></label></div>
      <label class="af"><span>Crypto ticker coins (CoinGecko ids, comma separated)</span><input id="mktCoins" value="${esc((state.snapshot.desk?.marketConfig?.coins || []).join(', '))}" placeholder="bitcoin, ethereum, solana"></label>
      <div class="sub-num">The screensaver only covers the dashboard; the hardware dimming above still applies. On the Edge: swipe or ←/→ to change pages, 1–9 to jump, S for screensaver, E to edit, A for the widget gallery.</div>
    </div>

    <div class="cc-card">
      <h3>Weather &amp; clocks</h3>
      <div class="form-grid">
        <label class="af"><span>City</span><input id="wCity" value="${esc(i.weatherCity)}"></label>
        <div style="display:flex;align-items:end;"><button class="btn" id="wFind">Find & use</button></div>
        <label class="af"><span>Units</span><select id="wUnits"><option value="imperial" ${i.weatherUnits !== 'metric' ? 'selected' : ''}>°F, mph</option><option value="metric" ${i.weatherUnits === 'metric' ? 'selected' : ''}>°C, km/h</option></select></label>
      </div>
      <label class="af"><span>World clocks (time zones, comma separated)</span><input id="wClocks" value="${esc((i.worldClocks || []).join(', '))}" placeholder="America/New_York, Europe/London"></label>
      <div class="sub-num">Weather from Open-Meteo — free, no account. ${status.weather?.error ? `⚠ ${esc(status.weather.error)}` : ''}</div>
    </div>

    <div class="cc-card">
      <h3>Calendar &amp; Feeds</h3>
      <label class="af"><span>ICS / iCal link</span><input id="icsUrl" value="${esc(i.icsUrl)}" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics"></label>
      <div class="sub-num">Google: Settings → your calendar → "Secret address in iCal format". Outlook: Settings → Shared calendars → Publish → ICS.</div>
      <button class="btn" id="calRefresh">Refresh calendar</button>
      <h4>Custom RSS / Atom feed</h4>
      <label class="af"><span>Feed URL (used by the Live Feeds widget)</span><input id="rssFeedUrl" value="${esc(state.snapshot.desk?.feedConfig?.customRssUrl || '')}" placeholder="https://example.com/feed.xml"></label>
      <div class="sub-num">Steam Deals and Hacker News work automatically without any URL.</div>
    </div>

    <div class="cc-card">
      <h3>Home Assistant ${i.homeAssistantUrl ? statusChip(!status.homeAssistant?.error, 'Connected', 'Not reachable') : ''}</h3>
      <label class="af"><span>URL</span><input id="haUrl" value="${esc(i.homeAssistantUrl)}" placeholder="http://homeassistant.local:8123"></label>
      <label class="af"><span>Long-lived access token</span><input id="haToken" type="password" autocomplete="off" placeholder="${i.homeAssistantTokenSet ? 'Saved — leave blank to keep' : 'Profile → Security → Create token'}"></label>
      <label class="af"><span>Entities to show (comma or line separated)</span><textarea class="input-sm" id="haEntities" rows="3" placeholder="light.desk, switch.monitor_lamp, scene.movie_time, sensor.office_temperature">${esc((i.homeAssistantEntities || []).join(', '))}</textarea></label>
      <button class="btn" id="haTest">Test connection</button>
    </div>

    <div class="cc-card">
      <h3>OBS Studio ${i.obsEnabled ? statusChip(status.obs?.status === 'connected', 'Connected', esc(status.obs?.status || 'off')) : ''}</h3>
      <div class="kv-row"><span>Connect to OBS</span><label class="switch"><input type="checkbox" id="obsOn" ${i.obsEnabled ? 'checked' : ''}><span></span></label></div>
      <div class="form-grid">
        <label class="af"><span>Host</span><input id="obsHost" value="${esc(i.obsHost)}"></label>
        <label class="af"><span>Port</span><input id="obsPort" type="number" value="${esc(i.obsPort)}"></label>
        <label class="af"><span>Password</span><input id="obsPass" type="password" autocomplete="off" placeholder="${i.obsPasswordSet ? 'Saved — leave blank to keep' : 'from OBS'}"></label>
      </div>
      <div class="sub-num">In OBS: Tools → WebSocket Server Settings → Enable, then copy the password. ${status.obs?.error ? `⚠ ${esc(status.obs.error)}` : ''}</div>
      <div class="sub-num">Tip: Counters write plain-text files into <code>${esc(dataSubPath('counters'))}</code> so OBS Text (GDI+) sources update live.</div>
    </div>

    <div class="cc-card">
      <h3>Notifications</h3>
      <label class="af"><span>Send health alerts to (Discord, Slack, or ntfy.sh URL)</span><input id="hookUrl" value="${esc(i.webhookUrl)}" placeholder="https://discord.com/api/webhooks/…"></label>
      <button class="btn" id="hookTest">Send test</button>
      <h4>Network check</h4>
      <label class="af"><span>Ping targets (host:port, comma separated)</span><input id="pingTargets" value="${esc((i.pingTargets || []).map((t) => `${t.host}:${t.port}`).join(', '))}"></label>
      <div class="sub-num">Tip: add your game server, e.g. <code>192.0.2.10:27015</code>. The first target drives the ping number on the dashboard.</div>
    </div>

    ${(() => {
      const perf = state.snapshot.performance || ui.performance || { pollMode: 'balanced', gameAutoLean: true };
      return `
      <div class="cc-card">
        <h3>Performance, Backup &amp; Diagnostics</h3>
        <div class="form-grid">
          <label class="af"><span>Telemetry poll rate</span>
            <select id="perfPollMode">
              <option value="fast" ${perf.pollMode === 'fast' ? 'selected' : ''}>Fast (1.0 s)</option>
              <option value="balanced" ${!perf.pollMode || perf.pollMode === 'balanced' ? 'selected' : ''}>Balanced (1.5 s)</option>
              <option value="lean" ${perf.pollMode === 'lean' ? 'selected' : ''}>Lean (3.0 s)</option>
              <option value="eco" ${perf.pollMode === 'eco' ? 'selected' : ''}>Eco (5.0 s)</option>
            </select>
          </label>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span class="sub-num" style="font-size:12px;">Auto-lean during games</span>
            <label class="switch"><input type="checkbox" id="perfGameLean" ${perf.gameAutoLean !== false ? 'checked' : ''}><span></span></label>
          </div>
        </div>
        <h4>Studio Backup &amp; Restore</h4>
        <div class="ctrl-grid">
          <button class="btn" id="btnExportBackup">Export backup</button>
          <label class="btn" style="cursor:pointer;text-align:center;">Restore backup…<input type="file" id="backupFileInput" accept=".json,application/json" hidden></label>
        </div>
        <div class="sub-num">Exports layouts, themes, custom presets, deck, schedule, tasks, counters, and non-secret settings (tokens &amp; passwords are never exported).</div>
        <h4>Live Diagnostics</h4>
        <pre class="diag-pre" id="diagBox">Loading diagnostics…</pre>
        <div class="ctrl-grid">
          <button class="btn" id="btnRefreshDiag">Refresh diagnostics</button>
          <button class="btn" id="btnCopyDiag">Copy JSON</button>
        </div>
      </div>`;
    })()}

    <div class="cc-card">
      <h3>Command line</h3>
      <pre class="cli">xeneon-ctl status
xeneon-ctl set backlight 75
xeneon-ctl kelvin 4200
xeneon-ctl circadian status
xeneon-ctl preset apply battlestation
xeneon-ctl sonora dock left-dock
xeneon-ctl diagnostics
xeneon-ctl backup export
xeneon-ctl health report --format html</pre>
      <div class="sub-num">Local API: <code>${esc(location.origin)}/api</code> — only reachable from this PC; other websites are blocked.</div>
    </div>
  </div>
  <div class="save-bar"><span class="sub-num">Secrets are stored only on this PC and never shown again.</span><button class="btn primary" id="saveSettings">Save settings</button></div>`;

  const collectPerf = () => ({
    pollMode: $('#perfPollMode').value,
    gameAutoLean: $('#perfGameLean').checked,
  });
  let lastDiag = null;
  const loadDiagnostics = async () => {
    const box = $('#diagBox');
    if (!box) return;
    try {
      const d = await api('GET', '/api/diagnostics');
      lastDiag = d;
      box.textContent = [
        `Version: v${d.app?.version} (${d.app?.platform}, Node ${d.app?.node}) · Uptime: ${d.app?.uptimeSec}s`,
        `Memory: RSS ${d.memory?.rssMb} MB · Heap ${d.memory?.heapUsedMb}/${d.memory?.heapTotalMb} MB · WS clients: ${d.wsClients}`,
        `Polling: ${d.performance?.pollMode} (${d.performance?.effectivePollMs} ms)${d.performance?.gameLeanActive ? ' [game-lean]' : ''}${d.performance?.suspended ? ' [suspended]' : ''}`,
        `Daemon: ${d.daemon?.mode || 'unknown'} · RPC calls: ${d.daemon?.rpc?.calls ?? 0} (err ${d.daemon?.rpc?.errors ?? 0}, avg ${d.daemon?.rpc?.avgMs ?? 0} ms)`,
        `Hardware cache: ${d.hardware?.cacheFresh ? 'fresh' : 'stale'} (${d.hardware?.cacheAgeMs ?? '—'} ms) · Idle: ${d.hardware?.idleState}`,
        `Circadian: ${d.circadian?.config?.enabled ? `on (${d.circadian?.target?.phase}, ${d.circadian?.target?.kelvin}K)` : 'off'}`,
      ].join('\n');
    } catch (e) {
      box.textContent = `Diagnostics unavailable: ${e.message}`;
    }
  };
  loadDiagnostics();
  const pushPerfLive = run(async () => {
    const performance = collectPerf();
    state.snapshot.uiState = await api('POST', '/api/ui-state', { performance });
    state.snapshot.performance = { ...(state.snapshot.performance || {}), ...performance };
    toast(`Polling: ${performance.pollMode}`);
    loadDiagnostics();
  });
  $('#perfPollMode').onchange = pushPerfLive;
  $('#perfGameLean').onchange = pushPerfLive;
  $('#btnRefreshDiag').onclick = () => loadDiagnostics();
  $('#btnCopyDiag').onclick = run(async () => {
    const data = lastDiag || await api('GET', '/api/diagnostics');
    await navigator.clipboard.writeText(JSON.stringify(data, null, 2));
    toast('Diagnostics copied');
  });
  $('#btnExportBackup').onclick = run(async () => {
    const res = await fetch('/api/backup');
    if (!res.ok) throw new Error(`Backup HTTP ${res.status}`);
    const text = await res.text();
    download(`edge-studio-backup-${new Date().toISOString().slice(0, 10)}.json`, text, 'application/json');
    toast('Backup exported');
  });
  $('#backupFileInput').onchange = run(async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const bundle = JSON.parse(await file.text());
    const out = await api('POST', '/api/backup/restore', bundle);
    const r = out?.restored || {};
    toast(`Restored (${r.presets || 0} presets, ${r.macroPages || 0} deck pages, ${r.scheduleRules || 0} rules)`);
    await loadSnapshot();
  });

  const collect = () => {
    const rawTargets = $('#pingTargets').value.split(',').map((x) => x.trim()).filter(Boolean);
    const targets = rawTargets.map((x, idx) => {
      const m = x.match(/^\[?([^\]]+?)\]?:(\d+)$/);
      const port = m ? Number(m[2]) : NaN;
      if (!m || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid ping target "${x}" — use host:port (e.g. 1.1.1.1:443)`);
      }
      return { id: `t${idx}`, label: m[1], host: m[1], port };
    });
    const obsPort = Number($('#obsPort').value);
    if (!Number.isInteger(obsPort) || obsPort < 1 || obsPort > 65535) {
      throw new Error('OBS port must be a whole number between 1 and 65535');
    }
    const idleDim = Number($('#idleDim').value);
    const idleBlank = Number($('#idleBlank').value);
    const idleLevel = Number($('#idleLevel').value);
    if (!Number.isFinite(idleDim) || idleDim < 0 || !Number.isFinite(idleBlank) || idleBlank < 0) {
      throw new Error('Idle minutes must be 0 or higher');
    }
    if (!Number.isFinite(idleLevel) || idleLevel < 0 || idleLevel > 100) {
      throw new Error('Dim backlight must be between 0 and 100');
    }
    return {
      integrations: {
        weatherUnits: $('#wUnits').value,
        worldClocks: $('#wClocks').value,
        icsUrl: $('#icsUrl').value.trim(),
        homeAssistantUrl: $('#haUrl').value.trim(),
        homeAssistantToken: $('#haToken').value,
        homeAssistantEntities: $('#haEntities').value,
        obsEnabled: $('#obsOn').checked,
        obsHost: $('#obsHost').value.trim() || '127.0.0.1',
        obsPort,
        obsPassword: $('#obsPass').value,
        webhookUrl: $('#hookUrl').value.trim(),
        pingTargets: targets,
      },
      idlePolicy: {
        enabled: $('#idleOn').checked,
        dimAfterSec: Math.round(idleDim * 60),
        dimBacklight: Math.round(idleLevel),
        blankAfterSec: Math.round(idleBlank * 60),
      },
      performance: collectPerf(),
      ...(auto.supported ? { autostart: $('#setAutostart').checked } : {}),
    };
  };
  const save = async (quiet) => {
    state.settings = await api('POST', '/api/settings', collect());
    const rssVal = $('#rssFeedUrl').value.trim();
    const prevRss = state.snapshot.desk?.feedConfig?.customRssUrl || '';
    if (rssVal !== prevRss) {
      state.snapshot.desk = await api('POST', '/api/desk/feeds', { customRssUrl: rssVal, refresh: Boolean(rssVal), only: 'rss' });
    }
    state.snapshot.uiState = await api('POST', '/api/ui-state', {
      screensaver: { idleMin: Number($('#ssIdle').value), scene: $('#ssScene').value, showClock: $('#ssClockOn').checked },
      autoCycleSec: Number($('#autoCycle').value),
      performance: collectPerf(),
    });
    state.snapshot.performance = { ...(state.snapshot.performance || {}), ...collectPerf() };
    const coins = $('#mktCoins').value.split(/[\s,]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    const prevCoins = state.snapshot.desk?.marketConfig?.coins || [];
    if (coins.length && coins.join(',') !== prevCoins.join(',')) {
      state.snapshot.desk = await api('POST', '/api/desk/markets', { coins });
    }
    if (!quiet) toast('Settings saved');
  };
  $('#saveSettings').onclick = run(async () => { await save(); tabSettings(host); bindCommon(host); });
  $('#wFind').onclick = run(async () => {
    const out = await api('POST', '/api/integrations/weather/location', { city: $('#wCity').value });
    toast(`Weather set to ${out.location.city}`);
    state.settings = await api('GET', '/api/settings');
    tabSettings(host);
    bindCommon(host);
  });
  $('#calRefresh').onclick = run(async () => {
    await save(true);
    const out = await api('POST', '/api/integrations/refresh', { type: 'calendar' });
    toast(out.status?.calendar?.error ? `Calendar: ${out.status.calendar.error}` : `${out.calendar.length} upcoming events`);
  });
  $('#haTest').onclick = run(async () => {
    await save(true);
    const states = await api('POST', '/api/integrations/test', { type: 'homeassistant' });
    toast(`Connected — ${states.length} entit${states.length === 1 ? 'y' : 'ies'} loaded`);
    state.settings = await api('GET', '/api/settings');
    tabSettings(host);
    bindCommon(host);
  });
  $('#hookTest').onclick = run(async () => {
    await save(true);
    if (!$('#hookUrl').value.trim()) throw new Error('Enter a webhook URL first');
    await api('POST', '/api/integrations/test', { type: 'webhook' });
    toast('Test notification sent');
  });
}

const TABS = { display: tabDisplay, touch: tabTouch, presets: tabPresets, health: tabHealth, deck: tabDeck, schedule: tabSchedule, widgets: tabWidgets, settings: tabSettings };

function updateModeBadge(snap) {
  const probe = snap?.hardware?.probe || {};
  const badge = document.getElementById('ccModeBadge');
  if (!badge) return;
  badge.textContent = probe.mode === 'virtual' ? 'Demo mode — Edge not detected' : probe.hidConnected ? 'Xeneon Edge connected' : 'Edge not detected';
  badge.className = `badge-chip ${probe.mode !== 'virtual' && probe.hidConnected ? '' : 'warn'}`;
}

function renderTab() {
  const host = document.getElementById('tabHost');
  if (!state.snapshot) return;
  (TABS[state.tab] || tabDisplay)(host);
  bindCommon(host);
}

function bindCommon(host) {
  $$('[data-hw]', host).forEach((inp) => {
    inp.oninput = () => { inp.nextElementSibling.textContent = inp.value; };
    inp.onchange = run(async () => { await api('POST', '/api/hardware/settings', { [inp.dataset.hw]: Number(inp.value) }); });
  });
  $$('[data-kelvin]', host).forEach((inp) => {
    inp.oninput = () => { inp.nextElementSibling.textContent = `${inp.value}K`; };
    inp.onchange = run(async () => { await api('POST', '/api/hardware/kelvin', { kelvin: Number(inp.value) }); });
  });
  $$('[data-hw-sel]', host).forEach((sel) => {
    sel.onchange = run(async () => { await api('POST', '/api/hardware/settings', { [sel.dataset.hwSel]: sel.value }); toast('Updated'); });
  });
  $$('[data-hw-tog]', host).forEach((btn) => {
    btn.onclick = run(async () => { await api('POST', '/api/hardware/settings', { [btn.dataset.hwTog]: btn.dataset.cur === 'on' ? 'off' : 'on' }); await loadSnapshot(); });
  });
  $$('[data-hw-tog-rot]', host).forEach((btn) => {
    btn.onclick = run(async () => { await api('POST', '/api/hardware/settings', { rotate: btn.dataset.cur === '180' ? '0' : '180' }); await loadSnapshot(); });
  });
  $$('[data-goto]', host).forEach((a) => { a.onclick = (e) => { e.preventDefault(); selectTab(a.dataset.goto); }; });
}

function selectTab(tab) {
  state.tab = tab;
  $$('.cc-nav-btn').forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-current', active ? 'page' : 'false');
  });
  if (tab === 'deck') state.deckDraft = null;
  if (tab === 'schedule') state.scheduleDraft = null;
  renderTab();
}

let ccWsRetryMs = 1500;
function connectControlWs() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.onopen = () => { ccWsRetryMs = 1500; };
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data);
      if (!state.snapshot) return;
      if (msg.type === 'hardware') {
        state.snapshot.hardware = msg.data;
        updateModeBadge(state.snapshot);
      } else if (msg.type === 'telemetry') {
        state.snapshot.telemetry = msg.data.telemetry;
        state.snapshot.health = { ...state.snapshot.health, ...msg.data.health };
        if (msg.data.performance) state.snapshot.performance = msg.data.performance;
      } else if (msg.type === 'uiState') {
        state.snapshot.uiState = msg.data;
        if (msg.data?.theme) document.body.dataset.theme = msg.data.theme;
        if (msg.data?.circadian) state.snapshot.circadian = { ...(state.snapshot.circadian || {}), config: msg.data.circadian };
        if (msg.data?.performance) state.snapshot.performance = { ...(state.snapshot.performance || {}), ...msg.data.performance };
      } else if (msg.type === 'preset' && msg.data?.name) {
        state.snapshot.activePreset = msg.data.name;
      } else if (msg.type === 'photos') {
        state.snapshot.photos = msg.data;
      } else if (msg.type === 'customWidgets') {
        state.snapshot.customWidgets = msg.data;
      } else if (msg.type === 'sonora') {
        state.snapshot.sonora = msg.data;
      }
    } catch {}
  };
  ws.onclose = () => {
    const wait = ccWsRetryMs;
    ccWsRetryMs = Math.min(15000, Math.round(ccWsRetryMs * 1.8));
    setTimeout(connectControlWs, wait);
  };
}

$$('.cc-nav-btn').forEach((btn) => { btn.onclick = () => selectTab(btn.dataset.tab); });
const dashLink = document.querySelector('a[href="/cockpit"]');
if (dashLink) {
  dashLink.addEventListener('click', (e) => {
    if (window.xeneonShell?.showCockpit) {
      e.preventDefault();
      window.xeneonShell.showCockpit();
      toast('Dashboard shown');
    }
  });
}

loadSnapshot().then(connectControlWs).catch((e) => { toast(e.message); connectControlWs(); });
