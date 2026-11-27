const { app, BrowserWindow, ipcMain, dialog, Menu, screen } = require('electron');
const path = require('path');
const { EncoderSession, validate, workerCount } = require('./encoder');
const { ParallelExport } = require('./parallel-export');

let win = null;
let session = null;
let starting = false; // true while the save dialog is open

function createWindow() {
    // Never open bigger than the screen we're on (remote-desktop sessions are often smaller).
    const area = screen.getPrimaryDisplay().workAreaSize;
    win = new BrowserWindow({
        width: Math.min(1500, area.width), height: Math.min(950, area.height), backgroundColor: '#121212', title: 'Connect Timer Studio',
        webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
    });
    Menu.setApplicationMenu(null);
    if (process.env.TIMER_STUDIO_SELFTEST) win.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(file|data|blob):/.test(details.url) }));
    // The app is a single local page: never navigate away or open new windows.
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', e => e.preventDefault());
    win.webContents.on('render-process-gone', () => {
        if (session) {
            const s = session;
            s.abort().catch(() => {}).finally(() => { if (session === s) session = null; });
        }
    });
    // Scale the whole UI to the window, both ways: shrinks on small screens (e.g. a remote-desktop
    // session) and grows on big ones. The layout is designed for about 1500x950.
    // Ctrl + / Ctrl - adjust it by hand on top of that, Ctrl 0 resets.
    let userZoom = 1;
    const fitZoom = () => {
        const { width: w, height: h } = win.getContentBounds();
        const fit = Math.min(w / 1500, h / 950);
        win.webContents.setZoomFactor(Math.max(0.4, Math.min(2.5, fit * userZoom)));
    };
    win.on('resize', fitZoom); win.on('maximize', fitZoom); win.on('unmaximize', fitZoom);
    win.webContents.on('did-finish-load', fitZoom);
    win.webContents.on('before-input-event', (e, input) => {
        if (input.type !== 'keyDown' || !input.control) return;
        if (input.key === '=' || input.key === '+') userZoom = Math.min(2, userZoom * 1.1);
        else if (input.key === '-') userZoom = Math.max(0.5, userZoom / 1.1);
        else if (input.key === '0') userZoom = 1;
        else return;
        e.preventDefault(); fitZoom();
    });
    // Closing the editor quits the app (hidden export workers would otherwise keep it alive);
    // 'before-quit' below aborts a running export and cleans up first.
    win.on('closed', () => app.quit());
    win.loadFile(path.join(__dirname, '..', 'index.html'));
}

const fromApp = (e) => win && e.sender === win.webContents;

ipcMain.handle('export:start', async (e, opts) => {
    if (!fromApp(e)) return { ok: false, error: 'Untrusted sender' };
    if (session || starting) return { ok: false, error: 'An export is already running.' };
    starting = true;
    try {
        validate(opts);
        const ext = opts.transparent ? 'mov' : 'mp4';
        const res = process.env.TIMER_STUDIO_SELFTEST ? { filePath: process.env.TIMER_STUDIO_SELFTEST } : await dialog.showSaveDialog(win, {
            title: 'Save timer video',
            defaultPath: path.join(app.getPath('videos'), `timer_output.${ext}`),
            filters: [{ name: opts.transparent ? 'QuickTime (ProRes 4444)' : 'MP4 video', extensions: [ext] }],
        });
        if (res.canceled || !res.filePath) return { ok: false, canceled: true };
        try {
            const encoderOpts = {
                width: opts.width, height: opts.height, fps: opts.fps, totalFrames: opts.totalFrames,
                transparent: !!opts.transparent, audioPath: opts.audioPath || null, outPath: res.filePath,
                parallelCompatible: opts.parallelCompatible,
            };
            if (workerCount(encoderOpts) > 1) {
                session = new ParallelExport(encoderOpts, opts.snapshot, frames => {
                    if (win && !win.isDestroyed()) win.webContents.send('export:progress', frames);
                });
                session.running = session.run();
            } else session = new EncoderSession(encoderOpts);
        } catch (err) { return { ok: false, error: err.message }; }
        return { ok: true, path: res.filePath, parallel: session instanceof ParallelExport, workers: workerCount(opts) };
    } catch (err) { return { ok: false, error: err.message };
    } finally { starting = false; }
});

