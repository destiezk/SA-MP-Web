# Steering + free-aim drive-by gate: evidence, criteria, prepared verifier (2026-11-05)

Run artefacts (screenshots, logs, raw proof.json) were removed on 2026-11-05 to save space; the numbers and conclusions in this README are the record.

**Status: PREPARED, NEVER RUN.** No browser, vite, bridge, docker, compiler or installer was started. Predicate tests
pass offline (`node --test`, see the end); the verifier is only syntax-checked (`node --check`) and its `--help`/`--preflight`
paths were exercised without a manifest. It is **not** an acceptance of anything. The accepted moving-coast gate
([attempts 29/30](../moving-driveby-2026-11-03/README.md)) proves only: a seated MP5 passenger shoots from a car coasting a
short straight line with no steering and no free aim. This dossier prepares the next gate. **Two client gaps block it** and are
recorded as DEFECT-1..3 below (the client change was later applied, see "Client implementation"; the separate `patch.md` write-up was removed on 2026-11-05 because the change is in the code); until they are fixed the verifier stops at its capability preflight.

## What "steering" and "free aim" mean here (evidence)

| question | evidence | strength |
|---|---|---|
| steering on the wire | packet 200 `LeftRight` = signed pad axis x128 as u16 (`padAxis(steerInput)`, `local-player-sync.ts:15-28,58`); open.mp stores it as `keys_.leftRight` (`player_pool.hpp:1111-1190`); fixture `[pmcheck]`/`[sdshot]` print `lr` from `GetPlayerKeys` | code, read |
| steering is independent of aim/fire | native pad: steering = stick field +0 (`CPad::GetSteeringLeftRight` 0x53FB80), car-gun aim = right-stick fields +4/+6 (`GetCarGunLeftRight` 0x53FC50, `GetCarGunUpDown` 0x53FC10), fire = circle/L1 (`GetCarGunFired` 0x53FF90) | bytes, hand-decoded from `GTA San Andreas/gta_sa.exe` (SHA-256 `a559aa77…cbd26`, see [CODE_GUIDE.md](../CODE_GUIDE.md)) |
| drive-by weapons of an ordinary car | `CPed::RemoveWeaponWhenEnteringVehicle` 0x5E6370 compares the SMG slot with 28/32/29 (Uzi, Tec-9, MP5); the brief's "pistol/mac10" is the **jetpack** branch, not a car | bytes + gta-reversed |
| driver drive-by in-car aim camera | `ProcessControlInputs` compares the driver's task with 1022 (`TASK_SIMPLE_GANG_DRIVEBY`) and camera mode with 0x37 = 55 `MODE_AIMWEAPON_FROMCAR` (0x6ADA0C) | bytes; 55 for passengers = [JUDGEMENT] |
| what the server enforces for a shot | open.mp `PlayerBulletSyncHandler` (`player_pool.hpp:923-1110`): weapon must be shootable and weapons allowed; hitType player/vehicle rejects own vehicle and co-occupants; origin bound; **no player-state check** (driver, passenger and foot shots are all accepted); then `OnPlayerWeaponShot` and verbatim relay `broadcastToStreamed` | code, read |
| what the server does with aim | `PlayerAimSyncHandler` (`:847-897`): `0 < |camFront|^2 < 1.5`, camera modes in a block list rewritten to 4 (53 and 55 pass), stored as the player's aiming data (`GetPlayerCameraFrontVector/Mode`) | code, read |
| driver weapon on the wire | packet 200 `AdditionalKeyWeapon` low 6 bits; server drops the packet when the weapon has no slot, sets `armedWeapon_` | code, read |
| driver KEY_FIRE / aim bits | fire = Keys bit 4 (the accepted passenger gate already asserts 211 keys 132 = 4+128); the bit semantics for a **driver** are [JUDGEMENT] from the SA-MP key table, the gate asserts bit 4 only | [JUDGEMENT] |
| what the client does today | DEFECT-1: driver never gets a drive-by context and 200 never carries KEY_FIRE; DEFECT-2: passenger ray and 203 `camFront` are the authored fixed barrel, look is ignored; DEFECT-3: camMode 53 in a car | `canvas-host.tsx`, `passenger-combat.ts` (see "Client implementation") |
| original SA-MP client sources (`SA-MP-main/saco`, `reference-samp-source`) | only a skeleton of the aim/bullet structs; nothing about driver drive-by sync. **No wire behaviour is taken from them.** | |

