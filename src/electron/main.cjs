const { app, BrowserWindow, Tray, Menu, globalShortcut, screen, ipcMain, nativeImage, dialog, shell, session, powerMonitor } = require('electron');
const path = require('node:path');

let server = null;
let cockpitWin = null;
let controlWin = null;
let tray = null;
let quitting = false;
let pendingOpen = false;
let currentIsEdge = false;
let recreatingCockpit = false;
let relayoutTimer = null;
const hiddenLaunch = process.argv.includes('--hidden');

// Only one copy may run: a second launch would fight over port 47890.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (quitting || (Array.isArray(argv) && argv.includes('--hidden'))) return;
    if (server) openControlCenter();
    else pendingOpen = true;
  });
}
if (process.platform === 'win32') app.setAppUserModelId('com.edgestudio.app');

// Keep windows locked to our local server; open external http(s) links in the default browser.
app.on('web-contents-created', (_e, wc) => {
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !(server && url.startsWith(server.url))) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      e.preventDefault();
      return;
    }
    if (!server || u.origin !== new URL(server.url).origin) {
      e.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url).catch(() => {});
      return;
    }
    if (cockpitWin && !cockpitWin.isDestroyed() && wc === cockpitWin.webContents && u.pathname !== '/cockpit') {
      e.preventDefault();
      if (u.pathname === '/control') openControlCenter();
    } else if (controlWin && !controlWin.isDestroyed() && wc === controlWin.webContents && u.pathname === '/cockpit') {
      e.preventDefault();
      showCockpitWindow();
    }
  });
});

/**
 * Where settings, presets and photos live.
 * Installed/portable app -> %APPDATA%\Edge Studio\data (survives updates and reinstalls).
 * Running from source (`electron .`) -> the same `.xeneon-data` folder `node server.mjs` uses.
 */
function resolveDataDir() {
  if (process.env.XENEON_DATA_DIR) return process.env.XENEON_DATA_DIR;
  if (app.isPackaged) return path.join(app.getPath('userData'), 'data');
  return path.join(app.getAppPath(), '.xeneon-data');
}

