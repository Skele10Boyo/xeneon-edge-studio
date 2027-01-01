const { app, BrowserWindow, Tray, Menu, globalShortcut, screen, ipcMain, nativeImage, dialog } = require('electron');
const path = require('node:path');

let server = null;
let cockpitWin = null;
let controlWin = null;
let tray = null;
let quitting = false;

// Only one copy may run: a second launch would fight over port 47890.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (server) openControlCenter();
  });
}
if (process.platform === 'win32') app.setAppUserModelId('com.edgestudio.app');

/**
 * Where settings, presets and photos live.
 * Installed/portable app → %APPDATA%\Edge Studio\data (survives updates and reinstalls).
 * Running from source (`electron .`) → the same `.xeneon-data` folder `node server.mjs` uses.
 */
function resolveDataDir() {
  if (process.env.XENEON_DATA_DIR) return process.env.XENEON_DATA_DIR;
  if (app.isPackaged) return path.join(app.getPath('userData'), 'data');
  return path.join(app.getAppPath(), '.xeneon-data');
}

function createAppIcon() {
  const size = 32;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = (y * size + x) * 4;
      const border = x < 3 || y < 3 || x >= size - 3 || y >= size - 3;
      const innerAccent = (x >= 7 && x < 25 && y >= 13 && y < 19);
      if (border) {
        // Gradient amber (#f59e0b) -> cyan (#38bdf8) in BGRA
        const t = x / (size - 1);
        buf[i] = Math.round(0x0b * (1 - t) + 0xf8 * t);     // B
        buf[i + 1] = Math.round(0x9e * (1 - t) + 0xbd * t); // G
        buf[i + 2] = Math.round(0xf5 * (1 - t) + 0x38 * t); // R
        buf[i + 3] = 255;                                    // A
      } else if (innerAccent) {
        buf[i] = 0x0b; buf[i + 1] = 0x9e; buf[i + 2] = 0xf5; buf[i + 3] = 255;
      } else {
        buf[i] = 0x12; buf[i + 1] = 0x0c; buf[i + 2] = 0x09; buf[i + 3] = 255;
      }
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

async function createCockpitWindow() {
  const { display, isEdge } = findEdgeDisplay();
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
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  cockpitWin.once('ready-to-show', async () => {
    if (isEdge) cockpitWin.showInactive();
    else cockpitWin.show();
    if (isEdge && process.platform === 'win32') {
      try {
        const hwnd = getHwndNumber(cockpitWin);
        await server.services.bridge.setWindowNoActivate(hwnd, true);
        await server.services.bridge.setTouchGuard({
          noActivate: true,
          cursorGuard: true,
          rect: { left: bounds.x, top: bounds.y, right: bounds.x + bounds.width, bottom: bounds.y + bounds.height },
        });
      } catch (err) {
        console.warn('Touch guard setup failed:', err?.message || err);
      }
    }
  });
  // Don't let a stray close (e.g. Alt+F4) kill the dashboard; hide it instead. Ctrl+Alt+X brings it back.
  cockpitWin.on('close', (e) => {
    if (!quitting && tray) {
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
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  controlWin.loadURL(`${server.url}/control`).catch(() => {});
}

function applyGeometryToWindow(layout) {
  if (!cockpitWin || cockpitWin.isDestroyed() || !layout?.cockpit) return;
  cockpitWin.setBounds(layout.cockpit);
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

async function startApp() {
  appIcon = createAppIcon();
  const { createXeneonServer } = await import('../server/api-server.mjs');
  try {
    server = await createXeneonServer({ dataDir: resolveDataDir() });
  } catch (err) {
    console.error('Edge Studio could not start:', err?.message || err);
    dialog.showErrorBox('Edge Studio could not start', String(err?.message || err));
    quitting = true;
    app.exit(1);
    return;
  }

  await createCockpitWindow();
  openControlCenter();

  // Tray
  try {
    tray = new Tray(appIcon);
  } catch {
    tray = null;
  }
  if (tray) {
    tray.setToolTip('Edge Studio');
    tray.on('click', () => openControlCenter());
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Control Center', click: () => openControlCenter() },
      { label: 'Show / hide dashboard', click: () => toggleCockpit() },
      { label: 'Dashboard left, Sonora right', click: safely(async () => applyGeometryToWindow((await server.services.sonora.snapSonoraBesideCockpit('left-dock')).layout)) },
      { label: 'Dashboard full width', click: safely(async () => applyGeometryToWindow(server.services.sonora.setLayoutMode('full'))) },
      { type: 'separator' },
      { label: 'Turn Edge screen back on', click: safely(() => server.services.hw.unblank()) },
      { label: 'Quit Edge Studio', click: () => app.quit() },
    ]));
  }

  // Non-colliding global hotkeys (never touches Sonora's Ctrl+Shift+G)
  const hotkeys = {
    'CommandOrControl+Alt+X': () => toggleCockpit(),
    'CommandOrControl+Alt+P': safely(() => server.services.presets.cyclePreset()),
    'CommandOrControl+Alt+B': safely(async () => {
      const st = await server.services.hw.getStatus();
      if (st.readable.powerMode === 'on') await server.services.hw.blank('standby');
      else await server.services.hw.unblank();
    }),
    'CommandOrControl+Alt+L': () => cockpitWin?.webContents.send('toggle-touch-lock'),
  };
  for (const [accel, fn] of Object.entries(hotkeys)) {
    if (!globalShortcut.register(accel, fn)) console.warn(`Hotkey ${accel} is taken by another app`);
  }

  ipcMain.handle('open-control-center', () => { openControlCenter(); return true; });
  ipcMain.handle('set-geometry', (_e, mode) => {
    const layout = server.services.sonora.setLayoutMode(mode);
    applyGeometryToWindow(layout);
    return layout;
  });
  ipcMain.handle('get-server-url', () => server.url);
}

function toggleCockpit() {
  if (!cockpitWin || cockpitWin.isDestroyed()) return;
  if (cockpitWin.isVisible()) cockpitWin.hide();
  else if (cockpitWin.isFocusable()) cockpitWin.show();
  else cockpitWin.showInactive();
}

if (gotSingleInstanceLock) {
  app.whenReady().then(startApp).catch((err) => {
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
  globalShortcut.unregisterAll();
  const done = () => app.exit(0);
  const timer = setTimeout(done, 3000);
  server.close().catch(() => {}).finally(() => { clearTimeout(timer); done(); });
});