## Gate criteria

All numbers are the initial, uncalibrated verifier bounds in `STEER` ([JUDGEMENT]); the first live run is diagnostic and any
bound change must come from recorded measurements, never from relaxing an assertion to make a run pass.

### (a) Driver shoots while steering — phase `driver-steer-fire`
Real input: `W` until ~6 m/s, then a trusted `A` hold (steering), RMB aim + LMB fire through the accepted canvas pointer chord (`2/2`, `0/3`).
1. **Arc, not a straight** (`assertSteerArc`): packet-200 `LeftRight` published non-zero (|axis| >= 32, one sign, <= 128) for >= 4 samples over >= 300 ms; frames moving >= 2 m/s; heading
   changes 10..120 degrees in one direction; curvature >= 0.01 rad/m; lateral deviation >= 0.5 m; path <= 40 m, speed <= 14 m/s, phase <= 6 s.
2. **Shot while steering** (`assertDriverSteerShot`): weapon 29; occupant context = eligible driver, seat 0; the last published 200 (<= 200 ms old) carries weapon 29, KEY_FIRE (4) and a steering axis with the
   arc's sign; the steering key is still held at the shot; car moving; **origin within 3.5 m of both the physical car and the published 200 position, not at the centre (>= 0.3 m) and inside the
   car-frame muzzle envelope**; direction within ordinary spread of the context aim direction.
3. **Observer** (`assertRelayMatchesShot`, `assertAimSyncMatchesShot`): the victim client receives every 206 exactly once, field-equal to the publication; the last relayed 203 (<= 150 ms) has mode 53/55 and
   `camFront` within 5 degrees of the shot direction.
4. **Server oracle** (`[sdshot]`, new fixture; `assertSdShot`, `assertNativeArc`): `GetPlayerLastShotVectors` origin equals the published origin (2e-4), type/hit/weapon agree, state driver/seat 0, vehicle, camera mode 53/55,
   server camera front within 5 degrees of the shot, keys carry fire and `lr` the steering sign; `[pmcheck]` rows show weapon 29, steering rows and a changing heading.
5. **Damage** (`assertDamageSequence`): at least one actual ped hit (misses are recorded, never silently retried); one `[dmg] give`/`take` per hit with the weapon.dat damage x 0.33 and sequential armour-first victim vitals.
Up to three bounded placement attempts (new car lifetime each); every attempt and its error is kept in `proof.json`.

### (b) Passenger free aim — phase `passenger-free-aim`
The passenger and the driver can not hold real input at the same time (one foreground page owns it), so the car is first turned by the driver (`D`, >= 15 degrees measured), then the passenger takes focus while the car still moves.
1. Every passenger shot (`assertPassengerFreeAimShot`): eligible passenger, seat 1, `aimSource == 'camera-free'`, fresh 211 with driveBy bit, weapon 29, keys 132, origin on the seat side and within 3.5 m of the car.
2. Two **commanded** aim targets: the victim torso (closed loop on `look`, gain measured by a probe, never assumed), then the aim rotated by 28 degrees about Z. `assertFreeAimShots`: car-frame aim varies >= 8 degrees across shots (a body-fixed barrel keeps one),
   at least one shot >= 20 degrees off the car axis and >= 15 degrees off the authored fixed direction; `assertConvergesOnTarget`: first-burst rays pass within 1.2 m of the torso.
3. Observer/server/damage exactly as in (a) (state 3, seat 1, no steering assertion).

### (c) Negative controls (car at rest, driver and passenger each) — `negativeControls`
1. **no ADS, no free aim:** look without the aim button and a bare LMB: aiming stays false, `aimSource != 'camera-free'`, no local shot, no `bulletSync`/weapon-aim `aimSync` publication, no `[sdshot]`/`[vcshot]`, no relayed weapon-aim 203.
2. **aim without fire:** ADS must produce a weapon-aim 203 relay (non-vacuous) and no shot anywhere.
3. **weapon with no drive-by slot** (Desert Eagle 24, outside {28,29,32}): client reports the occupant not eligible; no shot, publication, server row or relayed 206.

