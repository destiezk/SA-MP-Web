# Readiness status

A single summary matrix of "where we are now" as of 2026-11-05 (after the trains/planes/weapon-effects work, the driver drive-by client change and the final recheck, whose record is in [VERIFICATION.md](VERIFICATION.md) section 8). Only the outcome is here; history,
attempts and numbers stay in the dossiers. Running: [RUNNING.md](RUNNING.md); limitations and [JUDGEMENT] approximations:
[LIMITATIONS.md](LIMITATIONS.md); how verification works: [VERIFICATION.md](VERIFICATION.md).

Dossier names written in backticks without a link are historical reports that have been removed from the repository; the
dossiers that remain are linked.

**Release not accepted.** Comfortable multi-hour play on an arbitrary ordinary server is not confirmed.

## How to read the state

| Label | Meaning |
|---|---|
| **verified in browser** | a recorded browser gate passed (real input, an independent native oracle, inspected screenshots) in the named area; no transfer to other conditions is implied |
| **unit-only** | implemented and covered by unit tests; there is no browser gate, or it did not measure exactly this |
| **partial** | part of the subsystem is confirmed in the browser, part is not (listed in the limitations) |
| **not done** | not implemented or without an evidence base |

Unit tests, decoded RPCs and the asset inventory do not by themselves confirm game behavior. Confirmations "on the local fixture"
refer to `omp-server` with fixture v6 (SHA in [RUNNING.md](RUNNING.md)) and Brave unless stated otherwise.

## Matrix

