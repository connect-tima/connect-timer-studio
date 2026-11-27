# Session notes

## Parallel export worktree (branch `parallel-export`, uncommitted, 2026-11-26)
- ProRes exports of 120+ frames use up to six hidden, isolated local renderers. Each pipes its own readback buffer directly to ffmpeg; segments join with video stream copy and final audio padding/mux. Progress aggregates frames with fps/ETA. Cancel/failure/quit stop owned work and remove scratch/partial output. MP4 and short exports keep the single path.
- Workers block remote requests. Uploaded fonts travel in the snapshot; an already loaded web font forces single export to preserve appearance. This includes the default Montserrat when loaded from Google. No background-panel or backup/restore changes.
- This PC reports 32 logical cores: default N=6. `TIMER_STUDIO_EXPORT_WORKERS=1` forces the comparison path. Selftest prints overall fps; `TIMER_STUDIO_SELFTEST_MODE=cancel` / `failure` exercise app cancellation / injected worker failure.
- Verified: 60-frame real 4K encoder/decode check (~65 fps, encoder only); six coordinator/policy tests; real ffmpeg 600-frame synthetic single-vs-six-segment framemd5 equality; short-audio padding to 20 seconds with unchanged video hashes; actual encoder abort/process exit/partial cleanup and missing-audio rejection. Independent agent review found no verified issues.
- Real Electron benchmark blocked here: `TIMER_STUDIO_SELFTEST=<worktree>/parallel-benchmark.mov npx --no-install electron .` exits 1 immediately, without logs or output. Baseline supplied by Tim: ~54 s / 600 frames (~11.1 fps). After speed, 4x target, actual renderer 600-frame identity, and real hidden-worker cancel/failure process cleanup remain UNVERIFIED. Mock coordinator cleanup and native encoder cleanup passed; no Electron/ffmpeg processes or timer-export scratch dirs remained after checks.
- Follow-up outside sandbox: run single (`TIMER_STUDIO_EXPORT_WORKERS=1`) and default app selftests, compare decoded `framemd5` for exactly 600 frames; run both selftest modes and inspect owned processes/scratch/output. `node_modules` is a gitignored junction to the main checkout. No commit or push made.

## IN PROGRESS (branch `electron-app`, uncommitted, 2026-11-26)
- Desktop app: `npm install` then `npm start`. Electron wrapper in `electron/`; export streams raw RGBA frames to native ffmpeg (ffmpeg-static) and writes the file directly. Web version unchanged (falls back to ffmpeg.wasm when `window.nativeExport` is absent).
- Verified: `npm run test:export` (4K ProRes 4444 encoder check); real-app 4K export of a 20 s timer (600 frames, ~69 s, ~8.7 fps) with `TIMER_STUDIO_SELFTEST=<out.mov> npx electron .`; short audio is padded to video length.
- Gemini (agy) independent review done; fixes applied (audio -map/-t, partial-file cleanup, IPC validation, UI locked during export, quit-during-export abort).
- Added "Back up templates & fonts" / "Restore from backup" (web + desktop share via a JSON file; they keep separate browser storage).
- Electron binary download got stuck extracting via npm; fixed by extracting the zip manually into `node_modules/electron/dist` and writing `path.txt`. If `npm install` is redone: `electron_config_cache=.electron-cache`.
- NOT done: Windows installer (electron-builder), speed work (readback + IPC at 4K is the likely bottleneck), background panel feature, not yet tried with a real audio file in the UI, not yet clicked through the UI by hand.
- Folder still at `Projects\_archive\connect-timer-studio`; moving it to `Projects\` needs a session not running inside it.
