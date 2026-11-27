// Headless check of the encoder path: pipes synthetic 4K RGBA frames (with real alpha) into ffmpeg
// and decodes the result with bundled ffmpeg. Run: npm run test:export
const { EncoderSession, ffmpegPath } = require('./encoder');
const { execFileSync } = require('child_process');
const os = require('os'); const path = require('path'); const fs = require('fs');

(async () => {
    const W = 3840, H = 2160, FPS = 30, N = 60;
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-selftest-'));
    const out = path.join(temp, 'timer.mov');
    let s;
    try {
    s = new EncoderSession({ width: W, height: H, fps: FPS, totalFrames: N, transparent: true, audioPath: null, outPath: out });
    const frame = Buffer.alloc(W * H * 4);
    const t0 = Date.now();
    for (let i = 0; i < N; i++) {
        // moving opaque bar on a fully transparent background
        frame.fill(0);
        const x0 = Math.floor((i / N) * (W - 400));
        for (let y = 1000; y < 1100; y++) for (let x = x0; x < x0 + 400; x++) {
            const o = (y * W + x) * 4; frame[o] = 0; frame[o + 1] = 200; frame[o + 2] = 80; frame[o + 3] = 255;
        }
        await s.writeFrame(frame);
    }
    const { code, stderr } = await s.finish();
    const secs = (Date.now() - t0) / 1000;
    if (code !== 0) throw new Error(`FAIL ffmpeg exit ${code}: ${stderr}`);
    const probe = execFileSync(ffmpegPath(), ['-v', 'error', '-i', out, '-map', '0:v:0', '-f', 'framemd5', '-']).toString();
    const decoded = probe.split('\n').filter(line => line && !line.startsWith('#'));
    if (decoded.length !== N || !probe.includes(`${W}x${H}`)) throw new Error('Decoded frame count or dimensions differ');
    console.log(`Decoded ${decoded.length} frames at ${W}x${H}`);
    console.log(`encoded ${N} frames at ${W}x${H} in ${secs.toFixed(1)}s (${(N / secs).toFixed(1)} fps) -> ${fs.statSync(out).size} bytes`);
    } finally {
        if (s && !s.exited) await s.abort();
        fs.rmSync(temp, { recursive: true, force: true }); // this test's scratch directory only
    }
})().catch(e => { console.error(e); process.exit(1); });