## What this gate does NOT prove
- Passenger shooting **while the car is actively yawing** (one-browser harness: a single foreground page owns real input). Only "after a real turn, still moving".
- Any driver arc limit, window aim arc, other weapons (28/32), other seats/vehicles, bikes, jetpack, sustained driving, damage to vehicles, kills, recoil/muzzle-flash presentation, animation correctness (`Gang_Driveby*` is not asserted), single-player parity.
- The 53 vs 55 camera mode (accepted either way and recorded), the driver KEY_FIRE bit meaning beyond "bit 4 is set" ([JUDGEMENT]), the driver's aim bit 128.
- Stability, public servers, or any Docker/network behaviour. Road length for the arc is unknown: the first run is a calibration run ([JUDGEMENT] speeds/times in `verify-steering-driveby-browser.cjs`).
- Anything the three native/offline checks can not see: the verifier is unexecuted code and may have bugs outside the unit-tested predicates.

## Dependencies before the gate can run
1. **Client patch** (applied later; see "Client implementation"): driver drive-by context + KEY_FIRE (DEFECT-1), camera-driven aim (DEFECT-2), `occupantCombat` diagnostic. Not done; `opensa-main` untouched. Touches `canvas-host.tsx` and `passenger-combat.ts` (and optionally `local-weapon-task-sync.ts`); conflicts with agents on `weapons/*` only if `weapon-system.ts` is changed (the proposal avoids it).
2. **Fixture** (additive copy, NOT compiled/installed): [fixture/derby-steering-proposed.pwn](fixture/derby-steering-proposed.pwn) = active v6 (PWN `ccd0d426...`) + `/sdon`, `/sdoff`, `SteeringShotLog`/`[sdshot]` (69-line [diff](fixture/steering.patch)).
   Proposed PWN SHA-256 `8d4eda1890e1d8db2d28a80b04f79fe23a8ea071e5ce575cdccc81b97f10f83a`. All other commands used are existing v6 ones (`/vcsetupopen /vproad /vpheading /vcdriver /vopass /ocside /vcpeer /voinit /vitals /vcblock /erwep /armed /resetw /pmtrace /pmcheck /weather /wtime`).
   Compile (coordinator, later): `python3 -I prepare-compile.py` (copy of the lights dossier script: temp name `steering-proof-temp`, never installs/restarts), then install and restore v6 by SHA afterwards like the earlier fixtures.
3. **Manifest:** run `source/make-approval-manifest.cjs` **last**, after every agent stopped editing `opensa-main`/`samp-web/src` (it pins ~910 files and refuses unless the active derby.pwn/amx equal the compiled steering pair). It writes a *draft* (`reviewedByRoot:false`); the coordinator reviews and sets `reviewedByRoot/reviewedUtc/reviewedReason`.

## Run (later, by the coordinator, one run at a time, muted browser is built in)
```
cd "samp-web/docs/steering-driveby-2026-11-05"
node --test source/steering-driveby-predicates.test.cjs                       # offline
python3 -I prepare-compile.py                                               # compile only (docker exec), then install per the fixture routine
node source/make-approval-manifest.cjs --out approval-draft-1.json --compile-log fixture/compile.log
# review -> approval-reviewed-1.json
caffeinate -dimsu env OPENSA_WORKSPACE_ROOT="$PWD/../../.." STEERING_DRIVEBY_APPROVAL=$PWD/approval-reviewed-1.json \
  ENGINE_PROOF_OUTPUT_DIR=$PWD/attempt-1 node source/verify-steering-driveby-browser.cjs --preflight
# same command with --capability-only first (cheap: boots 3 clients, checks occupantCombat, no motion), then without flags
```
Services as for the moving gate (vite with `hmr:false`, static/bridge/relay, `omp-server` with the steering AMX). The verifier owns and tears down its browser (Brave, `--headless=new --mute-audio`), records proof JSON
and screenshots; inspect the frames personally before calling anything a PASS.

## Files
| file | role |
|---|---|
| `source/steering-driveby-predicates.cjs` / `.test.cjs` | pure predicates (arc, shot, observer, server rows, free aim, closed loop, controls, capability) and 45 offline tests incl. negative cases |
| `source/verify-steering-driveby-browser.cjs` | three-client verifier (copy of the accepted rig: owned browser, canvas pointer chord, clock calibration, oracle logs) with the new phases; `--help`, `--preflight`, `--capability-only` |
| `source/gate-common.cjs`, `source/make-approval-manifest.cjs` | shared hashing/approval (verifier and manifest cannot disagree) and the draft-manifest writer |
| `fixture/` | v6 copy, proposed steering PWN, `steering.patch` |
| `prepare-compile.py` | compile-only helper (not run) |

