# SA-MP in the browser

An experimental **SA-MP 0.3.7 / open.mp client that runs in a browser tab**. It joins ordinary SA-MP and open.mp servers
using the [OpenSA](https://github.com/AlexSergey/opensa) engine (TypeScript, three.js, Rapier physics) for the world,
vehicles, physics and UI, and a TypeScript network stack (RakNet, SA-MP session and RPCs) for the multiplayer side.

> **Status: experimental, release not accepted.** Joining, spawning, driving, on-foot play, chat, dialogs, vehicles,
> weapons and several other areas are verified in a real browser against a local open.mp server and, in one case, a
> public server. Comfortable multi-hour play on an arbitrary public server is **not** confirmed. The honest per-subsystem
> matrix is in [samp-web/docs/STATUS.md](samp-web/docs/STATUS.md); known gaps are in
> [samp-web/docs/LIMITATIONS.md](samp-web/docs/LIMITATIONS.md).

**No game assets are included.** You need your own copy of GTA San Andreas; the client reads it locally from the folder
you choose. This is an unofficial, non-commercial interoperability project, not affiliated with Rockstar Games,
Take-Two Interactive, SA-MP or open.mp.

## In-game screenshots

Playing on UIF Freeroam in the browser:

![Players at Los Santos Beach](docs/screenshots/uif-beach.jpg)

![Motorcycles at Los Santos Beach](docs/screenshots/uif-motorcycles.jpg)

![Riding a motorcycle on UIF](docs/screenshots/uif-riding.jpg)

## How it works

A browser cannot send UDP, so a small gateway sits between the page and the game server:

```text
Browser tab                                     Your machine / operator            Game server
OpenSA world, physics, UI
  <-> SA-MP session -> RakNet -> WebSocket/WebRTC  <->  gateway (Node)  <-- UDP -->  SA-MP / open.mp
```

Session and transport are independent of rendering, so the same client core can also be driven from Node for diagnostics.

## Repository layout

Two code bases live side by side and **must stay siblings**: `opensa-main` imports `samp-web/src` through the
`@samp-web` alias (`../samp-web/src`), so one of them alone does not build.

| Path | What it is | License |
|---|---|---|
| [`opensa-main/`](opensa-main/) | The engine and web app (Vite SPA), with the multiplayer plugins. A fork of OpenSA by Aleksandrov Sergey | AGPL-3.0-only, see [`opensa-main/LICENSE`](opensa-main/LICENSE) |
| [`samp-web/`](samp-web/) | The SA-MP network client, the WebSocket/WebRTC to UDP gateway (with a `Dockerfile`), test harnesses and all documentation | Apache-2.0, see [`samp-web/LICENSE`](samp-web/LICENSE) |
| [`omp-server/`](omp-server/) | Only the test fixture for a local open.mp server: the `derby` gamemode source/binary and `config.json` | see the open.mp and SA-MP licenses for the server itself, which is not included |
| [`README-PLAY.md`](README-PLAY.md) | Player guide: what you need, how to launch, what is verified | |

## Quick start (from source)

Requirements: Node.js 22 or newer with npm, a Chromium-based browser with WebGL (Chrome, Edge or Brave; Firefox and Safari are
not supported), your own GTA San Andreas files, and Docker only if you want the bundled local open.mp test server.
The commands below run from the repository root.

```sh
(cd opensa-main && npm ci)
(cd samp-web && npm ci)

# 1. Game data for the dev path: import your own GTA SA copy once (see samp-web/docs/ASSET_IMPORT_READINESS.md), then serve it
(cd opensa-main && npm run serve:static)      # terminal 1, port 3001
# 2. The web app
(cd opensa-main && npm run dev)               # terminal 2, http://localhost:5173
# 3. The gateway
(cd samp-web && npm run bridge)               # terminal 3, ws://127.0.0.1:8765
```

Open `http://localhost:5173`, choose **Run Extended SA [local only]**, enter a server address (`IPv4:port`) and a nickname, and connect. The client uses the local gateway automatically.
The production build (`npm run build:prod` in `opensa-main`) reads game data directly from the folder you pick, so a hosted copy needs no game files.
Full instructions, ports, the test server and troubleshooting: [samp-web/docs/RUNNING.md](samp-web/docs/RUNNING.md); the player view:
[README-PLAY.md](README-PLAY.md).

Checks: `npm run typecheck` and `npm test` in `samp-web`; `npm run lint` and `npm test` in `opensa-main` (the latter needs a local
GTA copy for its real-asset fixtures). There is no CI in this repository.

## Running the gateway for other people

`npm run bridge` accepts any target, with no token and no limits, which is fine on your own machine. A **public** gateway must be
restricted (`BRIDGE_ALLOW_TARGETS`, `BRIDGE_BLOCK_PRIVATE_TARGETS`, `BRIDGE_ALLOWED_ORIGINS`, `BRIDGE_ACCESS_TOKEN`, rate and session
limits, TLS). A container recipe is in [`samp-web/Dockerfile`](samp-web/Dockerfile). Variables and reverse-proxy examples:
[samp-web/docs/BRIDGE.md](samp-web/docs/BRIDGE.md) and [RUNNING.md](samp-web/docs/RUNNING.md) section 5.

For a hosted client, set `VITE_MP_BRIDGE_URL` to the gateway's `wss://` URL when building the web app. This value is public in the client bundle; do not embed a private secret in it.

## Documentation

Everything is indexed in [samp-web/docs/README.md](samp-web/docs/README.md). Start with:

| Document | Purpose |
|---|---|
| [samp-web/README.md](samp-web/README.md) | The client: status, architecture, code layout |
| [samp-web/docs/STATUS.md](samp-web/docs/STATUS.md), [LIMITATIONS.md](samp-web/docs/LIMITATIONS.md) | What works, what is unverified |
| [samp-web/docs/ARCHITECTURE.md](samp-web/docs/ARCHITECTURE.md), [CODE_GUIDE.md](samp-web/docs/CODE_GUIDE.md) | How the code is built, where things live |
| [samp-web/docs/VERIFICATION.md](samp-web/docs/VERIFICATION.md) | How behaviour is verified in a real browser |
| [samp-web/docs/DISTRIBUTION.md](samp-web/docs/DISTRIBUTION.md) | What ships, what never ships, release checklist |
| [opensa-main/README.md](opensa-main/README.md), [CONTRIBUTING.md](opensa-main/CONTRIBUTING.md) | The engine |

## What is deliberately not in this repository

GTA San Andreas files and anything derived from them (including the imported `opensa-main/static/` archives), `gta_sa.exe`,
`samp.dll`, server binaries, the reference source trees used for analysis (`gta-reversed`, SA-MP, open.mp, reference clients),
build output and `node_modules`. `.gitignore` enforces this. In the docs, `<repo>` means the root directory of this repository.

## License

- `opensa-main/`: **AGPL-3.0-only**. Copyright (c) 2026 Aleksandrov Sergey and contributors.
- `samp-web/`: **Apache-2.0**.
- The combined work (the built web application, which bundles `samp-web/src`) is distributed under the AGPL-3.0 terms of `opensa-main`;
  if you run a modified version as a network service, offer its source to your users.
- Game data, names and trademarks belong to their owners and are not covered by any license here. Rights holders: see the takedown
  contact in [`opensa-main/README.md`](opensa-main/README.md#legal--takedowns).
