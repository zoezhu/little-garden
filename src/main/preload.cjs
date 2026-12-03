const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('bloom', {
  library: ipcRenderer.sendSync('plant-library:catalog'),
  call: (action, data) => ipcRenderer.invoke('bloom', action, data),
  listen: (fn) => {
    ipcRenderer.on('state', (_e, s) => fn(s));
  },
  opened: (fn) => {
    ipcRenderer.on('settings-opened', (_e, navigation) => fn(navigation));
  },
  note: (fn) => {
    ipcRenderer.on('note', (_e, s) => fn(s));
  },
  coPlantHint: (fn) => {
    ipcRenderer.on('co-plant-hint', (_e, hint) => fn(hint));
  },
});
