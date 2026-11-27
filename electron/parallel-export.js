const { BrowserWindow, ipcMain } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { workerCount, frameRanges, concatArgs, ffmpegPath } = require('./encoder');

class ParallelExport {
    constructor(opts, snapshot, onProgress, services = {}) {
        this.opts = opts;
        this.snapshot = snapshot;
        this.onProgress = onProgress;
        this.workers = [];
        this.cancelled = false;
        this.temp = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-export-'));
        this.result = null;
        this.services = { BrowserWindow, ipcMain, spawn, ...services };
    }

    runWorker(range, index) {
        return new Promise((resolve, reject) => {
            const window = new this.services.BrowserWindow({ show: false, webPreferences: {
                preload: path.join(__dirname, 'worker-preload.js'), contextIsolation: false,
                nodeIntegration: false, sandbox: false, backgroundThrottling: false,
                partition: `timer-export-${path.basename(this.temp)}-${index}`,
            } });
            const worker = { window, pid: null, frames: 0, reject, done: false };
            this.workers.push(worker);
            window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
            if (window.webContents.session) window.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(file|data|blob):/.test(details.url) }));
            window.webContents.on('will-navigate', e => e.preventDefault());
            const message = (channel, handler) => {
                const listener = (event, value) => { if (event.sender === window.webContents) handler(value); };
                this.services.ipcMain.on(channel, listener);
                worker.listeners.push([channel, listener]);
            };
            worker.listeners = [];
            const fail = error => { if (!worker.done) { worker.done = true; reject(error); } };
            message('worker:pid', pid => { if (Number.isInteger(pid) && pid > 0) worker.pid = pid; });
            message('worker:progress', frames => {
                worker.frames = Math.max(worker.frames, Math.min(range.end - range.start, frames));
                this.onProgress(this.workers.reduce((sum, item) => sum + item.frames, 0));
            });
            message('worker:done', () => { worker.done = true; worker.pid = null; resolve(); });
            message('worker:error', error => { worker.pid = null; fail(new Error(error)); });
            message('worker:aborted', () => { worker.pid = null; if (worker.abortResolve) worker.abortResolve(); });
            window.webContents.on('render-process-gone', () => fail(new Error('Export worker stopped unexpectedly')));
            window.on('closed', () => fail(new Error('Export worker closed unexpectedly')));
            window.webContents.once('did-finish-load', () => {
                if (this.cancelled) return fail(new Error('cancelled'));
                window.webContents.send('worker:run', {
                    ...range, index, snapshot: this.snapshot,
                    failAt: process.env.TIMER_STUDIO_SELFTEST_MODE === 'failure' && index === 0 ? range.start + 3 : null,
                    encoder: { ...this.opts, audioPath: null, totalFrames: range.end - range.start,
                        outPath: path.join(this.temp, `segment-${index}.mov`) },
                });
            });
            window.loadFile(path.join(__dirname, '..', 'index.html'), { query: { exportWorker: '1' } }).catch(fail);
        });
    }

    async run() {
        try {
            const ranges = frameRanges(this.opts.totalFrames, workerCount(this.opts));
            await Promise.all(ranges.map((range, index) => this.runWorker(range, index)));
            if (this.cancelled) throw new Error('cancelled');
            const listPath = path.join(this.temp, 'segments.txt');
            fs.writeFileSync(listPath, ranges.map((_, index) => `file 'segment-${index}.mov'`).join('\n'));
            const result = await new Promise(resolve => {
                let stderr = '';
                this.concat = this.services.spawn(ffmpegPath(), concatArgs({ ...this.opts, listPath }), { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
                this.concat.stderr.on('data', data => { stderr = (stderr + data).slice(-4000); });
                this.concat.once('error', error => resolve({ code: -1, stderr: error.message }));
                this.concat.once('close', code => resolve({ code, stderr }));
            });
            if (this.cancelled) throw new Error('cancelled');
            if (result.code !== 0) throw new Error(result.stderr || 'Could not join export segments');
            this.result = result;
            return result;
        } catch (error) {
            await this.stop();
            return { code: -1, stderr: this.cancelled ? 'cancelled' : error.message };
        } finally {
            await this.cleanup();
        }
    }

    stop() {
        if (!this.stopping) this.stopping = this.stopOwned();
        return this.stopping;
    }

    async stopOwned() {
        await Promise.all(this.workers.map(async worker => {
            if (worker.done && !worker.pid) return;
            if (!worker.window.isDestroyed() && !worker.window.webContents.isDestroyed()) {
                await new Promise(resolve => {
                    worker.abortResolve = resolve;
                    const timeout = setTimeout(resolve, 3000);
                    worker.abortResolve = () => { clearTimeout(timeout); resolve(); };
                    worker.window.webContents.send('worker:abort');
                });
            }
            if (worker.pid) {
                const pid = worker.pid;
                try { process.kill(pid, 'SIGKILL'); } catch (_) {}
                // A crashed renderer cannot await its child. Wait for this owned PID to exit
                // before destroying the window or removing the segment it may still hold.
                while (true) {
                    try { process.kill(pid, 0); } catch (_) { break; }
                    await new Promise(resolve => setTimeout(resolve, 25));
                }
                worker.pid = null;
            }
            if (!worker.done) { worker.done = true; worker.reject(new Error('cancelled')); }
        }));
        if (this.concat && this.concat.exitCode === null) {
            await new Promise(resolve => { this.concat.once('close', resolve); this.concat.kill(); });
        }
    }

    async cleanup() {
        for (const worker of this.workers) {
            for (const [channel, listener] of worker.listeners) this.services.ipcMain.removeListener(channel, listener);
            if (!worker.window.isDestroyed()) worker.window.destroy();
        }
        fs.rmSync(this.temp, { recursive: true, force: true }); // session-owned scratch only
        if (!this.result && this.concat && this.concat.pid) {
            try { fs.unlinkSync(this.opts.outPath); } catch (_) {}
        }
    }

    async abort() {
        this.cancelled = true;
        await this.stop();
        if (this.running) await this.running;
    }
}
module.exports = { ParallelExport };
