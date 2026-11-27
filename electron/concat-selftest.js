// Real ffmpeg checks without Electron. Renderer equivalence still requires the app benchmark.
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { EncoderSession, ffmpegPath, frameRanges, concatArgs } = require('./encoder');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'timer-concat-test-'));
const opts = { width: 320, height: 180, fps: 30, totalFrames: 600, transparent: true };
const ffmpeg = args => execFileSync(ffmpegPath(), args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
const hashes = file => ffmpeg(['-v', 'error', '-i', file, '-map', '0:v:0', '-f', 'framemd5', '-'])
    .toString().split(/\r?\n/).filter(line => line && !line.startsWith('#'));

async function encode(file, start, end) {
    const session = new EncoderSession({ ...opts, totalFrames: end - start, outPath: file });
    try {
        for (let i = start; i < end; i++) {
            const frame = Buffer.alloc(opts.width * opts.height * 4);
            for (let y = 0; y < opts.height; y++) for (let x = 0; x < opts.width; x++) {
                const offset = (y * opts.width + x) * 4;
                frame[offset] = (x + i) % 256;
                frame[offset + 1] = (y * 3 + i) % 256;
                frame[offset + 2] = i % 256;
                frame[offset + 3] = (x + y + i) % 256;
            }
            await session.writeFrame(frame);
        }
        const result = await session.finish();
        assert.equal(result.code, 0, result.stderr);
    } catch (error) { await session.abort(); throw error; }
}

(async () => {
    const whole = path.join(temp, 'whole.mov');
    await encode(whole, 0, opts.totalFrames);
    const ranges = frameRanges(opts.totalFrames, 6);
    // Limit this test's CPU load; the coordinator tests cover concurrent workers.
    for (let i = 0; i < ranges.length; i++) await encode(path.join(temp, `seg_${i}.mov`), ranges[i].start, ranges[i].end);
    const listPath = path.join(temp, 'list.txt');
    fs.writeFileSync(listPath, ranges.map((_, i) => `file 'seg_${i}.mov'`).join('\n'));
    const joined = path.join(temp, 'joined.mov');
    ffmpeg(concatArgs({ ...opts, listPath, outPath: joined }));
    const reference = hashes(whole);
    assert.equal(reference.length, 600);
    assert.deepEqual(hashes(joined), reference);
    console.log('PASS: 600 synthetic frames, six ProRes segments, exact decoded framemd5 match');

    const audioPath = path.join(temp, 'short.wav');
    ffmpeg(['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.2', audioPath]);
    const withAudio = path.join(temp, 'audio.mov');
    ffmpeg(concatArgs({ ...opts, listPath, audioPath, outPath: withAudio }));
    assert.deepEqual(hashes(withAudio), reference);
    const audio = ffmpeg(['-v', 'error', '-i', withAudio, '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 's16le', '-']);
    assert.ok(Math.abs(audio.length / 96000 - 20) < 0.05, 'Audio must pad to the 20-second video duration');
    console.log('PASS: short audio pads to 20 seconds; mux preserves all frame hashes');

    const cancelled = path.join(temp, 'cancel.mov');
    const session = new EncoderSession({ ...opts, outPath: cancelled });
    await session.writeFrame(Buffer.alloc(opts.width * opts.height * 4));
    await session.abort();
    assert.equal(session.exited, true);
    assert.equal(fs.existsSync(cancelled), false);
    assert.throws(() => new EncoderSession({ ...opts, outPath: path.join(temp, 'bad.mov'), audioPath: path.join(temp, 'missing.wav') }), /Audio file not found/);
    console.log('PASS: real encoder abort closes its process and removes partial output; bad audio rejected');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
    fs.rmSync(temp, { recursive: true }); // Only this script's unique scratch directory.
});
