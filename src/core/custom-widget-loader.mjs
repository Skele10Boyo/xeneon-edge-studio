import fs from 'node:fs';
import path from 'node:path';

/**
 * Custom HTML/CSS/JS Widget SDK + .icuewidget compatibility shim loader.
 * Injects both window.xeneonWidget and window.icue APIs so free community
 * HTML widgets and Elgato/iCUE Marketplace-style widgets run locally without iCUE.
 */
const SHIM_SCRIPT = `
<script>
(function(){
  const listeners = new Set();
  const storage = {};
  window.xeneonWidget = {
    version: '1.0.0',
    onTelemetry(cb){ listeners.add(cb); return () => listeners.delete(cb); },
    postAction(action, payload){ window.parent.postMessage({ source:'xeneon-widget', action, payload }, '*'); },
    getStorage(k, fb){ try { const v = localStorage.getItem('xw:' + k); return v ? JSON.parse(v) : (storage[k] ?? fb); } catch { return storage[k] ?? fb; } },
    setStorage(k, v){ storage[k] = v; try { localStorage.setItem('xw:' + k, JSON.stringify(v)); } catch {} }
  };
  // Compatibility shim for .icuewidget manifests
  window.icue = {
    version: '5.49-sovereign-shim',
    sensors: { subscribe(cb){ return window.xeneonWidget.onTelemetry(cb); } },
    storage: {
      get: (k, fb) => Promise.resolve(window.xeneonWidget.getStorage(k, fb)),
      set: (k, v) => { window.xeneonWidget.setStorage(k, v); return Promise.resolve(true); }
    }
  };
  window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'xeneon-telemetry') {
      listeners.forEach((fn) => { try { fn(e.data.payload); } catch {} });
    }
  });
})();
</script>`;

export class CustomWidgetLoader {
  constructor(opts = {}) {
    this.dataDir = opts.dataDir || null;
    this.widgetsDir = this.dataDir ? path.join(this.dataDir, 'custom-widgets') : null;
    this.widgets = new Map();
    this._loadAll();
  }

  _loadAll() {
    if (!this.widgetsDir || !fs.existsSync(this.widgetsDir)) return;
    for (const entry of fs.readdirSync(this.widgetsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const metaPath = path.join(this.widgetsDir, entry.name, 'manifest.json');
      const htmlPath = path.join(this.widgetsDir, entry.name, 'index.html');
      if (fs.existsSync(metaPath) && fs.existsSync(htmlPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          const html = fs.readFileSync(htmlPath, 'utf8');
          this.widgets.set(meta.id || entry.name, { ...meta, html });
        } catch {
          // Skip corrupt widget
        }
      }
    }
  }

  listWidgets() {
    return [...this.widgets.values()].map(({ html, ...meta }) => ({ ...meta, sizeBytes: Buffer.byteLength(html || '') }));
  }

  createWidget({ id, name, type = 'native', description = '', html, css = '', js = '' }) {
    const slug = String(id || name || '').trim().toLowerCase().replace(/[^a-z0-9-_]+/g, '-');
    if (!slug) throw new Error('Widget id or name is required');
    const doc = html?.includes('<html')
      ? html
      : `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;background:transparent;color:#e6edf7;font-family:Inter,Segoe UI,sans-serif;padding:12px;}${css}</style></head><body>${html || '<div id="app">Custom Widget</div>'}<script>${js}</script></body></html>`;

    const widget = {
      id: slug,
      name: name || slug,
      type: type === 'icuewidget' ? 'icuewidget' : 'native',
      description,
      createdAt: new Date().toISOString(),
      html: doc,
    };
    this.widgets.set(slug, widget);

    if (this.widgetsDir) {
      const dir = path.join(this.widgetsDir, slug);
      fs.mkdirSync(dir, { recursive: true });
      const { html: rawHtml, ...meta } = widget;
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(meta, null, 2));
      fs.writeFileSync(path.join(dir, 'index.html'), rawHtml);
    }
    return { ...widget, html: undefined, sizeBytes: Buffer.byteLength(doc) };
  }

  deleteWidget(id) {
    if (!this.widgets.has(id)) throw new Error(`Custom widget '${id}' not found`);
    this.widgets.delete(id);
    if (this.widgetsDir) {
      const dir = path.join(this.widgetsDir, id);
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    }
    return { deleted: id };
  }

  getRenderedHtml(id) {
    const w = this.widgets.get(id);
    if (!w) return null;
    if (w.html.includes('</head>')) {
      return w.html.replace('</head>', `${SHIM_SCRIPT}\n</head>`);
    }
    return `${SHIM_SCRIPT}\n${w.html}`;
  }
}
