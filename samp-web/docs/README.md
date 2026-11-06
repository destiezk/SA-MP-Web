# samp-web documentation: index

Updated 2026-11-06 (cleanup). Run artefacts (screenshots, logs, raw `proof.json`) of the old gate runs were removed on 2026-11-05 to save space;
the numbers and conclusions in each dossier README are the record. Root entry points: [../README.md](../README.md) (front page, English),
[../HANDOFF.md](../HANDOFF.md) (pointer for a new session), [../../README-PLAY.md](../../README-PLAY.md) (player guide).

## Start here

| Document | What it covers |
|---|---|
| [../README.md](../README.md) | What this is, status, quick start, documentation map |
| [RUNNING.md](RUNNING.md) | Running: services, ports, fixture v6 and its SHA, checks |
| [ARCHITECTURE.md](ARCHITECTURE.md) | How the client is built: netcode, RakNet, bridge, session, engine integration |
| [CODE_GUIDE.md](CODE_GUIDE.md) | Where things live, how to add an RPC/packet/effect, tests and evidence |
| [STATUS.md](STATUS.md) | Readiness matrix by subsystem and next steps. Release not accepted |
| [LIMITATIONS.md](LIMITATIONS.md) | What is unverified, known defects, `[JUDGEMENT]` approximations, release policy |
| [VERIFICATION.md](VERIFICATION.md) | Gate principles, infrastructure, catalog of active harnesses |
| [DISTRIBUTION.md](DISTRIBUTION.md) | Distribution brief: what ships, what must never ship, license and repository layout, release checklist |

## Reference documents

| Document | What it covers | Note |
|---|---|---|
| [BRIDGE.md](BRIDGE.md) | The WebSocket/WebRTC and UDP gateway, `BRIDGE_*` variables | current (gateway-hardening 2026-11-05) |
| [SERVER.md](SERVER.md) | The local open.mp server in Docker | the original gamemode is `simpletdm`; `derby` is active, noted at the top of the file |
| [CONNECT_FLOW.md](CONNECT_FLOW.md) | The SA-MP 0.3.7 connection sequence | from the open.mp sources |
| [RAKNET_NOTES.md](RAKNET_NOTES.md) | Notes on the SA-MP RakNet variant | from the openmultiplayer/RakNet fork |
| [ASSET_IMPORT_READINESS.md](ASSET_IMPORT_READINESS.md) | `import:gta` commands, additive packages | reference; status is not maintained |
| [M6_PUBLIC_SERVERS.md](M6_PUBLIC_SERVERS.md) | Public server compatibility (2026-10-18): blockers and decisions | reference; probe reports are in [m6/](m6/) |

## Active harness directories (owner's priorities)

Priority: 1 moving drive-by and steering; 2 transport and weapons; 3 Chromium/Brave release; 4 trains; airplanes low.

