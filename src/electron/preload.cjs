const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('xeneonShell', {
  isElectron: true,
  platform: process.platform,
  openControlCenter: () => ipcRenderer.invoke('open-control-center'),
  showCockpit: () => ipcRenderer.invoke('show-cockpit'),
  setGeometry: (mode) => ipcRenderer.invoke('set-geometry', mode),
  setKeyboardMode: (on) => ipcRenderer.invoke('cockpit-keyboard', Boolean(on)),
  getServerUrl: () => ipcRenderer.invoke('get-server-url'),
  onToggleTouchLock: (cb) => {
    const h = () => cb();
    ipcRenderer.on('toggle-touch-lock', h);
    return () => ipcRenderer.removeListener('toggle-touch-lock', h);
  },
});