// Fast path for frames: the page transfers each frame's ArrayBuffer over a MessagePort and gets an ack back.
ipcMain.on('export:port', (e) => {
    if (!fromApp(e) || !e.ports[0]) return;
    const port = e.ports[0];
    port.on('message', async (ev) => {
        let err = null;
        try {
            if (!session) throw new Error('No export running');
            const d = ev.data;
            await session.writeFrame(d instanceof ArrayBuffer ? Buffer.from(d) : Buffer.from(d.buffer, d.byteOffset, d.byteLength));
        } catch (x) { err = x.message || String(x); }
        port.postMessage(err);
    });
    port.start();
});

ipcMain.handle('export:frame', async (e, data) => {
    if (!fromApp(e)) throw new Error('Untrusted sender');
    if (!session) throw new Error('No export running');
    await session.writeFrame(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
});

ipcMain.handle('export:finish', async (e) => {
    if (!fromApp(e) || !session) return { code: -1, stderr: 'No export running' };
    const s = session;
    try { return await (s.running || s.finish()); }
    finally { if (session === s) session = null; }
});

ipcMain.handle('export:abort', async (e) => {
    if (!fromApp(e) || !session) return;
    const s = session;
    try { await s.abort(); } finally { if (session === s) session = null; }
});

// Dev self-test: TIMER_STUDIO_SELFTEST=<out.mov> exports a 20 s timer at 4K through the real UI code, then quits.
async function runSelfTest() {
    await new Promise(r => win.webContents.once('did-finish-load', r));
    const t0 = Date.now();
    const status = await win.webContents.executeJavaScript(`(async () => {
        await window.timerStudioReady;
        state.timer.minutes = 0; state.timer.seconds = 20; state.timer.startHold = 0; state.timer.endHold = 0;
        state.output.resolution = '3840,2160'; state.output.fps = 30; state.output.bgMode = 'transparent'; ${process.env.TIMER_STUDIO_SELFTEST_FONT ? `state.clock.font = ${JSON.stringify(process.env.TIMER_STUDIO_SELFTEST_FONT)};` : ''}
        ${process.env.TIMER_STUDIO_SELFTEST_JS || '' /* dev only: extra state setup, e.g. turn on effects */}
        updateResolutionCanvas();
        if (${JSON.stringify(process.env.TIMER_STUDIO_SELFTEST_MODE)} === 'cancel') {
            const poll = setInterval(() => { if (window.__parallelExport) { clearInterval(poll); cancelExport(); } }, 25);
        }
        await exportVideo();
        return document.getElementById('statusText').innerText;
    })()`);
    const t = await win.webContents.executeJavaScript('window.__exportTiming');
    console.log('SELFTEST timing (ms/frame):', JSON.stringify(Object.fromEntries(Object.entries(t).map(([k,v]) => [k, +(v/600).toFixed(1)]))));
    console.log('SELFTEST status:', status, `(${((Date.now() - t0) / 1000).toFixed(1)}s total)`);
    console.log('SELFTEST throughput:', (600 / ((Date.now() - t0) / 1000)).toFixed(1), 'fps', 'worker override:', process.env.TIMER_STUDIO_EXPORT_WORKERS || 'auto');
    const mode = process.env.TIMER_STUDIO_SELFTEST_MODE;
    const expected = mode === 'cancel' ? 'Export cancelled.' : mode === 'failure' ? 'Export failed:' : 'Done!';
    app.exit(status.startsWith(expected) ? 0 : 1);
}

app.whenReady().then(() => { createWindow(); if (process.env.TIMER_STUDIO_SELFTEST) runSelfTest().catch(e => { console.error(e); app.exit(1); }); });

// Closing the window mid-export: stop ffmpeg and remove the partial file before quitting.
let quitting = false;
app.on('before-quit', async (e) => {
    if (quitting || !session) return;
    e.preventDefault(); quitting = true;
    const s = session; session = null;
    try { await s.abort(); } catch (err) {}
    app.quit();
});
app.on('window-all-closed', () => app.quit());
