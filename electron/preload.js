const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('nativeExport', {
    start: (opts) => ipcRenderer.invoke('export:start', opts),
    frame: (bytes) => ipcRenderer.invoke('export:frame', bytes),
    finish: () => ipcRenderer.invoke('export:finish'),
    abort: () => ipcRenderer.invoke('export:abort'),
    pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch (e) { return null; } },
});
