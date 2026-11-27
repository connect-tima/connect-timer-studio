const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('nativeExport', {
    start: (opts) => ipcRenderer.invoke('export:start', opts),
    frame: (bytes) => ipcRenderer.invoke('export:frame', bytes),
    finish: () => ipcRenderer.invoke('export:finish'),
    abort: () => ipcRenderer.invoke('export:abort'),
    onProgress: (callback) => {
        const listener = (_event, frames) => callback(frames);
        ipcRenderer.on('export:progress', listener);
        return () => ipcRenderer.removeListener('export:progress', listener);
    },
    pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch (e) { return null; } },
});

// Fast frame path: a MessageChannel lets the page hand 4K frame buffers to the main process by transfer
// (no structured-clone copy of 33 MB per frame). One end goes to main, the other to the page.
const frameChannel = new MessageChannel();
ipcRenderer.postMessage('export:port', null, [frameChannel.port2]);
window.addEventListener('DOMContentLoaded', () => window.postMessage('timer-export-port', '*', [frameChannel.port1]));
