# Release harness (Chromium/Brave, production preview) — 2026-11-05

Run artefacts (screenshots, logs, raw proof.json) were removed on 2026-11-05 to save space; the numbers and conclusions in this README are the record.

**Prepared, NOT run.** Verified only with `node --check` and negative runs without a browser
(refusal on missing env/preview/fixture/profile; deleting only its own profile). No browser,
service, docker or build was started. Game code and `opensa-main` were not changed. Claim results
only after a real run and a personal review of all screenshots.

Files: `common.cjs` (shared functions), `verify-real-folder-picker.cjs` (item 1), `measure-cold-load.cjs` (item 2),
`verify-release-roundtrip.cjs` (item 3), `verify-headed-webgl.cjs` (item 4).

## Common properties

- Brave is always **headed** (`headless:false`) and `--mute-audio`; it is launched by the script itself
  (`--remote-debugging-port`, connection via `chromium.connectOverCDP`), so the pid is its own; closing:
  `Browser.close` → SIGTERM → SIGKILL, the result in `proof.browserStop`.
- `ENGINE_PROOF_OUTPUT_DIR` is absolute and **does not exist** (otherwise a refusal). The lock `/tmp/samp-overnight.lock`
  is created with `wx` at startup and removed only by its own pid; refusal if either of the two lock files exists.
- Before/after — SHA-256 of `opensa-main/packages/{game,loaders}/src`, `apps/web/src`, `samp-web/src`,
  **`opensa-main/dist`** and the scripts themselves (item 3 also `derby.pwn/.amx`): any drift → `completed:false`.
  Source edits by other agents during a run will produce drift.
