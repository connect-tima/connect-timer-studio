# Session notes

## IN PROGRESS (branch `electron-app`, uncommitted, 2026-11-26)
- Desktop app: `npm install` then `npm start`. Electron wrapper in `electron/`; export streams raw RGBA frames to native ffmpeg (ffmpeg-static) and writes the file directly. Web version unchanged (falls back to ffmpeg.wasm when `window.nativeExport` is absent).
- Verified: `npm run test:export` (4K ProRes 4444 encoder check); real-app 4K export of a 20 s timer (600 frames, ~69 s, ~8.7 fps) with `TIMER_STUDIO_SELFTEST=<out.mov> npx electron .`; short audio is padded to video length.
- Gemini (agy) independent review done; fixes applied (audio -map/-t, partial-file cleanup, IPC validation, UI locked during export, quit-during-export abort).
- Added "Back up templates & fonts" / "Restore from backup" (web + desktop share via a JSON file; they keep separate browser storage).
- Electron binary download got stuck extracting via npm; fixed by extracting the zip manually into `node_modules/electron/dist` and writing `path.txt`. If `npm install` is redone: `electron_config_cache=.electron-cache`.
- NOT done: Windows installer (electron-builder), speed work (readback + IPC at 4K is the likely bottleneck), background panel feature, not yet tried with a real audio file in the UI, not yet clicked through the UI by hand.
- Folder still at `Projects\_archive\connect-timer-studio`; moving it to `Projects\` needs a session not running inside it.