function createAppIcon() {
  const size = 64;
  const buf = Buffer.alloc(size * size * 4);
  const half = (size - 1) / 2;
  const cornerR = 14;
  const outerBox = half - 2;
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const roundedRectSdf = (x, y, cx, cy, rx, ry, r) => {
    const qx = Math.abs(x - cx) - (rx - r);
    const qy = Math.abs(y - cy) - (ry - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  };
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = (y * size + x) * 4;
      const dOuter = roundedRectSdf(x, y, half, half, outerBox, outerBox, cornerR);
      const alpha = clamp01(0.5 - dOuter);
      if (alpha <= 0) continue;

      const t = x / (size - 1);
      // Gradient amber (#f59e0b) -> cyan (#38bdf8)
      const gradR = 0xf5 * (1 - t) + 0x38 * t;
      const gradG = 0x9e * (1 - t) + 0xbd * t;
      const gradB = 0x0b * (1 - t) + 0xf8 * t;

      const dRing = Math.abs(dOuter + 2.6) - 2.4;
      const ringCov = clamp01(0.5 - dRing);
      const dBar = roundedRectSdf(x, y, half, half, 17, 5, 4);
      const barCov = clamp01(0.5 - dBar);
      const dDot = roundedRectSdf(x, y, half, half - 13, 9, 2.2, 2);
      const dotCov = clamp01(0.5 - dDot);

      // Deep slate background (#090c14)
      let r = 0x09;
      let g = 0x0c;
      let b = 0x14;
      if (ringCov > 0) {
        r = r * (1 - ringCov) + gradR * ringCov;
        g = g * (1 - ringCov) + gradG * ringCov;
        b = b * (1 - ringCov) + gradB * ringCov;
      }
      if (barCov > 0) {
        r = r * (1 - barCov) + gradR * barCov;
        g = g * (1 - barCov) + gradG * barCov;
        b = b * (1 - barCov) + gradB * barCov;
      }
      if (dotCov > 0) {
        r = r * (1 - dotCov) + 0xf5 * dotCov;
        g = g * (1 - dotCov) + 0x9e * dotCov;
        b = b * (1 - dotCov) + 0x0b * dotCov;
      }
      buf[i] = Math.round(b);
      buf[i + 1] = Math.round(g);
      buf[i + 2] = Math.round(r);
      buf[i + 3] = Math.round(alpha * 255);
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

let appIcon = null;

/**
 * Find the Xeneon Edge. Windows reports bounds in scaled (DIP) pixels, so a
 * 2560x720 panel at 125% shows up as 2048x576. Multiply by the scale factor to
 * get back to physical pixels (a 5120x1440 32:9 monitor must NOT match).
 */
function findEdgeDisplay() {
  const displays = screen.getAllDisplays();
  const isEdge = (d) => {
    if (/XENEON/i.test(d.label || '')) return true;
    const sf = d.scaleFactor || 1;
    const w = d.bounds.width * sf;
    const h = d.bounds.height * sf;
    const near = (a, b) => Math.abs(a - b) <= 2;
    return (near(w, 2560) && near(h, 720)) || (near(w, 720) && near(h, 2560));
  };
  const edge = displays.find(isEdge);
  return edge ? { display: edge, isEdge: true } : { display: screen.getPrimaryDisplay(), isEdge: false };
}

function getHwndNumber(win) {
  try {
    const buf = win.getNativeWindowHandle();
    return buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
  } catch {
    return 0;
  }
}

async function applyWin32TouchSetup(bounds, allowRetry = true) {
  if (process.platform !== 'win32' || !currentIsEdge || !cockpitWin || cockpitWin.isDestroyed() || !server) return;
  try {
    const hwnd = getHwndNumber(cockpitWin);
    const p = screen.dipToScreenRect(cockpitWin, bounds);
    await server.services.bridge.setWindowNoActivate(hwnd, true);
    await server.services.bridge.setTouchGuard({
      noActivate: true,
      cursorGuard: true,
      rect: { left: p.x, top: p.y, right: p.x + p.width, bottom: p.y + p.height },
    });
  } catch (err) {
    console.warn('Touch guard setup failed:', err?.message || err);
    if (allowRetry) {
      const retry = setTimeout(() => { applyWin32TouchSetup(bounds, false); }, 5000);
      retry.unref?.();
    }
  }
}

async function createCockpitWindow() {
  const { display, isEdge } = findEdgeDisplay();
  currentIsEdge = isEdge;
  const bounds = isEdge
    ? display.bounds
    // No Edge found: open a normal, movable preview window instead of covering the main screen.
    : {
      x: display.workArea.x + 40,
      y: display.workArea.y + 40,
      width: Math.min(1280, display.workArea.width - 80),
      height: Math.min(360, display.workArea.height - 80),
    };
  server.services.sonora.setEdgeBounds(bounds);

  cockpitWin = new BrowserWindow({
    ...bounds,
    frame: !isEdge,
    title: 'Edge Studio — Dashboard',
    backgroundColor: '#090c12',
    icon: appIcon || undefined,
    alwaysOnTop: false,
    skipTaskbar: isEdge,
    focusable: !isEdge,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      zoomFactor: 1,
    },
  });

  // Keep the 2560x720 dashboard locked to 100% zoom.
  cockpitWin.webContents.on('did-finish-load', () => {
    if (!cockpitWin || cockpitWin.isDestroyed()) return;
    cockpitWin.webContents.setZoomFactor(1);
    cockpitWin.webContents.setVisualZoomLevelLimits(1, 1).catch(() => {});
  });
  cockpitWin.webContents.on('before-input-event', (e, input) => {
    if ((input.control || input.meta) && ['+', '=', '-', '_', '0'].includes(input.key)) {
      e.preventDefault();
    }
  });

  cockpitWin.once('ready-to-show', async () => {
    if (!cockpitWin || cockpitWin.isDestroyed()) return;
    if (isEdge) cockpitWin.showInactive();
    else cockpitWin.show();
    if (isEdge && process.platform === 'win32') {
      await applyWin32TouchSetup(bounds, true);
    }
  });
  // Don't let a stray close (e.g. Alt+F4) kill the dashboard; hide it instead. Ctrl+Alt+Shift+X brings it back.
  cockpitWin.on('close', (e) => {
    if (!quitting && !recreatingCockpit && tray) {
      e.preventDefault();
      cockpitWin.hide();
    }
  });
  await cockpitWin.loadURL(`${server.url}/cockpit`).catch(() => {});
}

function openControlCenter() {
  if (controlWin && !controlWin.isDestroyed()) {
    if (controlWin.isMinimized()) controlWin.restore();
    controlWin.show();
    controlWin.focus();
    return;
  }
  controlWin = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#090c12',
    icon: appIcon || undefined,
    title: 'Edge Studio — Control Center',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // Chromium shares zoom per origin by default; keep the dashboard pinned at 100% if Control Center zooms.
  controlWin.webContents.on('zoom-changed', () => {
    if (cockpitWin && !cockpitWin.isDestroyed()) cockpitWin.webContents.setZoomFactor(1);
  });
  controlWin.loadURL(`${server.url}/control`).catch(() => {});
}

function applyGeometryToWindow(layout) {
  if (!cockpitWin || cockpitWin.isDestroyed() || !layout?.cockpit) return;
  let r = { ...layout.cockpit };
  if (currentIsEdge) {
    const eb = findEdgeDisplay().display.bounds;
    const width = Math.min(r.width, eb.width);
    const height = Math.min(r.height, eb.height);
    const x = Math.max(eb.x, Math.min(r.x, eb.x + eb.width - width));
    const y = Math.max(eb.y, Math.min(r.y, eb.y + eb.height - height));
    r = { x, y, width, height };
  }
  cockpitWin.setBounds(r);
}

function scheduleDisplayRelayout() {
  clearTimeout(relayoutTimer);
  relayoutTimer = setTimeout(async () => {
    if (quitting || !server) return;
    const { display, isEdge } = findEdgeDisplay();
    if (currentIsEdge && !isEdge) {
      currentIsEdge = false;
      if (cockpitWin && !cockpitWin.isDestroyed()) cockpitWin.hide();
      if (process.platform === 'win32') {
        server.services.bridge.setTouchGuard({ cursorGuard: false, rect: { left: 0, top: 0, right: 0, bottom: 0 } }).catch(() => {});
      }
      return;
    }
    if (!currentIsEdge && isEdge) {
      recreatingCockpit = true;
      try {
        if (cockpitWin && !cockpitWin.isDestroyed()) cockpitWin.destroy();
      } finally {
        recreatingCockpit = false;
      }
      await createCockpitWindow();
      return;
    }
    if (isEdge && cockpitWin && !cockpitWin.isDestroyed()) {
      const layout = server.services.sonora.setEdgeBounds(display.bounds);
      applyGeometryToWindow(layout);
      if (!cockpitWin.isVisible()) cockpitWin.showInactive();
      await applyWin32TouchSetup(display.bounds, true);
    }
  }, 500);
  relayoutTimer.unref?.();
}

function safely(fn) {
  return async (...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      console.warn('Edge Studio action failed:', err?.message || err);
      return undefined;
    }
  };
}