| Directory | Topic | What is inside | README |
|---|---|---|---|
| moving-driveby-2026-11-03 | 1. Moving passenger drive-by: diagnosis and gate | `attempt-37` (the only run kept), `source/` with the verifier and predicates, `approval-reviewed-23.json` (root-approval manifest), compile log | [README](moving-driveby-2026-11-03/README.md) |
| steering-driveby-2026-11-05 | 1. Steering and free-aim drive-by | the verifier, `source/`, fixture, approval manifests (the capability-only run output was removed) | [README](steering-driveby-2026-11-05/README.md) |
| vehicle-lights-evidence-2026-11-05 | 2. Broken headlights, RPC 106 LightStatus | verifier and predicates (+ tests), the `/vlights` fixture, install-logs | [README](vehicle-lights-evidence-2026-11-05/README.md) |
| weapon-area-ammo-2026-11-05 | 2. AREA_EFFECT ammo, muzzle smoke, flash, shells | browser/ (verifiers), evidence | [README](weapon-area-ammo-2026-11-05/README.md) |
| release-chromium-2026-11-04 | 3. Release preparation for Chromium/Brave | audit, `cold-shell.cjs` | [README](release-chromium-2026-11-04/README.md) |
| release-connect-ui-2026-11-05 | 3. Connection UI in the production build | the `verify-release-connect-ui.cjs` verifier | [README](release-connect-ui-2026-11-05/README.md) |
| release-harness-2026-11-05 | 3. Release harness (production preview, headed) | `verify-headed-webgl.cjs`, `verify-release-roundtrip.cjs` and the other release scripts | [README](release-harness-2026-11-05/README.md) |
| local-loader-coverage-2026-11-05 | 3. Production local loader: full coverage of the GTA folder | README and calculations only | [README](local-loader-coverage-2026-11-05/README.md) |
| gateway-hardening-2026-11-05 | 3. Gateway (bridge) hardening | README only; the code is in `src/bridge/` | [README](gateway-hardening-2026-11-05/README.md) |
| menu-roundtrip-2026-11-04 | 3. Menu RPC 76-78: round trip | the `verify-menu-browser.cjs` verifier, fixture, install-logs | [README](menu-roundtrip-2026-11-04/README.md) |
| trains-2026-11-05 | 4. Trains: audit and slice | verifiers, evidence, diagnosis | [README](trains-2026-11-05/README.md) |
| train-track-2026-11-03 | 4. Track data and reader (the basis of trains); referenced by the moving-driveby manifest | verifiers, evidence, `fixture-preparation/` (its `compile-board.log` is read by the moving-driveby manifest) | [README](train-track-2026-11-03/README.md) |
| planes-2026-11-05 | Airplanes (low priority): propeller, landing gear | browser/ (verifiers) | [README](planes-2026-11-05/README.md) |
| trailers-planes-2026-10-30 | Trailers and airplanes; the active verifiers (planes, weapon-area-ammo and others) include `browser/gate-common.cjs` | browser/ (incl. `gate-common.cjs`), evidence, fixtures | [README](trailers-planes-2026-10-30/README.md) |

## Consolidated records

| Document | What it holds |
|---|---|
| [NATIVE_EVIDENCE.md](NATIVE_EVIDENCE.md) | Condensed native (`gta_sa.exe`, `samp.dll`) and source-reading evidence (VA, SHA-256, `[JUDGEMENT]` labels) for melee, nicknames, night brightness, fonts, parachute, weapon effects, explosions, aircraft and quad bikes, open.mp inferences. Code comments cite its sections by the old dossier names |
| [HISTORY.md](HISTORY.md) | One short entry per removed one-off report or finished slice (clientcheck, melee first slice and AnimationID, reload zombie, seat desync, WAN gunplay, UIF session, copy-yield and others) |
| [evidence-tools/](evidence-tools/README.md) | The scripts that derived the digests in NATIVE_EVIDENCE.md (method reference; some read dumps that no longer exist) |

## Other directories that stay in place

| Directory | Why it stays | Topic |
|---|---|---|
| [chat-dialog-colors-2026-10-21](chat-dialog-colors-2026-10-21/README.md) | the script `verify-chat-dialog-colors-browser.cjs` reads `candidate-manifest.json` | chat and dialog colors |
| [session-liveness-gate-2026-10-30](session-liveness-gate-2026-10-30/README.md) | the liveness gate scripts | session liveness gate |
| [asset-apply-2026-10-30](asset-apply-2026-10-30/README.md) | its `rollback/` holds the served manifest from before the additive packages were applied | applied asset packages |
| [asset-package-prep-2026-10-23](asset-package-prep-2026-10-23/README.md) | `additive-package-profile.ts` comments; the staged packages | package preparation |
| [m6/](m6/) | `scripts/public-probe.ts` writes reports there | JSON reports of public server probes |

## Removed historical reports

Older dossiers, former status documents (`ROADMAP.md`, `ENGINE_READINESS.md` and similar readiness documents, replaced by [STATUS.md](STATUS.md)), the former
handoff (2026-11-05, folded into [STATUS.md](STATUS.md), [VERIFICATION.md](VERIFICATION.md) section 8 and [../HANDOFF.md](../HANDOFF.md)), the final-recheck report and `history/` were removed from the repository. A dossier name written in backticks without a link in the canonical documents
(for example in [STATUS.md](STATUS.md)) denotes such a historical report.
