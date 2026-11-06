# CODE_GUIDE — a guide to the code

State as of **2026-11-05**. A practical document: where things live, the rules for writing code,
how to add an RPC / packet / effect / fixture command, and how tests and evidence are organised.
How the system is built as a whole — [ARCHITECTURE.md](ARCHITECTURE.md); per-feature acceptance status —
[STATUS.md](STATUS.md) (along with the next steps); rules for agent work
and shared services — [HANDOFF.md](../HANDOFF.md).

Paths in backticks are relative to the workspace root `/Users/roman/Downloads/SA webasm`.
Markdown links are relative to this file.

> This document was written only by reading code and documents: no tests, browser or services
> were run. The numbers (file sizes, test counts) are as of the date above and will drift.

---

## 1. Quick start for an agent

1. Read [HANDOFF.md](../HANDOFF.md) (rules and priorities); then the 2026-11-05 recheck record in [VERIFICATION.md](VERIFICATION.md) section 8.
2. For the network part — [CONNECT_FLOW.md](CONNECT_FLOW.md), [RAKNET_NOTES.md](RAKNET_NOTES.md),
   [BRIDGE.md](BRIDGE.md); for the server — [SERVER.md](SERVER.md); how to run everything —
   [RUNNING.md](RUNNING.md); how behaviour is verified — [VERIFICATION.md](VERIFICATION.md).
3. For the engine — [opensa-main/docs/architecture.md](../../opensa-main/docs/architecture.md) and
   [opensa-main/CLAUDE.md](../../opensa-main/CLAUDE.md).