| Subsystem | State | Latest confirmation | Main limitations |
|---|---|---|---|
| Connection, session | **verified in browser** (locally and on one public server) | locally: release-connect-ui attempt-5 and the final recheck ([VERIFICATION.md](VERIFICATION.md) section 8); publicly: historical reports `soak-30min-stunt-earth-2026-10-30` (30 min, PASS) and `public-servers-probe-2026-10-30` (removed from the repository), dossier [uif-play-2026-11-01](HISTORY.md#uif-play-2026-11-01) | Stunt Earth: two clean runs of 602 s and one 30-minute run; UIF (94.23.145.137:7776) joined, spawned, played; RP servers stop at server-side registration; galaxy-rpg (auth table) and RevolutionX (anti-cheat) are blocked by the operator; longer than 30 min not measured; auto-reconnect is limited (3 attempts with backoff); ClientCheck RPC 103 answers honestly only by timing |
| Chat, dialogs, menu | **verified in browser** (dev path) | menu RPC 76-78: attempt-4, dossier [menu-roundtrip](menu-roundtrip-2026-11-04/README.md); chat and dialogs: dossier [chat-dialog-colors-2026-10-21](chat-dialog-colors-2026-10-21/README.md), historical report `text-encoding-public-2026-10-30` (removed from the repository) | menu round trip on the production build not verified; hand-typed Cyrillic input, forced encoding modes, and non-ASCII nicknames and textdraws were not observed; textdraw style 5 and several TextSize rules have no native data |
| Players, animations, nicknames | **verified in browser** (locally) | historical reports `nametag-impl-2026-10-30` and `radar-marker-208-2026-10-29` (removed from the repository), dossier [melee-animid-2026-10-29](HISTORY.md#melee-animid-2026-10-29) | nicknames: radius, wall, bars - local fixture only; a zero bar, a second armor source and public servers are not verified; library animations on a remote observer and negative fixtures are open; markers 208 accepted |
| Weapons and combat (firearms) | **partial** | weapon-area-ammo run-b3a-4 (flash, light, shells, smoke, remote 206), run-2 (AREA_EFFECT ammo consumption), [dossier](weapon-area-ammo-2026-11-05/README.md) | throwables, dropped weapons, projectiles: no common wire path, not drawn; AREA_EFFECT damage, extinguishing and photo are not implemented; the AREA_EFFECT 30 Hz cadence and the flash/light/shell models are [JUDGEMENT]; first-shot hitch neither confirmed nor excluded |
| Melee | **verified in browser** (fist, knife) | dossier [melee-animid-2026-10-29](HISTORY.md#melee-animid-2026-10-29), historical report `melee-reaction-relay-2026-10-29` (removed from the repository); batons and katana (5.5) were accepted 2026-11-01 per [HANDOFF](../HANDOFF.md) | KO shove, handedness of quarters 1/3 and the question of damage on live servers are open |
| Drive-by | **partial** | [moving-driveby attempt-37](moving-driveby-2026-11-03/attempt-37/proof-summary.json), [dossier](moving-driveby-2026-11-03/README.md); steering/free-aim: steering-driveby cap-1 | a stationary drive-by is accepted; a moving one - one short straight coast, three clients, passenger with an MP5, fixture v6: PASS 29, 30, 31 before the 2026-11-05 client changes (trains, planes, weapon effects, driver drive-by), after them 1 of 6 (32-36 FAIL under host load, 37 PASS) - stability not proven; **driver and free-aim** are implemented behind `?drivebyfreeaim=1`, the steering, free-aim and negative-control gate **was not run** (capability-only only) |
| Transport: movement, passengers | **verified in browser** | dossiers [vehicle-copy-yield-2026-10-29](HISTORY.md#vehicle-copy-yield-2026-10-29), [trailers-planes-2026-10-30](trailers-planes-2026-10-30/README.md) (trailers), [aircraft-quads-2026-10-30](NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30) (quad bike, helicopters), historical report `vehicle-impact-2026-10-27` (removed from the repository) | handling behavior is approximated, parity with native is not proven; special vehicles, towing beyond the accepted hitch, stage 2 of the vehicle copy - open |
| Transport: damage, part detachment | **verified in browser** (locally) | dossier [local-twin-damage-2026-10-31](HISTORY.md#local-twin-damage-2026-10-31); historical reports `vehicle-detach-2026-11-01` and `vehicle-damage-status-2026-10-29` (removed from the repository) | RPC 106: wheels, panels, doors on the remote and own copy; natural detachment of the trunk and bumper after real collisions is visible to a second client on local open.mp; public behavior and force calibration not verified; open doors (`opened`) and fenders are not drawn; detached parts are not restored over the wire (a repair command on the fixture is needed) |
| Transport: lights | **partial** | vehicle-lights attempt-14, [dossier](vehicle-lights-evidence-2026-11-05/README.md) | RPC 106 LightStatus turns off the right corona on a remote vehicle (gate PASS on sprite state), but **there is no visible difference on screen** (corona ≈0.19); front headlights - only from the decoded status; motorcycles, quad bike, combine - unit; RR follows RL as a binary quirk [JUDGEMENT]; `SetVehicleZAngle` is not applied by the client to a vehicle with a driver |
| Trains | **partial** | trains run-b3a-visual537-4, run-derail-3, run-passenger-2, [dossier](trains-2026-11-05/README.md) | confirmed: boarding, movement, derailment by the native rule (node 226), ban on boarding a derailed train, passenger, camera without "plates", wheels, exit at a station and after derailment; **car coupling - unit-only**; zero speed on the observer after derailment not measured; speed at capture and the camera "+2 m" are [JUDGEMENT]; autopilot and authority after exit - no native data |
| Airplanes, helicopters | **partial** (low priority) | planes run-prop-2, run-gear-b3a-2, run-gear-fixed511-2, [dossier](planes-2026-11-05/README.md) | helicopters (Maverick and others) accepted; for the airplane: propeller and landing gear accepted, in the flight gate steps A-C passed repeatedly, **steps D-F and the hover in the air are not closed**; smoke and fire - unit (not measured in the browser); thrust ceiling - unit; tire-breakage filter - unit |
| Falling, parachute | **verified in browser** (limited; do not return to it) | dossier [held-parachute-2026-10-30](NATIVE_EVIDENCE.md#held-parachute-2026-10-30), historical report `parachute-canopy-2026-11-02` (removed from the repository) | the observer's canopy is not confirmed in screenshots; death on a heavy impact and offline respawn are [JUDGEMENT] (neutral reason 255, timing) |
| Sound, audio streams | **partial** | dossier [explosions-sound-2026-10-30](NATIVE_EVIDENCE.md#explosions-sound-2026-10-30), historical report `explosions-breadth-2026-10-30` (removed from the repository) | `PlayerPlaySound`: 14 → 25 ids, the rest are silent; `http://` streams on an https page - only a warning and status, no live mixed-content test was done; all gates run with `--mute-audio`, hearing was not used; no camera shake, flash or decals for explosions |
| HUD, text, fonts | **partial** | historical reports `native-text-browser-2026-10-28` and `hud-native-fonts-2026-10-31` (removed from the repository) | textdraw styles 0-3 and GameText draw the native atlas (local browser check); HUD labels on the native atlas - unit (gate prepared, not run); chat - Arial stack as in the SA-MP client; 3D-label overlap by the distance rule [JUDGEMENT] |
| Asset loading, local loader | **partial** (dev verified; production unit-only) | dev: dossier [asset-apply-2026-10-30](asset-apply-2026-10-30/README.md), historical report `tuning-visual-2026-10-30` (removed from the repository); production: [local-loader-coverage](local-loader-coverage-2026-11-05/README.md) | the production loader was verified in a Node simulation of File System Access on a real project folder (skins 277/277, vehicles 212/212, weapons 50/50, radar 144/144; start 790 files, 81 MB) and with 160 unit tests, **not in Chromium with a real dialog**; cold load (time, size, peak memory) not measured; data is resident, no eviction |
| Gateway | **partial** (loopback verified) | [gateway-hardening](gateway-hardening-2026-11-05/README.md), 103 unit tests | all restrictions are opt-in, by default any number of sessions and any servers; verified live: 401 without a token, close 4403, token not in the log; Caddy/nginx/wss on a real domain were not run; no per-session traffic limit |
| Release build | **not done** (not accepted) | the final recheck (`run-webgl-2`, [VERIFICATION.md](VERIFICATION.md) section 8), [release-harness](release-harness-2026-11-05/README.md) | `build:prod` builds; headed WebGL on the production preview is hardware (Apple M4, ANGLE/Metal), the "Choose game folder" screen was reached; the connection panel was verified on dev with the release flag; **not verified:** real folder selection, cold load and its size, connection and round trip in the built bundle, `wss://`, other browsers |

## Verification baseline

| Check | Last known result |
|---|---|
| `tsc` of both projects | clean (after the 2026-11-05 client changes) |
| samp-web `npm test` | 828/828 (final recheck 2026-11-05); **not rerun** after the later 2026-11-05 client changes (no edits in `samp-web/src`) |
| opensa-main vitest (`packages/game apps/web packages/loaders packages/renderware`) | 5728 passed, 54 failed, 47 skipped; all 54 are ENOENT on `tests/original/*` (no fixture), the same set as in the earlier final-recheck run |
| `build:prod` | succeeded, 4784 KiB, large-chunk warning; `dist/` removed after the check |
| Known stale test | `vehicle-models.test.ts` (freight) was reported outdated by the 2026-11-04 train work (handoff of 2026-11-05); not rechecked |
| Environment at the end | fixture v6 active, `omp-server` running, services stopped, no lock files |

Source: the 2026-11-05 handoff (removed; its content is folded into this file, HANDOFF.md and VERIFICATION.md).

## Next steps

Order follows the owner's priority. Do not touch the parachute, offline respawn and "PLANE FREEZE" without new evidence.

1. **Moving drive-by and the steering / free-aim gate.** Repeat the moving gate under low host load to assess stability
   (after the 2026-11-05 client changes - 1 of 6); then run the whole steering gate - phases (a) the driver shoots while turning,
   (b) a passenger with free aim, (c) negative controls: [steering-driveby](steering-driveby-2026-11-05/README.md).
   The verifier threshold is an uncalibrated [JUDGEMENT]; it may be changed only from recorded measurements.
2. **Transport and weapons.** Front headlights: visual evidence (a two-client gate, a comparison screenshot); live
   application of `SetVehicleZAngle` to a vehicle with a driver (needs a fixture command, only with the owner's consent); AREA_EFFECT targets
   (damage, extinguishing, photo) and throwables - only when native evidence of the wire path appears.
3. **Release Chromium/Brave.** `build:prod` was rebuilt on 2026-11-06 (4.7 MB, 16 files, no game data, no source maps, no absolute paths) and its landing
   page loads in headless Brave without console errors or failed requests (screenshot inspected). **Brave 156 has no `showDirectoryPicker` by default**, so the client now has a `webkitdirectory` fallback with an explanatory note
   (`directory-fallback.ts`, `folder-prompt-text.ts`; 17 + 3 unit tests); verified end to end once in stock headless Brave with the real GTA folder: world drawn ~6 s after the pick, no console errors.
   Needs the owner at the native GTA folder-picker dialog: then a cold-load measurement and a round trip
   through the UI on the production preview - the scripts are ready in [release-harness](release-harness-2026-11-05/README.md). Bring
   `build:prod` with the connection panel into a browser gate (so far dev with the release flag was verified).
4. **Trains.** A car-coupling gate (needs the `/trainchain` fixture, only with consent), measurement of zero speed on the observer
   after derailment, native data for the camera and autopilot.
5. **Public servers.** Run 1-2 more servers chosen by the owner; a long run beyond 30 min only if the owner
   allows it.
6. **Airplanes - low priority.** Measure smoke and fire in the browser (needs a way to set airplane health without changing the
   fixture), close flight steps C-F.