- The scripts **do not start** the preview: they check that `127.0.0.1:4174` answers, that it is not a dev server
  (no `/@vite/client`), and that the served `index.html` is byte-for-byte equal to `opensa-main/dist/index.html`. If `dist`
  is older than the sources — a refusal (`--allow-stale-dist` disables this; the fields `bytesRead` etc. will appear only after
  a rebuild with another agent's edits).
- The GTA directory is **read-only** (`stat`, `du -sk`, the browser's read-only handle). Nothing is written into it.
- The Brave profile is deleted **only** if it was created by this run in `os.tmpdir()`, is named `opensa-release-*`
  and contains the marker `.opensa-release-profile`. An explicit `--profile-dir` (persistent) is **never deleted**;
  an existing non-empty directory without the marker is refused; the profile cannot lie inside the GTA directory
  or contain it.
- Screenshots of every step, `proof.json` (`phases`, `errors`, `ignored`, `before/after/drift`, `pmset`).
  Every screenshot must be inspected personally. Look at the `FAILED:` messages in stderr first.

## Preparation (coordinator)

```sh
cd "/Users/roman/Downloads/SA webasm/opensa-main"
npm run build:prod                      # creates dist/ (after another agent's edits in use-asset-boot.ts/loaders!)
node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4174 --strictPort   # separate terminal
```

After all runs, `dist/` was deleted in past sessions — the coordinator decides. Brave is needed
(`/Applications/Brave Browser.app`), Node, and for item 3 also: the `omp-server` container (docker), the bridge
`cd samp-web && npm run bridge` (127.0.0.1:8765) and the **menu fixture** (below). The path to the GTA folder is `GTA_DIR`
(absolute, explicit, no default; for this machine it is probably
`/Users/roman/Downloads/SA webasm/GTA San Andreas`, but the scripts do not fill it in themselves).

## Run order (from the root `/Users/roman/Downloads/SA webasm`)

```sh
H=samp-web/docs/release-harness-2026-11-05
P=/Users/roman/Downloads/opensa-release-profile      # persistent profile; outside the repository and outside GTA_DIR
export GTA_DIR="/absolute/path/to/GTA San Andreas"   # models/gta3.img must exist

# 4. WebGL (the shortest, before the folder pick; its own temporary profile)
ENGINE_PROOF_OUTPUT_DIR="$PWD/$H/run-webgl" caffeinate -dimsu node $H/verify-headed-webgl.cjs

# 1. Real folder pick. Variant A (a human in the native dialog):
ENGINE_PROOF_OUTPUT_DIR="$PWD/$H/run-picker" caffeinate -dimsu \
  node $H/verify-real-folder-picker.cjs --mode=human --profile-dir="$P" --restart-check
#    Variant B (osascript; needs GTA_DIR and Accessibility, see below):
# ENGINE_PROOF_OUTPUT_DIR=... caffeinate -dimsu node $H/verify-real-folder-picker.cjs --mode=osascript --profile-dir="$P" --restart-check

# 2. Cold-load measurement from the saved handle of item 1 (1–3 runs; each is a new Brave process)
ENGINE_PROOF_OUTPUT_DIR="$PWD/$H/run-cold" caffeinate -dimsu \
  node $H/measure-cold-load.cjs --profile-dir="$P" --runs=1 --mode=human
#    To estimate the instrumentation overhead — a separate run with --instrument=off (another output dir).

# 3. Menu round trip (ONLY after installing the menu fixture, see below)
ENGINE_PROOF_OUTPUT_DIR="$PWD/$H/run-roundtrip" caffeinate -dimsu \
  node $H/verify-release-roundtrip.cjs --profile-dir="$P" --mode=human
```

Run **sequentially**, not in parallel with other browser gates. Common optional flags:
`--allow-stale-dist`, `--load-timeout-s=N` (default 1800), `--pick-timeout-s=N` (900 human / 240 osascript).

## 1. verify-real-folder-picker.cjs

Steps: Brave headed on `--profile-dir` (if not given — a temporary one, deleted, items 2/3 cannot use it) →
`http://127.0.0.1:4174/` → "Run San Andreas [local only]" (assert: there is no "Run Extended SA" in the menu, i.e. this is production) →
check `window.showDirectoryPicker` = native code → "Choose game folder" → native dialog →
IndexedDB `opensa-loader`/`handles`/`gameDir` → **page reload** → "Run San Andreas" again → the actual
restore outcome → (with `--restart-check`) a full Brave restart on the same profile and the same once more.

- **`--mode=human`**: the script prints an instruction and waits (progress by page state every 5 s). You: pick the GTA
  folder in the native dialog, confirm "Select/Open", then in Brave confirm "View files". Cancelling the dialog leaves
  the page on "Choose game folder" — press the button in the window again; the script waits until the timeout.
- **`--mode=osascript`**: after the click `native-pick.applescript` is launched (saved into the output): it activates Brave,
  checks that it is frontmost (otherwise it **types nothing**), waits for the native panel (sheet / second window), Cmd+Shift+G,
  enters `GTA_DIR` (passed as an argument, not pasted into the text), Return, presses the confirm button
  ("Select Folder/Select/Open/Choose"); then best-effort presses "View files"/"Allow this time" in the permission
  bubble. No deletions/saves. **Needed**: Accessibility for the process that `node` is launched from
  (System Settings → Privacy & Security → Accessibility; terminal/IDE) and Automation
  ("System Events", "Brave Browser"). On error the script leaves the window and keeps waiting for a human
  (`pickerKind: native-human-after-osascript-failure`). The real button names/AX hierarchy in this Brave version
  were **not verified** — the first run may require script fixes.
- Checks: `dbExists/storeExists/hasKey`, `instanceof FileSystemDirectoryHandle`, `.kind==='directory'`, `.name`
  (with `GTA_DIR` set equals its basename), `queryPermission({mode:'read'})==='granted'`, the size of `models/gta3.img`
  through the handle matches `stat`. Reading IndexedDB does not create the DB (`indexedDB.databases()` first).
- **`proof.pickerKind`**: `native-human` | `native-osascript` | `native-human-after-osascript-failure` |
  `none-restored-handle*` (the profile already had a handle — there was no new pick) | `none`. The phrase "real folder
  pick" is allowed only with a `pickerKind` with the prefix `native-` and `completed:true`
  (`proof.realFolderChoiceClaimAllowed`). Accompanying data: the wait time for the pick (`pick.waitForPickMs`),
  `nativeApiCheck`, `native-dialog.png` (a `screencapture` screenshot of the whole screen; needs Screen Recording, otherwise the frame
  shows only wallpaper — this is not an error).
- The reload/restart outcome is recorded as is in `proof.reload.outcome` / `proof.restart.outcome`:
  "loaded without a dialog" or "prompt shown, requestPermission needed". The expectation from the code (`dir-handle-store.ts`
  `restoreDir`): without a gesture the handle is used only if `queryPermission==='granted'`; for a tab reload this is
  usually so, after a browser restart Chromium usually returns `prompt` — **this is a hypothesis, the result will be
  a fact only after a run**. On requestPermission choose "Allow this time" (not "Allow on every visit") unless
  you want to change the measured behavior.
- Without `--wait-load` the first load does not wait for the end (the reload interrupts it); with `--wait-load` it waits for `warmup/playing`.

## 2. measure-cold-load.cjs

Requires a profile with a handle from item 1 (`--profile-dir`, must exist and have the marker) and `GTA_DIR`. Each run: a new
Brave process, HTTP cache disabled (CDP `Network.setCacheDisabled`, otherwise the shell transport would be 0), "Run San Andreas"
→ restore (or a pick/permission request by a human; then `run.measurementKind` honestly notes this and the time includes
the human's wait) → wait for the state **playing** = DOM `.sa-game.sa-fade-in` (boot phase `playing`, `onWorldReady`).
Other markers (the page's `performance.now()` marks, 50 ms polling): `menu, folderPrompt, loading` (`.sa-preloader`),
`gameMounted`, `warmup` (`.sa-game.sa-hidden`), `assetsApi` (`window.__opensaAssets` appeared),
`mpApi` (`window.__opensaMp.mp`), `error`, button clicks (`click:<text>`).

In `proof.json` → `runs[]` (units in the names `*_ms`, `*_bytes`, `*_kib`; the root `units`):

- `network`: CDP `encodedDataLength` in total and per stage (`atMilestones`: menu, `state:folder|loading|warmup|playing`,
  `assetsApi`), the list of requests; `resourceTiming` (`performance.getEntriesByType('resource')`);
  `navigationTiming`, `paint`.
- `derived_ms`: intervals between marks (null = the marker was not observed).
- `assets.snapshot` / `assets.inspect`: the whole `window.__opensaAssets.snapshot()` and a breakdown of the fields
  `bytesRead, filesRead, peakResidentBytes` and the `prepare/init/load*` timings; **if the fields are absent, this is
  recorded** (`missingExact`, `timingFieldsPresent`), the script does not fail. In the current `use-asset-boot.ts` the snapshot
  contains only `indexed, residency, totalPackedBytes, transfer`; `__opensaAssets` is created *after* the asset loading
  (before `LOADED`), so the `assetsApi` mark ≈ the end of asset loading.
- `diskProbe` (a measurement instrument, not a logic substitute; `--instrument=off` disables it): counters
  `getFileCalls, uniqueFilesOpened, readCalls, bytesRequested, largestRead, byMethod, firstReadAt/lastReadAt`
  via wrappers over `FileSystemFileHandle.getFile`, `Blob.slice/arrayBuffer/text/bytes/stream`, `FileReader.readAs*`,
  which call the original unchanged and count only Blobs obtained from `getFile()`.
- Memory: `samples[]` every 5 s (`performance.memory` with `--enable-precise-memory-info`, CDP `Runtime.getHeapUsage`,
  RSS of the browser process tree via `ps`), `sampledPeaks` (the maximum of the sample — not the true peak),
  `cdp.performanceMetrics`, `cdp.domCounters` (`Memory.getDOMCounters`), `cdp.heapUsage`.
- `gta.gta3Img_bytes`, `gta.installDir_du_sk` (`du -sk`, KiB blocks).
- Measurements only: the script draws no "fast/slow" conclusions. Success (`completed`) = every run reached
  `playing`, with no page errors and no drift.

Limitations: worker requests and `createImageBitmap`/`createObjectURL` are not included in the counters; the macOS file cache is
not flushed (it needs `sudo purge`, not used) — a true "cold disk" only on the first run after
a reboot; on repeated runs a repeated permission prompt (human) is possible unless "Allow on every visit" was chosen.

## 3. verify-release-roundtrip.cjs

Precondition — **the active fixture = the menu fixture** (`derby.pwn` SHA `02c8a57b…dfca1`, `derby.amx` `c5996c7c…e32ba`;
checked together with `fixture/compiled.json` and `compile.log`). Currently v6 is active (`ccd0d426…`/`39693c4b…`). Installation
and rollback — as in `menu-roundtrip-2026-11-04/install-logs/` (performed by the coordinator; **changes the live server**):

```sh
cd "/Users/roman/Downloads/SA webasm"
F=samp-web/docs/menu-roundtrip-2026-11-04/fixture
cp $F/derby-menu-proposed.pwn omp-server/gamemodes/derby.pwn && cp $F/derby-menu-proposed.amx omp-server/gamemodes/derby.amx
shasum -a 256 omp-server/gamemodes/derby.pwn omp-server/gamemodes/derby.amx && docker restart omp-server
# after the run — roll back to v6 (the same SHA as in sha-before.txt):
cp $F/derby-v6-before.pwn omp-server/gamemodes/derby.pwn && cp $F/derby-v6-before.amx omp-server/gamemodes/derby.amx
shasum -a 256 omp-server/gamemodes/derby.pwn omp-server/gamemodes/derby.amx && docker restart omp-server
```

Preflight also: `docker ps` (`omp-server` Up), the bridge on 8765, the preview. Then: production menu → folder (restore or
`--mode`) → **playing** → the panel: Server address `127.0.0.1:7777`, **Connection settings → Bridge URL
`ws://127.0.0.1:8765`**, Nickname `RelNNNNNN`, Connect, SPAWN — through the UI only (the script has no call to the connect API
`window.__opensaMp`; check: `grep -n "mp\.connect" verify-release-roundtrip.cjs` is empty). `window.__opensaMp`
is used as in the dev gate: reading (`session()`, `menuOf()`, `onMenu`) and the cleanup disconnect in `finally` after trying to
press "Disconnect" in the UI. Then `/menuproof` (3 rows, row 1 disabled, cells First/One…), ArrowDown (skipping
disabled) + Enter → `[menu-proof] selected row=2`; shown again → Escape → `exited`; `/menuproof` + `/menuhide` →
`server hide`; the F2 check (the authors' screens hidden, the game ones remain); `docker logs --since <startedAt> omp-server`
(read-only) → exactly one `selected`, one `exited`, `hide … result=1`. The asserts are copied from
`verify-menu-browser.cjs` (the original was not changed). The only expected socket is the UI-entered
`ws://127.0.0.1:8765/?target=…` (the preview has no ws of its own).

## 4. verify-headed-webgl.cjs

A fresh temporary profile, headed; production menu → "Run San Andreas" → the "Choose game folder" screen (the **button is not
pressed**, for 3 s it is checked that the page stayed on it). Then: WebGL2 and WebGL1 — `VERSION`, `VENDOR/RENDERER`
(masked) and `WEBGL_debug_renderer_info` (unmasked), `MAX_TEXTURE_SIZE` and ~15 more limits, `contextAttributes`, extensions,
a `failIfMajorPerformanceCaveat` context, clear+readPixels; CDP `SystemInfo.getInfo` (browser target: GPU devices,
driver, `featureStatus`, `auxAttributes`); `chrome://gpu` (screenshot + text, best effort); `Local State →
hardware_acceleration_mode` after stopping. **Failure flag** `softwareRenderingFlag` (and `completed:false`): the renderer/
vendor/device matches `swiftshader|software|llvmpipe|softpipe|microsoft basic render|apple software renderer`,
WebGL2 is not created, a hardware-only context is not created, or `featureStatus` for webgl contains
software/disabled/unavailable. The launch arguments must not contain GPU/headless flags (assert). This is a check for
"at least somewhat hardware" WebGL on the main screen, not of game frame performance.

## What is NOT verified / risks

- None of this was run: the selectors of the native macOS/Brave panels (osascript), the accessibility of the permission bubble
  through Accessibility, the behavior of `connectOverCDP` with this Brave version, the real texts of the native dialog — hypotheses.
- The native dialog and the permission bubble are not visible in CDP page screenshots; hence `screencapture` (best effort).
- The real restore behavior after reload/restart, disk read time and volume, memory peak — unknown until a run.
- Not checked: `wss://` on an https page, public servers, sound (Brave is always muted), game frame/FPS.
- The timestamps come from 50 ms polling; on a busy thread they lag. Worker traffic is not included in CDP/disk-probe.
- For items 2/3 the phrase "through a real folder pick" refers to item 1 (the profile); items 2/3 themselves use the saved handle
  and show in `proof.pickerKind` / `folderFlow` whether there was a new pick.

## Scripted production round trip, 2026-11-06 (no human, headless)

`verify-production-roundtrip-scripted.cjs` (Playwright, stock Brave 156 headless, `--mute-audio`, fallback folder chooser): `build:prod` served from `dist/`, the real GTA
folder (1690 files) picked, `CLICK TO PLAY` after **2.2-2.7 s** (OS file cache warm, so this is not a cold-disk figure), JS heap 159-214 MB; then, through the UI, the gateway container
(`samp-web-gateway`) relayed to the local derby fixture: `classSelection` -> `spawned`, the desert derby scene with HUD, radar and the player's car rendered (screenshots inspected), no console errors.
Not covered: headed run, the browser's own "upload N files" dialog, native picker (Chrome/Edge), bytes read from disk, a truly cold cache, menu 76-78 in the production build.