4. Before editing `canvas-host.tsx` — section [7](#7-hot-files); before launching anything shared —
   section [8](#8-harness-and-browser-verification).
5. Minimal diffs, strict TypeScript, do not refactor "while you're at it", no `git init`.
   Detailed reports go into the dated evidence directories, and into HANDOFF/STATUS —
   only short updates.

---

## 2. Directory map

### 2.1. `samp-web/`

| Path | Purpose |
|---|---|
| `samp-web/README.md`, `samp-web/HANDOFF.md` | Entry: running and rules. |
| `samp-web/docs/` | Specification, status, plan, dossiers. The `<topic>-YYYY-MM-DD/` directories are append-only (see section [10](#10-where-to-find-evidence)). |
| `samp-web/src/` | All source code of the network layer (details below). Included in `tsconfig.json` (`"include": ["src"]`). |
| `samp-web/scripts/` | Proof scripts and browser gates (`verify-*.cjs`, `*-proof.ts`), their `*.test.cjs`/`*.test.ts`, `generate-animation-index.mjs`. Invoked via `npm run proof:*`. |
| `samp-web/packages/game/src/textdraws/` | Unused: six empty directories named like files (a copy artefact), outside `tsconfig.json` and `npm test` (see [ARCHITECTURE, section 11](ARCHITECTURE.md#11-discrepancies-between-sources), item 8). Do not add code here. |
| `samp-web/package.json`, `samp-web/package-lock.json` | Dependencies (`ws`, `node-datachannel`, `tsx`, `typescript`); do not touch the lockfile. |

#### `samp-web/src/netcode/` — wire codecs (frozen)

| File | Description line |
|---|---|
| `bitstream.ts` | `BitStream`: MSB-first bits, little-endian scalars, `WriteCompressed`, huffman strings, compressed vec3/quat. |
| `ids.ts` | `RPC`, `PACKET`, `OrderingChannel`, `RakNetPacketId`, pool sizes (`*_POOL_SIZE`, `MAX_*`). |
| `common.ts` | `NetCodec<T>`, common types and enumerations (`ObjectMaterialType`, `SurfingType` …). |
| `core.ts` | Players, weapons, chat, damage, `PlayerInit`, sync packets 200–212 (client→server `decode`). |
| `vehicle.ts` | Vehicles: `StreamInVehicle`, `VehicleParams`, damage, tuning, trailers. |
| `object.ts`, `actor.ts`, `class.ts`, `checkpoint.ts`, `gangzone.ts`, `menu.ts`, `textdraw.ts`, `pickup.ts`, `dialog.ts`, `textlabel.ts`, `custommodels.ts`, `console.ts` | The remaining open.mp `Shared/NetCode/*.hpp` headers, 1:1. |
| `index.ts` | The registry `allCodecs`, `byRpcId`/`byPacketId`, `rpcCodec`/`packetCodec`, helpers `encodeRpc`/`decodeRpc`/`decodeUserPacket`/`encodePacket`. |

#### `samp-web/src/mp-sync/` — server→client sync parsers

`incoming-foot.ts` (207), `incoming-vehicle.ts` (200), `incoming-passenger.ts` (211),
`incoming-aim.ts` (203), `incoming-bullet.ts` (206), `incoming-unoccupied.ts` (209),
`incoming-trailer.ts` (210) — each with a `*.test.ts`; the golden bytes come from the codec's `encode`.

#### `samp-web/src/raknet/` — RakNet 3.x

| File | Description line |
|---|---|
| `protocol.ts` | Datagram/message codec, obfuscation, handshake messages, split plan, ACK ranges. |
| `client.ts` | `RakNetClient`: handshake, reliability/ordering/split, keepalive, timeouts. |
| `tables.ts` | Auto-generated tables of the fork (obfuscation key, auth table). Do not edit by hand. |
| `transport.ts` | The `Transport` interface. |
| `udp-transport.ts`, `websocket-transport.ts`, `webrtc-transport.ts`, `message-port-transport.ts` | UDP (Node), WS to the bridge, WebRTC DataChannel, a port between the main thread and the worker. |
| `bridge-url.ts` | `bridgeTransportUrl`, `createSignalRoom`. |
| `query.ts` | SA-MP query (`i p c r o x`). |
| `connect-webrtc.ts`, `client-wire-fixture.ts` | Node WebRTC diagnostics; test datagram assembly. |

#### `samp-web/src/client/` — session

| File | Description line |
|---|---|
| `samp-session.ts` | `SampSession` (5386 lines): states, `handleRpc`/`handlePacket`, `encode*Sync`, outgoing loops, pools, `onX` subscriptions. |
| `session-events.ts` | M5-10 event types (game text, sound, camera, kill feed, animations, vehicle events, actor events, reports). |
| `raknet-wire.ts` | `RakNetClient → SampWire`. |
| `port-rate-loop.ts` | A loop independent of timer throttling (`MessageChannel`). |
| `cp1251.ts` | Text encodings (`auto`, `windows-1251`, `windows-1252`). |
| `client-check.ts` | RPC 103: parsing the call and an honest answer. |
| `weapon-slots.ts` | Packet 204 as a patch of 13 slots. |
| `auth-table.ts` | The challenge/response table of `ID_AUTH_KEY` (`AUTH_TABLE`). |
| `connect.ts`, `connect-ws.ts` | Node diagnostics over UDP / via the bridge (`npm run connect`, `connect:ws`). |
| `combat-proof.ts`, `weapon-sync-proof.ts`, `m6-cyrillic-fixtures.ts` | Libraries for proof scripts and tests. |

#### `samp-web/src/worker/` — worker and facade

`protocol.ts` (messages + guard), `samp-worker.ts` (host), `samp-client.ts` (the
`SampWorkerClient` facade), `actor-coalescer.ts`, `delivery-lag.ts`, `close-classification.ts`,
`cached-input-neutralization.ts`.

#### `samp-web/src/bridge/` — gateway

`server.ts` (relay + CLI), `access.ts` (access policy), `gateway-config.ts` (`BRIDGE_*`),
`signal.ts` (signal rooms + client), `webrtc-relay.ts` (WebRTC ⇄ UDP responder).

### 2.2. `opensa-main/`

| Path | Purpose |
|---|---|
| `opensa-main/apps/web/src/` | The application: `main.tsx`, `game-config.tsx` (catalogue of games and loaders), `ui/` (see below). |
| `opensa-main/apps/web/src/ui/canvas-host.tsx` | **Game composition** (7332 lines). See section [7](#7-hot-files). |
| `opensa-main/apps/web/src/ui/mp/` | Connection panel, settings validator (`connection-settings.ts`), `use-mp-connect.ts`, nametag, twin lifecycle (`vehicle-twin-lifecycle.ts`, `vehicle-twin-yaw.ts`), `browser-stubs/`. |
| `opensa-main/apps/web/src/ui/hud/`, `radar/`, `menu/`, `shell/`, `debug/`, `controls/` | HUD and panels (dialog, scoreboard, kill feed, game text), radar, menu, loading shell, F2 debugger, touch controls. |
| `opensa-main/apps/viewer/` | Standalone viewers; not part of the SA-MP path. |
| `opensa-main/packages/game/src/plugins/mp/` | **The MP plugin**: see below. |
| `opensa-main/packages/game/src/{core,ecs,physics,character,vehicle,weapons,effects,server-world,world-markers,textdraws,radar,streaming,time,weather,zones,audio,input,adapters,mods,events,diagnostics,interfaces,player-attachments}/` | The engine by domain. |
| `opensa-main/packages/renderware/src/` | Parsers (`parsers/`), archives (`archive/`), map (`map/`), three assembly (`three/`), collisions (`collision/`). |
| `opensa-main/packages/loaders/src/` | `asset-fetch-loader/` (dev), `asset-local-loader/` (production, File System Access). |
| `opensa-main/packages/vfs/src/`, `packages/game-build/src/` | VFS, splitting into chunks. |
| `opensa-main/scripts/` | `build-game.ts`, `import-gta.ts`, `serve-static.ts`, `test-fixtures.ts`, asset probe scripts. |
| `opensa-main/static/games/` | Built game archives (`original-0.2.0`, `original-extend-0.2.0`); **do not touch**. |
| `opensa-main/game-src/` | The user's GTA source files (`original`, `original-extend`); **do not touch**. |
| `opensa-main/e2e/`, `opensa-main/playwright.config.ts` | The Playwright line (loaders, shell, viewers). |
| `opensa-main/tests/custom/` | Committed test fixtures (mods, hand-picked models). `tests/original/` (Rockstar assets) is **absent** from the tree. |
| `opensa-main/docs/` | `architecture.md`, `development/` (build-flags, scripts, test-coverage, e2e), `features/`, `plans/`. |

#### `opensa-main/packages/game/src/plugins/mp/` — by group

| Group | Files |
|---|---|
| Connection | `mp-connection.ts` (the network facade for the game, auto-reconnect, pagehide), `mp-health.ts`, `text-loss-notice.ts` |
| World | `mp-world.ts` (`MpWorld`), `mp.plugin.ts` (`MpPlugin.update` → `world.tick`), `pending-updates.ts`, `interpolation.ts` (`SnapshotBuffer`) |
| Remote entities | `remote-player.ts`, `remote-ped-rig.ts`, `ped-rig-factory.ts`, `ped-skins.ts`, `remote-vehicle.ts`, `remote-vehicle-collision.ts`, `remote-vehicle-lights.ts`, `remote-train-chain.ts`, `actors.ts` |
| Local sync | `local-player-sync.ts` (keys and axes), `local-weapon-task-sync.ts`, `local-scripted-animation.ts`, `local-ped-appearance.ts`, `parachute-sync.ts`, `spawn-placement.ts`, `teleport-guard.ts`, `world-bounds.ts` |
| Combat and vehicles | `vehicle-combat.ts`, `vehicle-combat-history.ts`, `vehicle-occupant-death.ts`, `victim-melee-watcher.ts`, `victim-hit-history.ts`, `ped-hit-zones.ts`, `weapon-skill-profiles.ts`, `vehicle-damage-status.ts`, `vehicle-tuning-controller.ts` |
| Server scripted effects | `script-effects.ts`, `server-sounds.ts`, `audio-stream.ts`, `camera-script.ts`, `game-text.ts`, `chat-bubble.ts`, `kill-feed.ts`, `dialog-ui.ts`, `scoreboard.ts`, `class-select.ts`, `spectate-mode.ts`, `explosion-rules.ts`, `drunk-level.ts` |
| Animations | `animation-index.ts`, `animation-index-data.ts` (**generated**), `animation-library-*.ts`, `local-library-clips.ts`, `special-action-animations.ts` |
| Test golden data | `ped-golden-fixture.ts`, `ped-golden-matrix.expected.ts` |

### 2.3. Everything else

| Path | Purpose |
|---|---|
| `omp-server/gamemodes/derby.pwn`, `derby.amx` | The fixture mode (3198 lines); `/…` commands for gates. |
| `omp-server/config.json` | Server config (`main_scripts: ["derby 1"]`, RCON `dev123`). |
| `README-PLAY.md` | User instructions for running. |

---

## 3. Conventions

### 3.1. From `opensa-main/CLAUDE.md` and `CONTRIBUTING.md`

* Production-grade code, small focused files, comments only where necessary,
  explicitness over magic, minimal diffs, do not format unrelated code, reuse
  existing utilities, do not refactor other people's code unless directly asked, split large files.
* **TypeScript strict**, no `any`, explicit types on the public API, `type` preferred over `interface`,
  discriminated unions, `readonly` where possible, minimal generics.
* React: function components and hooks only; no components inside components; API logic outside
  JSX; avoid inline styles where possible.
* Do not analyse or change `node_modules`, `dist`, `build`, `coverage`, `*.generated.ts`,
  lockfiles; do not hand-edit generated code.
* Economy: run only the affected tests; if one test file changed, run that one alone.
* Commits follow Conventional Commits (commitlint); before a PR — `npm run lint`, `npm test`, and if needed
  `npm run e2e`; every code change comes with tests in the same PR.

### 3.2. How tooling enforces it (`opensa-main/eslint.config.ts`)

kebab-case file and folder names in `apps/` and `packages/`; a ban on default export; `consistent-type-imports`;
an explicit function return type (warn); cognitive complexity ≤ 20; `no-console` (the only
diagnostic sink is a subscription to the `log` event in `canvas-host.tsx`, with a local `eslint-disable`; in `scripts/`
the rule is off); sorting (`perfectionist`: imports, object keys, class
members); prettier (`singleQuote`, `trailingComma: all`, `printWidth: 120`); the
`game → renderware` boundary only through `adapters`/`mods`.

In practice the code has many `interface`s (≈ 744 against ≈ 268 `type`), although CLAUDE.md asks for `type`:
in new code follow CLAUDE.md; in old code, do not rename for uniformity.

### 3.3. Test structure: negative-first

* Negative cases come first, then positive ones, in **separate `describe` blocks**, with the blocks separated by a blank
  line; names are descriptive; tests are deterministic.
* Template:

  ```ts
  describe('formatValue', () => {
    describe('negative cases', () => {
      it('throws when value is invalid', () => {});
    });

    describe('positive cases', () => {
      it('returns formatted value', () => {});
    });
  });
  ```

* In `opensa-main` most tests are laid out this way (≈ 418 of ≈ 472 `*.test.ts` files). `samp-web`
  uses `node:test` (`test`/`describe`/`it`, `node:assert/strict`); the "negative first" principle is
  applied, but the `describe('negative cases')` structure is present only in some files — in new tests
  follow the full form.
* For proof scripts (`*.cjs`) negative predicates also come first (the `verify-*.test.cjs` convention).

### 3.4. `samp-web` specifics

* ESM (`"type": "module"`), `module: NodeNext`: **local imports are written with a `.js` suffix**
  (`import … from "./samp-session.js"`); types — `import type`.
* There is no single formatter or linter (`package.json` has only `tsc` and `tsx`): follow the style of the neighbouring
  file (in `client`/`worker`/`netcode` — double quotes, in `raknet`/`bridge` — single quotes).
* From `opensa-main` the network code is imported as `@samp-web/<path without src>` (`@samp-web/client/samp-session.js`).
  Do not import node-only modules from there that are absent from `browser-stubs/` (`dns`, `dgram`) on
  a path reachable from the browser build.
* Do not invent the wire format: field/order/size come from `open.mp-master/` (`Shared/NetCode/*.hpp`),
  the RakNet fork or `SA-MP-main/`, with a file-and-line quote in a comment. A test that encodes and
  decodes with the same codec is not wire evidence.
* Quaternions on the session API are renderer form only; the conversion is at the session boundary
  ([ARCHITECTURE, 4.3](ARCHITECTURE.md#43-the-quaternion-rule)).

### 3.5. Tagged comments

`[JUDGEMENT]` (a decision without native evidence), `[native]`/`[EXE]` (confirmed by exe bytes),
`[DATA]` (from game data, e.g. `effects.fxp`), `[INF]` (an inference from indirect data). Details are in
section [9](#9-rules-for-native-claims).

---

## 4. Recipes

### 4.1. A new incoming RPC (server → client)

The chain passes through **six** layers; at each step there is a sample — `RPC.SendGameText` (RPC 73):
find it by the word `gameText` in each of the files below.

| # | Step | File (sample) |
|---|---|---|
| 0 | Make sure the codec exists: all 178 structures are ported in `netcode/`; find it by `RPC.<Name>` in `ids.ts`. A `decode` is needed: if the C++ structure has no `read`/client form, the body is read by hand (like `decodeSCMEvent`, `decodeShowActor`). **Do not edit `netcode/`** — missing behaviour is written in `client/`. | `samp-web/src/netcode/ids.ts`, `core.ts` |
| 1 | The event type — in `session-events.ts` (or next to a similar type in `samp-session.ts`). The payload format is the codec's decoded form without renaming. | `samp-web/src/client/session-events.ts` |
| 2 | Decode and emit: a new `case RPC.<Name>:` branch in `SampSession.handleRpc`; a callback-array field, an `onX(cb): () => void` method, a private `emitX`. Take pool-size limits from `ids.ts`; an invalid body → `this.log.push(... FAILED)` and `return`, not an exception. If the state has a lifecycle (stream, reset on RPC 40 `PlayerClose`, reconnect) — zero it in `resetScriptEffects` / `resetMenus`-like places. | `samp-web/src/client/samp-session.ts` |
| 3 | Worker: the subscription `s.onX((payload) => post({ type: "event", name: "x", payload }))`. | `samp-web/src/worker/samp-worker.ts` |
| 4 | Protocol: add a variant `{ type: "event"; name: "x"; payload: XEvent }` to `WorkerToMainMessage`. If the event must be visible in a mirrored snapshot (a pool) — a signature (`playersSignature`-like) and a post on change. | `samp-web/src/worker/protocol.ts` |
| 5 | Facade: `private readonly xCbs = new Set<…>()`, `onX`, a `case "x":` branch in the event dispatcher; if needed a mirror in the pool and a reset in `poolsReset`. | `samp-web/src/worker/samp-client.ts` |
| 6 | Game side: a `Set` + `onX` in `MpConnection`, fan-out in `connectViaWorker` (`worker.onX`) **and** a binding to `SampSession` on the direct path (the `offs.push(session.onX(cb))` block). If you forget one of the two branches, you will break either the browser or Node/tests. | `opensa-main/packages/game/src/plugins/mp/mp-connection.ts` |
| 7 | Consumer: pure logic — in `opensa-main/packages/game/src/plugins/mp/` (or a domain directory), wiring — `mp.onX(...)` in `canvas-host.tsx`. | `opensa-main/apps/web/src/ui/canvas-host.tsx` |

Tests (in this order, negative first):

* session: a new file `samp-web/src/client/samp-session-<topic>.test.ts` modelled on
  `samp-session-menu.test.ts` (`MockWire` feeds `incomingRpc(id, body)`, the body is built by the codec
  `encode`; it checks emission, rejection of a short/broken body, and state reset);
* worker: samples `samp-web/src/worker/samp-client.test.ts` and `samp-web/src/worker/menu-worker-host.test.ts`
  (the host receives a session event → `post`, the facade → callback);
* game: `opensa-main/packages/game/src/plugins/mp/mp-connection.test.ts` and the consumer's test.

Check: the body bytes are confirmed by an open.mp/SA-MP source (not only by your own `encode`),
`npm run typecheck` in `samp-web`, `npx tsc -b` in `opensa-main`.

### 4.2. A new outgoing packet or RPC (client → server)

| # | Step | File |
|---|---|---|
| 1 | The state/request type (`Local…State`, a report) and an encoder `encodeXxx(state): Uint8Array` next to `encodeFootSync` — **the order and sizes of the fields mirror the codec's `decode`** (what the server reads). For an RPC — the body via `BitStream`, sent with `this.wire.sendRpc(RPC.X, body)` (like `sendPickUp`). Quaternions — via `toWireQuat`. | `samp-web/src/client/samp-session.ts` |
| 2 | A `SampSession` method: `setXState(...)` (state cache + `restartSyncLoop()` on a mode change) or a one-shot `sendX(...)`. If it is a **main** packet, add it to `sendSyncPass` with a priority and account for `neutralizeCachedInput` (otherwise input sticks when focus is lost). If it is an additional one (like 209/210) — next to the main one. Gates: `state === "spawned"`, `inputAvailable`. | `samp-web/src/client/samp-session.ts`, `samp-web/src/worker/cached-input-neutralization.ts` |
| 3 | A main → worker message: a variant in `MainToWorkerMessage`, **a branch in `isMainToWorkerMessage`** (without it the message is dropped as invalid), and if needed `inputRevision` (`InputPublication`). | `samp-web/src/worker/protocol.ts` |
| 4 | Worker: `case "x": session?.sendX(message…)`. | `samp-web/src/worker/samp-worker.ts` |
| 5 | Facade: a method `postMessage({ type: "x", …, inputRevision: this.inputRevision })`. | `samp-web/src/worker/samp-client.ts` |
| 6 | `MpConnection`: a method with two branches (`this.worker?` / `this.session?`), like `sendBulletSync`. | `opensa-main/packages/game/src/plugins/mp/mp-connection.ts` |
| 7 | A call from the game: state assembly and `mp.sendX/setX…` in `canvas-host.tsx` (or in a testable helper in `plugins/mp/`, like `driverControls` in `local-player-sync.ts`). | `opensa-main/apps/web/src/ui/canvas-host.tsx` |

Tests: the encoder — golden bytes confirmed by the codec decoder **from `netcode/`** (`PlayerXCodec.decode`
must read your bytes) — this is the only meaningful "oracle" inside the repository itself; the wire field
is additionally checked against the C++ source. A gate check (before spawn — no-op, with `inputAvailable=false` —
neutralisation). For a sync packet — a priority test in `sendSyncPass`. In the browser it is accepted only by
a real gate (see [HANDOFF, Acceptance rules](../HANDOFF.md#acceptance-rules)).

### 4.3. A new effect or system in the game engine

Paths without a prefix are relative to `opensa-main/packages/game/src/`; `apps/…` — from `opensa-main/`.

Principle: **pure rules separate from three.js**, then a thin drawing class, then wiring.

1. **Rules** (no three, no DOM): `opensa-main/packages/game/src/<domain>/<name>-rules.ts` (or
   `-plan.ts`) — constants with native sources, decision functions. Samples —
   `weapons/gunfire-plan.ts`, `effects/weapon-fire-rules.ts`, `vehicle/train-derail.ts`.
   All constants: either native evidence (`[native]`/`[EXE]`/`[DATA]` with VA and SHA-256),
   or `[JUDGEMENT]` — see section [9](#9-rules-for-native-claims).
2. **Drawing**: a `…Fx` class with `update(delta)`, `setEnabled`, `stats()`, `dispose()`; resources (geometry,
   materials) are created once and released; no per-frame allocations. Samples — `weapons/gunfire-fx.ts`,
   `weapons/muzzle-flash-fx.ts`, `effects/weapon-attached-fx.ts`.
3. **Hooking up**:
   * for per-frame logic — `game.addSystem({ name: '…', update(delta) {…} })` (registration order =
     execution order; `fixedUpdate(step)` is for physics); a system with long-lived state is a class
     `implements System` in a domain directory (samples — `PhysicsSystem`, `VehiclePhysicsSystem`);
   * for something embedded in the render pipeline (a pass, light, background) — a `Plugin`
     (`install/update/resize/dispose`, `game.addPlugin`), samples — `plugins/*.plugin.ts`.
4. **Registration in `canvas-host.tsx`**: next to related systems (weapons — near `gunfire-fx`;
   vehicles — near `mp-driving`); disable via `game.getConfig().graphics.effects.enabled` if the effect
   is cosmetic.
5. **Input data from the network**: subscribe to the corresponding event (`mp.onX`) — if there is no event,
   go through recipe 4.1 first.
6. **Diagnostics**: if the gate needs counters — `window.__opensa<Name>` in `canvas-host.tsx` (this is an internal
   contract of the harnesses: do not remove existing ones, add new ones following the sample).
7. **Tests**: `*.test.ts` alongside (vitest); for rules — a full boundary matrix; for code with three —
   the logic extracted into pure functions (GL glue is excluded from coverage, see `vitest.config.ts`).
8. **Verification**: `npx tsc -b`, `npx vitest run <your file>`; for engine code — `npm run build:prod`
   (then delete `dist/`), see [HANDOFF](../HANDOFF.md#acceptance-rules). Acceptance — only by a browser gate
   with real input and reviewed screenshots.

An example of a finished effect with evidence and a list of `[JUDGEMENT]`s:
[weapon-area-ammo-2026-11-05](weapon-area-ammo-2026-11-05/README.md) (§7–8).

### 4.4. A new server command in the fixture (`derby.pwn`)

**The fixture must not be changed without the owner's explicit approval**, with before/after hashes (HANDOFF, section
Frozen). The working order (commands and the table of known temporary fixtures — [RUNNING.md](RUNNING.md) §3.1, rules —
[VERIFICATION.md](VERIFICATION.md) §3), using
[menu-roundtrip-2026-11-04](menu-roundtrip-2026-11-04/README.md) and
[vehicle-lights-evidence-2026-11-05](vehicle-lights-evidence-2026-11-05/README.md) as examples:

1. **Take the baseline**: `shasum -a 256 omp-server/gamemodes/derby.pwn omp-server/gamemodes/derby.amx omp-server/config.json`.
   As of 2026-11-05 "fixture v6" is active: `derby.pwn` `ccd0d426…cf65`, `derby.amx` `39693c4b…b927`,
   `config.json` `972b949d…`. Copy v6 whole into the dossier directory (`fixture/derby-v6-before.*`).
2. **Propose the change** as a copy: `fixture/derby-<name>-proposed.pwn` + `fixture/<name>.patch` (purely
   additive). Commands are branches of the chain `public OnPlayerCommandText(playerid, cmdtext[])`
   (≈ lines 471–2816): `else if(strcmp("/name", cmdtext, true) == 0) { … }` — **before** the final `else`
   ("Unknown command"); for arguments — `strcmp("/name ", cmdtext, true, N) == 0` and **strict input
   validation** (length, characters, range), like `/gproof`. Add a line to the "Available commands" list.
3. **Oracle**: print any server observation with `printf("[name] key=%d …")`: the gate reads `docker logs
   omp-server`. Every command is already logged as `[cmd] <text>`. Do not change the format of existing lines —
   gate checks depend on them.
4. **Compile into a separate temporary file**, without installing and without restarting
   (`prepare-compile.py` sample — `menu-roundtrip-2026-11-04/prepare-compile.py`): the script checks the v6 SHA,
   copies the proposal to `gamemodes/<name>-temp.pwn`, runs
   `docker exec omp-server sh -c 'cd /opt/open.mp && LD_LIBRARY_PATH=/opt/open.mp/qawno ./qawno/pawncc gamemodes/<name>-temp.pwn -i./qawno/include -ogamemodes/<name>-temp.amx'`,
   saves `compile.log` and `compiled.json` with hashes. On a compiler error — **do not install and do not
   restart** (a failed `pawncc` may delete the `.amx`).
5. **Install and restart** — only after approval: swap the `derby.pwn/.amx` pair, record the
   SHA before/after, restart the container. On this machine `docker restart` may leave dead
   port proxies: it is more reliable to do `docker stop` + `docker start` in turn and check the SA-MP INFO query from the host.
6. **Restore**: after the gate, put v6 back byte for byte (the same two SHAs), restart again, save the
   logs (`install-logs/`).
7. Exclusivity: the shared server has one run owner; lock `/tmp/samp-overnight.lock`, no
   parallel clients and no live-join tests.

A new command without a client part usually also needs a harness (`samp-web/scripts/verify-*.cjs`) that calls it
through the UI chat; the client itself knows nothing about commands.

---

## 5. Tests

### 5.1. Runners and commands

| Project | Runner | Command (from the project directory) | Notes |
|---|---|---|---|
| `samp-web` | `node:test` via `tsx` | `npm test` = `tsx --test src/**/*.test.ts` | 64 files `src/<dir>/*.test.ts`; the shell expands `**` as `*`, so `npm test` picks up tests **exactly at depth `src/<dir>/`** — a deeper path will not run. One file: `npx tsx --test src/client/samp-session-menu.test.ts`. |
| `samp-web` | TypeScript | `npm run typecheck` (`tsc --noEmit`) | strict, `NodeNext`. |
| `samp-web` | `node --test` | `node --test scripts/verify-<name>-*.test.cjs`; `npx tsx --test scripts/datagram-impairment.test.ts` | Tests of harness predicates (not part of `npm test`). Tests inside dossiers: `node --test docs/<dossier>/*.test.cjs`. |
| `samp-web` | proof scripts | `npm run proof:*` | Require running services. Read the feature's dossier for the description and run order. |
| `opensa-main` | `vitest` | `npx vitest run <file>`; `npm test` = `vitest run` (everything) | `node` environment, `include` only `*.test.ts` (in `apps/web`, `packages`, `tools/*`, `scripts`). The `@samp-web` alias is enabled: MP-layer tests execute the real `samp-web` code. |
| `opensa-main` | TypeScript | `npx tsc -b` (in `build` — `tsc -b && vite build`); `npm run lint` = `tsc --noEmit` + `eslint .` | Before a PR. |
| `opensa-main` | build | `npm run build:prod` | Then delete `dist/`. |
| `opensa-main` | Playwright | `npm run e2e` | Needs built archives and `npm run viewer:assets`; a separate line, not part of `npm test`. |

### 5.2. What fails because `tests/original` is missing (ENOENT)

Some tests read real Rockstar assets from `opensa-main/tests/original/`: the directory is
gitignored and is generated by `npm run test:fixtures` from a clean unmodified copy of
GTA in `opensa-main/game-src/non-modified/`. In this environment it is absent (only `game-src/original*` exists,
and `tests/` has only `custom/`), therefore:

* `opensa-main/packages/game/src/adapters/gta-sa-world.adapter.integration.test.ts` has **4 known ENOENT cases**
  (in the slice `vitest run packages/game apps/web packages/loaders` these are the "4 failed");
* in a wider run (`packages apps`) the tests of `opensa-main/packages/renderware/**` are added (parsers, three builders,
  etc.): the summary of the later 2026-11-05 run is **54 failed, all 54 are ENOENT `tests/original/*`**, the rest is green
  (`5728 passed, 47 skipped`).

These failures are **not a regression**. When working on code, check against the list: new failures where the message has no
`ENOENT … tests/original` are yours. Do not "fix" them by creating dummy files in `tests/original/`
(those are Rockstar assets and are not distributed). Sources of the numbers: the 2026-11-05 recheck (the report was removed; see [VERIFICATION.md](VERIFICATION.md) section 8),
[opensa-main/docs/development/test-coverage.md](../../opensa-main/docs/development/test-coverage.md).

Other conditional `samp-web` tests: `src/client/connect-ws.test.ts` is a live end-to-end against
`127.0.0.1:7777` and **skips itself if the server is unavailable**; in `gateway-access.test.ts` some checks
(`wss://`) need `openssl` and are skipped otherwise; the WebRTC test needs `node-datachannel`. One
network case depends on the ICMP behaviour of the environment (per earlier `ENGINE_READINESS` notes, a removed historical report no longer in the repository).

### 5.3. Baseline numbers

HANDOFF has no single current "baseline" (it has 739/739 and 725 in different places). The latest run records:
`samp-web` 828/828 and `opensa-main` game+web+loaders 5107/5112 (4 ENOENT + 1 skipped), both from the 2026-11-05 recheck (logs removed);
the extended `packages apps` — 5728 passed / 54 failed (ENOENT) / 47 skipped (later run on 2026-11-05, after the trains/planes/weapon-effects work). After changes
compare with the latest report, not with this page.

### 5.4. Rules for tests

* Determinism: no real time/network/randomness; clocks, transports, `Worker`, channel are
  injectable (`createWorkerHost(post, deps)`, `loopSeams`, `createWorker`, `createMessageChannel`).
* For wire code — golden bytes from C++ or the codec's `encode`; for binary assets — only real
  fixtures from `tests/custom/`.
* Do not run the whole suite for a small change (the CLAUDE.md economy rule).
* Do not run live tests against the shared server alongside a browser gate.

---

## 6. What not to change without a reason

| What | Why | How to act |
|---|---|---|
| `samp-web/src/netcode/` | **Frozen**: byte-verified codecs (golden vectors from real C++). | Change a codec only with C++ evidence and agreement; missing behaviour is written in `client/`/`mp-sync/`. |
| `samp-web/src/mp-sync/` | Server-form parsers verified by oracle tests; a mistake here distorts all remote players. At the owner's direction — same as `netcode`. (HANDOFF has no explicit freeze — see [ARCHITECTURE, section 11](ARCHITECTURE.md#11-discrepancies-between-sources), item 11.) | Change only for a proven divergence from C++ and together with tests. |
| Game archives and assets: `opensa-main/static/games/**`, `opensa-main/game-src/**`, manifests (`manifest.json`), built ZIPs | User/Rockstar data and hashed packages; reproducibility is mandatory. | Do not rebuild or rewrite them as part of an ordinary task; `npm run import:gta` — only on direct instruction. |
| Lockfiles and dependencies: `samp-web/package-lock.json`, `opensa-main/package-lock.json`, `node_modules/` | Do not reinstall "for tidiness". | Do not change; a new dependency is a separate owner decision. |
| Server fixture: `omp-server/gamemodes/derby.pwn|.amx`, `omp-server/config.json` | Every gate is tied to hashes. | See recipe 4.4: only with the owner's approval and before/after hashes. |
| Generated files: `samp-web/src/raknet/tables.ts`, `opensa-main/packages/game/src/plugins/mp/animation-index-data.ts` (generator `samp-web/scripts/generate-animation-index.mjs`, `--check` mode), `ped-golden-matrix.expected.ts` ("do not regenerate to make a failure go away") | Generated/recorded against a reference. | Fix the generator/source and regenerate; do not "fit" expected matrices. |
| Dated dossiers `docs/<topic>-YYYY-MM-DD/**` | Append-only evidence (proof.json, screenshots, source snapshots). | Append new attempts alongside; do not edit what exists. |
| `GTA San Andreas/gta_sa.exe`, `reference-samp-source/`, `open.mp-master/`, `SA-MP-main/`, `gta-reversed-master/` | References. | Read-only; **never run** the exe, read bytes. |
| Shared services (vite :5173, assets :3001, bridge :8765, `omp-server`) | May be in use in parallel. | Do not restart without a reason; before starting, look at processes and `/tmp/samp-overnight.lock`. |

---

## 7. Hot files

| File | Lines | Why "hot" |
|---|---|---|
| `opensa-main/apps/web/src/ui/canvas-host.tsx` | 7332 | A monolithic composition of the whole game. |
| `samp-web/src/client/samp-session.ts` | 5386 | The whole SA-MP session in one class. |
| `samp-web/src/netcode/core.ts` | 2203 | Frozen (codecs). |
| `opensa-main/packages/game/src/physics/physics-world.ts` | 1764 | The entire Rapier world. |
| `opensa-main/packages/game/src/plugins/mp/mp-connection.ts` | 1589 | The network facade for the game; event changes go in a pair with `samp-client.ts`. |
| `opensa-main/packages/game/src/vehicle/enter-vehicle.system.ts` | 1353 | Entering and driving all vehicle kinds. |
| `samp-web/src/worker/samp-client.ts` | 1332 | The mirror and event dispatcher of the worker. |
| `samp-web/src/raknet/client.ts` | 1131 | RakNet reliability; a small mistake = dropped sessions. |

### `canvas-host.tsx`: what it is and the editing rules

The file exports the React component `CanvasHost` and one huge function `bootstrap(...)`
(≈ lines 1006–7297), inside which the whole game is assembled **in a closure**: `Game`, the adapter, physics,
character, `MpConnection` (`const mp = new MpConnection()`), `MpWorld`, dozens of `game.addSystem({ name: … })`,
network event handlers, and dozens of diagnostic hooks `window.__opensa*`. States
(`mpTwin`, `localRail`, `mpHealth`, …) are local variables of this closure.

Rules:

1. **A minimal patch.** Do not move code between sections, do not rename variables, do not format
   neighbouring code. New logic goes **into a separate module** (`opensa-main/apps/web/src/ui/<domain>/…` or `opensa-main/packages/game/src/…`) with
   tests; only a few lines of wiring stay in `canvas-host.tsx`. Any new piece that can be
   tested without WebGL/DOM must live outside the file.
2. **One writer.** Parallel agents only with non-overlapping files. If another agent is editing the file,
   propose a patch description in the dossier with exact `old` texts (each must occur once)
   and verification instructions; the coordinator applies it (this is how the
   [trains](trains-2026-11-05/README.md) and [planes](planes-2026-11-05/README.md) wiring reached `canvas-host.tsx`; those hunks are applied
   there and the patch files were removed). Line numbers in a patch are
   only a guide.
3. **Anchor on text, not on a line number.** Lines shift with every edit.
4. **Sources must not be changed during a browser gate**: the gate hashes the sources before/after and declares
   `drift` (the run is unusable). A code agent editing `canvas-host.tsx` polls the lock
   `/tmp/samp-overnight.lock` before every save.
5. **Do not add new `useEffect`/React state for game logic**: game logic lives in systems
   (`game.addSystem`), React is for UI panels.
6. **Do not remove diagnostic hooks** (gates depend on them); new ones get the `__opensa` prefix.
7. Verification after an edit: `npx tsc -b` in `opensa-main`, the affected vitest files, `npm run build:prod`
   (+ delete `dist/`); behaviour — only by a gate.

### `samp-session.ts`

Add one RPC/packet at a time, repeating the nearest neighbouring `case`; do not reorder existing branches (the order
in `sendSyncPass` is part of the protocol); do not change the semantics of existing events. Extract new large subsystems
into a separate file alongside (like `client-check.ts`, `weapon-slots.ts`, `port-rate-loop.ts`).

---

## 8. Harness and browser verification

In brief. The full principles, gate infrastructure, the catalogue of active harnesses and the analysis of failures are in
[VERIFICATION.md](VERIFICATION.md); the rules for shared services are in
[HANDOFF, Shared services and proof discipline](../HANDOFF.md#shared-services-and-proof-discipline):

* Gameplay acceptance = real input, independent native server getters/callbacks, real geometry,
  **reviewed** screenshots, closing your own browsers. Synthetic events, debug setters and
  unit tests are not acceptance.
* One owner of the shared server: lock `/tmp/samp-overnight.lock` (exclusive), sequential runs.
* Gate browsers are launched with `--mute-audio` (the user hears the sound), a fresh context, `caffeinate -dimsu`,
  HMR off (`vite.config.ts`: `server.hmr: false`).
* Pawn: first a successful compile, then a restart (recipe 4.4).
* Active harness directories with examples of checks: [moving-driveby-2026-11-03](moving-driveby-2026-11-03/README.md),
  [steering-driveby-2026-11-05](steering-driveby-2026-11-05/README.md),
  [vehicle-lights-evidence-2026-11-05](vehicle-lights-evidence-2026-11-05/README.md),
  [menu-roundtrip-2026-11-04](menu-roundtrip-2026-11-04/README.md),
  [release-harness-2026-11-05](release-harness-2026-11-05/README.md),
  [release-connect-ui-2026-11-05](release-connect-ui-2026-11-05/README.md).
* Release build: `npm run build:prod` sets `OPENSA_NO_VIEWERS=true` and `OPENSA_DEBUGGER_HIDE=true`
  (F2 and the viewer pages are removed; the connection panel is shown); details — `opensa-main/docs/development/build-flags.md`.

---

## 9. Rules for native claims

Any statement of the form "this is what the original client/exe does" must be **either proven by bytes** or
explicitly marked as our own decision.

### 9.1. Tags

| Tag | Meaning |
|---|---|
| `[native]` / `[EXE]` | Confirmed by raw bytes of `gta_sa.exe` (VA range + SHA-256), read as bytes, **not executed**. |
| `[DATA]` | Taken from game data (for example `effects.fxp`, `.dat`), not from exe code. |
| `[INF]` | An inference from indirect data (state what exactly was inferred and from what). |
| `[JUDGEMENT]` | The implementer's decision without native evidence: a value, threshold, limit, "looks like". It must be visible in the code (a comment) and in the report; it is not passed off as native. In READINESS text it appears as `(JUDGEMENT)`, in code — `[JUDGEMENT]`. |

Forbidden: inventing melee/projectile/animation values, silently substituting "reasonable" defaults.
No evidence — put `[JUDGEMENT]` and list such places in the report.

### 9.2. How to document native evidence

1. **Identify the exe**: the SHA-256 of the whole file. The reference `GTA San Andreas/gta_sa.exe` (GTA SA 1.0 US):
   `a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26`, 14 383 616 bytes.
2. **Range**: the start and end VA (`[0x6f8c41, 0x6f8e25)`), the function name from gta-reversed (`CTrain::ProcessControl`),
   the number of raw bytes, the **SHA-256 of exactly those bytes**.
3. **File offset**: for the `.text` section — `offset = VA − 0x400C00`. For other sections (for example data
   `0x8A7068`, `0x8D4944`) the offset is determined **from the PE section table** — do not apply the `.text` formula to
   them; state how you found it.
4. **Read bytes, do not execute**: `python3 -I` (isolated mode) + `open(path, "rb")`, disassembly
   (`objdump -d`, cross-checking with gta-reversed) — from the file. A sample script —
   `samp-web/docs/weapon-effects-evidence-2026-10-30/evidence/pin-native-ranges.py`:

   ```python
   blob = data[a - 0x400C00:b - 0x400C00]          # .text: raw = VA - 0x400C00
   sha256 = hashlib.sha256(blob).hexdigest()        # hash of exactly the range
   ```

5. **Constants from data** (a float at an address): the VA, the raw bytes (`0000803f` = 1.0), the SHA-256 of those bytes.
6. **Re-verification**: an independent recomputation of all ranges and hashes by another agent/coordinator
   (example: "Independent re-verification" in
   [vehicle-lights-evidence-2026-11-05](vehicle-lights-evidence-2026-11-05/README.md)).
7. **A comment in the code** contains the VA, range, SHA-256 (or a link to a dossier with them), and the tag. Samples:
   `vehicle/train-chain.ts`, `vehicle/train-derail.ts`, `weapons/gunfire-plan.ts`.

Network part: wire facts are confirmed by **open.mp / RakNet fork / SA-MP sources** (file:line), not by
your own codec; values from the user's `samp.dll` — with the file's SHA-256 and the record offset
(sample — the header of `animation-index-data.ts`).

### 9.3. Checklist

* Every number in native logic has a tag and a source.
* For every `[JUDGEMENT]` it is clear what exactly is not proven.
* Conclusions of the form "it works in the browser" are confirmed by a gate, not only by a unit test.

---

## 10. Where to find evidence

Evidence lives in `samp-web/docs/<topic>-YYYY-MM-DD/` (README = the summary, next to it — `proof.json`,
screenshots, logs, source snapshots). Old historical reports that were kept in `docs/archive/` have been removed
from the repository for good; only directories that exist under `samp-web/docs/` are linked below.

### 10.1. Key directories

| Topic | Directory |
|---|---|
| Moving drive-by (3 clients, passenger/driver, attempts 7–37) | [moving-driveby-2026-11-03](moving-driveby-2026-11-03/README.md) |
| Steering and free-aim from a vehicle | [steering-driveby-2026-11-05](steering-driveby-2026-11-05/README.md) |
| Headlights (RPC 106, broken lamps) | [vehicle-lights-evidence-2026-11-05](vehicle-lights-evidence-2026-11-05/README.md) |
| Server menu (RPC 76–78) | [menu-roundtrip-2026-11-04](menu-roundtrip-2026-11-04/README.md) |
| Harness for release (folder, cold load, round trip) | [release-harness-2026-11-05](release-harness-2026-11-05/README.md) |
| Connection UI in release | [release-connect-ui-2026-11-05](release-connect-ui-2026-11-05/README.md) |
| Trains | [trains-2026-11-05](trains-2026-11-05/README.md) |
| Planes | [planes-2026-11-05](planes-2026-11-05/README.md) |
| Weapons: AREA_EFFECT, smoke, flash, casings | [weapon-area-ammo-2026-11-05](weapon-area-ammo-2026-11-05/README.md) |
| Gateway hardening | [gateway-hardening-2026-11-05](gateway-hardening-2026-11-05/README.md) |
| Production local loader (coverage) | [local-loader-coverage-2026-11-05](local-loader-coverage-2026-11-05/README.md) |
| Final re-verifications | [VERIFICATION.md](VERIFICATION.md) section 8 (the report and logs were removed) |

### 10.2. Other dossiers present in `samp-web/docs/`

Older dated dossiers that are still in the directory (each has a `README.md`; `m6/` has none and is named only):

| Topic | Dossiers |
|---|---|
| Vehicles: copy yield, local-twin damage, seat desync | [vehicle-copy-yield-2026-10-29](HISTORY.md#vehicle-copy-yield-2026-10-29), [local-twin-damage-2026-10-31](HISTORY.md#local-twin-damage-2026-10-31), [seat-desync-fresh-server-2026-11-02](HISTORY.md#seat-desync-fresh-server-2026-11-02) |
| Trains (native tables) | [train-track-2026-11-03](train-track-2026-11-03/README.md) |
| Planes, trailers, quads | [trailers-planes-2026-10-30](trailers-planes-2026-10-30/README.md), [aircraft-quads-2026-10-30](NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30) |
| Melee | [melee-evidence-2026-10-23](NATIVE_EVIDENCE.md#melee-evidence-2026-10-23), [melee-first-slice-2026-10-24](HISTORY.md#melee-first-slice-2026-10-24), [melee-native-2026-10-27](NATIVE_EVIDENCE.md#melee-native-2026-10-27), [melee-victim-native-2026-10-27](NATIVE_EVIDENCE.md#melee-victim-native-2026-10-27), [melee-reactions-native-2026-10-28](NATIVE_EVIDENCE.md#melee-reactions-native-2026-10-28), [melee-animid-2026-10-29](HISTORY.md#melee-animid-2026-10-29) |
| Weapons and effects | [weapon-effects-evidence-2026-10-30](NATIVE_EVIDENCE.md#weapon-effects-evidence-2026-10-30), [held-parachute-2026-10-30](NATIVE_EVIDENCE.md#held-parachute-2026-10-30), [explosions-sound-2026-10-30](NATIVE_EVIDENCE.md#explosions-sound-2026-10-30) |
| Public servers and long play | [public-join-browser-2026-10-23](HISTORY.md#public-join-browser-2026-10-23), [uif-play-2026-11-01](HISTORY.md#uif-play-2026-11-01), [wan-gunplay-2026-10-28](HISTORY.md#wan-gunplay-2026-10-28) |
| Connection, session, reliability | [session-liveness-2026-10-30](HISTORY.md#session-liveness-2026-10-30), [wtls-connection-lost-2026-10-30](HISTORY.md#wtls-connection-lost-2026-10-30), [clientcheck-2026-10-28](HISTORY.md#clientcheck-2026-10-28), [reload-zombie-2026-10-30](HISTORY.md#reload-zombie-2026-10-30) |
| Text and UI | [native-fonts-2026-10-23](NATIVE_EVIDENCE.md#native-fonts-2026-10-23), [chat-dialog-colors-2026-10-21](chat-dialog-colors-2026-10-21/README.md), [nametag-native-2026-10-29](NATIVE_EVIDENCE.md#nametag-native-2026-10-29) |
| Night brightness | [night-brightness-native-2026-10-30](NATIVE_EVIDENCE.md#night-brightness-native-2026-10-30) |
| Assets | [asset-package-prep-2026-10-23](asset-package-prep-2026-10-23/README.md), [asset-apply-2026-10-30](asset-apply-2026-10-30/README.md) |
| Miscellaneous | [inference-evidence-2026-10-23](NATIVE_EVIDENCE.md#inference-evidence-2026-10-23) (animation table from `samp.dll`), [release-chromium-2026-11-04](release-chromium-2026-11-04/README.md), [rp-registration-runs-2026-10-30](HISTORY.md#rp-registration-runs-2026-10-30), `m6/` |

Always check against [STATUS.md](STATUS.md): it gives the current evidence links per row of the matrix.

### 10.3. Permanent documents

* Status and evidence links per feature, next steps — [STATUS.md](STATUS.md); limitations — [LIMITATIONS.md](LIMITATIONS.md); verification — [VERIFICATION.md](VERIFICATION.md).
* Running (dev, production, gateway, page parameters) — [RUNNING.md](RUNNING.md).
* The former ENGINE_READINESS.md and ROADMAP.md — removed historical reports (no longer in the repository).
* Protocol — [CONNECT_FLOW.md](CONNECT_FLOW.md), [RAKNET_NOTES.md](RAKNET_NOTES.md), [BRIDGE.md](BRIDGE.md).
* Server — [SERVER.md](SERVER.md).
* Asset import — [ASSET_IMPORT_READINESS.md](ASSET_IMPORT_READINESS.md).
* For the player — [README-PLAY.md](../../README-PLAY.md).

---

## 11. Checklist before saying "done"

- [ ] A minimum of files changed; no "while you're at it" refactoring; forbidden directories (section 6) untouched.
- [ ] `npm run typecheck` (samp-web) and/or `npx tsc -b` (opensa-main) — no errors.
- [ ] Affected tests were run and are green; negative cases come first; failures only from the ENOENT list.
- [ ] For engine code — `npm run build:prod` passes, `dist/` deleted.
- [ ] Wire facts are confirmed by an external source; native ones — VA + SHA-256; the rest is tagged `[JUDGEMENT]`.
- [ ] Feature acceptance is claimed **only** by a browser gate with reviewed screenshots; otherwise explicitly "not accepted".
- [ ] README/HANDOFF/STATUS are updated briefly, with a note on browser verification; details — in the
      dated evidence directory.
- [ ] No leftover lock `/tmp/samp-overnight.lock`, running browsers, or temporary files in `omp-server/`.
