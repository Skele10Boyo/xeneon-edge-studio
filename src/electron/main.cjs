const { app, BrowserWindow, Tray, Menu, globalShortcut, screen, ipcMain, nativeImage } = require('electron');
const path = require('node:path');

let server = null;
let cockpitWin = null;
let controlWin = null;
let tray = null;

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

function findEdgeDisplay() {
  const displays = screen.getAllDisplays();
  return (
    displays.find((d) => {
      const w = d.bounds.width;
      const h = d.bounds.height;
      return (w === 2560 && h === 720) || (w === 720 && h === 2560) || /XENEON/i.test(d.label || '');
    }) || displays[1] || displays[0]
  );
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
  const edge = findEdgeDisplay();
  const bounds = edge.bounds;
  server.services.sonora.setEdgeBounds(bounds);

  cockpitWin = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    backgroundColor: '#090c12',
    icon: appIcon || undefined,
    alwaysOnTop: false,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  cockpitWin.loadURL(`${server.url}/cockpit`);
  cockpitWin.once('ready-to-show', async () => {
    cockpitWin.showInactive();
    if (process.platform === 'win32') {
      const hwnd = getHwndNumber(cockpitWin);
      await server.services.bridge.setWindowNoActivate(hwnd, true);
      await server.services.bridge.setTouchGuard({
        noActivate: true,
        cursorGuard: true,
        rect: { left: bounds.x, top: bounds.y, right: bounds.x + bounds.width, bottom: bounds.y + bounds.height },
      });
    }
  });
}

function openControlCenter() {
  if (controlWin && !controlWin.isDestroyed()) {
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
    title: 'Xeneon Sovereign — Control Center',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  controlWin.loadURL(`${server.url}/control`);
}

function applyGeometryToWindow(layout) {
  if (!cockpitWin || cockpitWin.isDestroyed() || !layout?.cockpit) return;
  cockpitWin.setBounds(layout.cockpit);
}

app.whenReady().then(async () => {
  appIcon = createAppIcon();
  const { createXeneonServer } = await import('../server/api-server.mjs');
  server = await createXeneonServer();

  await createCockpitWindow();
  openControlCenter();

  // Tray
  try {
    tray = new Tray(appIcon);
  } catch {
    tray = null;
  }
  if (tray) {
    tray.setToolTip('Xeneon Sovereign — Edge Unlocker');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Control Center', click: () => openControlCenter() },
      { label: 'Dock Sonora Split (1280×720)', click: async () => applyGeometryToWindow((await server.services.sonora.snapSonoraBesideCockpit('left-dock')).layout) },
      { label: 'Full Strip (2560×720)', click: () => applyGeometryToWindow(server.services.sonora.setLayoutMode('full')) },
      { type: 'separator' },
      { label: 'Emergency Unblank', click: () => server.services.hw.unblank() },
      { label: 'Quit Xeneon Sovereign', click: () => app.quit() },
    ]));
  }

  // Non-colliding global hotkeys (never touches Sonora's Ctrl+Shift+G)
  globalShortcut.register('CommandOrControl+Alt+X', () => {
    if (!cockpitWin) return;
    if (cockpitWin.isVisible()) cockpitWin.hide();
    else cockpitWin.showInactive();
  });
  globalShortcut.register('CommandOrControl+Alt+P', async () => {
    await server.services.presets.cyclePreset();
  });
  globalShortcut.register('CommandOrControl+Alt+B', async () => {
    const st = await server.services.hw.getStatus();
    if (st.readable.powerMode === 'on') await server.services.hw.blank('standby');
    else await server.services.hw.unblank();
  });
  globalShortcut.register('CommandOrControl+Alt+L', () => {
    cockpitWin?.webContents.send('toggle-touch-lock');
  });

  ipcMain.handle('open-control-center', () => { openControlCenter(); return true; });
  ipcMain.handle('set-geometry', (_e, mode) => {
    const layout = server.services.sonora.setLayoutMode(mode);
    applyGeometryToWindow(layout);
    return layout;
  });
  ipcMain.handle('get-server-url', () => server.url);
});

app.on('before-quit', async () => {
  globalShortcut.unregisterAll();
  if (server) await server.close();
});
