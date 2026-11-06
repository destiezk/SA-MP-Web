# ARCHITECTURE — how the browser SA-MP client is built

State as of **2026-11-05**. This document describes how the code is organised (what consists of what and how
information flows). Acceptance status ("accepted / not accepted") is **not tracked here**: it lives in
[STATUS.md](STATUS.md) (along with the next steps), limitations are in [LIMITATIONS.md](LIMITATIONS.md), running
is in [RUNNING.md](RUNNING.md), verification rules are in [VERIFICATION.md](VERIFICATION.md), and agent working
rules are in [HANDOFF.md](../HANDOFF.md). How to add code and run tests is in [CODE_GUIDE.md](CODE_GUIDE.md).

Sources: reading the code (`samp-web/src/**`, `opensa-main/packages/game/src/plugins/mp/**`,
`opensa-main/apps/web/src/ui/canvas-host.tsx`, and others) and the existing documents:
[README](../README.md), [HANDOFF](../HANDOFF.md), [BRIDGE](BRIDGE.md), [CONNECT_FLOW](CONNECT_FLOW.md),
[RAKNET_NOTES](RAKNET_NOTES.md), [SERVER](SERVER.md), [OpenSA architecture](../../opensa-main/docs/architecture.md),
[OpenSA CLAUDE.md](../../opensa-main/CLAUDE.md), and the 2026-11-05 dossiers
(the 2026-11-05 handoff and final recheck, now folded into [STATUS.md](STATUS.md) and [VERIFICATION.md](VERIFICATION.md) section 8). Where the sources disagree, this is noted in
[section 11](#11-discrepancies-between-sources).

Paths in backticks are relative to the workspace root `/Users/roman/Downloads/SA webasm` unless stated otherwise.

---

## 1. Layers and repositories

The workspace consists of two active projects and several reference trees.

| Directory | Role |
|---|---|
| `samp-web/` | SA-MP network layer: codecs, RakNet, session, worker, bridge. Independent of rendering. |
| `opensa-main/` | Engine (three.js + Rapier), asset loaders, RenderWare parsers, React shell, MP plugin. |
| `omp-server/` | Local open.mp in Docker + the Pawn fixture `omp-server/gamemodes/derby.pwn` (the oracle for gates). |
| `open.mp-master/`, `SA-MP-main/`, `reference-samp-source/` | Reference sources for the protocol and the client (read-only). |
| `gta-reversed-master/`, `GTA San Andreas/gta_sa.exe` | Reference for native behaviour (names, exe bytes; the exe is only read). |

The engine imports the network layer **as source**, without a build step: alias `@samp-web/*` → `samp-web/src/*`
(`opensa-main/vite.config.ts`, `opensa-main/vitest.config.ts`, `opensa-main/tsconfig.json`). The two
node modules the RakNet layer needs (`dns`, `dgram`) are replaced by stubs in the browser build:
`opensa-main/apps/web/src/ui/mp/browser-stubs/`.

```text
 ┌──────────────────────────── browser tab (main thread) ──────────────────────────────────┐
 │ apps/web  React shell ─ canvas-host.tsx (composition) ─ HUD / panels / nametag / radar  │
 │      │                                                                                  │
 │      ▼                                                                                  │
 │ packages/game  Game loop · Systems · Plugins · plugins/mp (MpConnection, MpWorld,       │
 │                remote-player / remote-vehicle) · weapons · vehicle · physics (Rapier)   │
 │      │  @samp-web/worker/samp-client.ts (SampWorkerClient — facade)                     │
 └──────┼──────────────────────────────────────────────────────────────────────────────────┘
        │ postMessage (structured-cloneable objects, protocol.ts)
 ┌──────▼──────────────────── dedicated Web Worker (samp-worker.ts) ───────────────────────┐
 │ SampSession (client/) ─► RakNetWire ─► RakNetClient (raknet/) ─► Transport              │
 │   ▲ decoders netcode/ and mp-sync/          WebSocketTransport  |  MessagePortTransport │
 └──────┼───────────────────────────────────────────────────────────────────┬─────────────┘
        │                                                                   │ (WebRTC: port to main thread,
        │ WS binary frames, 1 message = 1 datagram                          │  the RTCDataChannel lives there)
 ┌──────▼───────────────────────────────────────────────────────────────────▼─────────────┐
 │ bridge (Node, src/bridge/server.ts; signal.ts + webrtc-relay.ts for WebRTC)            │
 └──────┬─────────────────────────────────────────────────────────────────────────────────┘
        │ UDP (one connected socket per session)
 ┌──────▼──────────┐
 │ SA-MP / open.mp │   (port 7777: game + "SAMP" queries)
 └─────────────────┘
```

### 1.1. `samp-web/src` — network layers

| Layer | Directory | What it does | Dependencies (downward) |
|---|---|---|---|
| SA-MP wire codecs | `samp-web/src/netcode/` | 178 RPC/packet structures from open.mp `Shared/NetCode/*.hpp` (`decode` = C++ `read`, `encode` = C++ `write`), `BitStream`, IDs. **Frozen.** | — |
| Server→client sync parsers | `samp-web/src/mp-sync/` | Server form of packets 203/206/207/200/209/210/211 (differs from the client form; the `netcode` codec has only the client→server `decode` for them). | `netcode/` |
| RakNet 3.x (SA-MP fork) | `samp-web/src/raknet/` | Datagram obfuscation, handshake, reliability/ordering/split/ACK, SA-MP query, transports. | `netcode/ids` |
| SA-MP session | `samp-web/src/client/` | State machine (connect → init → class → spawn → sync), RPC/packet dispatcher, outgoing sync loops, text encoding, ClientCheck. | `netcode/`, `mp-sync/`, `raknet/` (via `SampWire`) |
| Worker | `samp-web/src/worker/` | Host (`samp-worker.ts`) and main-thread facade (`samp-client.ts`), message protocol. | `client/`, `raknet/` |
| Bridge | `samp-web/src/bridge/` | Node WS/WebRTC ⇄ UDP relay, gateway access and limits. | separate process, does not know RakNet |

`samp-web/packages/game/src/textdraws/` is not a layer: it holds six **empty directories** named like files
(`sprite-resolver.ts/`, `model-preview.ts/`, etc.), traces of a failed copy
(see [section 11](#11-discrepancies-between-sources)); `tsconfig.json` includes only `src`.

### 1.2. `opensa-main` — engine layers

Nx + npm workspaces; more detail in [opensa-main/docs/architecture.md](../../opensa-main/docs/architecture.md).

| Package | Directory | Role |
|---|---|---|
| `@opensa/web` | `opensa-main/apps/web/` | React shell (boot state machine, menu, preloader), `canvas-host.tsx` (game composition), HUD, MP panels, radar, F2 debugger. |
| `@opensa/viewer` | `opensa-main/apps/viewer/` | Standalone model viewers (not part of the SA-MP path). |
| `@opensa/game` | `opensa-main/packages/game/` | Engine core: `Game`, ECS (bitecs), `System`/`Plugin`, physics, character, vehicles, weapons, effects, **`plugins/mp/`**. |
| `@opensa/renderware` | `opensa-main/packages/renderware/` | DFF/TXD/COL/IPL/IDE/DAT/GXT parsers, `ImgArchive`, three-object assembly (`opensa-main/packages/renderware/src/three/`), map (`…/src/map/`). |
| `@opensa/loaders` | `opensa-main/packages/loaders/` | `asset-fetch-loader` (dev, chunks over HTTP) and `asset-local-loader` (production, File System Access). |
| `@opensa/vfs` | `opensa-main/packages/vfs/` | Unpacking and serving files through the `AssetFileSystem` interface. |
| `@opensa/game-build` | `opensa-main/packages/game-build/` | Splitting into chunks (shared by the loaders and the build scripts). |

Boundaries (`@nx/enforce-module-boundaries` + `eslint.config.ts`): `game` reaches `renderware`
only through `game/adapters` and `game/mods`; packages do not know each other by relative paths, only
by the `@opensa/*` name.

Inside `opensa-main/packages/game/src/` (as of today):

| Directory | Contents |
|---|---|
| `core/`, `game.ts` | Loop (`fixedUpdate` + `update`), `SystemRegistry`, camera, clock, renderer. |
| `plugins/` | Infrastructure render plugins (sky, water, fog, postfx, ambient/directional light, vehicle-reflection) and **`plugins/mp/`** — everything that connects the game to SA-MP. |
| `physics/` | `PhysicsWorld` (Rapier), dynamics for boats/helicopters/planes/bikes/quads, water surface. |
| `vehicle/` | Driver inputs, entering (`enter-vehicle.system.ts`), damage, lamps, tuning, trains (`train-*`), planes. |
| `weapons/`, `effects/` | Weapons, melee, ray-hit, pellets, muzzle/flash/casing FX; explosions, camera shake. |
| `character/` | Player controller and animations, falling, swimming, parachute. |
| `server-world/` | Objects, pickups, object materials — what the server creates. |
| `world-markers/`, `textdraws/`, `radar/` | Checkpoint / gangzone / 3D markers, textdraw layer and native fonts, radar. |
| `adapters/` | `GtaSaWorldAdapter` and related: the only place where `game` touches `renderware`. |
| `streaming/`, `time/`, `weather/`, `zones/`, `audio/`, `input/` | Cell/collision streaming, clock/weather, zones, audio, input. |

---

## 2. End-to-end data flow

### 2.1. Downward path (client → server)

```text
Game frame (main thread)
  canvas-host.tsx: readLocalState()/readLocalVehicleState()/...   ← physics, input, weapons
        │  mp.setLocalState / setVehicleState / setPassengerState / sendAimSync / sendBulletSync ...
        ▼
MpConnection (plugins/mp/mp-connection.ts)     ──► SampWorkerClient.postMessage({type:"localState"|...})
        │                                                  (inputRevision drops stale snapshots)
        ▼  structured clone
samp-worker.ts: switch(message.type) → SampSession.setLocalState(...) …   [cache of the last state]
        │
        ▼  PortRateLoop (not setInterval!) every OnFootRate / InCarRate / WeaponRate ms
SampSession.sendSyncPass(): picks ONE main packet (212 | 200[+210] | 211[+209] | 207)
        │  encodeFootSync / encodeVehicleSync / ... (body assembled via BitStream)
        ▼
RakNetWire.sendPacket(id, body)  → RakNetClient: unreliableSequenced, channel 1
        │  datagram framing, ACK piggyback, obfuscateDatagram (XOR/table, key = server port ^ 0xCC)
        ▼
Transport.send(bytes)  = WebSocketTransport (1 message = 1 datagram)  |  MessagePortTransport → main thread → RTCDataChannel
        ▼
bridge: WS frame → udp.send on the session's connected socket
        ▼
SA-MP / open.mp
```

### 2.2. Upward path (server → client)

```text
SA-MP / open.mp ── UDP ──► bridge (connected UDP socket: accepts only from target) ──► WS binary frame / DataChannel message
        ▼
Transport.onReceive → RakNetClient: parseDatagram, ACK, reorder (RELIABLE_ORDERED per channel), split reassembly
        ▼
RakNetClient.onUserMessage(id, payload)
        ▼
RakNetWire:  id == ID_RPC (20)  → parseRpcPayload → SampWire.onRpc(rpcId, body)
             id >= 200          → SampWire.onPacket(packetId, body)
        ▼
SampSession.handleRpc(rpcId, body)  — switch on RPC id, decoders from netcode/ (FROZEN)
SampSession.handlePacket(id, body)  — mp-sync/ parsers, quaternion conversion
        ▼   emission of typed events (RemoteUpdate, WorldEvent, ChatMessage, ...)
samp-worker.ts: session.onX(cb) → post({type:"event", name, payload})
        ▼  structured clone
SampWorkerClient (samp-client.ts): mirrors the pools (players/vehicles/...) and fans out to subscribers
        ▼
MpConnection: a Set<callback> for each event  → canvas-host.tsx and MpWorld
        ▼
MpWorld.tick() (once per frame, MpPlugin.update): PendingUpdateQueue → applyUpdate → RemotePlayerEntity / RemoteVehicleEntity
```

### 2.3. Transports and why the whole stack lives in the worker

Chromium throttles timers of a hidden tab (down to roughly once a minute). The RakNet keepalive
(5 s), the reliability tick (25 ms) and the sync loops (30 Hz) then go silent, and the server drops the "silent
peer". That is why the whole stack (`WebSocketTransport → RakNetClient → RakNetWire → SampSession`) is placed
in a **dedicated worker** (`samp-web/src/worker/samp-worker.ts`); the main thread only forwards
the game state down and receives events up (`samp-web/src/worker/protocol.ts`).

That turned out to be insufficient: a two-client gate showed that `setInterval` inside a worker of a hidden
page fades out as well. Therefore the sync/aim/scores loops of `SampSession` are built on
`PortRateLoop` (`samp-web/src/client/port-rate-loop.ts`): self-scheduling through a `MessageChannel`
ping-pong + a deadline with drift correction, without `setTimeout/setInterval`.
Diagnostics: the `syncLoopState` message.

| Mode | Where the channel lives | Transport in the worker | Where the URL is built |
|---|---|---|---|
| `websocket` | worker | `WebSocketTransport` (global `WebSocket`, binary `arraybuffer`) | `bridgeTransportUrl(base, 'websocket', 'host:port')` → `?target=host:port` |
| `webrtc` | **main thread** (`RTCPeerConnection` does not exist in `DedicatedWorkerGlobalScope`) | `MessagePortTransport` over a `MessageChannel`; limit of 64 unacknowledged datagrams, overflow is dropped like UDP | `bridgeTransportUrl(base, 'webrtc', room)` → `?signal=ROOM`, first frame `{"type":"join","target":"host:port"}` |

In WebRTC mode `SampWorkerClient.openRTC` negotiates the DataChannel (unordered, `maxRetransmits: 0`,
`samp-web/src/raknet/webrtc-transport.ts`) on the main thread and hands a port to the worker; only datagrams
travel through the port, while all RakNet reliability and the sync timers stay in the worker.
The module `samp-web/src/bridge/signal.ts` is marked EXPERIMENTAL in the code; signal rooms
(`?signal=ROOM`) also work as "two browsers with each other" without a `join` carrying a target.

Without `Worker` (Node, tests) `MpConnection` creates `RakNetClient` and `SampSession` directly
(the "direct path"); the Node diagnostics (`npm run connect`, `connect:ws`, `connect:webrtc`) use
the same stack on top of `UdpTransport`, `WebSocketTransport` or a WebRTC polyfill. Everything above the transport
is byte-for-byte the same for all paths.

---

## 3. The `samp-web/src` layers in detail

### 3.1. `netcode/` — wire codecs (frozen)

* The `NetCodec<T>` interface with `encode`/`decode`; the registry `allCodecs`/`byRpcId` in `index.ts`.
  `decode` exists only where the C++ structure has a `read` (what the **client** sends);
  `encode` exists where there is a `write` (what the **server** sends). For client sync packets
  there is no `encode`: the body is assembled in `client/samp-session.ts` via `BitStream`.
* Files follow the open.mp headers: `core.ts` (2203 lines; players, weapons, chat, sync packets), `vehicle.ts`,
  `object.ts`, `actor.ts`, `class.ts`, `custommodels.ts`, `checkpoint.ts`, `gangzone.ts`, `menu.ts`,
  `textdraw.ts`, `pickup.ts`, `dialog.ts`, `textlabel.ts`, `console.ts`; `ids.ts` (`RPC`, `PACKET`,
  `OrderingChannel`, RakNet id), `bitstream.ts` (MSB-first bits, little-endian scalars,
  `WriteCompressed`, huffman strings), `common.ts`.
* The "direction" directories matter: the server→client and client→server forms of one packet differ
  (health nibble, compressed quaternion and velocity, conditional fields). The table is in [CONNECT_FLOW, Appendix A](CONNECT_FLOW.md).
* The test `bitstream.test.ts` contains golden vectors obtained by compiling the real C++
  (`CONNECT_FLOW.md`, Appendix C). Tests where a codec is checked against itself are not wire evidence.

### 3.2. `mp-sync/` — server form of sync packets

Seven `incoming-*.ts` parsers (`foot`, `vehicle`, `passenger`, `aim`, `bullet`, `unoccupied`,
`trailer`). Each takes a body without the id byte (`[u16 PlayerID]...`) and returns a typed
structure, or `null` on a short/invalid body. These parsers do **not** change quaternions: the
GTA-wire ↔ renderer conversion lives only in `samp-session.ts` (see 4.3).

### 3.3. `raknet/` — RakNet 3.x (RAKNET_LEGACY)

Not RakNet 4: no GUID, no MTU negotiation, no NAK, the reliability enumeration is shifted
(`UNRELIABLE=6 … RELIABLE_SEQUENCED=10`), headers are bit-packed (details in [RAKNET_NOTES](RAKNET_NOTES.md)).

| File | Role |
|---|---|
| `protocol.ts` | Datagram/message codec, `obfuscateDatagram`, `parseConnectionRequestAccepted`, `planSplit`, `AckRangeList`. |
| `client.ts` | `RakNetClient`: handshake (`24 00 00` → cookie `1A` → `19 00` → `ID_CONNECTION_REQUEST` → `ID_AUTH_KEY` → `ID_CONNECTION_REQUEST_ACCEPTED` → `ID_NEW_INCOMING_CONNECTION`), reliability, per-channel ordering, splits, RTO `max(3×RTT, 30 ms)`, keepalive, connection-loss detector. |
| `tables.ts` | Generated tables of the fork: obfuscation key, auth-key table (`SAMP_AUTH_TABLE`). `samp-web/src/client/auth-table.ts` is a second copy of the table `AUTH_TABLE` as a `Map` (see [section 11](#11-discrepancies-between-sources)). |
| `transport.ts` | The `Transport` interface (`send`, `onReceive`, `close`, `mtu`). |
| `udp-transport.ts`, `websocket-transport.ts`, `webrtc-transport.ts`, `message-port-transport.ts` | Implementations. |
| `bridge-url.ts` | `bridgeTransportUrl` (keeps the gateway path and query, appends `target=`/`signal=`), `createSignalRoom`. |
| `query.ts` | The `SAMP` query (eleven-byte form: the port **once**, opcode `i p c r o x`). |
| `connect-webrtc.ts` | Node WebRTC diagnostics. |

Ordering channels (`OrderingChannel`): `1` — sync packets (unreliable sequenced), `2` — most
RPCs (reliable ordered), `5` — custom-model loading, RCON — unordered.

### 3.4. `client/` — SA-MP session

* `samp-session.ts` (5386 lines) is the centre. `SampSession` takes a `SampWire` (`sendRpc`,
  `sendPacket`, `onRpc`, `onPacket`), holds the states (`connecting → init → classSelection → spawned → wasted/denied…`),
  the pools (players, vehicles, objects, labels, textdraws, menus, actors), and publishes events.
* `session-events.ts` — only the M5-10 event types (game text, sound, camera, kill feed, animations,
  audio stream, spectate, vehicle state, actors, damage reports).
* `raknet-wire.ts` — the `RakNetClient → SampWire` adapter: an RPC travels as `[ID_RPC][rpcId][compressed u32 bitCount][bits]`,
  sync packets as a user message with the packet id.
* `port-rate-loop.ts`, `cp1251.ts` (encodings `auto | windows-1251 | windows-1252`), `client-check.ts`
  (RPC 103: honest answers without fabrication; native checksums are not answered and are counted),
  `weapon-slots.ts` (packet 204 as a patch of the weapon array), `connect.ts` / `connect-ws.ts` (Node diagnostics),
  `combat-proof.ts`, `weapon-sync-proof.ts`, `m6-cyrillic-fixtures.ts` (proof/fixture for scripts and tests).

### 3.5. `worker/`

| File | Role |
|---|---|
| `protocol.ts` | The unions `MainToWorkerMessage` / `WorkerToMainMessage`, the structural guard `isMainToWorkerMessage` (postMessage is `unknown`; we do not trust it). |
| `samp-worker.ts` | `createWorkerHost(post, deps)` — the testable core; on the real `self` it is wrapped at the bottom of the file. One connection per host; a "generation" makes any late callback of an old connection a no-op. |
| `samp-client.ts` | `SampWorkerClient` — the main-thread facade: mirrored pools, subscriptions, `connect`/`disconnect`, WebRTC negotiation, status snapshot. The worker is created lazily and reused. |
| `actor-coalescer.ts` | Coalescing of the `SetActorPos`/`SetActorFacingAngle` stream (last value per 16 ms window); other actor events first flush what has accumulated, preserving order. |
| `delivery-lag.ts` | Worker → main delivery-lag metric (heartbeat 500 ms, window of 64 samples). |
| `close-classification.ts` | Classification of the close reason (`denied`, `local`, `server-graceful`, `connection-lost`, `webrtc`, `bridge`, `unknown`) for the reconnect policy. |
| `cached-input-neutralization.ts` | What to send when the game has lost focus/visibility (see 5.4). |

### 3.6. `bridge/`

Details in [BRIDGE.md](BRIDGE.md); security in section 10 of this document.

| File | Role |
|---|---|
| `server.ts` | `startBridge({port, ...})` and the CLI (`npm run bridge`): WS server, one UDP socket per session, `connect()` to the target, idle 60 s, close with codes 4400/4403/4408/4409. |
| `access.ts` | Pure access functions: allowlist, blocking of internal ranges (after resolution), origin, token, limits. |
| `gateway-config.ts` | `BRIDGE_*` → options, startup checks (error → exit code 2). |
| `signal.ts`, `webrtc-relay.ts` | Signal rooms and the WebRTC responder, DataChannel ⇄ UDP relay (node-datachannel). |

---

## 4. Incoming path: from datagram to client event

### 4.1. Two dispatch branches

| What arrived | Where it is handled | Result |
|---|---|---|
| RPC (`ID_RPC` 20) | `SampSession.handleRpc` — a big `switch` on `RPC.*`; the body is decoded by a codec from `netcode/` | Update of the session pools + an event (`emitRemoteUpdate`, `emitWorldEvent`, `onGameText`, …) |
| Sync packet (id ≥ 200) | `SampSession.handlePacket` — a chain of `if (packetId === PACKET.X)`; a parser from `mp-sync/` | `RemoteUpdate` with `type` = `foot | vehicle | passenger | aim | unoccupied | trailer | remoteBullet | …` |

The "RPC → event → consumer" relationship (a selection; the full list is `WorkerToMainMessage` in
`samp-web/src/worker/protocol.ts`):

| Family | RPC / packet | Worker → main event | Consumer in the engine |
|---|---|---|---|
| Players | 137 PlayerJoin, 138 PlayerQuit, 32 StreamIn, 163 StreamOut | `players`, `remoteUpdate` (`streamIn`/`streamOut`) | `MpWorld.applyPresence`, nametag, scoreboard |
| Sync of other players | 207, 200, 211, 203, 206, 209, 210 | `remoteUpdate` | `MpWorld.applyUpdate` → `RemotePlayerEntity` / `RemoteVehicleEntity` |
| Vehicles | 164 StreamInVehicle, 165 StreamOut, 147/159/160/106/57/96/123/24/65/136 | `vehicles` (pool snapshot), `vehicleEvent` | `MpWorld.syncVehiclePool`, `applyVehicleEvent` |
| World | 152 SetPlayerWeather, 94 SetPlayerWorldTime, 29 SetPlayerTime, 30 TogglePlayerClock, 12/13 SetPlayerPosition(FindZ), 19 facing, gravity | `worldState` | `canvas-host.tsx` (clock, weather, `serverClock`) |
| Objects / pickups | 44 CreateObject and relatives, 95 CreatePickup | `worldEvent` (`objectCreate`, `objectMove`, …) | `ServerObjectsSystem`, `PickupsSystem` (`opensa-main/packages/game/src/server-world/`) |
| Markers | 36/58 text label, 107/37/38/39 checkpoint, 108/120/121/85 gangzone, 56/144 map icon | `textLabel`, `checkpoint`, `gangZone`, `mapIcon` | `opensa-main/packages/game/src/world-markers/` |
| UI | 61 ShowDialog, 134/135/105 textdraw, 76–78 menu, 73 GameText | `dialog`, `textdraw`, `menu`, `gameText` | panels in `opensa-main/apps/web/src/ui/hud/`, the textdraw layer |
| Player effects | 14 health, 66 armour, 22 weapon, 88 special action | `playerEffect` | `canvas-host.tsx` (`mpHealth`, `weaponSystem.grant`) |
| Actors | 171–178 | `actor`, `actorBatch` | `opensa-main/packages/game/src/plugins/mp/actors.ts` |
| Denial | 130 | `state` (`denied`) | `MpConnection` / `useMpConnect` (no auto-retry) |

> The RPC numbers in the table are a selection for orientation; the source of truth is `RPC` in
> `samp-web/src/netcode/ids.ts` and the `switch` branches in `handleRpc`.

### 4.2. Emission and subscriptions

`SampSession` keeps subscribers as callback arrays and hands out `onX(cb): () => void`
(unsubscribe). `samp-worker.ts` subscribes to every event and does
`post({ type: "event", name, payload })`. On the main thread `SampWorkerClient`, in one `switch`
on `name`, updates the mirrored pools and invokes its callbacks; `MpConnection` distributes them to its own
`Set`s so that subscriptions made before and after the first `connect` receive events identically.
On the direct path the same `Set`s are re-attached to `SampSession` for every connection.

Additionally in the worker:

* **Signatures** (`playersSignature`, `vehiclesSignatureOf`, `classSpawnSignature`) — pool snapshots
  are sent only when they change.
* **Status polling** every 250 ms (`statusIntervalMs`), delivery **heartbeat** every 500 ms.
* **`actorFlushMs`** — the actor coalescing window, 16 ms by default.

### 4.3. The quaternion rule

All quaternions on the session API are in the **standard (renderer) form**; the wire carries the GTA form =
the conjugate. The conversion is done exactly at the session boundary: `toWireQuat` when sending,
`fromWireQuat`/`fromWireBasis` for incoming data. `netcode/` and `mp-sync/` remain
"raw" parsers. The component order on the wire is `w, x, y, z`
([CONNECT_FLOW](CONNECT_FLOW.md), Appendix A).

### 4.4. How an event becomes an entity in the world (`mp-connection` → `mp-world`)

`MpConnection` (`opensa-main/packages/game/src/plugins/mp/mp-connection.ts`) is the only
point through which the game sees the network: status for the UI (`status()`), subscriptions, send methods,
auto-reconnect (up to 3 attempts, base delay 2 s; `denied` is not retried), graceful bye on
`pagehide`. The application hands it to `MpWorld` through the narrow interface `MpSessionSource`.

```text
MpConnection.onRemoteUpdate ──► MpWorld constructor callback
        │   puts it into PendingUpdateQueue together with vehicleLifetime = {generation, modelId, vehicleId}
        ▼
MpPlugin.update()  → MpWorld.tick(nowMs)     (after all Systems, once per frame)
   1. deps.localState() → connection.setLocalState        ← outgoing side, see section 5
   2. deps.localVehicle() → connection.setVehicleState
   3. queue drain: a packet whose StreamGeneration/ModelID does not match the current pool row is dropped
   4. applyUpdate(): aim → applyAim; remoteBullet → RemoteEffects.tracer; death → applyDeath;
      streamIn/Out/enter/exit → applyPresence; unoccupied/trailer → RemoteVehicleEntity;
      foot/passenger/vehicle → RemotePlayerEntity + RemoteVehicleEntity
   5. syncVehiclePool(): creates/removes RemoteVehicleEntity from the RPC 164/165 pool snapshot
   6. dropVanishedClaims(), applyLocalSeating() (RPC 70/71 — forced seating)
   7. update() of vehicles, then players (seated ones read the fresh vehicle pose); nametag, bubble, effects
```

Key details:

* **The `PendingUpdateQueue`** (`pending-updates.ts`) is compacted at depth 512 (the last
  sync per key wins) and keeps ≤ 48 relayed shots; it is needed because a hidden tab does not
  call frames while the worker keeps delivering packets.
* **The vehicle lifecycle** is protected by the pair `StreamGeneration` + `ModelID`: a late sync
  from a previous "life" of a server vehicleId is not applied to a new vehicle. The same checks are in
  `canvas-host.tsx` (`mpTwinMatchesStream`, `vehicleTwinLifecycle` in `opensa-main/apps/web/src/ui/mp/vehicle-twin-lifecycle.ts`).
* **Entities**: `RemotePlayerEntity` (`remote-player.ts`; two-snapshot interpolation
  `SnapshotBuffer` in `interpolation.ts`, animations via `remote-ped-rig.ts`, skin via
  `ped-skins.ts`), `RemoteVehicleEntity` (`remote-vehicle.ts`), actors (`actors.ts`), effects
  (`remote-effects.ts`, `remote-bullet-fx.ts`).
* **Expiry**: a player is removed when there is no sync for > 30 s (`STALE_MS`) or no pool row for > 10 s
  (`INFO_GRACE_MS`); a sync that arrives before the pool snapshot does not recreate the entity.

---

## 5. Outgoing path: how sync is assembled

### 5.1. Who assembles what

State assembly is on the main thread in `opensa-main/apps/web/src/ui/canvas-host.tsx`; encoding into bytes and
the send schedule are in `SampSession` (in the worker).

| State | Assembler (`canvas-host.tsx`) | `MpConnection` → `SampSession` method | Packet | Encoder | Condition |
|---|---|---|---|---|---|
| On foot | `readLocalState()` (keys from `footControls` in `plugins/mp/local-player-sync.ts`, pose, health, weapon, special action, velocity; `nativeVelocity` = units/frame) | `setLocalState` | 207 | `encodeFootSync` | `OnFootRate` from PlayerInit (30 ms by default) |
| Driver | `readLocalVehicleState()` — Rapier-twin body + `driverControls`, plane/train fields in the `hydraThrustAngle` word | `setVehicleState` | 200 (+210 with a trailer) | `encodeVehicleSync` / `encodeTrailerSync` | `InCarRate` |
| Passenger | `LocalPassengerState` (seat position, `readPassengerCombatWire`) | `setPassengerState` | 211 (+209 for an abandoned vehicle) | `encodePassengerSync` | `InCarRate` |
| Abandoned vehicle | state of a vehicle this client simulates | `setUnoccupiedVehicleState` | 209 | `encodeUnoccupiedSync` | together with the main packet |
| Aim | the `weapon-netcode` system: `camFront/camPos/aimZ` + `localWeaponTaskSync` | `sendAimSync` (one-shot, per frame) | 203 | `encodeAimSync` | `spawned` only |
| Shot | `weaponSystem.hits.on('weaponShot'/'weaponHit')`, misses via `worldMiss` | `sendBulletSync` | 206 | `encodeBulletSync` | `spawned` only and input available |
| Spectate | camera position | the same `setLocalState` | 212 | `encodeSpectatorSync` | `spectateValue.enabled` |

Note: `SampSession` also has its own aim loop (`setAimState` + `aimLoop` on
`WeaponRate`), but the application does not use it — `canvas-host.tsx` calls `sendAimSync`
directly.

Besides sync there are outgoing **RPC reports**: `reportDamage` (115), `enterVehicle`/`exitVehicle` (26/154),
`vehicleDeath` (136), `vehiclePartDamage` (RPC 106, part damage), `pickUp` (131),
`dialogResponse` (62), `textdrawClick`/`textdrawCancel` (83), `menuSelect`/`menuExit` (132/140),
`requestClass`/`requestSpawn` (128/129), `chat` (101), weapon slots (packet 204),
`OnPlayerDeath` (53), the ClientCheck answer (103), the score request (155, once per ~3 s).

### 5.2. Choosing the main packet (`SampSession.sendSyncPass`)

There is **one** main packet per pass: a foreign type breaks the player's state on the server.

```text
spectating?              → 212 (and nothing else)
vehicleState != null     → 200  [+ 210 if trailerState is present]
passengerState != null   → 211  [+ 209 if the driver got out and the vehicle is still simulated by us]
otherwise (state == spawned) → [209 if present] + 207
wasted + unoccupiedState → 209 only (a corpse may stream an abandoned vehicle, but not 207)
```

**Server overrides** are layered on top of the game state (`withServerOverrides`,
`withVehicleVitals`): health/armour from RPC 14/66 and position/angle from RPC 12/13/19 ride in every packet
until the game returns its own value (`reconcilePushedVitals`, a check of the distance to the server
position).

### 5.3. Encoding specifics

* Client → server: health and armour are two raw bytes; the quaternion is four raw `f32 (w,x,y,z)`;
  velocity is a raw `vec3`; vehicle health in 200 is an `f32` (the directions differ from
  server→client, see CONNECT_FLOW, Appendix A).
* On-foot keys: `crouch 2 | fire 4 | run 8 | jump 32 | aim 128`; driver: `horn 2 | accel 8 | brake 32
  | handbrake 128 | enter/exit 16`; the `padAxis` axis = `round(clamp(v) * 128) & 0xffff`. For driver
  drive-by only `KEY_FIRE 4` is added (tag [JUDGEMENT], see
  [steering-driveby](steering-driveby-2026-11-05/README.md)).
* The trailing word in 200 is the union `HydraThrustAngle`/`TrainSpeed` (`vehicle/train-wire.ts`); for a plane
  it carries the landing-gear and nozzle state.
* Text (chat, name, dialogs) is encoded according to the session's `textEncoding` (`cp1251.ts`).

### 5.4. Input availability

A window without focus or a hidden page (`opensa-main/apps/web/src/ui/input-availability.ts`) publishes
`inputAvailability` with a monotonic `inputRevision`. Messages with a stale `inputRevision` are
dropped in the worker; `SampSession.setInputAvailable(false)` **atomically zeroes the held input** in the
cached states (`neutralizeCachedInput`) without changing physics, health or seating, and sends the aim
"release" once.

---

## 6. Physics

Paths without a prefix in sections 6–7 are relative to `opensa-main/packages/game/src/`; `apps/…` paths are relative to `opensa-main/`.

Rapier (`@dimforge/rapier3d-compat`) is initialised once (`opensa-main/packages/game/src/physics/rapier.ts`),
the world is wrapped in `PhysicsWorld` (`physics-world.ts`, Z-up everywhere). It steps with a fixed step from
`PhysicsSystem.fixedUpdate` and only in `gameState === 'play'`.

### 6.1. Three roles of a vehicle body

| Role | Rapier body | Who moves it | When |
|---|---|---|---|
| Server copy ("remote copy") | `kinematicPositionBased` + an authored hull (`createKinematicVehicleCollider`), disabled by default (`setBodyEnabled(false)`) | `RemoteVehicleEntity.hold(position, rotation)` every frame | A foreign or parked vehicle. If sync is silent for > `REMOTE_HOLD_TIMEOUT_MS` (1 s), the body is released. |
| Local twin | dynamic raycast-vehicle (`VehiclePhysicsSystem`, `EnterVehicleSystem`) | player input, suspension, collisions | The player is in the driver's seat of a server vehicle. |
| Rail body | `kinematic`, pose set via `setObjectColliderPose` | `stepTrainRailBody` in `character.setBeforePhysics` | A locally driven locomotive. |

### 6.2. Twin and claim

When the player gets into a server vehicle, `canvas-host.tsx` spawns a **physics twin** bound
to the server `vehicleId` (the record `mpTwin: MpVehicleTwin`, the `mp-driving` system) and "claims"
(`claim`) the server copy:

```text
MpWorld.claimVehicle(vehicleId, 'driver' | 'passenger')
   driver    — the server copy is hidden and ignores foreign sync; the twin owns the pose;
               MpWorld.vehicles.get(id).setTwinPose(...) every frame (passengers are bound to the twin pose)
   passenger — the copy is hidden as a duplicate but keeps receiving the pose from the server (211 instead of 207)
release: the claim is dropped on exit, on a stream change (StreamGeneration/ModelID), an interior change, or RPC 165
```

Every frame `readLocalVehicleState()` checks that the twin still matches the stream, interior,
claim and the active seat, otherwise it returns `null` — the driver's sync stops.
The server's forced seating (RPC 70) creates a passenger/driver twin through the `mp-seating`
poll; on the network it survives a brief stream "blink" (`reconcileVanishedVehicle`).

### 6.3. Interaction of copies and twins

* **Prediction** (`REMOTE_EXTRAPOLATION_MS = 400`, [JUDGEMENT]): while there is no new sync, the displayed pose
  integrates the last velocity so that a ram transfers impulse.
* **Kinematic hold** (`remote-vehicle-collision.ts`, [JUDGEMENT]; constants `HOLD_GAP_MS = 500`,
  `HOLD_SPEED_CAP_MPS = 50`): a hold with a plausible implied velocity goes through a kinematic
  target and transfers impulse to local dynamic bodies, a large one is a teleport (stream-in/correction);
  the copy "yields" (copy-yield) under twin pressure so that the local vehicle does not push against a static
  duplicate.
* **Damage**: `vehicle-damage.system.ts` + `vehicle-part-damage.ts` (doors/panels by the native
  `CDamageManager` rules), the result goes out as RPC 106 via `vehiclePartDamage`;
  foreign damage arrives and is applied in `vehicle-damage-status.ts`.

### 6.4. Trains

Trains run **on rails, not by physics** (`opensa-main/packages/game/src/vehicle/train-*.ts`).
All formulas are pinned to `gta_sa.exe` bytes (see [CODE_GUIDE, section 9](CODE_GUIDE.md#9-rules-for-native-claims)).

| Module | Task |
|---|---|
| `train-track.ts` | Reading `tracks*.dat` (nodes, accumulated distance), position by distance. |
| `train-dynamics.ts` | Integrating the speed/distance of the front carriage (`CTrain::ProcessControl`). |
| `train-rail-body.ts` | Pose on the rail (position + forward vector). |
| `train-derail.ts` | Derail rule: player at the wheel, `|speed| > 1.0`, turn `< 0.996`, no tunnel. |
| `train-capture.ts`, `train-wire.ts` | Speed of a "captured" train and the speed word in packet 200. |
| `train-twin-mode.ts` | Twin mode: `driver` (rail controller) or `passenger` (pose from the server). |
| `train-chain.ts`, `train-chain-links.ts`, `plugins/mp/remote-train-chain.ts` | Trailing carriages. There is no coupling on the wire: carriages 569/570/590 are bound to the locomotive in ascending vehicleId order. |
| `train-camera.ts`, `core/follow-clearance.ts` | Camera for 18-metre trains (`followClearance`, 2 m margin — [JUDGEMENT]). |

Control scheme: `character.setBeforePhysics((step) => …)` calls `stepTrainRailBody`
(throttle/brake from the driver input), writes the pose into the kinematic body, and when the derail rule
is met adds the body to `derailedRail`; after a derail rail control ends, and boarding a derailed
train is refused (`derailedTrainVehicles`). A derail is local knowledge: there is no flag on the wire
(tag [JUDGEMENT]). The observer side of a derail was not measured. Status — [trains](trains-2026-11-05/README.md).

### 6.5. Planes, helicopters, boats, bikes

Dynamic models are in `physics/` (`plane-dynamics.ts`, `heli-dynamics.ts`, `boat-dynamics.ts`,
`bike-dynamics.ts`, `quad-dynamics.ts`) and the entry policy is in `vehicle/` (`plane-control.ts`,
`heli-flight-model.ts`, `plane-flight-model.ts`, `bike-rider-state.ts`). The visual part of a plane
(propeller, landing gear, nozzles) is `aircraft-visual.ts`, `local-aircraft-visual.system.ts`;
the damage rules are `aircraft-damage-rules.ts` (plane tyres do not burst:
`withoutPlaneTyreDamage`). Status and limitations — [planes](planes-2026-11-05/README.md).

---

## 7. Rendering and effects

* **Base rendering**: three.js, `Game` (`opensa-main/packages/game/src/game.ts`) owns the renderer, scene,
  camera; plugins (`Plugin`: `install/update/resize/dispose`) add sky, water, fog, light,
  vehicle reflections and post-processing (`postfx.plugin.ts`, `RenderPipeline.addPass`).
  Systems (`System`: `fixedUpdate/update`) are registered via `game.addSystem`.
* **Weapon effects**: pure logic ("plan/rules", no three) and the drawing class are separate:
  `weapons/gunfire-plan.ts` → `gunfire-fx.ts`, `muzzle-flash-fx.ts`, `shell-casing-fx.ts`,
  `gunshot-fx.ts`; `effects/weapon-fire-rules.ts` → `weapon-attached-fx.ts` (flamethrower, spray can,
  fire extinguisher, camera); for foreign shots — `plugins/mp/remote-bullet-fx.ts` (206).
  FX packs (`effects.fxp`) are played through `adapters/gta-sa-one-shot-fx.ts`.
  The `gunfire-fx` and `gunshot-fx` systems are switched off by the graphics flag `graphics.effects.enabled`.
* **Explosions** (RPC 79): `plugins/mp/explosion-rules.ts`, `effects/explosion-flash.ts`,
  `effects/camera-shake.ts`.
* **Vehicles**: LOD (`vehicle-lod.system.ts`), lamps and headlights (`vehicle-lamp.system.ts`,
  `vehicle-headlight.system.ts`, `remote-vehicle-lights.ts`), tuning and paint
  (`tuning-*`, `opensa-main/apps/web/src/ui/vehicle-paint.ts`), visibility of damaged parts.
* **HUD and UI** — DOM/React over the canvas: HUD (`opensa-main/apps/web/src/ui/hud/`), dialogs, scoreboard,
  kill feed, game text, radar (`opensa-main/apps/web/src/ui/radar/`), nametag (`opensa-main/apps/web/src/ui/mp/nametag.ts`, a sprite above the ped),
  the textdraw layer (`opensa-main/packages/game/src/textdraws/`: native fonts, sprites from TXD, model previews).
* **World markers**: `world-markers/` — checkpoint, gangzone, 3D text label.
* **Time and weather**: online the clock is frozen until RPC 30 `TogglePlayerClock(1)` (policy
  `time/server-clock-policy.ts`); weather and time are dictated by the server (RPC 152 and others), the offline switching by
  zones is disabled.
* **Diagnostic hooks**: `window.__opensa*` (`__opensaMp`, `__opensaWorld`, `__opensaVehicleCombat`,
  `__opensaGunshotFx`, …) are installed in `canvas-host.tsx`; browser gates read state through them.
  This is an internal contract of the harness scripts, not a public API.

---

## 8. Asset loading

The game files are not distributed: the user brings their own copy of GTA SA. In `opensa-main/apps/web/src/game-config.tsx`
each game specifies an `assetLoader`:

| Mode | Menu | Loader | Byte source | Availability |
|---|---|---|---|---|
| **dev static** | "Run Extended SA [local only]" (`original-extend`, `devOnly: true`) | `AssetFetchLoader` | `opensa-main/static/games/original-extend-0.2.0/` over HTTP: `npm run serve:static` (port 3001, CORS `*`), manifest + chunk ZIP, Range requests for individual members, Cache Storage cache, size and CRC32 checks | `npm run dev` only |
| **production local** | "Run San Andreas [local only]" (`original`) | `AssetLocalLoader` | the GTA install folder chosen by the user via `showDirectoryPicker({mode: 'read'})` (File System Access API, Chromium/Brave); the handle is remembered in IndexedDB | `build:prod` and dev |

Production local loader (`opensa-main/packages/loaders/src/asset-local-loader/`):

1. `init()` validates the folder and builds a **catalogue** (`build-vfs.ts`): name in the VFS → IMG entry
   (`gta3.img`, `gta_int.img`, `cutscene.img`, SA-MP `samp.img`/`custom.img`/`sampcol.img`) or
   a loose file; bytes are not read.
2. `install-report.ts` reports by name what is missing (skins 1–311, vehicles, weapons, radar tiles);
   only required files and models the game spawns by itself are fatal.
3. `ensure(names)` reads what is needed via `File.slice` under a budget (`read-budget.ts`: ≤ 6 parallel
   reads, ≈ 96 MiB in flight, 32 MiB per batch); `gta3.img` is never buffered whole.
   What has been read stays in the VFS: there is no eviction and no prefetch.
4. The parsers (`@opensa/renderware`) work with `AssetFileSystem`; a skin and a vehicle that came from the server
   (RPC 32, 164) are requested on demand through the adapter.

Common properties: loaders behind the `AssetLoader` interface hand a stream to the `Vfs`; reading the GTA folder is
read-only; the production path has no cache of parsed data (it reads from disk on every launch).
Coverage study — [local-loader-coverage](local-loader-coverage-2026-11-05/README.md);
preparing packages for the dev path — [ASSET_IMPORT_READINESS](ASSET_IMPORT_READINESS.md)
(`npm run import:gta`). Scripts for checking real folder selection and a cold load —
[release-harness](release-harness-2026-11-05/README.md); as of 2026-11-05 real folder
selection in Chromium has **not** been verified (final recheck, [VERIFICATION.md](VERIFICATION.md) section 8).

---

## 9. Client security and reliability

(The gateway is section 10.) Client-side measures:

* **Connection validation**: `opensa-main/apps/web/src/ui/mp/connection-settings.ts` accepts only
  an IPv4 literal and a port 1–65535, a nickname of 3–24 characters with a whitelist regex, a gateway URL `ws://`/`wss://` without
  `user:pass` and fragment; on an https page `wss://` is required.
* **Structural guard** `isMainToWorkerMessage` — the worker does not trust `postMessage` data.
* **Decoders** in `netcode/` check ranges the way the server does (positions, velocities, finiteness of `f32`);
  `mp-sync` returns `null` on invalid bodies; session pools are bounded (`MAX_*` in `netcode/ids.ts`).
* **ClientCheck (RPC 103)**: answers honestly or stays silent; native memory checks are not fabricated.
* **Reconnect**: 3 attempts, `denied` is not retried, classification of the close reason
  (`close-classification.ts`); graceful bye on `pagehide`.
* **Release build** (`build:prod`: `OPENSA_NO_VIEWERS`, `OPENSA_DEBUGGER_HIDE`): viewer pages
  are not built; the F2 debugger and its hint are disabled entirely (`canvas-host.tsx`,
  `opensa-main/apps/web/src/ui/debug/debug-overlay.tsx`, `opensa-main/apps/web/src/ui/shell/game-hint.tsx` check `__DEBUGGER_HIDE__`), because its
  Vehicles/Position screens are local spawn/teleport; the connection panel is shown
  ([release-connect-ui](release-connect-ui-2026-11-05/README.md)).

---

## 10. Gateway (bridge) security

The bridge is a UDP relay: whoever can open a WebSocket to it makes **its machine** send UDP to
any reachable `host:port`. For a personal gateway (`127.0.0.1:8765`, the default) this is
expected, so **all restrictions are opt-in**; without `BRIDGE_*` variables other than port and host,
the behaviour is as before: any valid target, no token, no origin check, no limits.

```text
WS upgrade ──► [origin 403] ──► [token 401] ──► [per-IP / total caps 429/503] ──► [rate limit 429]
            ──► target: syntax (4400) ──► allowlist + internal-range block (4403)
            ──► resolve IPv4 ONCE (3 s) ──► UDP socket.connect(resolved IP)   (no second lookup — DNS rebinding is closed)
```

| Measure | Variables | Behaviour |
|---|---|---|
| Target allowlist | `BRIDGE_ALLOW_TARGETS` | `host:port`, `A.B.C.D/N:port`, `host:*`, `*:port`; a mismatch → close 4403 |
| Internal ranges | `BRIDGE_BLOCK_PRIVATE_TARGETS=1` | loopback/private/link-local/CGNAT/multicast/reserved are forbidden **by the resolved address**; can be lifted only by an explicit IP/CIDR rule |
| Mandatory allowlist | `BRIDGE_REQUIRE_ALLOWLIST=1` | the gateway does not start without an allowlist |
| Origin | `BRIDGE_ALLOWED_ORIGINS`, `BRIDGE_ALLOW_MISSING_ORIGIN` | exact match, HTTP 403; `*` is forbidden with a non-loopback bind and `BRIDGE_PUBLIC=1` |
| Token | `BRIDGE_ACCESS_TOKEN` | `?token=` or `Sec-WebSocket-Protocol: samp-bridge, bridge-token.X`; SHA-256 + `timingSafeEqual`; not logged; HTTP 401 |
| Limits | `BRIDGE_MAX_SESSIONS`, `BRIDGE_MAX_SESSIONS_PER_IP`, `BRIDGE_RATE_MAX`, `BRIDGE_RATE_WINDOW_MS` | 503 / 429 |
| Proxy | `BRIDGE_TRUST_PROXY`, `BRIDGE_PUBLIC` | the limit key is the last `X-Forwarded-For` |
| TLS | `BRIDGE_TLS_CERT`, `BRIDGE_TLS_KEY` | `wss://` by the gateway itself |
| WebRTC | `BRIDGE_DISABLE_WEBRTC=1` | do not load node-datachannel (recommended for public gateways without WebRTC) |

Any invalid value is a startup error (exit 2); a typo does not silently disable protection.

**Not protected** (a firewall / egress rules are needed): no per-session traffic limits (DoS and
amplification through an allowed target), client ICE candidates in WebRTC mode (not filtered), and
the token in the URL is visible to whoever enters it (`localStorage` key `mp.bridgeUrl`). The origin (`Origin`)
protects only against foreign sites, not against scripts. Details, Caddy/nginx examples and the list of close codes —
[BRIDGE.md](BRIDGE.md) §2, §6; results and tests — [gateway-hardening](gateway-hardening-2026-11-05/README.md).

The bridge is a protocol-agnostic datagram relay: it does not parse RakNet or SA-MP; session
identity is one WS ↔ one UDP socket. An idle period of 60 s closes both sides.

---

## 11. Discrepancies between sources

Found while compiling this document; other people's files were not edited.

| № | Where | What disagrees |
|---|---|---|
| 1 | [CONNECT_FLOW.md](CONNECT_FLOW.md) §1 step 4 vs [RAKNET_NOTES.md](RAKNET_NOTES.md) §3, `samp-web/src/raknet/protocol.ts` | `ID_CONNECTION_REQUEST_ACCEPTED`: CONNECT_FLOW says `u8 playerIndex`, RAKNET_NOTES and the code say `u16` (13 bytes total). The code is right. |
| 2 | `samp-web/src/worker/protocol.ts`, `samp-worker.ts` (headers) vs `samp-web/src/client/port-rate-loop.ts` | Headers: "the worker is not subject to tab timer throttling". `port-rate-loop.ts`: a gate showed that `setInterval` in a worker of a hidden page also goes dead, hence the `MessageChannel` loops. The latter is current. |
| 3 | [SERVER.md](SERVER.md) vs `omp-server/config.json` | SERVER.md: gamemode `simpletdm`. Actually `main_scripts: ["derby 1"]` (fixture `derby.pwn`). |
| 4 | [SERVER.md](SERVER.md) §6 (`network.mtu = 576`), `omp-server/config.json` vs [RAKNET_NOTES](RAKNET_NOTES.md) §4 / [BRIDGE](BRIDGE.md) (budget 1472 bytes, "no negotiation") | It is not established whether the server `mtu` of 576 limits datagrams from the client; the client budget in the code is `transport.mtu − 28`. |
| 5 | `release-connect-ui-2026-11-05/README.md` (header "gate NOT run", item "F2 in release — owner's decision") vs its own "Result" section and the final recheck ([VERIFICATION.md](VERIFICATION.md) section 8) | The gate was run on a dev server with the release flag (`attempt-2`; `attempt-4` and `attempt-5`: `completed: true`, the latter in the final recheck); it was not run on a real `build:prod`. In the code F2 is already disabled entirely in release. The header and the "open question about F2" are outdated. The removed 2026-11-05 handoff also said "not run" — written earlier. |
| 6 | the removed 2026-11-05 handoff ("no connection UI in the production build") vs [release-connect-ui](release-connect-ui-2026-11-05/README.md) | Since the later 2026-11-05 work the connection panel is shown in release as well (code + unit tests + a gate on dev with the flag). The agent-memory note "prod build hides connect UI" is outdated. |
| 7 | `opensa-main/packages/game/src/plugins/mp/mp-connection.ts`, comment on `DEFAULT_BRIDGE_URL` | Refers to `scripts/mp-bridge.ts` — no such file exists; the gateway is `samp-web/src/bridge/server.ts` (`npm run bridge`). |
| 8 | `samp-web/packages/game/src/textdraws/` | Six **empty directories** named like files (`sprite-resolver.ts/`, `model-preview.ts/`, `bounded-cache.ts/`, `three-preview-renderer.ts/`, `sprite-resolver.test.ts/`, `model-preview.test.ts/`); the real files with the same names live in `opensa-main/packages/game/src/textdraws/`. Included in neither `tsconfig.json` nor `npm test`. Looks like an artefact of a failed copy; whether it is safe to delete is not established (other people's files were not touched). |
| 9 | `samp-web/src/client/auth-table.ts` vs `samp-web/src/raknet/tables.ts` (`SAMP_AUTH_TABLE`) | Two copies of the auth-key table; whether the contents match was not compared. |
| 10 | [HANDOFF.md](../HANDOFF.md) | "Updated 2026-11-01"; the baseline test numbers in it contradict each other (739/739 in the baseline, 725 in the rules) and are outdated (final recheck, 2026-11-05: samp-web 828/828). Both HANDOFF and `samp-web/README.md` still refer to `docs/ENGINE_READINESS.md` and `docs/ROADMAP.md`, which no longer exist (removed historical reports, no longer in the repository; the current ones are [STATUS.md](STATUS.md), [LIMITATIONS.md](LIMITATIONS.md), [RUNNING.md](RUNNING.md), [VERIFICATION.md](VERIFICATION.md)) — those links in README/HANDOFF are broken. |
| 11 | [HANDOFF.md](../HANDOFF.md) (frozen: `src/netcode/`, archives/assets, manifests, dependencies, lockfile, fixture) | `src/mp-sync/` is not on the freeze list; in [CODE_GUIDE.md](CODE_GUIDE.md) it is classed as "do not change without reason" at the owner's direction. |
| 12 | `opensa-main/vitest.config.ts` (coverage exclude), `opensa-main/docs/development/test-coverage.md` | The excludes point to a nonexistent `opensa-main/apps/web/src/asset-loader/…` (the loaders moved to `packages/loaders`); the coverage numbers are dated 2026-06-13 (651 tests). |
| 13 | `opensa-main/CLAUDE.md` ("prefer `type` over `interface`") vs the code | In `packages`/`apps` there are ≈ 744 `interface` declarations against ≈ 268 `type`; ESLint allows both. |
| 14 | [README-PLAY.md](../../README-PLAY.md) ("production was verified only in headless") vs [release-harness](release-harness-2026-11-05/README.md), the final recheck ([VERIFICATION.md](VERIFICATION.md) section 8) | headed Brave on Apple M4 (ANGLE Metal) reached "Choose game folder" on the production preview. |