function showCockpitWindow() {
  if (!cockpitWin || cockpitWin.isDestroyed()) return;
  if (cockpitWin.isFocusable()) cockpitWin.show();
  else cockpitWin.showInactive();
}

function toggleCockpit() {
  if (!cockpitWin || cockpitWin.isDestroyed()) return;
  if (cockpitWin.isVisible()) cockpitWin.hide();
  else showCockpitWindow();
}

async function startApp() {
  appIcon = createAppIcon();

  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(permission === 'clipboard-sanitized-write');
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => (
    permission === 'clipboard-sanitized-write'
  ));

  if (app.isPackaged) Menu.setApplicationMenu(null);

  const { createXeneonServer } = await import('../server/api-server.mjs');
  const { AutostartManager, defaultLauncher } = await import('../core/autostart.mjs');

  let autostart;
  if (process.platform === 'win32' && app.isPackaged) {
    const launcher = defaultLauncher();
    autostart = new AutostartManager({
      launcher,
      supported: true,
      loginItemAdapter: {
        get: () => Boolean(app.getLoginItemSettings({ path: launcher, args: ['--hidden'] }).openAtLogin),
        set: (openAtLogin) => app.setLoginItemSettings({ openAtLogin, path: launcher, args: ['--hidden'] }),
      },
    });
  }

  try {
    server = await createXeneonServer({ dataDir: resolveDataDir(), autostart });
  } catch (err) {
    console.error('Edge Studio could not start:', err?.message || err);
    dialog.showErrorBox('Edge Studio could not start', String(err?.message || err));
    quitting = true;
    app.exit(1);
    return;
  }

  // Create tray before windows so `--hidden` login starts stay quietly in the tray.
  try {
    tray = new Tray(appIcon);
  } catch {
    tray = null;
  }
  const trayState = { circadianOn: false, pollMode: 'balanced' };
  const refreshTrayState = async () => {
    if (!server || !tray) return;
    try {
      const res = await fetch(`${server.url}/api/ui-state`);
      const json = await res.json();
      if (json?.ok && json.data) {
        trayState.circadianOn = Boolean(json.data.circadian?.enabled);
        trayState.pollMode = json.data.performance?.pollMode || 'balanced';
      }
    } catch {}
    rebuildTrayMenu();
  };
  const postLocal = async (apiPath, body) => {
    if (!server) return;
    await fetch(`${server.url}${apiPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  };
  const rebuildTrayMenu = () => {
    if (!tray || !server) return;
    const presetList = server.services.presets.listPresets();
    const activePreset = server.services.presets.activePresetName;
    const perfOptions = [
      ['fast', 'Fast (1.0 s)'],
      ['balanced', 'Balanced (1.5 s)'],
      ['lean', 'Lean (3.0 s)'],
      ['eco', 'Eco (5.0 s)'],
    ];
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Control Center', click: () => openControlCenter() },
      { label: 'Show / hide dashboard', click: () => toggleCockpit() },
      { type: 'separator' },
      {
        label: 'Presets',
        submenu: presetList.map((p) => ({
          label: p.label || p.name,
          type: 'radio',
          checked: p.name === activePreset,
          click: safely(async () => {
            await postLocal('/api/presets/apply', { name: p.name, source: 'tray' });
            rebuildTrayMenu();
          }),
        })),
      },
      {
        label: 'Circadian Sync',
        type: 'checkbox',
        checked: trayState.circadianOn,
        click: safely(async (item) => {
          trayState.circadianOn = Boolean(item.checked);
          await postLocal('/api/circadian', { enabled: trayState.circadianOn, applyNow: trayState.circadianOn });
          rebuildTrayMenu();
        }),
      },
      {
        label: 'Performance Profile',
        submenu: perfOptions.map(([id, label]) => ({
          label,
          type: 'radio',
          checked: trayState.pollMode === id,
          click: safely(async () => {
            trayState.pollMode = id;
            await postLocal('/api/ui-state', { performance: { pollMode: id } });
            rebuildTrayMenu();
          }),
        })),
      },
      { type: 'separator' },
      { label: 'Dashboard left, Sonora right', click: safely(async () => applyGeometryToWindow((await server.services.sonora.snapSonoraBesideCockpit('left-dock')).layout)) },
      { label: 'Dashboard full width', click: safely(async () => applyGeometryToWindow(server.services.sonora.setLayoutMode('full'))) },
      { type: 'separator' },
      { label: 'Turn Edge screen back on', click: safely(() => server.services.hw.unblank()) },
      { label: 'Open data folder', click: () => shell.openPath(server.dataDir) },
      { label: 'Quit Edge Studio', click: () => app.quit() },
    ]));
  };

  if (tray) {
    tray.setToolTip('Edge Studio');
    tray.on('click', () => openControlCenter());
    tray.on('right-click', () => {
      rebuildTrayMenu();
      refreshTrayState().catch(() => {});
    });
    rebuildTrayMenu();
    refreshTrayState().catch(() => {});
  }

  await createCockpitWindow();
  if (!hiddenLaunch || !tray || pendingOpen) {
    pendingOpen = false;
    openControlCenter();
  }

  screen.on('display-added', scheduleDisplayRelayout);
  screen.on('display-removed', scheduleDisplayRelayout);
  screen.on('display-metrics-changed', scheduleDisplayRelayout);

  const onPowerPause = () => { server?.setSystemSuspended?.(true); };
  const onPowerWake = () => {
    server?.setSystemSuspended?.(false);
    server?.services?.hw?._invalidateReadableCache?.();
    scheduleDisplayRelayout();
  };
  powerMonitor.on('suspend', onPowerPause);
  powerMonitor.on('lock-screen', onPowerPause);
  powerMonitor.on('resume', onPowerWake);
  powerMonitor.on('unlock-screen', onPowerWake);

  // Global hotkeys use Ctrl+Alt+Shift to avoid AltGr collisions on European keyboards
  // and never touch Sonora's Ctrl+Shift+G.
  const hotkeys = {
    'CommandOrControl+Alt+Shift+X': () => toggleCockpit(),
    'CommandOrControl+Alt+Shift+P': safely(() => server.services.presets.cyclePreset()),
    'CommandOrControl+Alt+Shift+B': safely(async () => {
      const st = await server.services.hw.getStatus();
      if (st.readable.powerMode === 'on') await server.services.hw.blank('standby');
      else await server.services.hw.unblank();
    }),
    'CommandOrControl+Alt+Shift+L': () => cockpitWin?.webContents.send('toggle-touch-lock'),
  };
  const failedHotkeys = [];
  for (const [accel, fn] of Object.entries(hotkeys)) {
    if (!globalShortcut.register(accel, fn)) {
      failedHotkeys.push(accel);
      console.warn(`Hotkey ${accel} is taken by another app`);
    }
  }
  if (tray && failedHotkeys.length) {
    tray.setToolTip(`Edge Studio (some hotkeys unavailable: ${failedHotkeys.join(', ')})`);
  }

  ipcMain.handle('open-control-center', () => { openControlCenter(); return true; });
  ipcMain.handle('show-cockpit', () => { showCockpitWindow(); return true; });
  ipcMain.handle('set-geometry', (_e, mode) => {
    const layout = server.services.sonora.setLayoutMode(mode);
    applyGeometryToWindow(layout);
    return layout;
  });
  ipcMain.handle('cockpit-keyboard', async (e, on) => {
    if (!cockpitWin || cockpitWin.isDestroyed() || e.sender !== cockpitWin.webContents) return false;
    if (!currentIsEdge) return true;
    const want = Boolean(on);
    if (process.platform === 'win32') {
      await server.services.bridge.setWindowNoActivate(getHwndNumber(cockpitWin), !want).catch(() => {});
    }
    cockpitWin.setFocusable(want);
    cockpitWin.setSkipTaskbar(true);
    if (want) cockpitWin.focus();
    else cockpitWin.blur();
    return true;
  });
  ipcMain.handle('get-server-url', () => server.url);
}

if (gotSingleInstanceLock) {
  app.whenReady().then(startApp).catch((err) => {
    console.error('Edge Studio could not start:', err?.stack || err);
    dialog.showErrorBox('Edge Studio could not start', String(err?.stack || err));
    app.exit(1);
  });
}

// Keep running in the tray when the Control Center is closed.
app.on('window-all-closed', () => {
  if (!tray) app.quit();
});

// Shut the local server and the Windows helper down before exiting.
app.on('before-quit', (e) => {
  if (quitting || !server) { quitting = true; return; }
  e.preventDefault();
  quitting = true;
  clearTimeout(relayoutTimer);
  globalShortcut.unregisterAll();
  const done = () => app.exit(0);
  const timer = setTimeout(done, 3000);
  server.close().catch(() => {}).finally(() => { clearTimeout(timer); done(); });
});
