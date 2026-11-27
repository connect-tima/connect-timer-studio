const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { workerCount, frameRanges, concatArgs, buildArgs, validate } = require('./encoder');
const { ParallelExport } = require('./parallel-export');

const opts = { width: 320, height: 180, fps: 30, totalFrames: 120, transparent: true };
test('worker policy and frame partition preserve every frame in order', () => {
    assert.equal(workerCount(opts, 24, undefined), 4);
    assert.equal(workerCount(opts, 2, undefined), 1);
    assert.equal(workerCount(opts, 24, '1'), 1);
    assert.equal(workerCount({ ...opts, totalFrames: 119 }, 24, '6'), 1);
    assert.equal(workerCount({ ...opts, transparent: false }, 24, '6'), 1);
    const ranges = frameRanges(601, 6);
    assert.deepEqual(ranges.flatMap(r => Array.from({ length: r.end - r.start }, (_, i) => r.start + i)), Array.from({ length: 601 }, (_, i) => i));
});
test('concat copies ProRes and maps padded audio to the exact master duration', () => {
    const args = concatArgs({ ...opts, totalFrames: 601, audioPath: 'music.wav', listPath: 'list.txt', outPath: 'out.mov' });
    for (const pair of [['-c:v', 'copy'], ['-map', '0:v:0'], ['-map', '1:a:0'], ['-af', 'apad'], ['-t', '20.033333']])
        assert.ok(args.some((v, i) => v === pair[0] && args[i + 1] === pair[1]));
    const segmentArgs = buildArgs({ ...opts, outPath: 'segment.mov' });
    assert.ok(segmentArgs.includes('prores_ks'));
    assert.ok(segmentArgs.includes('yuva444p10le'));
    assert.ok(!segmentArgs.includes('-c:a'));
    assert.throws(() => validate({ ...opts, totalFrames: 0 }), /frame count/);
});

function harness(mode) {
    const ipc = new EventEmitter();
    const windows = [];
    class FakeWindow extends EventEmitter {
        constructor() {
            super(); this.dead = false; windows.push(this);
            this.webContents = new EventEmitter();
            this.webContents.isDestroyed = () => this.dead;
            this.webContents.setWindowOpenHandler = () => {};
            this.webContents.send = (channel, job) => {
                if (channel === 'worker:abort') return queueMicrotask(() => ipc.emit('worker:aborted', { sender: this.webContents }));
                if (channel !== 'worker:run') return;
                fs.writeFileSync(job.encoder.outPath, 'segment');
                queueMicrotask(() => {
                    if (mode === 'failure' && job.index === 0) ipc.emit('worker:error', { sender: this.webContents }, 'injected failure');
                    else if (mode !== 'cancel' && mode !== 'failure') {
                        ipc.emit('worker:progress', { sender: this.webContents }, job.end - job.start);
                        ipc.emit('worker:done', { sender: this.webContents });
                    }
                });
            };
        }
        loadFile() { queueMicrotask(() => this.webContents.emit('did-finish-load')); return Promise.resolve(); }
        isDestroyed() { return this.dead; }
        destroy() { this.dead = true; this.emit('closed'); }
    }
    return { ipc, windows, services: { BrowserWindow: FakeWindow, ipcMain: ipc, spawn: (_exe, args) => {
        const proc = new EventEmitter(); proc.stderr = new EventEmitter(); proc.pid = 99999999; proc.exitCode = null;
        fs.writeFileSync(args.at(-1), 'joined');
        queueMicrotask(() => { proc.exitCode = mode === 'concat-failure' ? 1 : 0; proc.emit('close', proc.exitCode); });
        return proc;
    } } };
}

for (const mode of ['success', 'failure', 'cancel', 'concat-failure']) test(`coordinator ${mode}: settles and releases owned resources`, async () => {
    const h = harness(mode);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-coordinator-test-'));
    const outPath = path.join(dir, 'out.mov');
    let frames = 0;
    const session = new ParallelExport({ ...opts, outPath }, { state: {}, fonts: [] }, value => { assert.ok(value >= frames); frames = value; }, h.services);
    session.running = session.run();
    if (mode === 'cancel') await session.abort();
    const result = await session.running;
    assert.equal(result.code, mode === 'success' ? 0 : -1);
    assert.ok(h.windows.every(window => window.dead));
    assert.equal(fs.existsSync(session.temp), false);
    assert.equal(ipcListeners(h.ipc), 0);
    assert.equal(fs.existsSync(outPath), mode === 'success');
    if (mode === 'success') { assert.equal(frames, opts.totalFrames); fs.unlinkSync(outPath); }
    fs.rmdirSync(dir);
});
function ipcListeners(ipc) { return ipc.eventNames().reduce((n, name) => n + ipc.listenerCount(name), 0); }
