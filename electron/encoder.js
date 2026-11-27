// Native ffmpeg encoder session: raw RGBA frames in via stdin, video file out.
// Kept free of Electron imports so it can be tested with plain Node (export-selftest.js).
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function ffmpegPath() {
    try {
        let p = require('ffmpeg-static');
        // Inside a packaged app the binary is unpacked from the asar archive.
        if (p) p = p.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
        if (p && fs.existsSync(p)) return p;
    } catch (e) { /* fall through */ }
    return 'ffmpeg'; // fall back to one on PATH
}

function validate(opts) {
    const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
    if (!int(opts.width, 16, 8192) || !int(opts.height, 16, 8192)) throw new Error('Invalid video size');
    if (!(typeof opts.fps === 'number' && opts.fps >= 1 && opts.fps <= 120)) throw new Error('Invalid frame rate');
    if (!int(opts.totalFrames, 1, 10000000)) throw new Error('Invalid frame count');
    if (opts.audioPath) {
        if (typeof opts.audioPath !== 'string' || !path.isAbsolute(opts.audioPath) || !fs.existsSync(opts.audioPath) || !fs.statSync(opts.audioPath).isFile())
            throw new Error('Audio file not found: ' + opts.audioPath);
    }
}

function buildArgs({ width, height, fps, totalFrames, transparent, audioPath, outPath }) {
    const args = ['-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-framerate', String(fps), '-i', '-'];
    if (audioPath) args.push('-i', audioPath, '-map', '0:v:0', '-map', '1:a:0');
    if (transparent) {
        args.push('-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le',
            '-alpha_bits', '8', '-qscale:v', '9', '-vendor', 'apl0');
    } else {
        args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'veryfast', '-movflags', '+faststart');
    }
    if (audioPath) {
        // Pad short audio with silence and cut long audio at the video length (video is the master clock).
        args.push('-c:a', 'aac', '-b:a', '192k', '-af', 'apad', '-t', (totalFrames / fps).toFixed(6));
    }
    args.push(outPath);
    return args;
}

class EncoderSession {
    constructor(opts) {
        validate(opts);
        this.opts = opts;
        this.frameBytes = opts.width * opts.height * 4;
        this.stderr = '';
        this.exited = false;
        this.exitCode = null;
        this.spawned = false;
        this.proc = spawn(ffmpegPath(), buildArgs(opts), { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
        this.proc.once('spawn', () => { this.spawned = true; });
        this.proc.stderr.on('data', d => { this.stderr = (this.stderr + d.toString()).slice(-4000); });
        this.closed = new Promise(resolve => {
            this.proc.on('close', code => { this.exited = true; this.exitCode = code; resolve(code); });
            this.proc.on('error', err => { this.exited = true; this.exitCode = -1; this.stderr += String(err); resolve(-1); });
        });
        this.proc.stdin.on('error', () => { /* surfaced through exit code / writeFrame */ });
    }

    // Resolves once ffmpeg has accepted the whole frame (handles backpressure); rejects if ffmpeg dies.
    writeFrame(buf) {
        return new Promise((resolve, reject) => {
            if (buf.byteLength !== this.frameBytes) return reject(new Error(`Frame is ${buf.byteLength} bytes, expected ${this.frameBytes} (canvas size changed during export?)`));
            if (this.exited || this.proc.stdin.destroyed) return reject(new Error('ffmpeg stopped: ' + this.stderr));
            const stdin = this.proc.stdin;
            let done = false;
            const settle = (err) => {
                if (done) return; done = true;
                stdin.removeListener('close', onClose); stdin.removeListener('error', onClose);
                err ? reject(err) : resolve();
            };
            const onClose = () => settle(new Error('ffmpeg stopped: ' + this.stderr));
            stdin.once('close', onClose); stdin.once('error', onClose);
            // The callback fires when this chunk has been flushed, which also covers backpressure.
            stdin.write(buf, err => settle(err || null));
        });
    }

    async finish() {
        this.proc.stdin.end();
        const code = await this.closed;
        if (code !== 0) this._removePartial();
        return { code, stderr: this.stderr };
    }

    async abort() {
        try { this.proc.stdin.destroy(); } catch (e) {}
        try { this.proc.kill(); } catch (e) {}
        const t = setTimeout(() => { try { this.proc.kill('SIGKILL'); } catch (e) {} }, 3000);
        await this.closed;
        clearTimeout(t);
        this._removePartial();
    }

    // Only removes the file this export was writing (ffmpeg had already replaced anything at that path).
    _removePartial() {
        if (!this.spawned) return;
        try { fs.unlinkSync(this.opts.outPath); } catch (e) {}
    }
}

function workerCount(opts, cores = require('os').cpus().length, override = process.env.TIMER_STUDIO_EXPORT_WORKERS) {
    if (!opts.transparent || opts.totalFrames < 120 || opts.parallelCompatible === false) return 1;
    // Default cap of 4: measured on an RTX 5060 Ti, 5+ hidden 4K canvases crash the GPU process ("GPU state invalid");
    // 4 workers gave ~3.6x the single-renderer speed. The env override can go higher (up to 8) for experiments.
    const requested = override === undefined ? Math.min(4, Math.floor(cores / 3)) : Number(override);
    return Math.min(opts.totalFrames, 8, Math.max(1, Number.isInteger(requested) ? requested : 1));
}

function frameRanges(totalFrames, count) {
    return Array.from({ length: count }, (_, i) => ({
        start: Math.floor(i * totalFrames / count), end: Math.floor((i + 1) * totalFrames / count),
    }));
}

function concatArgs({ listPath, audioPath, totalFrames, fps, outPath }) {
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listPath];
    if (audioPath) args.push('-i', audioPath, '-map', '0:v:0', '-map', '1:a:0');
    args.push('-c:v', 'copy');
    if (audioPath) args.push('-c:a', 'aac', '-b:a', '192k', '-af', 'apad', '-t', (totalFrames / fps).toFixed(6));
    args.push(outPath);
    return args;
}

module.exports = { EncoderSession, buildArgs, ffmpegPath, validate, workerCount, frameRanges, concatArgs };
