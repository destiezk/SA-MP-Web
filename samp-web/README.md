# samp-web — SA-MP in the browser

A TypeScript SA-MP 0.3.7-R5-compatible client integrated with the OpenSA engine. Target: ordinary SA-MP/open.mp
freeroam/DM play in Chromium/Brave with the user's own GTA SA game files (three.js rendering, Rapier physics).
No game assets are distributed. This package is the network layer (netcode, RakNet, bridge, session); the game
engine lives in `../opensa-main/`.

Player-facing launch guide: [README-PLAY.md](../README-PLAY.md) (launch and play, what is verified, what is not).

## Status

**The release is not accepted.** The local development path and a number of scenarios are verified in a real browser;
comfortable multi-hour play on an arbitrary ordinary server is not confirmed. Per-subsystem state, last proofs and next steps:
[docs/STATUS.md](docs/STATUS.md). What is unverified and which approximations (`[JUDGEMENT]`) exist:
[docs/LIMITATIONS.md](docs/LIMITATIONS.md).

## Quick start

Full instructions, services, ports, fixture hashes and checks: [docs/RUNNING.md](docs/RUNNING.md). In short, from the
repository root (`<repo>`, the directory that contains `opensa-main/` and `samp-web/`), one terminal each, starting only what is not already running:

```sh
docker start omp-server                                   # local open.mp fixture, UDP/TCP 7777
cd opensa-main && npm run serve:static                    # imported assets, :3001
cd opensa-main && npm run dev                             # game client, http://localhost:5173 (HMR off)
cd samp-web    && npm run bridge                          # WebSocket <-> UDP bridge, :8765
```

Open `http://localhost:5173`, choose **Run Extended SA [local only]**, connect to `127.0.0.1:7777` with a fresh nickname.
Before starting clients or touching `opensa-main`, check `/tmp/samp-overnight.lock` and `/tmp/verify-public-run.lock`
(see [HANDOFF.md](HANDOFF.md)). Controls: WASD, mouse, Shift, Space, Enter (vehicle), RMB aim, LMB fire, Q/2 weapons, Tab, F2.

## Architecture

```text
OpenSA world / physics / UI
          ^v mp-connection facade
Browser worker: SA-MP session -> RakNet -> WS or WebRTC
                                            ^v
                                      local bridge -> UDP -> SA-MP/open.mp
```

Node diagnostics can drive the session directly over UDP. Session and transport are independent of rendering. Wire
formats are checked against native open.mp sources; tests that reuse one codec on both sides are not wire evidence.
Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (how the code is built) and [docs/CODE_GUIDE.md](docs/CODE_GUIDE.md)
(where things live, how to add an RPC/packet/effect, tests and proofs).

| Location | Responsibility |
|---|---|
| `src/client/`, `src/worker/` | Session/RPC state and browser worker facade |
| `src/raknet/`, `src/bridge/` | RakNet and browser-to-UDP transport |
| `src/netcode/` | Frozen verified codecs (do not change without cause) |
| `../opensa-main/packages/game/src/plugins/mp/` | World/entity integration |
| `../opensa-main/apps/web/src/ui/` | Browser game wiring and UI |
| `../open.mp-master/`, `../gta-reversed-master/` | Native protocol/server and game behavior references |
| `../omp-server/` | Bind-mounted local server and Pawn fixture (active fixture v6, gamemode `derby`) |

## Verification

Unit tests alone do not establish gameplay. Acceptance needs real input, independent native callbacks, actual geometry,
inspected screenshots and owned teardown. Principles, the gate infrastructure and the catalog of active harnesses:
[docs/VERIFICATION.md](docs/VERIFICATION.md). Typical checks here: `npm run typecheck`, `npm test`; the engine production
build runs in `../opensa-main/` (`npm run build`). Follow the [OpenSA guidelines](../opensa-main/CLAUDE.md).

## Documentation map

Index of everything: [docs/README.md](docs/README.md).

| Document | Purpose |
|---|---|
| [HANDOFF.md](HANDOFF.md) | Pointer for a new session: what to read first, owner priorities, rules |
| [docs/RUNNING.md](docs/RUNNING.md) | Run, services, fixture, checks |
| [docs/STATUS.md](docs/STATUS.md) | Readiness matrix and next steps |
| [docs/LIMITATIONS.md](docs/LIMITATIONS.md) | Unverified areas, defects, approximations, release policy |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | Gate principles and active harnesses |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/CODE_GUIDE.md](docs/CODE_GUIDE.md) | Code structure and developer guide |
| [docs/BRIDGE.md](docs/BRIDGE.md), [docs/SERVER.md](docs/SERVER.md), [docs/CONNECT_FLOW.md](docs/CONNECT_FLOW.md), [docs/RAKNET_NOTES.md](docs/RAKNET_NOTES.md) | Reference: gateway, local server, connect flow, RakNet wire notes |

## Legal

Unofficial, non-commercial interoperability project, unaffiliated with Rockstar Games or Take-Two Interactive. Game data
stays bring-your-own-files; no Rockstar code or game assets are distributed by this client. See the relevant repository
licenses for the engine and server reference sources.
