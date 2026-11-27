// Only loaded in hidden, local export windows. The editor keeps its isolated preload.
const { ipcRenderer } = require('electron');
const { EncoderSession } = require('./encoder');
let encoder = null;
let cancelled = false;
ipcRenderer.on('worker:abort', async () => {
    cancelled = true;
    if (encoder) await encoder.abort();
    ipcRenderer.send('worker:aborted');
});
ipcRenderer.on('worker:run', async (_event, job) => {
    if (cancelled) return; // an abort already arrived: never spawn an ffmpeg
    try {
        encoder = new EncoderSession(job.encoder);
        ipcRenderer.send('worker:pid', encoder.proc.pid);
        await window.renderExportSegment(job, async data => {
            if (cancelled) throw new Error('cancelled');
            // Buffer shares the renderer's readback allocation; no frame crosses IPC.
            await encoder.writeFrame(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
        }, frame => ipcRenderer.send('worker:progress', frame));
        if (cancelled) throw new Error('cancelled');
        const result = await encoder.finish();
        if (result.code !== 0) throw new Error(result.stderr || 'Segment encoder failed');
        ipcRenderer.send('worker:done');
    } catch (error) {
        if (encoder) await encoder.abort();
        ipcRenderer.send('worker:error', error.message);
    }
});
