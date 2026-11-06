# Chromium/Brave release preparation — 2026-11-04

Run artefacts (screenshots, logs, raw proof.json) were removed on 2026-11-05 to save space; the numbers and conclusions in this README are the record.

**Not release accepted.** The local development path has prior browser
coverage, but the production installation and multiplayer path have not been
proved end to end. In particular RPC 76–78 menu selection/exit round trip
remains unverified in a real browser/server session. The present local fixture
has no menu command; no new wire format or public-server interaction was used.

`npm run build:prod` passed (including opensa `tsc -b`), with Vite's >500 kB
chunk warning. `dist/` was absent before the build; the generated output was
4.6 MiB on disk. The complete samp-web suite passed 741/741 and its typecheck
passed. The first sandboxed suite attempt failed because `tsx` could not listen
on its IPC socket (EPERM); the system-context rerun passed. Logs are retained.

A fresh muted Brave context loaded the production preview and reached the
**Choose game folder** prompt after selecting **Run San Andreas [local only]**.
CDP `Network.loadingFinished.encodedDataLength` total was 241,280 bytes through
that prompt; this is a local preview transfer for the shell only, not world or
full player download size. The preview and browser were owned and closed,
source/fixture hashes matched before and after, and no page/request errors were
recorded. `caffeinate -dimsu` assertions were recorded. Both screenshots were
personally inspected: the menu and folder prompt are legible; the prompt repeats
the own-files explanation. The local folder chooser, asset loading, multiplayer
connection and a complete cold gameplay launch were not exercised.

The development **Run Extended SA [local only]** option is not present in this
production menu; the production path requests the player's local GTA folder.
The production build's `.env` static URL is localhost on this machine, and a
real deployment must supply suitable configuration and a compatible browser to
UDP gateway. A gateway need not run on a fixed port or on the player's machine.
See [player guide](../../../README-PLAY.md).

## Passenger follow-up validation

After the passenger twin change, both typechecks and `build:prod` passed. The
samp-web suite recorded 740 passed, 0 failed, 1 skipped: the WebSocket join
integration skipped because local open.mp was unreachable. The earlier 741/741
run was before this change. `dist/` was again absent before the build and the
created output was removed. The production cold-shell screenshots above are
from the earlier build, not a full browser verification of this follow-up.

## Validation continuation, 2026-11-05

Both typechecks and `build:prod` completed successfully; the production build
again reported its large-chunk warning. `dist/` was absent before this build and
the generated directory was removed afterwards. The first full samp-web suite,
run concurrently with the build, had 740 passes and one failure: the driven
packet 200 test did not observe a vehicle sync. The isolated rerun passed
**741/741** with the local open.mp available. Both logs are retained; the rerun
does not establish the reason for the first failure.

The real production folder choice, cold world load and transfer size, compatible
gateway connection, and RPC 76–78 browser/server round trip remain unverified.
This is not release acceptance.

## Release-path audit, 2026-11-05 (read-only source audit; nothing new run)

A read-only audit (the subagent’s findings were spot-checked by me at the cited
lines: `canvas-host.tsx` hides the panel, `build:prod` sets
`OPENSA_DEBUGGER_HIDE=true`, `showDirectoryPicker` is called in
`dir-handle-store.ts`, `BRIDGE.md` “accepts any … target”) gives these facts:

- **The production build has no connection UI.** `canvas-host.tsx` renders the
  multiplayer panel only when `!__DEBUGGER_HIDE__`; `build:prod` hides it (and with
  it Server address, Connection settings, Connect and the chat input). In a
  release build a player can pick the folder but cannot enter a server. Connecting
  works only programmatically (`window.__opensaMp.mp.connect({…bridgeUrl})`).
  Whether a release UI should exist is an **owner decision, not taken here**.
