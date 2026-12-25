const state = {
  tab: 'calibration',
  snapshot: null,
};

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 2400);
}

async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    const j = await res.json();
    if (!res.ok || !j.ok) throw new Error(j.error || `HTTP ${res.status}`);
    return j.data;
  }
  return res.text();
}

function scalePreview() {
  const wrap = document.getElementById('previewWrap');
  const frame = document.getElementById('cockpitPreview');
  if (!wrap || !frame) return;
  const scale = wrap.clientWidth / 2560;
  frame.style.transform = `scale(${scale})`;
}
window.addEventListener('resize', scalePreview);

async function loadSnapshot() {
  state.snapshot = await api('GET', '/api/status');
  const s = state.snapshot;
  document.body.dataset.theme = s.uiState?.theme || 'obsidian-ember';
  document.getElementById('ccModeBadge').textContent = `${s.hardware?.probe?.mode || 'virtual'} · FW ${s.hardware?.firmware || '20250714V1'}`;
  renderTab();
  scalePreview();
}

function renderTab() {
  const host = document.getElementById('tabHost');
  const s = state.snapshot;
  if (!s) return;
  const hw = s.hardware.readable;
  const mo = s.hardware.menuOnly;

  if (state.tab === 'calibration') {
    host.innerHTML = `<div class="cc-grid">
      <div class="cc-card">
        <h3>Readable HID &amp; DDC/CI Channels</h3>
        <div class="slider-row"><span>Backlight</span><input type="range" min="0" max="100" value="${hw.backlight}" data-hw="backlight"><span class="val">${hw.backlight}</span></div>
        <div class="slider-row"><span>HID Bright</span><input type="range" min="0" max="100" value="${hw.brightness}" data-hw="brightness"><span class="val">${hw.brightness}</span></div>
        <div class="slider-row"><span>Contrast</span><input type="range" min="0" max="100" value="${hw.contrast}" data-hw="contrast"><span class="val">${hw.contrast}</span></div>
        <div class="slider-row"><span>Sharpness</span><input type="range" min="0" max="4" value="${hw.sharpness}" data-hw="sharpness"><span class="val">${hw.sharpness}</span></div>
        <div class="slider-row"><span>Red Gain</span><input type="range" min="0" max="255" value="${hw.red}" data-hw="red"><span class="val">${hw.red}</span></div>
        <div class="slider-row"><span>Green Gain</span><input type="range" min="0" max="255" value="${hw.green}" data-hw="green"><span class="val">${hw.green}</span></div>
        <div class="slider-row"><span>Blue Gain</span><input type="range" min="0" max="255" value="${hw.blue}" data-hw="blue"><span class="val">${hw.blue}</span></div>
        <div class="slider-row"><span>Kelvin K</span><input type="range" min="2500" max="9500" step="100" value="${hw.estimatedKelvin}" data-kelvin="1"><span class="val">${hw.estimatedKelvin}</span></div>
        <div class="sub-num">Active Preset: <strong>${hw.presetLabel}</strong> · Writing RGB/Kelvin auto-promotes VCP 0x14 → User 1 (0x0B)</div>
      </div>
      <div class="cc-card">
        <h3>10 Unlocked OSD-Only Settings</h3>
        <div class="kv-row"><span>Picture Effect</span><select class="select-sm" data-hw-sel="effect">${['standard','game','movie','photo','vivid'].map((o) => `<option ${mo.effect===o?'selected':''}>${o}</option>`).join('')}</select></div>
        <div class="kv-row"><span>Aspect Ratio</span><select class="select-sm" data-hw-sel="aspect">${['full','16:9','4:3'].map((o) => `<option ${mo.aspect===o?'selected':''}>${o}</option>`).join('')}</select></div>
        <div class="kv-row"><span>Audio Source</span><select class="select-sm" data-hw-sel="audio-source">${['digital','analog'].map((o) => `<option ${mo['audio-source']===o?'selected':''}>${o}</option>`).join('')}</select></div>
        <div class="slider-row"><span>Saturation</span><input type="range" min="0" max="100" value="${mo.saturation}" data-hw="saturation"><span class="val">${mo.saturation}</span></div>
        <div class="slider-row"><span>Low Blue</span><input type="range" min="0" max="10" value="${mo['low-blue-light']}" data-hw="low-blue-light"><span class="val">${mo['low-blue-light']}</span></div>
        <div class="slider-row"><span>Panel Vol</span><input type="range" min="0" max="100" value="${mo.volume}" data-hw="volume"><span class="val">${mo.volume}</span></div>
        <div class="ctrl-grid-3">
          <button class="btn ${mo.overdrive==='on'?'active':''}" data-hw-tog="overdrive" data-cur="${mo.overdrive}">OD: ${mo.overdrive}</button>
          <button class="btn ${mo.dcr==='on'?'active':''}" data-hw-tog="dcr" data-cur="${mo.dcr}">DCR: ${mo.dcr}</button>
          <button class="btn ${mo.rotate==='180'?'active':''}" data-hw-tog-rot="rotate" data-cur="${mo.rotate}">Rot: ${mo.rotate}°</button>
        </div>
        <div class="sub-num">Verified safe by exhaustive single-lost-key simulation against Misc &gt; Reset.</div>
      </div>
    </div>`;
  } else if (state.tab === 'touch-sonora') {
    const t = s.touch || {};
    const dig = t.digimon || {};
    const son = s.sonora || {};
    host.innerHTML = `<div class="cc-grid">
      <div class="cc-card">
        <h3>Windows 11 Touch Focus-Steal Jailbreak</h3>
        <div class="kv-row"><span>WS_EX_NOACTIVATE Window Shield</span><button class="btn ${t.noActivate?'active':''}" id="togNoAct">${t.noActivate?'ENABLED':'OFF'}</button></div>
        <div class="kv-row"><span>WH_MOUSE_LL Cursor Guard (0xFF515700)</span><button class="btn ${t.cursorGuard?'active':''}" id="togCursor">${t.cursorGuard?'ENABLED':'OFF'}</button></div>
        <div class="kv-row"><span>Digimon Registry Mapping</span><span class="badge-chip ${dig.edgeMapped?'':'warn'}">${dig.edgeMapped?'Mapped → CRXED00':'Repair Needed'}</span></div>
        <div class="sub-num">Run elevated script <code>src/native/repair-win11-touch-mapping.ps1</code> on Win11 24H2 to create a .reg backup and bind <code>VID_27C0&amp;PID_0859</code> → <code>CRXED00</code>.</div>
      </div>
      <div class="cc-card">
        <h3>Sonora Standalone Coexistence</h3>
        <div class="kv-row"><span>Sonora Audio Routing Touched</span><span class="badge-chip">NEVER (Passive Only)</span></div>
        <div class="kv-row"><span>Port / Hotkey Non-Collision</span><span class="badge-chip">47890 · Ctrl+Alt+X/P/B/L</span></div>
        <div class="kv-row"><span>Current DSP Output</span><strong>${son.defaultOutput || 'Speakers'}</strong></div>
        <div class="ctrl-grid">
          <button class="btn primary" id="ccDockLeft">Dock Sonora Right (1280×720)</button>
          <button class="btn" id="ccDockFull">Restore Full 2560×720</button>
        </div>
      </div>
    </div>`;
    document.getElementById('togNoAct').onclick = async () => { await api('POST', '/api/touch', { noActivate: !t.noActivate }); loadSnapshot(); };
    document.getElementById('togCursor').onclick = async () => { await api('POST', '/api/touch', { cursorGuard: !t.cursorGuard }); loadSnapshot(); };
    document.getElementById('ccDockLeft').onclick = async () => { await api('POST', '/api/sonora/dock', { side: 'left-dock' }); toast('Split-Dock applied'); loadSnapshot(); };
    document.getElementById('ccDockFull').onclick = async () => { await api('POST', '/api/geometry', { mode: 'full' }); toast('Full 2560×720 restored'); loadSnapshot(); };
  } else if (state.tab === 'presets') {
    host.innerHTML = `<div class="cc-card">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <h3>Unified Hardware + Layout Presets</h3>
        <button class="btn ${s.autoSwitchEnabled?'active':''}" id="togAutoSwitch">Auto-Switch: ${s.autoSwitchEnabled?'ON':'OFF'}</button>
      </div>
      <div class="cc-grid">${s.presets.map((p) => `
        <div class="cc-card" style="border-color:${s.activePreset===p.name?'var(--accent)':'var(--card-border)'}">
          <div class="kv-row"><strong>${p.label}</strong><span class="tile-meta">${p.layoutMode}</span></div>
          <div class="sub-num">${p.description}</div>
          <div class="sub-num">Apps: ${(p.autoApps || []).join(', ') || 'Manual / Hotkey'}</div>
          <button class="btn ${s.activePreset===p.name?'primary':''}" data-apply-preset="${p.name}">${s.activePreset===p.name?'Active':'Apply Preset'}</button>
        </div>`).join('')}
      </div>
    </div>`;
    document.getElementById('togAutoSwitch').onclick = async () => {
      await api('POST', '/api/presets/autoswitch', { enabled: !s.autoSwitchEnabled });
      loadSnapshot();
    };
    host.querySelectorAll('[data-apply-preset]').forEach((b) => {
      b.onclick = async () => {
        await api('POST', '/api/presets/apply', { name: b.dataset.applyPreset, source: 'manual' });
        toast(`Applied ${b.dataset.applyPreset}`);
        loadSnapshot();
      };
    });
  } else if (state.tab === 'health') {
    const h = s.health;
    host.innerHTML = `<div class="cc-grid">
      <div class="cc-card">
        <h3>PC Health Summary — ${h.score}/100 (${h.grade})</h3>
        <div class="kv-row"><span>Thermal</span><strong>${h.subScores.thermal}</strong></div>
        <div class="kv-row"><span>Storage SMART</span><strong>${h.subScores.storage}</strong></div>
        <div class="kv-row"><span>Memory</span><strong>${h.subScores.memory}</strong></div>
        <div class="kv-row"><span>Network</span><strong>${h.subScores.network}</strong></div>
        <div class="ctrl-grid-3">
          <button class="btn primary" data-exp="html">Export HTML</button>
          <button class="btn" data-exp="markdown">Export MD</button>
          <button class="btn" data-exp="json">Export JSON</button>
        </div>
      </div>
      <div class="cc-card">
        <h3>Recommendations</h3>
        <ul style="margin:0;padding-left:18px;font-size:13px;color:var(--muted);">
          ${h.recommendations.map((r) => `<li style="margin:6px 0">${r}</li>`).join('')}
        </ul>
      </div>
    </div>`;
    host.querySelectorAll('[data-exp]').forEach((b) => {
      b.onclick = async () => {
        const format = b.dataset.exp;
        const text = await api('POST', '/api/health/report', { format });
        const blob = new Blob([text], { type: format === 'html' ? 'text/html' : format === 'json' ? 'application/json' : 'text/markdown' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `xeneon-health-report.${format === 'markdown' ? 'md' : format}`;
        a.click();
        toast(`Exported ${format.toUpperCase()} health report`);
      };
    });
  } else if (state.tab === 'macros') {
    const tiles = s.macros?.[0]?.tiles || [];
    host.innerHTML = `<div class="cc-card">
      <h3>Virtual Stream Deck Keys</h3>
      <div class="cc-grid">${tiles.map((t, i) => `
        <div class="cc-card"><div class="kv-row"><strong>${t.icon} ${t.label}</strong><span class="tile-meta">${t.action.type}</span></div>
        <button class="btn" data-test-macro="${i}">Test Fire Key</button></div>`).join('')}
      </div>
    </div>`;
    host.querySelectorAll('[data-test-macro]').forEach((b) => {
      b.onclick = async () => {
        const tile = tiles[Number(b.dataset.testMacro)];
        await api('POST', '/api/macros/execute', { action: tile.action });
        toast(`Fired ${tile.label}`);
      };
    });
  } else if (state.tab === 'widgets') {
    host.innerHTML = `<div class="cc-grid">
      <div class="cc-card">
        <h3>Installed Custom &amp; .icuewidget Tiles</h3>
        ${s.customWidgets.map((w) => `<div class="kv-row"><span><strong>${w.name}</strong> <span class="badge-chip">${w.type}</span></span><button class="btn danger" data-del-w="${w.id}">Delete</button></div>`).join('') || '<div class="sub-num">None installed</div>'}
      </div>
      <div class="cc-card">
        <h3>Create / Import HTML Widget</h3>
        <input class="input-sm" id="cwName" placeholder="Widget name (e.g. GPU Badge)" />
        <select class="select-sm" id="cwType"><option value="native">Native Xeneon Widget</option><option value="icuewidget">.icuewidget Shim Mode</option></select>
        <textarea class="input-sm" id="cwHtml" rows="4" placeholder="<div id='v'>Hello Xeneon</div>"></textarea>
        <textarea class="input-sm" id="cwJs" rows="4" placeholder="window.icue.sensors.subscribe(d => { document.getElementById('v').textContent = d.cpu.loadPct + '%'; })"></textarea>
        <button class="btn primary" id="btnSaveCw">Save &amp; Mount Widget</button>
      </div>
    </div>`;
    document.getElementById('btnSaveCw').onclick = async () => {
      await api('POST', '/api/widgets/custom', {
        name: document.getElementById('cwName').value || 'Custom Tile',
        type: document.getElementById('cwType').value,
        html: document.getElementById('cwHtml').value,
        js: document.getElementById('cwJs').value,
      });
      toast('Saved custom widget');
      loadSnapshot();
    };
    host.querySelectorAll('[data-del-w]').forEach((b) => {
      b.onclick = async () => { await api('DELETE', `/api/widgets/custom/${b.dataset.delW}`); loadSnapshot(); };
    });
  } else {
    host.innerHTML = `<div class="cc-grid">
      <div class="cc-card">
        <h3>CLI Reference (<code>xeneon-ctl</code>)</h3>
        <pre style="margin:0;font-family:var(--font-mono);font-size:12px;color:var(--accent);overflow-x:auto;">xeneon-ctl status --json
xeneon-ctl set backlight 75
xeneon-ctl set overdrive on
xeneon-ctl kelvin 4200
xeneon-ctl preset apply competitive-gaming
xeneon-ctl sonora dock left-dock
xeneon-ctl health report --format html</pre>
      </div>
      <div class="cc-card">
        <h3>External Integrations</h3>
        <div class="kv-row"><span>Open-Meteo Weather</span><button class="btn" id="refWeather">Refresh</button></div>
        <div class="kv-row"><span>Local API Endpoint</span><code>${location.origin}</code></div>
        <div class="sub-num">Zero cloud account required. All presets, reports, and custom widgets stay local on disk.</div>
      </div>
    </div>`;
    document.getElementById('refWeather').onclick = async () => {
      await api('POST', '/api/integrations/refresh', { type: 'weather' });
      toast('Weather cache refreshed');
    };
  }

  // Bind common calibration controls
  host.querySelectorAll('[data-hw]').forEach((inp) => {
    inp.oninput = () => { inp.nextElementSibling.textContent = inp.value; };
    inp.onchange = async () => {
      await api('POST', '/api/hardware/settings', { [inp.dataset.hw]: Number(inp.value) });
      toast(`Set ${inp.dataset.hw} = ${inp.value}`);
    };
  });
  host.querySelectorAll('[data-kelvin]').forEach((inp) => {
    inp.oninput = () => { inp.nextElementSibling.textContent = inp.value; };
    inp.onchange = async () => { await api('POST', '/api/hardware/kelvin', { kelvin: Number(inp.value) }); toast(`Kelvin → ${inp.value}K`); };
  });
  host.querySelectorAll('[data-hw-sel]').forEach((sel) => {
    sel.onchange = async () => { await api('POST', '/api/hardware/settings', { [sel.dataset.hwSel]: sel.value }); toast(`OSD ${sel.dataset.hwSel} → ${sel.value}`); };
  });
  host.querySelectorAll('[data-hw-tog]').forEach((btn) => {
    btn.onclick = async () => {
      const next = btn.dataset.cur === 'on' ? 'off' : 'on';
      await api('POST', '/api/hardware/settings', { [btn.dataset.hwTog]: next });
      loadSnapshot();
    };
  });
  host.querySelectorAll('[data-hw-tog-rot]').forEach((btn) => {
    btn.onclick = async () => {
      const next = btn.dataset.cur === '180' ? '0' : '180';
      await api('POST', '/api/hardware/settings', { rotate: next });
      loadSnapshot();
    };
  });
}

document.querySelectorAll('.cc-nav-btn').forEach((btn) => {
  btn.onclick = () => {
    document.querySelectorAll('.cc-nav-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    state.tab = btn.dataset.tab;
    renderTab();
  };
});

loadSnapshot();
