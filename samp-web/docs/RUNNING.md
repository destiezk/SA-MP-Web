# Running: dev path, production path, gateway, parameters

The canonical guide to running the browser SA-MP 0.3.7 / open.mp client on the OpenSA engine.
Readiness state: [STATUS.md](STATUS.md); limitations: [LIMITATIONS.md](LIMITATIONS.md); verification order:
[VERIFICATION.md](VERIFICATION.md). A short player guide: [README-PLAY.md](../../README-PLAY.md).

**Release not accepted.** Everything below describes a local run from the source tree. There is no ready-made hosting or installer in
the repository; the application and gateway addresses for a hosted version are provided by its operator. Commands and paths are given for this
machine (`/Users/roman/Downloads/SA webasm`); elsewhere, replace the root.

## 1. Requirements

| What | Why | Note |
|---|---|---|
| Node.js + npm | Vite, `tsx`, the gateway, harnesses | `engines` is not set in `package.json`; [BRIDGE.md](BRIDGE.md) specifies the global `WebSocket` from Node ≥ 22; this machine has Node v26.12.1 |
| Docker Desktop | only for the local open.mp server (the `omp-server` container) | image `omp/run:ubuntu-22.04`, linux/amd64; on Apple Silicon the 32-bit server binary runs under QEMU ([SERVER.md](SERVER.md) §1) |
| Brave or Chromium with WebGL | the client and gate | only Brave/Chromium on one Mac (Apple M4, ANGLE/Metal) was tested. Firefox and Safari are out of scope |
| File System Access API (`showDirectoryPicker`) | the production path only (GTA folder selection) | present in Chromium-based browsers (Chrome, Edge); absent by default in Brave 156 (the client then uses the `<input webkitdirectory>` fallback, which cannot remember the folder); absent in Firefox/Safari |
| **Your own copy of GTA San Andreas** | game data | not distributed with the client. On this machine: `GTA San Andreas/` in the project root |
| A compatible WebSocket ⇄ UDP gateway | the browser cannot send UDP itself | locally - `npm run bridge` in `samp-web` (§5); with an operator - any compatible one |

Dependencies (`node_modules`), imported archives `opensa-main/static/games/` and services on this machine are already
prepared: reuse them, do not reinstall or rebuild as a routine. Before starting, check that the
needed service is not running (`lsof -i :5173`, `docker ps`) and that there is no lock file `/tmp/samp-overnight.lock`
(see [VERIFICATION.md](VERIFICATION.md)).

## 2. Ports

