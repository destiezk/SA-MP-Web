# Connect UI in release — 2026-11-05

Run artefacts (screenshots, logs, raw proof.json) were removed on 2026-11-05 to save space; the numbers and conclusions in this README are the record.

**Status: code and unit tests exist; the browser gate is prepared but was NOT run.**

## What changed

- `opensa-main/apps/web/src/ui/canvas-host.tsx`: `<MultiplayerPanel>` is no longer wrapped
  in `!__DEBUGGER_HIDE__`. The panel is entirely user-facing (Server address, Nickname,
  Connect/Disconnect, status, Connection settings, the chat line); it has no debug elements.
  Class selection/SPAWN, the 76–78 menus and dialogs did not depend on the flag before either.
  Only the authors' F2 debugger screens remain hidden in release
  (`debug/debug-overlay.tsx`: Atmosphere, Camera, Graphics, ProcObj, Map).
- `opensa-main/apps/web/src/ui/mp/connection-settings-panel.tsx`: a hint was added under the
  Bridge URL field (an https page requires `wss://`; `ws://127.0.0.1:8765` is reachable
  only on this computer). The `wss://` check on https was already in `validateConnection`.
- `opensa-main/apps/web/src/ui/mp/release-connect-ui.test.ts`: negative tests (the flag does not
  gate the panel/connection modules, the F2 screens stay behind the flag, chat and Disconnect
  are absent offline, extended fields are collapsed) and positive ones (fields are visible with
  `__DEBUGGER_HIDE__ = true`, entering the gateway address and the hint, chat online; dev unchanged).
- Wire, netcode and connection were not changed.

## Gate: `verify-release-connect-ui.cjs`

Scenario: dev server with the release flag → "Run Extended SA [local only]" → Server
address / Nickname / Connect are visible → Connection settings (Bridge URL + the `wss://` hint) →
negative: `localhost:nope` is rejected by the interface, no socket to the gateway was opened → entering
`127.0.0.1:7777`, `ws://127.0.0.1:8765`, a nickname and Connect **through the UI only** (no
`__opensaMp.mp.connect`) → SPAWN → `session === 'spawned'` (read only) → `/weather 0` in the
chat line → the server's reply in the chat and in `docker logs omp-server`
(`[cmd] /weather 0`, `[weather] <nick> set weather 0`) → F2: Player/Vehicles/Time/
Weather/Position are present, Atmosphere/Camera/Graphics/ProcObj/Map are not. The socket must go to the
entered `ws://127.0.0.1:8765` (Playwright `websocket` event).

The flag in dev: `vite.config.ts` reads `process.env.OPENSA_DEBUGGER_HIDE` and puts it into
`define`; in dev mode vite executes `define` through `/@vite/env` (the global
`globalThis.__DEBUGGER_HIDE__`). The gate checks this twice: `/@vite/env` contains
`"__DEBUGGER_HIDE__": true` and the page sees `true`. A dev server started without the flag is
rejected by the gate.

### Services and command (run by the coordinator; in separate terminals, from the project root)

```sh
docker start omp-server                                   # if not running (fixture v6)
cd opensa-main && npm run serve:static                    # game archives
cd opensa-main && OPENSA_DEBUGGER_HIDE=true npm run dev   # do NOT reuse a dev server without the flag; port 5173
cd samp-web && npm run bridge                             # 127.0.0.1:8765

ENGINE_PROOF_OUTPUT_DIR="$PWD/samp-web/docs/release-connect-ui-2026-11-05/attempt-1" \
  caffeinate -dimsu node samp-web/docs/release-connect-ui-2026-11-05/verify-release-connect-ui.cjs
```

`OPENSA_URL` changes the dev server address (default `http://localhost:5173`). The gate: Brave
headless with `--mute-audio`, a fresh `ENGINE_PROOF_OUTPUT_DIR`, SHA-256 of the sources
(`opensa-main/packages/game/src`, `opensa-main/apps/web/src`, `samp-web/src`, fixture) before and
after, `proof.json`, `server-oracle.log`, 7 screenshots (+`failure.png`); it closes only its own
browser; it creates the `/tmp/samp-overnight.lock` lock itself and removes only its own. It refuses
to run if the lock already exists. Any source edit during the run produces `drift` and a failure.

Caveats: this is a dev server with the release flag, not `build:prod`. The production bundle, picking a
folder through the OS dialog and "Run San Andreas [local only]" are not checked by this gate.
Every screenshot must be inspected personally.

## Result, 2026-11-05 (coordinator; dev server with the release flag)

Run on `OPENSA_DEBUGGER_HIDE=true npm run dev` (the flag was confirmed in `/@vite/env`
before the run), muted Brave, `caffeinate -dimsu`, fixture v6 unchanged, local bridge
+ open.mp. **This is the release *flag* on the dev server, not `build:prod` output.**

- attempt-1: steps 1–3 passed; failed on the negative step
  because the harness counted *all* websockets, including Vite’s own client socket
  `ws://localhost:5173/?token=…` — a harness defect, not a client defect.
- attempt-2 (assertion narrowed to “no socket other than the
  dev server’s own”, still `deepEqual([])`): `completed: true`, no page errors.
  Evidence: panel with Server address / Nickname / Connect visible, no chat line before
  connecting; Connection settings show transport, Bridge URL, `wss://` hint; `localhost:nope`
  is refused with “Enter a server as IPv4:port …” and no bridge socket opens; connect and
  spawn entirely through the UI (the only bridge socket is the UI-entered
  `ws://127.0.0.1:8765/?target=127.0.0.1%3A7777`); chat line `/weather 0` acknowledged by
  the server (`[cmd] /weather 0`, `[weather] … set weather 0`); F2 lists only Player,
  Vehicles, Time, Weather, Position.
- All seven screenshots personally inspected. Findings (not fixed):
  1. After connecting, the “Press F2 to open the debug menu — spawn a car, teleport…”
     **toast overlaps the multiplayer panel** (hides the Disconnect/status area). Cosmetic
     but visible in a release.
  2. That same toast advertises F2; **F2 in release still offers local Vehicles /
     Position / Time / Weather screens** (spawn a car, teleport). Whether those belong in
     a multiplayer release is an owner decision.
  3. The first frames after spawn show the “Loading area…” placeholder terrain.

**Still unverified:** real `build:prod` output with this UI, a real `wss://` gateway on an
https page, the folder picker, headed rendering.