Reused **unmodified** from the accepted gate (required by path, hashed as `_dependency/*` in the manifest): `moving-driveby-predicates.cjs` (clock, input, MOTION) and, through it, `verify-passenger-driveby-predicates.cjs`.
The earlier gate and its attempts are untouched.

## Offline result (2026-11-05)
`node --test source/steering-driveby-predicates.test.cjs`: **45/45 pass**; the accepted moving-coast predicates still **61/61**. `node --check` on all `.cjs`; `python3 -I -m py_compile prepare-compile.py`.

## Client implementation (2026-11-05, code + unit only; NO browser/vite/bridge/docker run)

Status: **implemented and unit-tested, never run in a browser.** Not an acceptance of anything; the steering gate has not been re-run.

### What was done (per defect)
- **DEFECT-1 (driver drive-by, always on for eligible weapons).** `passengerDriveByEligible` accepts `role 'driver'` with `seat === 0` (weapon set unchanged 28/29/32); the context kind stays `'passenger'`, so `WeaponSystem` is untouched. `readLocalDriveBy` accepts the seated local driver of an ordinary car (`enterable.kind === 'car'`, same stream/claim/interior checks), `role 'driver'`, `seat 0`, `side 'left'` [JUDGEMENT: LHD, authored LHS clip]. The local weapon visual reuses the authored `Gang_DrivebyLHS` pose (the visual's `seatRole` is still `'passenger'`, remote-driver visuals unchanged) so the muzzle origin is the real hand/muzzle at the car. Packet 200 gets KEY_FIRE (4) via `driverDriveByKeys` (only with fire intent in a drive-by context; 128 is not sent, steering/throttle untouched). 206 uses `weaponShot.origin` = context origin (same path as the passenger). Co-occupants stay excluded.
- **DEFECT-2 (free aim, behind a flag, OFF by default).** New pure module `packages/game/src/weapons/driveby-aim.ts`: while the aim button is held and the flag is on, `context.direction` = camera look (GTA Z-up `{x, -z, y}`) clamped to a 75 degree cone about the authored fixed barrel [JUDGEMENT: arc not evidenced]; origin stays the authored muzzle. Packet 203 `camFront` already reads `context.direction`, so it equals the direction the ray is spread around. Flag off: direction is the authored barrel exactly as before (passenger gate behaviour unchanged).
- **DEFECT-3 (camera mode 55), same flag.** `LocalWeaponTaskSync` takes optional `inVehicle`; with the flag on and an occupant drive-by context active, aiming reports camMode 55 (`MODE_AIMWEAPON_FROMCAR`); otherwise 53. Remote side already treats 55 as an aim camera mode (`isWeaponAimCameraMode`) and open.mp passes 55. The native 55 evidence covers the driver only; for passengers it stays [JUDGEMENT]. Flag off: 53 as before (old passenger gate hard-codes 53).
- **Diagnostic.** `window.__opensaCombat.snapshot().occupantCombat` in the format of the applied change (`role`, `eligible`, `identity`, `intent`, `context{kind:'driveby'|'blocked'|'on-foot', role, vehicleId, seat, generation, weaponName, origin, direction, aimSource, fixedDirection}`) plus `freeAim: boolean`. `aimSource` is `'camera-free'` only with the flag on and aim held, `'authored-fixed'` with aim held and flag off, else `'none'`. `passengerCombat` is unchanged.

### How to enable free aim for the new gate
Page URL query `?drivebyfreeaim=1` (same pattern as the existing `?nocull=1`/`?shadowdebug=1`, read once at startup; no page JavaScript, no config schema change). The verifier must load the client with that query for the new gate; the old moving-coast passenger gate runs without it (flag off = fixed-side barrel, aimMode 53). `occupantCombat.freeAim` reports the state.

### Not done / remaining
- Browser verification of everything (look moves `context.direction`? in-car camera may re-centre behind the car and make look ineffective; driver LHS clip visual; driver 200 with KEY_FIRE while steering; server `[sdshot]`).
- No arc evidence: the 75 degree cone is [JUDGEMENT]; no window-opening/body-occlusion model (the driver origin is the authored hand/muzzle, not a window-aware pose).
- Driver of bikes/quads/boats/air is not eligible (cars only). Right-hand-drive vehicles are not distinguished (driver is always `left`).
- Driver KEY_FIRE meaning and the driver aim bit stay [JUDGEMENT] (only bit 4).
- Driver weapon control now becomes enabled in cars with an SMG selected (LMB fire/RMB aim, Q/weapon cycling): by design, but untested in play.

### Changed files (opensa-main)
`apps/web/src/ui/canvas-host.tsx` (flag, driver in `readLocalDriveBy`, KEY_FIRE in `readLocalVehicleState`, direction/aim in `configureCombatContext`, `inVehicle` for 203, `occupantCombat` diagnostic, import);
`packages/game/src/weapons/passenger-combat.ts` (eligibility), `packages/game/src/weapons/driveby-aim.ts` (new);
`packages/game/src/plugins/mp/local-player-sync.ts` (`driverDriveByKeys`; eslint also moved `heliYawKeys` after `footControls`), `local-weapon-task-sync.ts` (`inVehicle`).
Tests: `weapons/driveby-aim.test.ts` (new), `weapons/driveby-driver.test.ts` (new), `weapons/passenger-combat.test.ts`, `plugins/mp/local-weapon-task-sync.test.ts`, `plugins/mp/local-player-sync.test.ts`.
Checks: targeted vitest (see report), `npx tsc -b` clean, eslint clean on the changed non-canvas files and on the changed canvas-host regions (the file has many pre-existing lint errors elsewhere).

## Results (2026-11-05) - INCOMPLETE, NO GATE PASS

The coordinator stopped the checks (user request) before the steering phases ran. **Nothing below is a PASS of phase (a), (b) or (c).**

Done:
- Offline: `node --test source/steering-driveby-predicates.test.cjs` 45/45.
- Compile: `python3 -I prepare-compile.py` (docker exec compile-only), exit 0, no warnings, [fixture/compile.log](fixture/compile.log); steering PWN `8d4eda18...0f83a`, AMX `60cbbe2d04d780e86877b8660d9547fc75fc2370a39d4ac354280ad75a0d93e1`.
- Install (SHA before: v6 `ccd0d426.../39693c4b...`; after: `8d4eda18.../60cbbe2d...`, install logs were removed with the final-recheck report), `omp-server` restarted.
- Manifest: [approval-draft-1.json](approval-draft-1.json) -> reviewed as [approval-reviewed-1.json](approval-reviewed-1.json) (915 files). What I reviewed: of the 909 `opensa-main`/`samp-web/src` files shared with the moving manifest 22 none differs; the only differences are the active fixture (compiled steering pair, `[sdshot]` present, compile log hash matches `compiled.json`), the prepared files of this dossier and the two unmodified dependencies. `--preflight` ready:true.
- **Capability-only** cap-1 (3 clients, URL `?drivebyfreeaim=1`, `--mute-audio`): `completed:true`, `capability.ok:true` for driver and passenger (`occupantCombat` with role/eligible/context.kind/aimSource/origin/direction/fixedDirection/intent present), errors 0, drift none, owned Brave exit 0, profile removed. This mode takes no screenshots and moves nothing; it proves only that the client reports the diagnostic. Load during the run: cap-1/load.txt.
- Fixture v6 restored (SHA before restore `8d4eda18.../60cbbe2d...`, after `ccd0d426.../39693c4b...`), `omp-server` restarted and Up.

NOT done: the full gate (phases a, b, c: arc, driver KEY_FIRE/200 while steering, `[sdshot]`, observer relay, damage; passenger free aim convergence/car-frame spread; negative controls), therefore no numbers for arc, LeftRight, origin or damage exist; no calibration of any `[JUDGEMENT]` bound happened (none changed); no client defect was found or fixed and **no client file was edited** by this phase. The harness code was never exercised beyond boot + capability, expect harness bugs on the first full run. To continue: reinstall the steering fixture (compile log and AMX copy are in `fixture/`), regenerate the manifest with `source/make-approval-manifest.cjs` and review it, run with `OPENSA_PROOF_URL='http://localhost:5173/?drivebyfreeaim=1'`.
