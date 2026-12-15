const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('forge', {
  settingsGet: () => ipcRenderer.invoke('settings:get'),
  settingsSave: patch => ipcRenderer.invoke('settings:save', patch),
  routerDetect: () => ipcRenderer.invoke('router:detect'),
  routerStart: () => ipcRenderer.invoke('router:start'),
  routerModels: () => ipcRenderer.invoke('router:models'),
  dataFetch: () => ipcRenderer.invoke('data:fetch'),
  buildRun: opts => ipcRenderer.invoke('build:run', opts),
  openLink: url => ipcRenderer.invoke('util:open-link', url),
  copyText: text => ipcRenderer.invoke('util:copy-text', text)
});
