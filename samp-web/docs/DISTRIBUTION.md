# Distribution brief

How to publish this project as an open-source release: what ships, what must never ship, and which decisions the owner still has to make.
This is a planning document, not legal advice. Running: [RUNNING.md](RUNNING.md); readiness: [STATUS.md](STATUS.md);
limitations and release policy: [LIMITATIONS.md](LIMITATIONS.md); the gateway: [BRIDGE.md](BRIDGE.md).

## 1. Two code bases that ship together

| Part | What it is | License |
|---|---|---|
| `opensa-main/` | the engine and web app (Vite SPA) | AGPL-3.0-only (`package.json`, `opensa-main/LICENSE`) |
| `samp-web/` | the SA-MP network client, the gateway and the harnesses | none yet: no `LICENSE` file and no `license` field |

`opensa-main` imports `samp-web/src` as source through the `@samp-web` alias (`../samp-web/src` in `opensa-main/vite.config.ts` and
`opensa-main/tsconfig.json`). The two directories therefore **must be siblings**, and a release of one without the other does not build.

Because `samp-web` is linked into the AGPL-3.0 bundle, it has to be released under AGPL-3.0-compatible terms. Choosing the license
(most simply AGPL-3.0 as well) is the owner's decision; add a `LICENSE` file and a `license` field to `samp-web/package.json` once it is made.

## 2. Recommended repository layout

**One monorepo with two top-level directories** `opensa-main/` and `samp-web/`. This needs zero code changes and the alias stays valid.
A later, optional step is moving `samp-web` into `opensa-main/packages/` as a workspace package; that is a separate refactor and is not required for a release.

Root files to add:

- `LICENSE` - the chosen license text.
- `README.md` - a short overview that points at [samp-web/README.md](../README.md) and [README-PLAY.md](../../README-PLAY.md).
- `.gitignore` - at least `node_modules`, `dist`, `opensa-main/static/games`, game archives and any GTA data.
- CI - typecheck (`tsc` in both projects), unit tests (`npm test` in `samp-web`, vitest in `opensa-main`), and `npm run build:prod`.

## 3. Deliverables

### 3.1 The static client

The output of `npm run build:prod` in `opensa-main` (`dist/`), a static SPA.

- **HTTPS is required** in production: `showDirectoryPicker` and Cache Storage need a secure context.
- Apache hosting, including the generated `.htaccess`, is described in `opensa-main/deploy/README.md`.
- The production build reads game data from the folder the player chooses, so the hosting needs no game files.

### 3.2 The gateway

A Node service, `samp-web/src/bridge/server.ts`, started with `npm run bridge` in `samp-web`.

- A container image recipe is in `samp-web/Dockerfile` (+ `.dockerignore`; build context is `samp-web/`): `docker build -t samp-web-gateway samp-web`,
  `docker run --rm --init -p 8765:8765 samp-web-gateway`. It runs `tsx src/bridge/server.ts` as the non-root `node` user, binds `0.0.0.0`
  inside the container and has a TCP healthcheck. Like `npm run bridge` it has **no restrictions by default**; set the `BRIDGE_*` variables for a public instance.
  **Verified 2026-11-06 (Docker Desktop 29.9.2):** `docker build` succeeds (image 412 MB), the container is healthy and runs as `node`; the
  Linux `node-datachannel` loads (WebRTC signal rooms are on); a full join (query, RakNet handshake, class, spawn, vehicle stream-in) against the
  local fixture through the container works (target = the Docker host IP, because `connect-ws.ts` resolves names locally). With
  `BRIDGE_TLS_CERT/KEY` (self-signed), `BRIDGE_ACCESS_TOKEN`, `BRIDGE_ALLOWED_ORIGINS` and `BRIDGE_ALLOW_TARGETS` set, probes over `wss://` gave:
  no/wrong token HTTP 401, wrong origin HTTP 403, target outside the allowlist close 4403 (also for `127.0.0.1`), correct token and origin
  relay a SAMP query (token as `?token=` and as `Sec-WebSocket-Protocol: bridge-token.*` both work). Not tested: the rate limit, a real domain/certificate, a reverse proxy.
- When the page is served over https, the gateway must be reachable over `wss://`: either set `BRIDGE_TLS_CERT` and `BRIDGE_TLS_KEY`
  or put a reverse proxy in front ([BRIDGE.md](BRIDGE.md) §6, [RUNNING.md](RUNNING.md) §5).
- **By default the gateway has no restrictions** (any target, no token, no limits). For a public instance enable at least the rate and session limits
  (`BRIDGE_MAX_SESSIONS_PER_IP`, `BRIDGE_RATE_MAX`) and `BRIDGE_BLOCK_PRIVATE_TARGETS=1`; consider an allowlist, origins and a token
  (full variable table in [RUNNING.md](RUNNING.md) §5).

### 3.3 Optional development tooling

The open.mp test server fixture: the derby gamemode source and the server config only. See [SERVER.md](SERVER.md). **Never ship server binaries or `samp.dll`.**

## 4. Never ship, never commit

| What | Why |
|---|---|
| GTA San Andreas files and anything derived from them, including `opensa-main/static/games` (about 2.1 GB, built by `npm run import:gta`) | copyrighted game data; players must bring their own |
| `gta_sa.exe`, `samp.dll` | proprietary binaries |
| The reference source trees `gta-reversed-master`, `SA-MP-main`, `reference-samp-source`, `revcdos-main`, `open.mp-master` | read-only analysis aids with their own licenses |
| `omp-server` runtime binaries | third-party binaries; ship only the gamemode source and config |
| `node_modules`, build output (`dist/`) | build leftovers |
| Evidence screenshots and logs in the `samp-web/docs` dossiers (several GB) | too large for a repository; keep only the harness scripts and READMEs documented as active ([README.md](README.md)), or publish the evidence separately as release assets |

**Licensing flag for the owner.** The 512 `ID_AUTH_KEY` challenge/response pairs (`samp-web/src/client/auth-table.ts`, `samp-web/src/raknet/tables.ts`)
were extracted from SA-MP's server library. Check their licensing before any public release.

## 5. How players use it

1. Open the hosted page in a Chromium-based browser (Chrome, Edge). Stock Brave has no `showDirectoryPicker`: the client falls back to a plain folder chooser (the folder is not remembered).
2. Choose their own GTA San Andreas folder (the production path, **Run San Andreas [local only]**).
3. Enter a server address (an IPv4 literal and port) and a nickname.
4. The page talks to a gateway over WebSocket or WebRTC; the gateway talks UDP to the SA-MP / open.mp server.

The player-facing guide is [README-PLAY.md](../../README-PLAY.md). Firefox and Safari are not supported (no `showDirectoryPicker`).

## 6. Release checklist

- [ ] License decision (both code bases) and repository layout decision.
- [x] Gateway Dockerfile written and built (2026-11-06); `wss://` with token/origin/allowlist checked on loopback.
- [ ] Remove or confirm disabled the dev-only features (the F2 debugger, `Run Extended SA`, dev query parameters in [RUNNING.md](RUNNING.md) §6).
- [ ] `build:prod` smoke test in headed Brave.
- [ ] Real folder-picker verification by the owner (a person at the native dialog; scripts in [release-harness-2026-11-05](release-harness-2026-11-05/README.md)).
- [ ] Documented support matrix: Chromium-based browsers; Brave uses the `webkitdirectory` fallback (no remembered folder).
- [ ] Versioning and a changelog.
- [ ] Licensing check of the `ID_AUTH_KEY` tables (section 4).