| Port | What | Where it comes from |
|---|---|---|
| 5173 | Vite dev server (`npm run dev`), HMR disabled | Vite default; `server.hmr: false` in [vite.config.ts](../../opensa-main/vite.config.ts) |
| 3001 | static server for game archives (`npm run serve:static`), CORS `*` | [serve-static.ts](../../opensa-main/scripts/serve-static.ts), overridden by `PORT`; in `.env`: `VITE_STATIC_URL=http://localhost:3001` |
| 8765 | the `npm run bridge` gateway (by default `127.0.0.1` only) | `BRIDGE_PORT` / `BRIDGE_HOST` |
| 4174 | `vite preview` of the production build for gate scripts | the port is set by the launcher: `vite preview --host 127.0.0.1 --port 4174 --strictPort` (Vite's own default is 4173) |
| 7777 | local open.mp server: UDP (game and query), TCP (artwork) | [SERVER.md](SERVER.md) |
| 8766 | the second, "public" gateway from old harnesses | **no longer needed**: the allowlist, cooldown and the separate :8766 from old descriptions were removed, the harness takes any configured WebSocket gateway (by default :8765) |

## 3. Dev path (local development and verification)

Each service in its own terminal; do not start ones that are already running.

```sh
# 0. Local open.mp server (optional, needed for 127.0.0.1:7777)
docker start omp-server

# 1. Game data (port 3001)
cd "/Users/roman/Downloads/SA webasm/opensa-main"
npm run serve:static

# 2. Web app (port 5173)
cd "/Users/roman/Downloads/SA webasm/opensa-main"
npm run dev

# 3. Gateway (127.0.0.1:8765)
cd "/Users/roman/Downloads/SA webasm/samp-web"
npm run bridge
```

1. Open `http://localhost:5173` and choose **Run Extended SA [local only]** (the item exists only in dev: `devOnly` in
   [game-config.tsx](../../opensa-main/apps/web/src/game-config.tsx)). Close the start hint if it covers the buttons.
2. In the multiplayer panel: **Server address** (`IPv4:port`; the browser client does not accept a host name), **Nickname**
   (3-24 characters). For the local test server - `127.0.0.1:7777`; this is the address **from the gateway's point of view**.
3. **Connection settings**: the transport (`websocket` or `webrtc`) and **Bridge URL** (default `ws://127.0.0.1:8765`).
   Values are stored in `localStorage` (`mp.address`, `mp.bridgeUrl`, `mp.connectionType`, `mp.nickname`, `mp.textEncoding`).
4. **Connect**, then **SPAWN** if the server shows a spawn selection. Return focus from the chat to the game before driving and shooting.
5. HMR is disabled: source edits apply only by reloading the page. The `samp-web/src` sources are served by Vite
   directly (`@samp-web`), so a parallel edit during a session must not reload the page by itself.

Preparing the archives (if `opensa-main/static/games/original-extend-0.2.0/` is missing): `npm run import:gta` in
`opensa-main` (`scripts/import-gta.ts`; options `--source`, `--addon-dir`, `--audit-only`, `--report`; details are in
`docs/ASSET_IMPORT_READINESS.md`). The source files are read in place.

### 3.1 The open.mp server in the `omp-server` container

open.mp version 1.5.8.3079, the volume `/Users/roman/Downloads/SA webasm/omp-server` is mounted at `/opt/open.mp`; port 7777 UDP+TCP;
RCON `dev123`. The full description, the query protocol and join details are in [SERVER.md](SERVER.md).

- **Which gamemode.** The active `config.json` contains `"main_scripts": ["derby 1"]` - this is not `simpletdm`, as stated in
  [SERVER.md](SERVER.md) (which describes the initial launch). `omp-server/gamemodes/derby.pwn` is a modified fixture with commands
  for the gate (`/vcsetup`, `/vproad`, `/vdmg`, `/trainsetup`, `/airfield`, etc.). Changing `config.json` or the fixture requires
  the owner's explicit consent with hashes before/after.
- **Active fixture "v6":** `derby.pwn` SHA-256 `ccd0d426e46b0cdcf8946a10e2bdcdd6fe68b6d8d30f8b94b352d98b7324cf65`,
  `derby.amx` `39693c4bacaa12677648b3b0afd182b305092a4468822b4c7c2039d04ddbb927`.
  Check: `shasum -a 256 omp-server/gamemodes/derby.pwn omp-server/gamemodes/derby.amx`.
- **Container management:** `docker ps --filter name=omp-server`, `docker logs -f omp-server`, `docker start omp-server`.
  On this Docker Desktop `docker restart` sometimes leaves dead proxies for the published ports: use
  sequential `docker stop` and `docker start` with a pause and check with an SA-MP INFO query from the host
  ([SERVER.md](SERVER.md) §5, the 11-byte open.mp query is needed). A crash with `qemu: uncaught target signal 11` on stop
  is cosmetic.

#### Compiling Pawn through the container

**Do not compile over `derby.pwn` directly.** A failed `pawncc` call may delete `derby.amx`. The accepted procedure is to
compile a copy under a temporary name, without installing and without a restart (this is how `prepare-compile.py` is organized in
[menu-roundtrip-2026-11-04](menu-roundtrip-2026-11-04/README.md) and [vehicle-lights-evidence-2026-11-05](vehicle-lights-evidence-2026-11-05/README.md)):

```sh
cd "/Users/roman/Downloads/SA webasm"
cp <proposed>.pwn omp-server/gamemodes/<name>-temp.pwn
docker exec omp-server sh -c 'cd /opt/open.mp && LD_LIBRARY_PATH=/opt/open.mp/qawno ./qawno/pawncc gamemodes/<name>-temp.pwn -i./qawno/include -ogamemodes/<name>-temp.amx'
# check the return code and the log; save the SHA-256 of .pwn and .amx; delete the temporary files afterwards
```

Installation (only after a successful compilation, with no other clients or gates on the server): record the SHA before, `cp` the pair to
`omp-server/gamemodes/derby.{pwn,amx}`, record the SHA after, restart the container (see the caveat about `docker restart`),
wait for the line `Legacy Network started on port 7777` in `docker logs`.

#### Restoring v6 by SHA

Archived copies of v6 are in `menu-roundtrip-2026-11-04/fixture/derby-v6-before.{pwn,amx}` and
`vehicle-lights-evidence-2026-11-05/fixture/derby-v6-before.{pwn,amx}` (in `steering-driveby-2026-11-05/fixture/` - only the `.pwn`).

```sh
cd "/Users/roman/Downloads/SA webasm"
F=samp-web/docs/menu-roundtrip-2026-11-04/fixture
cp $F/derby-v6-before.pwn omp-server/gamemodes/derby.pwn && cp $F/derby-v6-before.amx omp-server/gamemodes/derby.amx
shasum -a 256 omp-server/gamemodes/derby.pwn omp-server/gamemodes/derby.amx   # must match the v6 SHA above
docker stop omp-server && sleep 3 && docker start omp-server                  # then check with an INFO query
```

Known temporary fixtures (all are additive copies of v6; after a gate v6 is restored):

| Fixture | PWN SHA-256 (beginning) | AMX SHA-256 (beginning) | Purpose |
|---|---|---|---|
| v6 (active) | `ccd0d426…` | `39693c4b…` | baseline |
| menu | `02c8a57b…` | `c5996c7c…` | RPC 76-78, `/menuproof` |
| lights | `bf52df9a…` | `a0c24f7d…` | `/vlights`, RPC 106 |
| steering | `8d4eda18…` | `60cbbe2d…` | `/sdon`, `[sdshot]`; the steering phases were never run |

The full hashes are in `compiled.json` of the corresponding `fixture/` directory.

## 4. Production path

The production build needs no network for game data: the browser reads data from the GTA install folder chosen by the player.
It has no **Run Extended SA** item - only **Run San Andreas [local only]**.

```sh
cd "/Users/roman/Downloads/SA webasm/opensa-main"
npm run build:prod        # tsc -b && OPENSA_NO_VIEWERS=true OPENSA_DEBUGGER_HIDE=true vite build  -> dist/
npm run preview           # vite preview; for a gate the port is set explicitly: node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4174 --strictPort
```

- `build:prod` removes the dev viewer pages and hides the F2 debugger entirely (F2 opens nothing, the F2 hint is not
  shown). The multiplayer panel (Server address, Nickname, Connection settings, Connect, the chat line) is **shown** in release.
  The build and `dist/`: after checks, `dist/` was deleted in past sessions - the coordinator decides.
- Folder selection: **Run San Andreas [local only]** → **Choose game folder** → the native dialog
  `showDirectoryPicker({id:'opensa-game', mode:'read'})`. The handle is saved in IndexedDB (`opensa-loader` / `handles` /
  `gameDir`, per origin) and restored on the next launch if the permission is still valid. There is no cache of parsed
  data: data is read from disk on every launch; `gta3.img` (~1 GB) is read lazily by entries (`File.slice`).
- The loader builds a catalog of **all** files in the chosen folder; an incomplete installation produces an explicit report (fatal: required
  files; warnings: skins, vehicles, weapons, radar, SAMP) rather than "the wrong models" -
  [local-loader-coverage](local-loader-coverage-2026-11-05/README.md).
- The gateway address is not known in advance in production: enter it in **Connection settings → Bridge URL**. An HTTPS page needs
  `wss://` (the value `ws://127.0.0.1:8765` is suitable only for a gateway on the same computer). The gateway token, if the operator
  enabled it, is passed in the URL: `wss://gw.example.com/?token=...` (the client keeps the path and query and adds `target=` itself).
- Build `.env`: `VITE_STATIC_URL` (default `http://localhost:3001`), `VITE_GA_ID`. For a real deployment the configuration
  must be set by the operator ([release-chromium-2026-11-04](release-chromium-2026-11-04/README.md)). `build:prod` also
  builds `deploy/.htaccess` into `dist/`.
- **Not verified:** real folder selection through an OS dialog, loading the world from it (time and size), connection and menu round trip
  in the built bundle, `wss://`. Ready scripts for this are in [release-harness-2026-11-05](release-harness-2026-11-05/README.md)
  (a person at the dialog is needed). A cold start up to the "Choose game folder" screen was verified in Brave (shell about 241 KB); connection
  through the UI was verified on the dev server with the release flag, not on `build:prod` ([release-connect-ui-2026-11-05](release-connect-ui-2026-11-05/README.md)).
  State: [STATUS.md](STATUS.md).

## 5. Gateway (bridge)

```sh
cd "/Users/roman/Downloads/SA webasm/samp-web"
npm run bridge            # tsx src/bridge/server.ts; env BRIDGE_* - gateway-config.ts
```

The gateway is a thin relay: each binary WebSocket frame = one UDP datagram to the target `ws://HOST:PORT/?target=HOST:PORT`, each
reply datagram = one frame. It also answers WebRTC signaling (`?signal=ROOM`, `{"type":"join","target":...}`)
if `node-datachannel` loads. A session with no traffic for 60 s is closed (idle timeout). The protocol, close codes (4400, 4403, 4408, 4409) and
HTTP refusals (401, 403, 429, 503) are in [BRIDGE.md](BRIDGE.md).

**By default there are no restrictions.** Without variables other than the port and address, the gateway accepts any syntactically valid target
(loopback, LAN, public servers; any number of servers), with no token, no Origin check and no limits, and nothing
refuses at startup. All restrictions are opt-in and are needed only by the operator of a **public** gateway. The configuration is read in
[gateway-config.ts](../src/bridge/gateway-config.ts); an error in a value is a startup error (exit code 2, one line with the reason),
a typo does not silently disable protection. Boolean values: `1/true/yes/on` and `0/false/no/off/empty`; numbers are non-negative integers.
An empty value for security parameters (`ALLOW_TARGETS`, `ALLOWED_ORIGINS`, `ACCESS_TOKEN`, `TLS_*`) is also an error.

| Variable | Default | What it does |
|---|---|---|
| `BRIDGE_PORT` | `8765` (0-65535) | listener port |
| `BRIDGE_HOST` | `127.0.0.1` | bind address; a non-loopback value enables "public" mode |
| `BRIDGE_PUBLIC=1` | off | treat a loopback bind as public (behind a reverse proxy): the same startup warning line, `*` in origin is forbidden; it restricts nothing by itself |
| `BRIDGE_ALLOW_TARGETS` | unset = any target | allowlist: `host:port`, `A.B.C.D:port`, `A.B.C.D/N:port` (prefix 8-32), `host:*`, `*:port`, `*:*`. A target outside the list - close 4403. IPv6, non-canonical IPv4 (`2130706433`, `0x7f.1`, `127.1`), `*.example.com`, empty elements - startup error |
| `BRIDGE_BLOCK_PRIVATE_TARGETS=1` | off | refuse loopback/private/link-local/CGNAT/multicast/reserved, checked against the **resolved** address (one name resolution, no rebinding); only an explicit IP/CIDR rule can bring one back |
| `BRIDGE_REQUIRE_ALLOWLIST=1` | off | do not start without `BRIDGE_ALLOW_TARGETS` |
| `BRIDGE_ALLOWED_ORIGINS` | unset = not checked | exact origins, comma-separated; on mismatch HTTP 403; `*` is forbidden with a non-loopback bind or `BRIDGE_PUBLIC=1` |
| `BRIDGE_ALLOW_MISSING_ORIGIN=1` | off | with origins set, accept requests without an Origin header (non-browser clients) |
| `BRIDGE_ACCESS_TOKEN` | unset = not required | shared secret: `?token=` or `Sec-WebSocket-Protocol: samp-bridge, bridge-token.<secret>`, otherwise 401; constant-time comparison, not logged; shorter than 16 characters - a warning |
| `BRIDGE_MAX_SESSIONS` | unset or `0` = unlimited | total connection cap (relay and signal rooms); 503 |
| `BRIDGE_MAX_SESSIONS_PER_IP` | unset or `0` = unlimited | per-IP cap (IPv6 by /64); 429 |
| `BRIDGE_RATE_MAX` | unset or `0` = unlimited | maximum new connections per IP per window; 429 |
| `BRIDGE_RATE_WINDOW_MS` | `60000` (≥ 1) | the window for `BRIDGE_RATE_MAX` |
| `BRIDGE_TRUST_PROXY=1` | off | behind a reverse proxy: the limit key is the last element of `X-Forwarded-For`; with a non-loopback bind - a spoofing warning |
| `BRIDGE_TLS_CERT`, `BRIDGE_TLS_KEY` | unset | PEM files, the listener serves `wss://` itself (both are required); restart after certificate renewal |
| `BRIDGE_DISABLE_WEBRTC=1` | off | do not load `node-datachannel`; signal rooms remain a harmless text relay between two browsers |

An example for a public gateway behind a proxy (see [BRIDGE.md](BRIDGE.md) §6 for the walkthrough, the allowlist syntax, and the Caddy and nginx configs,
which were checked only by reading documentation and **were not run**):

```sh
BRIDGE_HOST=127.0.0.1 BRIDGE_PUBLIC=1 BRIDGE_TRUST_PROXY=1 \
BRIDGE_ALLOW_TARGETS=game.example.com:7777 BRIDGE_BLOCK_PRIVATE_TARGETS=1 \
BRIDGE_ALLOWED_ORIGINS=https://play.example.com \
BRIDGE_ACCESS_TOKEN=$(openssl rand -hex 24) BRIDGE_DISABLE_WEBRTC=1 \
BRIDGE_MAX_SESSIONS_PER_IP=8 BRIDGE_RATE_MAX=30 npm run bridge
```

What remains unprotected without a firewall: traffic DoS (the limits cover only the number of connections), UDP amplification through an
allowed target, ICE candidates in WebRTC mode, a token in the URL is visible to whoever uses it
([gateway-hardening-2026-11-05](gateway-hardening-2026-11-05/README.md)). It was verified live only on loopback (401 without a token,
4403 for a foreign target, the token did not reach the log); `wss://` on a real domain was not verified.

## 6. Page and build parameters

Query string parameters are read in code and need no rebuild:

| Parameter | Effect | Where |
|---|---|---|
| `?drivebyfreeaim=1` | free aim and camMode 55 for drive-by from a vehicle (driver, passenger); without the parameter, a fixed barrel and camMode 53 remain (off by default, the passenger gate runs without it) | `canvas-host.tsx` |
| `?nocull=1` | debug: disables frustum culling of all streamed meshes every frame (if a "vanished" model appears, the bounding sphere is to blame) | `canvas-host.tsx` |
| `?shadowdebug=1` | debug: colors the shadow caster and draws the sun-shadow frustum | `canvas-host.tsx` |
| `?gangzonequads=1` | debug: also draw gang zones as quads in the 3D world (by default only the radar/map, as in vanilla) | `plugins/render-fix-gangzone-quads.ts` |
| `?framestats=1` | enable frame statistics collection; the object is always available as `window.__opensaFrameStats` | `diagnostics/frame-stats.ts` |
| `viewer.html?tab=…` | a dev viewer tab (dev only, viewer pages are not part of `build:prod`) | `apps/viewer/src/shell.ts` |

Build and run environment variables:

| Variable | Effect |
|---|---|
| `OPENSA_DEBUGGER_HIDE=true` | build-time: defines `__DEBUGGER_HIDE__` - the F2 debugger and its hint are disabled, the connection panel remains. `build:prod` sets it itself. To check release behavior on the dev server: `OPENSA_DEBUGGER_HIDE=true npm run dev` (the [release-connect-ui](release-connect-ui-2026-11-05/README.md) gate rejects dev without the flag) |
| `OPENSA_NO_VIEWERS=true` | build-time: the build includes only `index.html`, without viewer pages; together with the previous one it yields `isProdDeploy` |
| `VITE_STATIC_URL` | where the client gets game archives in the fetch path (default `http://localhost:3001`) |
| `VITE_GA_ID` | visitor analytics identifier; empty - analytics is not attached |
| `PORT` | the `serve:static` port (default 3001) |

`VITE_ASSET_LOADER` is mentioned only in the type comments of `packages/loaders`; menu items choose the loader through
`assetLoader` in `game-config.tsx` (`original` → `local`, `original-extend` → `fetch`).

The gate script variables (`ENGINE_PROOF_OUTPUT_DIR`, `OPENSA_WORKSPACE_ROOT`, `OPENSA_PROOF_URL`, `OPENSA_BROWSER_EXECUTABLE`,
`GTA_DIR`, etc.) are described in [VERIFICATION.md](VERIFICATION.md).

Controls: WASD - movement, mouse - camera, RMB - aim, LMB - fire, Shift - sprint, Space - jump or handbrake, Enter -
enter/exit a vehicle, Q/2 - change weapon, T - chat, Tab - player list, F2 - local debugger (dev only). In an airplane
and helicopter W/S are thrust, A/D roll, arrows pitch, Q/E yaw, G is the airplane landing gear.

## 7. Common problems

| Symptom | Cause and action |
|---|---|
| "Cannot connect" right after the machine reboots | no service is running: Vite, `serve:static`, the gateway, the container; bring them up per §3 (this happened on 2026-11-01) |
| Connect fails silently, the page shows a generic failure | the gateway is not listening, wrong Bridge URL; an HTTPS page needs `wss://`; the browser does not show 401/403/429/503 (only a generic failure is visible), a 4403 close is visible in the code and reason |
| "Enter a server as IPv4:port…" | the client accepts only an IPv4 literal; resolve the host name beforehand |
| The server at `127.0.0.1:7777` does not respond | `docker ps` (the `omp-server` container is Up), an INFO query from the host; is Docker Desktop running? (the daemon socket went missing; the container's exit code 137 was not established as the cause) |
| After `docker restart` the ports do not respond | repeat stop and start with a pause and check with an INFO query (see §3.1) |
| `derby.amx` vanished after compilation | a failed in-place `pawncc`; restore v6 by SHA (§3.1) and compile only a copy under a temporary name |
| Dev: loading hung on assets | `serve:static` is not running or `VITE_STATIC_URL` points elsewhere; the first load pulls a noticeable volume (about 1.1 GB of packed data, about 300 MB on a cold load by an old measurement) |
| Production: no Extended SA in the menu | by design; choose **Run San Andreas [local only]** and your own folder |
| Production: after a browser restart it asks for folder permission again | expected Chromium behavior for a saved handle (a hypothesis, not measured); choose "Allow this time" if you do not want to change the behavior |
| The F2 hint covers the panel | in release the hint is disabled; in dev, close it |
| "CLICK TO PLAY" after losing focus | a harmless overlay; click the canvas |
| The gate browser does not start (SIGABRT, `EPERM`) | launch from a sandbox: Brave without CDP (attempt 18) and `tsx` without an IPC socket; run from an ordinary context |

## 8. Tests and types

| Where | Command |
|---|---|
| samp-web | `npm run typecheck` (`tsc --noEmit`), `npm test` (`tsx --test src/**/*.test.ts`) |
| opensa-main | `npx tsc -b`, `npm test` (`vitest run`), `npm run build:prod` |

Known background: in opensa-main 4 `gta-sa-world.adapter.integration` tests give ENOENT (no fixture), and in an extended run of
`packages apps` another 54 ENOENT on `tests/original/*` (renderware); these are not regressions. Unit tests by themselves do not
prove game behavior - see [VERIFICATION.md](VERIFICATION.md).

## 9. Sources

[README-PLAY.md](../../README-PLAY.md), [samp-web/README.md](../README.md), [HANDOFF.md](../HANDOFF.md),
[BRIDGE.md](BRIDGE.md), [SERVER.md](SERVER.md), [CONNECT_FLOW.md](CONNECT_FLOW.md),
[opensa-main/README.md](../../opensa-main/README.md), `package.json` of both projects,
[gateway-config.ts](../src/bridge/gateway-config.ts).
