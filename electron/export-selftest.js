// Headless check of the encoder path: pipes synthetic 4K RGBA frames (with real alpha) into ffmpeg
// and verifies the resulting ProRes 4444 file with ffprobe. Run: npm run test:export
const { EncoderSession, ffmpegPath } = require('./encoder');
const { execFileSync } = require('child_process');
const os = require('os'); const path = require('path'); const fs = require('fs');

(async () => {
    const W = 3840, H = 2160, FPS = 30, N = 60;
    const out = path.join(os.tmpdir(), 'timer_selftest.mov');
    const s = new EncoderSession({ width: W, height: H, fps: FPS, totalFrames: N, transparent: true, audioPath: null, outPath: out });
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
    if (code !== 0) { console.error('FAIL ffmpeg exit', code, stderr); process.exit(1); }
    const probe = execFileSync('ffprobe', [ // system ffprobe (ffmpeg-static ships only ffmpeg)
        '-v', 'error', '-select_streams', 'v', '-count_frames', '-show_entries',
        'stream=codec_name,profile,pix_fmt,width,height,nb_read_frames', '-of', 'default=nw=1', out]).toString();
    console.log(probe.trim());
    console.log(`encoded ${N} frames at ${W}x${H} in ${secs.toFixed(1)}s (${(N / secs).toFixed(1)} fps) -> ${fs.statSync(out).size} bytes`);
    fs.unlinkSync(out);
})().catch(e => { console.error(e); process.exit(1); });