- **Folder choice.** *Choose game folder* → `chooseFolder` → loader `prepare()` →
  `window.showDirectoryPicker({id:'opensa-game',mode:'read'})`; the handle is kept in
  IndexedDB (`opensa-loader`/`handles`/`gameDir`, per origin) and restored on a cold
  start if permission is still granted. Game data is read from disk each boot (no
  network, `cached:false`, no parsed-VFS cache); `gta3.img` is read lazily.
- **A real native dialog cannot be driven by Playwright**; the repo’s own e2e
  replaces `acquireDir` with a fake tree. Honest options: (A) headed Brave with a
  human choosing once, then automate the restore; (B) OS-level UI automation of the
  dialog (needs Accessibility permission, fragile); (C) an OPFS stand-in for
  `showDirectoryPicker` — useful for loader/performance but **must be reported as a
  simulated picker, never as “real folder choice”**.
- **Menu script is dev-path only** (`Run Extended SA`, chat input) — see the
  [menu dossier](../menu-roundtrip-2026-11-04/README.md); its pass is the dev path.
- **Stale statements fixed in [README-PLAY.md](../../../README-PLAY.md):** it told the
  reader to pick the dev-only item and to use the hidden panel in production, and
  implied network/caching for game data. The “bridge restricts targets” advice was
  also wrong: there is no allowlist in `samp-web/src/bridge/server.ts` (env
  `BRIDGE_PORT`/`BRIDGE_HOST` only). Older notes that mention `BRIDGE_ALLOW`/close
  code 4403 (public-join dossier) look outdated; not re-verified.

**Still unverified for the release:** real folder picker and restore, cold world
load and its time/transfer size from a real GTA folder, production connection and
RPC 76–78 through the release UI, headed (non-headless) WebGL.

## Final validation, 2026-11-05 (after all changes of the session)

Sequential, services stopped, no gate running, open.mp container up; logs in
final-2026-11-05/:

- `samp-web` `tsc --noEmit`: exit 0. `opensa-main` `tsc -b`: exit 0.
- Full samp-web suite (`npm test`): **741 pass / 0 fail / 0 skipped** (the earlier
  1-fail run was concurrent with a build; this one was alone).
- `npm run build:prod`: exit 0 (large-chunk warning as before); output 4740 KiB.
  `opensa-main/dist` did not exist before, so the created directory was removed.
- `npx vitest run packages/game apps/web`: 4779 pass / 5 fail. Four are the
  documented `gta-sa-world.adapter.integration` ENOENT cases; the fifth,
  `vehicle-models.test.ts` “excludes … specialized vehicle types”, is **pre-existing
  and not caused by this session**: `vehicle-kind.ts` (train support, modified 4 Nov)
  now maps `train` to a supported kind so `spawnableVehicleModels` returns `freight`
  while the stale test still expects `[]`. Whether the debug driving menu should list
  trains is part of the (deferred) train work; left unchanged.
- Release is still **not accepted** (see the audit above).


## Evening update, 2026-11-05 — connection UI in the release build

Owner decision: **the release needs a connection UI.** Done: `canvas-host.tsx` no longer
hides `MultiplayerPanel` behind `__DEBUGGER_HIDE__` (only the F2 authoring screens
Atmosphere/Camera/Graphics/ProcObj/Map stay hidden), and a `wss://` hint was added to
Connection settings. Evidence: 9 jsdom tests, full `apps/web/src/ui` 738/738, and a
browser gate on the dev server with `OPENSA_DEBUGGER_HIDE=true`
([dossier](../release-connect-ui-2026-11-05/README.md), attempt 2 `completed: true`,
7 frames inspected). **Not** run: the real `build:prod` bundle in a browser, a real
`wss://` gateway on an https page, the folder picker. Open findings: the F2 tip toast
overlaps the panel; F2 in release still offers Player/Vehicles/Time/Weather/Position.

Final validation after all evening changes (logs):
both typechecks clean; samp-web **741/741**; `build:prod` ok (4752 KiB, `dist/` removed);
`vitest packages/game apps/web` 4797/4802 — the same 4 ENOENT + stale `vehicle-models`
test. **Release is still not accepted.**
