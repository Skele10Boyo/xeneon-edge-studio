import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from './json-store.mjs';
import { InputError } from './errors.mjs';

const SLUG_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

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
    setStorage(k, v){
      const key = String(k);
      storage[key] = v;
      try { localStorage.setItem('xw:' + key, JSON.stringify(v)); } catch {}
      try { window.parent.postMessage({ source:'xeneon-widget', action:'storage-set', payload:{ key, value: v } }, '*'); } catch {}
    }
  };
  // Compatibility shim for .icuewidget manifests
  window.icue = {
    version: '5.49-compat',
    sensors: { subscribe(cb){ return window.xeneonWidget.onTelemetry(cb); } },
    storage: {
      get: (k, fb) => Promise.resolve(window.xeneonWidget.getStorage(k, fb)),
      set: (k, v) => { window.xeneonWidget.setStorage(k, v); return Promise.resolve(true); }
    }
  };
  window.addEventListener('message', (e) => {
    if (!e.data) return;
    if (e.data.type === 'xeneon-init') {
      if (e.data.storage && typeof e.data.storage === 'object') {
        for (const [k, v] of Object.entries(e.data.storage)) {
          if (!(k in storage)) storage[k] = v;
        }
      }
      if (e.data.theme) document.documentElement.dataset.theme = e.data.theme;
      return;
    }
    if (e.data.type === 'xeneon-telemetry') {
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
      if (!entry.isDirectory() || !SLUG_RE.test(entry.name)) continue;
      const metaPath = path.join(this.widgetsDir, entry.name, 'manifest.json');
      const htmlPath = path.join(this.widgetsDir, entry.name, 'index.html');
      if (fs.existsSync(metaPath) && fs.existsSync(htmlPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          const html = fs.readFileSync(htmlPath, 'utf8');
          this.widgets.set(entry.name, { ...meta, id: entry.name, html });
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
    const slug = String(id || name || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '')
      .slice(0, 64);
    if (!SLUG_RE.test(slug)) throw new InputError('Widget id or name is required');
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
      const base = path.resolve(this.widgetsDir);
      const dir = path.resolve(base, slug);
      if (path.dirname(dir) !== base) throw new InputError('Invalid widget id');
      fs.mkdirSync(dir, { recursive: true });
      const { html: rawHtml, ...meta } = widget;
      writeJsonAtomic(path.join(dir, 'manifest.json'), meta);
      const htmlTmp = path.join(dir, `index.html.${process.pid}.tmp`);
      fs.writeFileSync(htmlTmp, rawHtml);
      fs.renameSync(htmlTmp, path.join(dir, 'index.html'));
    }
    return { ...widget, html: undefined, sizeBytes: Buffer.byteLength(doc) };
  }

  deleteWidget(id) {
    const key = String(id || '');
    if (!SLUG_RE.test(key) || !this.widgets.has(key)) throw new InputError(`Custom widget '${key}' not found`, 404);
    if (this.widgetsDir) {
      const base = path.resolve(this.widgetsDir);
      const dir = path.resolve(base, key);
      if (path.dirname(dir) !== base) throw new InputError('Invalid widget id');
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    }
    this.widgets.delete(key);
    return { deleted: key };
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
