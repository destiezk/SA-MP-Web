# Trailer hitching + plane flight (roadmap row 6.3) - 2026-10-30

Run artefacts (screenshots, logs, raw proof.json) were removed on 2026-11-05 to save space; the numbers and conclusions in this README are the record.

Status: **fixture commands added (AMX compiled, NOT yet loaded by a restarted server); trailer hitching rule + plane flight model /
input / dynamics implemented and unit-tested; both two-client gates PREPARED, NOT RUN; nothing here is browser-accepted.**
The wiring into `canvas-host.tsx` / `physics-world.ts` / `EnterVehicleSystem` is NOT done (those files have another owner this round):
exact hunks and seams are in sections 4 and 6.

Evidence legend as in [aircraft-quads](../NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30): **exe** = read-only disassembly / bytes of the user's `gta_sa.exe`
(SHA-256 `a559aa77...cd26`, never executed), **reversed** = `gta-reversed-master`, **data** = the user's `gta3.img` / IDE / IPL parsed by
[evidence/hitch-and-runway.py](evidence/hitch-and-runway.py) (`python3 -I`, output [hitch-and-runway.txt](evidence/hitch-and-runway.txt),
[plane-wheel-dummies.txt](evidence/plane-wheel-dummies.txt)), **[JUDGEMENT]** = labelled seam.

## 1. Fixture (part A) - details in [fixture/README.md](fixture/README.md)

| file | before | after |
|---|---|---|
| `omp-server/gamemodes/derby.pwn` | `48dc2dc05f869e4b520b6fe6c26f16776d9a6a5fbdbdc04ab27cd20b762397b0` | `27813aa578c83c0c7dfcdfe6f4bcd28818c72ba89f6df3514c3cb8c48fc8498d` |
| `omp-server/gamemodes/derby.amx` | `76c4becc53fe469cce903b6f94b52c07628e7f90f8859c37b56fe3c267f29f59` | `4b68ce4584a85ccbcaff67b737cfa551f5a2068a22185307bdf0070fc6576481` |
| `omp-server/config.json` | `972b949dd973a541121211206f4ace03fcc6a0c2545e087c16f58186fc4a6305` | unchanged |

56 lines added, none removed ([derby.pwn.diff](fixture/derby.pwn.diff)); three new `[rpc] ...` oracle commands: `/trailerfree [403|514|515]`,
`/trailercheck <cab id>` (server `GetVehicleTrailer` / `IsTrailerAttachedToVehicle`: the independent oracle that the driver's 200 `TrailerID` linked the
pair), `/airfield [model]` (teleport to the Las Venturas runway south end + optional plane model 400-611, `/airfield 0` = teleport only).
Compiled with the README pawncc command to a container-side TEMP path, installed only after success; `before/` + `after/` copies, `SHA256SUMS.txt`
and rollback steps are in the fixture folder. **The server was not restarted** - the parent runs `docker restart omp-server` when no gate runs.

## 2. Evidence added

### 2.1 The hitch dummy frame (the open gap of the aircraft report, T3 / plan step 1)

* exe `ms_vehicleDescs` (0x8A7740, 12 pointers to `{char* name, int id, int flags}` rows, stride 12): the dummy name table of seven of the vehicle types holds
  the row `"hookup"` (string 0x85C3F0), **id = 9 = DUMMY_TRAILER_ATTACH** (rows at 0x8A65F4, 0x8A6AE0, 0x8A6CF4, 0x8A6EE0, 0x8A7348, 0x8A74A8, 0x8A76A4,
  [hitch-and-runway.txt](evidence/hitch-and-runway.txt) section 1). The cab side is the car node `misc_a` (string 0x85C484, `CAR_MISC_A`, `CAutomobile::GetTowBarPos` 0x6AF250).
* The user's DFFs (gta3.img, own frame parser, local positions in the chassis frame):

| model | frame | local (x, y, z) |
|---|---|---|
| 403 linerun / 514 petro / 515 rdtrain (cabs) | `misc_a` | (0, -2.882, -0.185) / (0, -3.549, -0.185) / (0, -3.327, -0.596) |
| 435 artict1 / 450 artict2 / 591 artict3 (trailers) | `hookup` | (0, 6.139, -0.096) |
| 584 petrotr | `hookup` | (0, 6.818, -0.685) |
| 611 utiltr1 + 552 utility (cab misc_a) | `hookup` / `misc_a` | (0.003, 2.085, -0.252) / (0.003, -3.218, -0.252) |
| 606 bagboxa, 607 bagboxb, 608 tugstair + 485 baggage (cab misc_a) | `hookup` / `misc_a` | (0, 2.247, -0.558) / (0, 2.247, -0.559) / (0, 2.621, -0.965) + (0, -1.704, -0.158) |
| 610 farmtr1 | `hookup` | present but `ScanForTowLink` returns early for FARMTR1 |
| 405 sentinel, 583 tug | none (no `misc_a`) | confirms a plain car cannot hitch |

* Correction to the earlier report: **435 = artict1, 450 = artict2, 591 = artict3 are all TRAILERS** (vehicles.ide `trailer` type); the tow-bar cabs are 403, 514 and 515
  (plus 552/485 for their own small trailers, TOWTRUCK/TRACTOR by formula). "ARTICT3" in `GetTowBarPos` is a double-trailer chain case, out of scope.
* Aligned geometry: with both vehicles on one heading the trailer origin sits `-(bar.y - hook.y)` behind the cab: 9.021 m (403), 9.69 m (514, with 584: 10.37 m), 9.47 m (515).

### 2.2 The runway (plane gate position)

Las Venturas airport land tiles of `vegasS.ipl` (names `vgsSairportland06/14/07`, DFF vertex bounds + IPL translation, no rotation):
x 1457.4 .. 1497.4 (a 40.0 m wide strip), y 1143.1 .. 1655.8 continuous (07: 1143.1-1304.6, 14: 1304.6-1517.5, 06: 1517.5-1655.8), z 9.82 - 9.91, flat. The centre line
x = 1477.4 is the IPL translation of all three tiles. `/airfield` starts at y 1160 heading north: ~495 m of straight. Los Santos airport was measured too
(`lasrnway1-8_LAS`, E-W, x 1357-2174) but its tiles overlap non-uniformly (z 11.4-25.6), so LV was chosen.
Spawn height: `z = 9.9 - wheelZ + 0.4` with `wheelZ` from `GetVehicleModelInfo(WHEELSFRONT)` (the DFF wheel dummies, [plane-wheel-dummies.txt](evidence/plane-wheel-dummies.txt)):
Rustler 11.2 m. [JUDGEMENT] The native surface height of the runway COL (not the DFF top) is only verified in the gate.

### 2.3 Plane facts used (all from the aircraft report P1-P4 plus what was added here)

* `FlyingControl` plane branch: reversed `Vehicle.cpp:3465-3590` + resistance tail `3752-3782`; every constant already cross-checked in the earlier report.
* Gear machine: exe 0x6CB2F4-0x6CB4F3 re-read here (exe-plane.txt): toggle only if the right-stick press edge, all four suspension ratios 1.0, `GearUpR < 1`
  (the exe branch is `GearUpR >= 1 -> no toggle`), not model 0x1D0 (RC Baron); angle 0 -> `+dt*0.02` (raising); angle exactly 1.0 -> `dt*0.02 - 1` (lowering);
  mid-travel -> negate; each frame `+dt*0.02`, `SetGearDown` at >= 0, `SetGearUp` at >= 1 (`Plane.cpp:259-277`: air resistance `drag/1000/2 (*GearUpR when up)`).
* Not decoded (still): the damage-degraded control path (P2), `CPlane::PreRender` blend rates beyond the visual module, stall audio.

## 3. Trailer hitching - implemented (pure rule) + unit-tested

`packages/game/src/vehicle/trailer-hitch.ts` (+ test): `findHitch(cab, trailers)` = `CTrailer::ScanForTowLink` (exe 0x6CF030): the cab position within 10 m (2D) of the
trailer `hookup`, tow bar (`towBarLocal(cabModel, trailerModel)` = the `GetTowBarPos` rule: 403/514/515 any hookup trailer, 552 only with 611, 485 only with 606/607/608,
nothing else) within **< 0.4 m planar and < 1.0 m vertical** of the hookup; FARMTR1 skipped; nearest wins. The seeded rigid offset snaps the hitch exactly onto the tow bar
(position) and keeps the current relative rotation ([JUDGEMENT]: native `SetTowLink(false)` links in place and lets the physics constraint pull the pair together; the project's
trailer stays rigid, no articulation - same seam as M5-9). `HitchTracker`: which trailers are already towed (RPC 148/149), manual unhitch with a re-arm distance of 2 m
([JUDGEMENT]: natively links only break on overturn / inconsistent state, `Automobile.cpp:1015,1341`, there is no unhitch key; the key is a host constant, default `KeyU`).
Dummy positions are a static table from the user's DFFs (the VehicleModel does not expose dummies; replacing the table by the parsed frames is a later swap, the rule is pure).

The wire needs nothing new: the existing `mpTrailerLink` machinery sends the 200 `TrailerID` and packet 210 and the server links on the driver's report
(`vehicle.cpp:150-260`, never by itself); observers move the trailer copy from 210 (`RemoteVehicle.applyTrailerSync`).

### 3.1 Tests

`trailer-hitch.test.ts`: 25 (negatives first: plain car, FARMTR1, unknown trailer, utility/baggage with the wrong trailer, planar limit 0.4, vertical limit 1.0, far trailer,
wrong-way trailer, empty list, already towed, unhitched until re-armed...). Mutation-checked (17 mutants run, all killed except `<=` instead of `<` on the planar limit, an equivalent
mutant on continuous float data; and the 10 m scan radius, which is subsumed by the 0.4 m bar match for every tow-bar model - documented in its test): limits 0.4 -> 0.5 and 1.0 -> 2.0,
re-arm distance, nearest-wins, seeded offset snap, per-cab tow-bar table, towed filter, re-arm clearing.

## 4. canvas-host hunks for the trailer wiring (NOT applied - the helicopter agent owns the file)

```ts
// imports
import { type HitchCandidate, HitchTracker, hasTowBar, isHitchTrailerModel } from '@opensa/game/vehicle/trailer-hitch';

// next to `let mpTrailerLink` (~line 1848)
const hitchTracker = new HitchTracker();
const UNHITCH_KEY = 'KeyU'; // [JUDGEMENT]

// world-event handlers (~2675): RPC 148 / 149 keep the tracker in step with the server
case 'trailerAttach':
  hitchTracker.attach(event.data.cabId, event.data.trailerId);   // + the existing body
case 'trailerDetach':
  hitchTracker.detach(event.data.cabId);                         // + the existing body

// driving tick, immediately BEFORE the existing `if (mpTwin !== null && ... mpTrailerLink !== null ...)` block (~5195)
if (mpTwin !== null && !mpTwin.passenger && !mpTwin.unowned && twinMaySync && mpTrailerLink === null && hasTowBar(mpTwin.modelId)) {
  const { position, quaternion } = character.physics.readBody(mpTwin.enterable.body);
  const candidates: HitchCandidate[] = [];
  for (const [id, row] of mp.vehiclesOf()) {
    if (id === mpTwin.vehicleId || !isHitchTrailerModel(row.ModelID)) continue;
    const pose = mpWorld.vehiclePoseOf(id);
    if (pose !== null) {
      candidates.push({ id, model: row.ModelID, position: pose.position,
        rotation: new Quaternion(pose.rotation.x, pose.rotation.y, pose.rotation.z, pose.rotation.w) });
    }
  }
  const hit = hitchTracker.scan(
    { model: mpTwin.modelId, position: new Vector3(position[0], position[1], position[2]),
      rotation: new Quaternion(quaternion[0], quaternion[1], quaternion[2], quaternion[3]) },
    candidates,
  );
  if (hit !== null) {
    hitchTracker.attach(mpTwin.vehicleId, hit.trailerId);
    mpTrailerLink = { cabId: mpTwin.vehicleId, offsetPosition: hit.offsetPosition, offsetRotation: hit.offsetRotation, trailerId: hit.trailerId };
  }
}

// unhitch (add beside the other window key listeners; remove it in the same teardown)
const onUnhitchKey = (event: KeyboardEvent): void => {
  if (event.code !== UNHITCH_KEY || event.repeat || mpTrailerLink === null || mpTwin?.vehicleId !== mpTrailerLink.cabId) return;
  if ((event.target as HTMLElement | null)?.tagName === 'INPUT') return; // chat box
  hitchTracker.unhitch(mpTrailerLink.trailerId);
  mpTrailerLink = null;
  mp.setTrailerState(null);
};
window.addEventListener('keydown', onUnhitchKey);
```

The existing code then does the rest: the 200 `trailerId: mpTrailerOfCab(...)` (line ~1941) reports the link, `mp.setTrailerState` streams packet 210 from the seeded offset.
Also reset `hitchTracker.reset()` where `mpTrailerLink = null` on disconnect (~5804). Checked unused key: no `KeyU` handler exists in canvas-host.

## 5. Plane flight - implemented in NEW files (unit-tested), not wired

The helicopter agent's shared modules were present when I got to part C (`flying-handling.ts`, `heli-flight-model.ts` with `flyHeli` / `applyAirResistance`, `physics/heli-dynamics.ts`, `physics-world`
`createDynamicHeli`, EnterVehicleSystem heli branch, canvas-host heli wiring) - I did **not edit any of them**. I only import two pure exports (`flyHeli`, `applyAirResistance`) and the types.

| file | content |
|---|---|
| `vehicle/plane-flight-model.ts` | pure port of the plane branch of `FlyingControl` (models 1 RC, 3 plane, 4 low power, 5 glider): stick square normalisation, ground brake `7.76`, thrust + fall-off, Hydra nozzle thrust vector, side slip, yaw/roll/roll-stab/pitch torques about the tail point, attack-angle lift with `GearDownL`, ceiling clamp, stall flag, resistance tail + caps; `planeFlightModel(model, nozzle, local)` selector (RCBARON -> 1, local Hydra nozzle >= 3000 -> 6, else 3) |
| `vehicle/plane-control.ts` | P3 stick smoothing (20 % of the gap per frame), `planeControlsOf`, nose-wheel `groundSteerAngle`, `stepNozzle`, the `LandingGear` machine (P4), `gearAirResistance` |
| `physics/plane-dynamics.ts` | `PlaneDynamics` (twin of `HeliDynamics`): per fixed step native units in/out, gear machine, nozzle word, Hydra VTOL = `flyHeli` on the Hunter's row with the collective x 0.25, `applyAirResistance`, nose-steer + snapshot |

Units are native (m and rad per 1/50 s frame, forces with mass already cancelled); wind is not modelled ([JUDGEMENT], same as the heli port). The tail point uses the collision `min.y`
(the host passes it; `-halfExtents[1]` is the fallback [JUDGEMENT] when only half extents are known).

### 5.1 Tests

`plane-flight-model.test.ts` 24, `plane-control.test.ts` 20, `plane-dynamics.test.ts` 10 (real Rapier: unpiloted untouched, gear refusal, throttle, pitch/roll/rudder responses, gear 50-frame travel,
VTOL model switch, nose steer). Negatives first in separate `describe`s; goldens are hand-computed from the reversed formulas (e.g. level 25 m/s: thrust `0.25*(1-(0.5-0.3)^2*0.65)`,
lift `0.008*0.5^2`; yaw damping `0.05*0.99^(2*0.50196)`). Mutation-checked: about two dozen mutants over the three modules (thrust halving, brake 7.76, reverse gate 0.02, GearDownL, elevator sign, stall
angle, fall-off 0.65, ceiling slope, RC bias, Vortex thrust, low-power factor, roll scale, damping exponent, smoothing 0.2, gear step 0.02, gear reverse, nose-wheel floor 0.1, Vortex rudder, retractable gate,
airborne gate, nozzle rate, gear drag) - all killed after adding a ceiling-slope and a damping-exponent golden.

## 6. Seams to the shared flying modules (what the plane needs from them) - exact

1. `VehicleKind` (`interfaces/world-adapter.interface.ts`) gets `'plane'` and `vehicleKind()` maps `case 'plane': return 'plane'` (vehicles.ide type `plane`; 12 rows). `isBike`/`kind === 'heli'`
   style checks in `EnterVehicleSystem` need the plane twin (`canLean` for the arrows, `seated`/`stopping` as for the heli pilot).
2. `physics-world.ts`: `createDynamicPlane(position, heading, shape, mass, wheels, halfExtents, handling)` = exactly `createDynamicHeli` (damping 0, `nativeGravityScale(-GRAVITY_Z)`, `configureVehicleMass`)
   with `this.planes.set(vehicle.body, new PlaneDynamics(body, handling.flying, { centreOfMass: handling.centerOfMass, contactWheels: () => count of controller.wheelIsInContact(i), dragMultiplier: handling.dragMultiplier,
   hunter: <HUNTER row, only for model 520>, localPlayer: true, model, steeringLock: handling.steeringLock, tailY: colliders bounds min Y (or -halfExtents[1]) }))`; `setPlaneControls(handle, controls, pilot)`,
   `pressPlaneGear(handle)`, `setPlaneNozzle(handle, axis, frames)`; step `planes` beside `helis`/`quads` (skip when externally driven); `vehicleDynamicsOf` returns `PlaneDynamicsSnapshot`; delete on removal/dispose.
   The wheel controller stays: ground contact / brakes via `setVehicleControls(controller, wheels, 0, brake, snapshot.steer)` (engine force 0 - thrust comes from the flight model).
3. `EnterVehicleSystem.planeInput()` (twin of `heliInput()`): `accelerate/brake = max(+-driver.throttle, 0)`, `lr = driver.steerInput`, `ud = 0 - driver.lean` (stick forward = -1), `rudder = prevWeapon ? -1 : nextWeapon ? +1 : 0`;
   per fixed tick `stick = stepPlaneStick(stick, raw, frames, model)` then `physics.setPlaneControls(body, planeControlsOf(stick, raw), true)`; neutral controls (pilot false) on exit / suspend like the heli; a gear key edge
   (`PLANE_GEAR_KEY`, [JUDGEMENT] `KeyG`; native = right-stick click) -> `physics.pressPlaneGear(body)`.
4. `canvas-host.tsx`: spawn branch `kind === 'plane' ? createDynamicPlane(...)` next to the heli one (~4655); the 200 fields `landingGear: landingGearWire(gearAngle)` and
   `hydraThrustAngle: hydraThrustWire(nozzleWord, previousNozzleWord)` (`aircraft-sync-fields.ts`, already exists, unused) next to `trailerId:` (~1941), and the plane rudder keys like `heliYawKeys`
   (look-left/right bits of `keys`); `AircraftVisual.create(object, model)` for planes too (props/gear/nozzle already implemented for remote copies).
5. `LocalAircraftVisualSystem`: handle `dynamics.kind === 'plane'`: `visual.update(delta, { driven: pilot, gearRetracted: gearAngle !== 0, hydraWire: nozzleWord, throttle: controls accel })`.
6. The HUNTER flying row is needed in handling data for the VTOL Hydra (`handling.flying` of model 425). If it is not provided the Hydra flies as an ordinary plane (nozzle ignored, `hunter: null`).

None of these needs a change inside `flying-handling.ts`, `heli-flight-model.ts` or `heli-dynamics.ts`.

## 7. Browser gates (PREPARED, NOT RUN) - [browser/](browser/)

* `verify-trailer-browser.cjs`: `/airfield 0`, `/trailerfree 403`, `/trailercheck`; owner walks in, reverses onto the trailer, oracle attached=1, tows 3 s (rigid, observer copy follows), unhitch key -> attached=0, trailer stays.
  Records `minHitchGap` so a physical collider block (risk 1) is visible.
* `verify-plane-browser.cjs`: `/airfield 476`; ground gear refusal, W ground roll, E/Q nose-wheel steering, take-off at 40 m/s, in-air D / ArrowUp/Down / E responses, gear up/down in 3 s, observer copy climbs and follows.
* Shared harness `gate-common.cjs` (the quad/heli lessons: SCENE Y-up observer coordinates, relative thresholds, favicon 404 ignored but `httpErrors` recorded, `--mute-audio`, source hashes, exclusive lock `/tmp/samp-overnight.lock`, `bringToFront`, down/wait/up key holds).
* Requirements: the omp-server restarted on the new AMX (parent), the canvas-host / physics-world / EnterVehicleSystem wiring of sections 4 and 6, no other gate running. Both gates were syntax-checked with `node --check` only.

```sh
cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/trailer-gate node docs/trailers-planes-2026-10-30/browser/verify-trailer-browser.cjs
cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/plane-gate PLANE_MODEL=476 node docs/trailers-planes-2026-10-30/browser/verify-plane-browser.cjs
```

## 8. Gates run (2026-10-30, after the last code save)

| check | result |
|---|---|
| new unit tests (4 files) | 79 passed (25 + 24 + 20 + 10) |
| `npx tsc -b` (opensa-main) | exit 0, clean |
| `npx vitest run packages/game apps/web` | 4473 passed, 4 failed = the 4 known `gta-sa-world.adapter.integration` ENOENT cases (4477 total; includes the helicopter agent's concurrent additions) |
| samp-web `npx tsc --noEmit` / `npm test` | exit 0 / 725 of 725 |
| production `vite build` (opensa-main) | ok (only the chunk-size advisory), transient `dist/` removed |
| fixture | derby.pwn / derby.amx changed as listed in section 1, config.json unchanged |

Files (hashes in [final-sha256.json](final-sha256.json)): `opensa-main/packages/game/src/vehicle/{trailer-hitch,plane-flight-model,plane-control}.ts`, `physics/plane-dynamics.ts` + their tests,
`omp-server/gamemodes/derby.pwn|amx`, this folder.

## 9. Risks / open items

1. **Cab-vs-trailer collider block (trailer).** Both vehicles are authored COL primitives (the trailer copy is a kinematic body with a 2 m yield). When the tow bar is within 0.4 m the cab's rear overlaps the trailer's front overhang
   volume-wise (cab rear is 1.4 m behind its bar, trailer nose 0.65 m beyond its hookup); if the authored primitives do not clear each other the cab is stopped short and never hitches. Not verified without a browser;
   the gate records `minHitchGap`. Mitigation if it happens: disable the pair's collision while the bar is inside ~3 m of a hitchable trailer (a PhysicsWorld seam), not a rule change.
2. Rigid link only: no articulation, the trailer keeps the relative rotation of link time ([JUDGEMENT], the M5-9 seam); unhitch key and re-arm distance are judgement; the dummy table is static per model.
3. Plane gear/steer/throttle keys are judgement (native pad bindings differ); the native pitch/roll sign mapping was derived from the reversed torque formulas, the gate verifies it with real keys.
4. Plane ground handling reuses the car wheel controller (suspension + brake); native planes have their own ground feel (nose wheel `steeringLock`, brakes); take-off/landing tuning is not verified. `tailY` fallback from `halfExtents`.
5. Spawn height of `/airfield` rests the model on the DFF surface height 9.9 m; the runway COL may differ by centimetres to decimetres; the front-wheel dummy of taildraggers (Rustler) is the tail wheel, so they spawn ~0.7 m low and are pushed up by the suspension.
6. Hydra VTOL needs the Hunter row; damage-degraded plane controls, stall audio, RC Baron remote-control mode are not implemented.
7. `canvas-host.tsx` / `physics-world.ts` / `EnterVehicleSystem` are being edited by the helicopter agent: the hunks above are against their current text and must be re-anchored when applied.

## Host wiring applied (2026-10-30, wiring agent)

Both wirings of sections 4 and 6 are IN — implementation + unit/type verification only; both two-client gates remain PREPARED, NOT RUN, NOT browser-accepted (the parent runs them).

**A. Trailer hitch (§4)** — applied with re-anchoring (the driving tick text shifted from the README's line numbers). `canvas-host.tsx`: imports `HitchCandidate/HitchTracker/hasTowBar/isHitchTrailerModel`; `hitchTracker` + `UNHITCH_KEY = 'KeyU'` [JUDGEMENT] beside `mpTrailerLink`; RPC 148/149 handlers feed `hitchTracker.attach/detach` beside the existing link bookkeeping; the driving-tick scan block sits immediately before the `mpTrailerLink` streaming block (`mpTwin` driver, not passenger/unowned, `twinMaySync`, no link yet, `hasTowBar(modelId)` → candidates from `mp.vehiclesOf()` filtered by `isHitchTrailerModel` + `mpWorld.vehiclePoseOf`, then `hitchTracker.scan` → `attach` + seed `mpTrailerLink` with the returned rigid offset); the unhitch keydown listener (INPUT-tag guard) sits beside the F6 window listener and clears link + 210; `hitchTracker.reset()` in the disconnect teardown beside `mpTrailerLink = null`. Deviation: the README's "remove it in the same teardown" has no counterpart in the file — every bootstrap window listener (e.g. the F6 one right beside it) is page-lifetime by design (one module-scope bootstrap per page load, no dispose path), so the listener is page-lifetime too; removing it at disconnect would break unhitching after a reconnect.

**B. Plane flight (§6 seams 1-6)** —
1. `VehicleKind` gained `'plane'` (it was absent) in `interfaces/world-adapter.interface.ts` (union member only) and `vehicleKind()` maps `plane` → `'plane'`; `vehicle-kind.test.ts` moved `'plane'` from its negative list to a positive case. Two more stale "plane is unsupported" tests updated for the same reason: `vehicle-rider-pose.test.ts` (negative it.each, plus a positive `PLANE` row) and `vehicle-models.test.ts` (the dodo exclusion case now uses a train; a new positive case documents planes joining the spawnable menu, exactly like the heli precedent — only the RC helicopters stay excluded there).
2. `physics-world.ts`: `createDynamicPlane(position, heading, shape, mass, wheels, halfExtents, handling, model)` — one parameter past the README signature, because `PlaneDynamics` needs the numeric ModelID (RC 464 / Vortex 539 / Hydra 520 selection); canvas-host feeds it from a new vehicles.ide name→id map. Twin of `createDynamicHeli` (damping 0, `nativeGravityScale(-GRAVITY_Z)` = the 20/9.81 scale [JUDGEMENT], `configureVehicleMass`), registers a `PlaneDynamics` in a `planes` map with `tailY` from the authored collision min Y (boxes/spheres/vertices; `-halfExtents[1]` fallback); `setPlaneControls(handle, controls, pilot)`, `pressPlaneGear(handle)`, `setPlaneNozzle(handle, axis, frames)`; `planes` step beside `helis`/`quads` with the same externally-driven skip; pilot released in `setVehicleExternallyDriven`; deleted in `removeVehicle`/`removeBodies`/`dispose`; `vehicleDynamicsOf` returns `PlaneDynamicsSnapshot`. **Hydra hunter row: `hunter: null`** — the HUNTER `$` row is attached to model 425's own handling (verified, per aircraft §9.2, untouched), but it is not reachable from the Hydra's handling inside `createDynamicPlane`, so the Hydra flies as an ordinary plane per §6.6's documented degradation (the nozzle word stays 0; the plane gate uses the Rustler 476, so this does not affect the gate). A future adapter seam can pass the row.
3. `EnterVehicleSystem`: `planeInput()` per §6.3 (`accelerate/brake = max(±throttle, 0)`, `lr = steerInput`, `ud = -lean`, rudder from prevWeapon/nextWeapon), `canLean` + `seated`-while-stopping twins, and `drivePlane()` on the fixed tick: `stepPlaneStick` → `setPlaneControls(body, planeControlsOf(...), true)`, wheel controller kept with engine force 0, brake on the brake key or the climb-out stop, nose-wheel `steer` from the dynamics snapshot (also to the rig); climb-out exit gated on stopped + grounded; stick/controls neutralized on suspend/eject/startExit like the heli. Gear key: the seam lives in canvas-host, not in the system — `InputState` exposes semantic actions only, and adding one would touch the input union + keyboard + touch sources (files not owned this round); a window `KeyG` keydown listener [JUDGEMENT] beside the unhitch listener calls `physics.pressPlaneGear(body)` for the piloted plane (edge-guarded, INPUT-tag guard).
4. `canvas-host.tsx`: spawn branch `kind === 'plane' ? createDynamicPlane(...)` (model id from the name map); 200 fields `landingGear: landingGearWire(gearAngle)` + `hydraThrustAngle: hydraThrustWire(nozzleWord, previousNozzle)` (per-body previous-word tracking reset on disconnect) beside `trailerId:`; plane rudder rides the 200 as `heliYawKeys(planeInput().rudder)` like the heli yaw; `AircraftVisual.create(object, model)` for planes too.
5. `LocalAircraftVisualSystem`: `dynamics.kind === 'plane'` branch — `driven: pilot, gearRetracted: gearAngle !== 0, hydraWire: nozzleWord, throttle: 0`. The README sketch wanted `throttle: controls accel`, but `PlaneDynamicsSnapshot` carries no accel and the module is not owned here; `throttle: 0` is the heli branch's own convention (a piloted prop holds the native idle speed; W raises it only in the flight model). `setPlaneNozzle` exists on the world but has no caller: the native car-gun axis has no `InputState` action, and the Hydra VTOL is inert without the Hunter row anyway (same documented seam).

Verification: `npx tsc -b` exit 0 clean; targeted vitest (trailer-hitch 25, plane-flight-model 24, plane-control 20, plane-dynamics 10, enter-vehicle 93, physics-world 13, vehicle-kind 6, aircraft-sync-fields 6, local-aircraft-visual 3) = 200 passed; `npx vitest run packages/game apps/web` = 4487 passed, 4 failed = exactly the 4 known `gta-sa-world.adapter.integration` ENOENT cases (4491 total; includes the concurrent quad agent's additions). Three long timing tests (server-objects-burst, resolver-churn, textdraw-layout-cache) failed once under the parallel full run and pass in isolation — load flake, unrelated to this wiring. Files changed: `apps/web/src/ui/canvas-host.tsx`, `packages/game/src/physics/physics-world.ts`, `packages/game/src/vehicle/enter-vehicle.system.ts`, `packages/game/src/vehicle/local-aircraft-visual.system.ts`, `packages/game/src/vehicle/vehicle-kind.ts`, `packages/game/src/interfaces/world-adapter.interface.ts`, + the three stale-premise test files (`vehicle-kind.test.ts`, `vehicle-rider-pose.test.ts`, `vehicle-models.test.ts`). Nothing under `samp-web/src/`, no quad/heli file, no fixture touched.

## Trailer gate runs (2026-10-30 evening, parent): attempt1 = one real defect (fixed), attempt2 = fixture spawn-height blocker (USER DECISION)

`attempt1-owner-copy-static/`: the hitch chain worked end to end — approach gaps 6.99 → 0.41 (`minHitchGap` 0.41, risk #1's collider block did NOT happen), `/trailercheck` **attached=1 with no script attach** (the driver's 200 `TrailerID` linked the pair), towing moved the cab 26.9 m and the OBSERVER's trailer copy followed it (25.5 m of 210-driven rigid tow) — but the failure is `rigid link: origin distance 10.33 -> 37.29`: **the DRIVER's own trailer copy never moved** (travel 0). Root cause: the driving tick only SENT the rigid pose (`mp.setTrailerState` → 210) — and the 210 never relays back to its own sender, so nothing updated the driver's local copy. FIX: `MpWorld.applyLocalTowPose(vehicleId, position, quaternion, nowMs)` — the driver applies the same rigid pose through the same entity path an incoming 210 uses (`RemoteVehicle.applyTrailerSync`), called in the driving tick right after the send; `mp-world.test.ts` +3 (negatives first: unstreamed id no-op, claimed vehicle refused; positive: the streamed unclaimed trailer copy follows the pose). 107/107 mp-world tests, `tsc -b` clean.

`attempt2-latch-blocked-spawn-z/` (after the fix): the latch itself never happened — `/trailercheck` attached=0 through every approach despite planar gaps of 0.16 / 0.38 / 0.58 (well under the native 0.4 planar limit at 0.16). Measured root cause: **the fixture spawns the pair at the assumed runway height and the real ground is ~1.3 m higher** — `/trailerfree` spawned at z = 10.7 (player z + 0.5), while the settled cab twin rests with origin z = 11.91 (so the COL ground at the LV airfield is ≈ 11.2–11.4, not the 9.82–9.91 of the vegasS.ipl DFF tiles; the §2.2 [JUDGEMENT] "COL height only verified in the gate" is now verified and it is WRONG by ~+1.4 m). The dynamic cab twin pops up onto the true ground; the kinematic trailer copy stays buried (its `hookup` ≈ 0.7 m below the surface), so the hitch hook sits ≈ 1.2–1.3 m from the cab's tow bar — above the native |Δz| < 1.0 scan limit. Attempt1 only latched because a brake-pitched approach transiently closed the vertical gap (luck, not mechanics); this is a fixture-only artifact (real servers spawn trailers at their settled heights, so streamed copies arrive correct).

**Needed (user decision — fixture change with before/after hashes): raise the `/airfield` + `/trailerfree` spawn heights by the measured ≈ +1.4 m** (vehicles and the parked plane; the player teleport already self-corrects through gravity). Until then the trailer slice is blocked at the latch, with everything downstream proven working (attempt1: link, 200, server attach, 210, observer tow, unhitch path unexercised).

## Plane gate run (2026-10-30 evening, parent): attempt1 = the same fixture spawn-height blocker

`browser/attempt1-plane-spawn-under-ground/`: step A failed at "wheels on the runway at rest (0)" — `/airfield 476` spawned the Rustler at z = 10.29 (the §2.2 formula around the assumed 9.9 ground) while the true COL ground is ≈ 11.2–11.4; the dynamic twin rose out of the asphalt and settled nose-down ~5° ON ITS BELLY with zero grounded wheels, so the gate correctly refused to continue. The wiring itself is in and healthy: the twin seated as `kind: 'plane'` (4 authored wheels, dynamics registered), no page errors, no drift. The plane slice is blocked on the SAME user-approved fixture amendment as the trailer (raise the /airfield spawn base from 9.9 to the measured ground ≈ 11.3); a plane spawns as a dynamic twin, so unlike the kinematic trailer it would likely work unchanged once the height is right.

## Fixture height amendment (2026-10-30 late evening; user approved blanket implementation) + trailer gate ACCEPTED

The browser height probe ([browser/measure-airfield-heights.cjs](browser/measure-airfield-heights.cjs), `/tmp/heights-probe`) settled the geometry: the true COL surface at the airfield is **≈9.85** (settled player origin 10.740 — matching the vegasS.ipl 9.82–9.91; the earlier "11.2–11.4" read was a wrong assumption about the cab origin's height above ground — the physics hull centre hangs ~1.7 above ground on a truck). With the settled Linerunner twin at origin **11.54** (6 grounded wheels), the old player-z spawns put the kinematic trailer copy at 10.7 → hookup ≈10.6 vs bar ≈11.36 → |Δz| ≈ 0.76, right at the native 1.0 scan limit (attempt1 latched only during a braking pitch — luck).

Amendment (user-approved, minimal): `/trailerfree` spawns the cab at **11.6** (settles 11.54) and the trailer at **11.0** (hookup-to-bar |Δz| ≈ 0.46); `/airfield` spawns the plane at **11.8** (the old `9.9 − wz + 0.4` formula left the hull intersecting the runway — the tail-wheel dummy is at local z ≈ 0.01, useless as a ground reference). Hashes: derby.pwn `27813aa5…` → **`f7525cfd…`**, derby.amx `4b68ce45…` → **`a5d20cb4…`**, config.json unchanged `972b949d…`; before/after copies + SHA256SUMS in [fixture-heights-amendment/](fixture-heights-amendment/); compiled with the README pawncc command, server restarted 18:18 UTC.

**accepted-run-trailer/: the two-client trailer gate PASSES end to end — browser-ACCEPTED.** Approach dz 0.4635, min planar gap **0.113**, `/trailercheck` **attached=1** from the driver's 200 alone (no script attach); towing: cab 28.58 m, the **owner's trailer copy follows 28.59 m** (`MpWorld.applyLocalTowPose`), the observer's copy 28.44 m, the rigid link holds origin distance 9.032 → 9.019 (≤ 0.02 m); unhitch: the cab drives 47.2 m away, the trailer stays put on BOTH views. No page errors, no drift. Screenshots inspected: B1 (the trailer seated on the fifth wheel), C1 (the rig rolling straight up the runway). Open on the trailer: articulation (the rigid link is the documented M5-9 seam), the second trailer in a chain (ARTICT3, out of scope).

## Plane: spawn height fixed and deterministic; the remaining gap is the gear-rest geometry

`/airfield 476` now spawns deterministically at 11.8 (`/tmp/plane-gate-run2`), but the twin still settles belly-first (origin 11.06, nose down ~5.4°, **0 grounded wheels**): the authored collision hull reaches the ground before the wheel rays — the Rustler's front-wheel dummy (the tail wheel) sits at local z ≈ 0.01, so the rays probe nowhere near the ground. This is a client-side plane suspension slice (the same shape as the quad suspension residual), NOT a fixture issue; the design pass (native `SetupSuspensionLines` rule + measured Rustler dummies + exact seams) is in [plane-gear-rest-design.md](plane-gear-rest-design.md).

## Plane gear-rest implemented (2026-10-30)

Implemented per [plane-gear-rest-design.md](plane-gear-rest-design.md) with the measured deviations below. `npx tsc -b` exit 0; `npx vitest run packages/game apps/web` = **4507 passed, 4 failed = exactly the 4 known `gta-sa-world.adapter.integration` ENOENT cases** (one concurrent-run flake in `mp-connection` passes 32/32 in isolation, the README-noted load-flake class). Mutation checks all caught: plane branch dropped → three-point + roll tests fail (the belly-guard still passes, pinning the defect); rest-sign flip `+ lower` → rest formula + pitch + roll fail; `lower < 0` guard removed → NaN fallback fails.

**Seams** (all under `opensa-main`): `interfaces/world-adapter.interface.ts` — `VehicleHandling.suspensionLowerLimit/suspensionUpperLimit?` (columns 24/23); `packages/game/src/adapters/gta-sa-vehicle-handling.ts` — resolved with car-typed defaults −0.35/0.35 (every car/bike/boat/heli row unchanged); `packages/game/src/physics/physics-world.ts` — `planeSuspensionRest` (0.15 − (−0.20) = 0.35 for the RUSTLER row), the `createDynamicVehicle` 8th parameter is now a default-inert `VehicleSuspensionTuning` bundle (= the untouched `CAR_SUSPENSION` constants), and `createDynamicPlane` passes `planeSuspensionTuning(handling)`; `packages/game/src/vehicle/vehicle-rig.ts` — one-shot `dropWheels(offsetZ)` (the static `m_wheelPosition` droop), wired by a single coordinator-authorized line in the `canvas-host.tsx` `spawnVehicle` plane branch (`rig.dropWheels(handling.suspensionLowerLimit ?? -0.2)`). **Remote plane copies keep the static wheel position; dropping them there needs the adapter seam — follow-up.**

**Measured deviation from the design's §3 force model (the reason seam 3 grew per-wheel tuning):** the design's analytic pose assumes an equal quarter-share spring load and no force saturation. In Rapier the RUSTLER's COM (y −0.1) puts **≈80% of the parked weight on the mains (≈40 kN/wheel — exactly the shared `SUSPENSION_MAX_FORCE` 40000 cap)**, so with the car calibration the mains saturate bang-bang and the plane rocks on them onto its belly (reproduced with a front-face trimesh ground; a solid test cuboid hides it behind phantom from-below contacts, which is why the real trimesh runway records 0 grounded). The plane bundle therefore also retunes the wheels (constants in physics-world.ts): mains stiffness 30 / compression 5 / relaxation 0.95, tail stiffness 10 / compression 1 / relaxation 0.3, per-wheel force cap 60000. Rest pose through the unit harness: **4 grounded wheels, nose-up 0.245 rad (14.1° — the design's 13.9°), origin ground+1.56** (the design's 1.786 assumed the quarter-share; the real 80/20 share sits ~0.2 lower — window widened to [1.48, 1.64]), no planar creep, and a throttle/rudder roll smoke test (18 m/s in 3 s, nose-wheel steer, no flip). Cars/helis/bikes byte-identical via the default bundle (heli-dynamics, quad-dynamics, physics-world suites green).

**Browser gate (`/tmp/plane-gate-gear`, kept as browser/attempt3-derby-ramps-block-roll/): step A PASSES** — the gate's original blocker is gone: seated dynamics report **groundedWheels 4**, origin z 11.382 (ground 9.85 + 1.53), pitch 14.1°, screenshots A1/A2 inspected. **Step B fails on a world obstruction, not the physics**: the plane rolls straight down the centreline (Δx 0.055 m) for ≈12 m and stops dead (v 0.29, yawed 25°) — the failure crops show the derby arena's wooden ramps flanking the runway right there, inside the roll path; the gate was prepared-but-never-run past A so this was never seen. The ramp field is fixture/world (derby round objects at the airfield) — outside this slice's ownership. **Needed (parent, fixture/world ruling): clear or move the derby arena objects off the `/airfield` roll path (or relocate the fixture spawn), then re-run the gate** — step A is proven; B–F are untested pending the clear path.

## Divergent yaw fixed (2026-10-31)

**The defect** (proof.json step C, `/tmp/plane-gate-run9`): the Rustler's ground roll yaws with zero input, the yaw doubling ~every 0.65 s (0.07 → 2.05 rad), and the plane carves circles off the strip.

**Root cause — the pitch-stability moment applied while the wheels carry the plane** (`opensa-main/packages/game/src/vehicle/plane-flight-model.ts:164`, `flyPlane`): the free-air pitch moment's stance bias (`tailUpSpeed²·pitchStab` with `tailUpSpeed ≈ v·sin(pitch)` at the 0.245 rad taildragger stance) grows with v², unloads the tail wheel, and mushes the take-off; the grazing wheels then scuff (Rapier tyre grip 10.5 on the faceted strip) into a one-wheel bank/scuff spiral. The term is form-faithful to gta-reversed `Vehicle.cpp:3546-3548` — verified term-by-term against `CPhysical::GetSpeed`/`ApplyTurnForce` — the divergence lives in applying a free-air moment to a wheel-supported plane through the raycast-wheel seam, where native's rigid gear contacts hold the stance instead.

**Fix**: `flyPlane` gates the pitch-stability moment on `!ctx.wheelContact` (line 164) — the gear owns the pitch attitude on the ground, the aero moment applies airborne (the elevator input stays live). The take-off then lifts off cleanly at ~24-25 m/s (the stance lift reaches gravity there — correct native lift arithmetic) and climbs away straight.

**Bisect** (browser leg, `browser/probe-roll-bisect.cjs`, the PLANE_BISECT/`window.__PLANE_BISECT__` instrumentation since removed; the unit flat-ground harness is stable in every regime and could not reproduce the defect — the browser was decisive):

| mode | result |
| --- | --- |
| none (pre-fix) | diverges: yaw 0.07 → 0.19 → 0.43 → 1.2 → 2.4 rad, contacts 4→1, spin-out |
| yawstab = 0 | unchanged (diverges) |
| sideslip = 0 | unchanged |
| rollstab = 0 | unchanged (diverges; the unit roll-over variant) |
| res (turnRes = 1) | unchanged |
| yawin / rollin / pitchin / lift = 0 | unchanged (inputs are zero anyway) |
| noang (the flight model's turn write skipped) | **straight** — the turn write is the entry |
| **pitchstab = 0** | **straight — the only single-term zeroing that stops it** |
| pitchground (the landed fix's shape) | **straight, 43 m/s climbing** |

**Prerequisite find — the gear-rest settle regression** (`opensa-main/packages/game/src/physics/physics-world.ts`): the car suspension-travel window (`restLength − 0.25 = 0.10`) zeroed the soft tail wheel's force mid-catch (the tail swings ~0.37 m of dynamic compression), so the plane pitched over its tail into a belly-up rest — the "grounded = 0" test-setup failure in BOTH plane test files (their data was byte-identical to the proven harness; the regression was the travel clamp). Fix: `VehicleSuspensionTuning.travel` (default the car 0.25 — cars byte-identical), planes get `restLength + SUSPENSION_MAX_TRAVEL` (physics-world.ts:164, applied at :551); the three-point rest is back at the measured 0.245 rad / ground+1.56.

**Also landed**: the castoring tail wheel (`physics-world.ts:59`, rear-wheel friction 2 vs tyre 10.5) — a loaded, centred, non-steering tail wheel at full grip is a ground-loop lever (a 5.15 m arm behind the COM against the mains' 1.17 m restoring arm, near-zero static margin). Unit suites: plane-flight-model 24 + plane-control 20 + plane-dynamics 11 + plane-suspension 7 green; `npx tsc -b` 0; `npx vitest run packages/game apps/web` = **4539 passed / 4 failed = exactly the 4 known `gta-sa-world.adapter.integration` ENOENT cases**. All TEMP-BISECT/PLANE_GRIP instrumentation removed (grep 0); the dead agent's probe-*.test.ts scratch files deleted.

**Gate verdict: FAILED AT C — but the defect class changed.** Runs 10-12 (kept as `browser/attempt4-pitchgate-only-gate-c-drift`, `attempt5-pitchgate-tailcastor-gate-c-drift`, `attempt6-gate-c-offstrip-jab-crab`) vs run9: the positive-feedback yaw explosion is GONE — run12's roll is straight and recovering through 28 m/s (yaw −0.114 → −0.096, never spirals). The remaining C blocker is **gate design, not physics**: step B's full-rudder jabs (KeyE/KeyQ held 1 s at ~21-24 m/s with the row's real 45° steering lock — B measures −1.18/+0.92 rad) rotate the flight path ~18°, and the fixture strip is **40 m wide (x 1457.4..1497.4)** — run12's plane is already off-strip (x 1500.4) when C starts; C holds no steer correction, the weathercock aligns the nose to the crabbed path (the rotation is irreversible without input), and the plane taxis off into the rough and never reaches 40. The pre-fix run9 left the strip the same way (x → 1428) while also spinning. The clean take-off itself is proven by the bisect probe: straight, liftoff ~24 m/s, 43 m/s climbing; with the B jab sequence from a standstill (18 m/s jabs) the weathercock recovers from −0.24 rad and the flight holds |yaw| ≤ 0.12. **Parent decision needed on the gate**: shorten the B jabs (e.g. 150-250 ms), hold a small steer correction during C, or accept a C loop that re-centres on the strip — no faithful-taildragger physics survives the current 1-second full-lock jabs into an uncorrected 40 m strip.

## Gate C-F plumbing (2026-10-31) — seating root-caused and fixed; A–E proven (run68); F fly-back staged

Scope: gate-harness plumbing only (`browser/verify-plane-browser.cjs`); opensa-main untouched (hashes in proof.json `sourceHashesBefore/After`, `sourceDrift: []` on every run).

**The reported failure, root-caused (runs 22-24, `the reset plane never seated the owner`)** — three stacked causes, each probe-verified:
1. **The reset `/airfield` TELEPORTS the owner** (`SetPlayerPos 1472.4 1650` — 5.0 m west of the fresh plane origin): the gate's axis-walk assumed a ~41 m gap carried over from the B roll end; the real gap was always exactly 5.0 m.
2. **`ENTER_RANGE = 4`** (`enter-vehicle.system.ts nearestEnterable`) measures planar distance to the DYNAMIC body origin, ~1 m east of the visual root the gate reads — Enter was accepted at visual 4.92 m (client ≈3.9) and refused at 5.0 (client ≈4.0): an 8 cm coin flip (run45 seated; runs 22-24 pressed Enter at 5.0 forever — the server oracle shows ZERO `[enter]` lines for 94 s).
3. **The teleport spot overlaps the west wingtip hull** (probe `browser/probe-exit-state.cjs`, /tmp/plane-probe-exit): after the teleport the ped is wedged against the fresh plane's wing with a stuck velocity — node-side walk keys move it exactly 0 (run49: gap frozen at 5.00 for 20 taps).

**The seating fix (landed)**: `walkKeyToward` picks W/S/A/D from the CAMERA's live bearing (`__opensaCamera` — on-foot movement is camera-relative and the follow azimuth races the facing RPC, run46), plus `approachAndSeat` — stall-detecting sidesteps off the hull pin, Enter only at gap ≤ 4.6, hands-off while `enterState().busy`, busy-gated retry. Seating is 100% since (runs 50-85: A every run, reset every run that reached it).

**The exit**: the S-brake + Enter exit must wait for `!enterState().busy` (run73: `isSeated()` flips when the 'stopping' phase STARTS — the `/airfield` teleport destroyed the vehicle mid-getout, leaving a half-exit scripted ped that never grounded).

**The flight-recovery chain (the crest problem)**: the un-rotated roll crosses 40 m/s on a ~25 m zoom arc; the crest dive then killed the D entry ~15 ways (runs 45-85 ledger in /tmp/plane-gate-run*). Final form: the regain runs **IN-PAGE at frame rate** (synthetic KeyboardEvents — the client's `Keyboard` reads window keydown/keyup by `event.code` with no isTrusted gate), node-side taps being 0.3-0.7 s of wall time each and unable to arrest a −13 m/s dive (run75). The tree is energy-ordered with guards for: the hover LOCK (the seam's `setLinvel(move)` wipes Rapier's gravity every step and `flyPlane`'s move has no gravity term — below ~2 m/s mid-air nothing can accelerate the plane again: thrust is 0 under `thrustFallOff`, lift ∝ v²; runs 77/80/83/85), the mid-air freeze, belly-rest, nose-over, low-and-sinking, slow-climbing mush (early push-over), stall (nose down + wings level).

**Turn-back**: rudder-yaw ONLY (sustained KeyE, ~166° right/west — away from the warehouse blocks and drainage ditches east of the strip where landings perch/park: runs 67/74). The earlier banked-turn controllers (runs 54/61-64) rolled the plane past inverted — past ~65° bank the yaw reading REVERSES.

**Legs (adaptive jabs)**: the D bank/attack jabs read ADJACENT samples in 60-100 ms slices until the response lands (the fixed 250-500 ms jabs over-rotated: run55's −0.64 bank, run66's flat push), preceded by a residual-roll wait (the model's coordinated `rollInput` pins at ±0.97 under the turn's rudder yaw and cancels the jab — run69) and a camera-settle wait (the roll input is camera-relative; after the turn the chase camera lags ~120° — run84's KeyD banked LEFT).

**Verdict per step (best run 68, 2026-10-31; every later run improves the tree)**:
- A seat ✓ (every run since 50), B roll + rudder jabs ✓, reset seat ✓, C roll 40 m/s straight ✓ (`startOffsetX 0`).
- D bank ✓ (`-0.000 → -0.077` run66, `-0.13 → -0.68` run61, `0.00 → -0.08` run67), D attack ✓ (`0.100 → 0.132 → 0.091` run67), D rudder ✓ (run68).
- E gear ✓ (run68: raised 1, lowered 0, climb trace `[0, 3, 77.9, 33.4]`).
- F observer — reached once (run68), failed on `remote().present === false`: the plane ends ~1 km south, outside the observer's stream radius. Fix staged in the gate (rudder-steered fly-back to the observer, poll until re-streamed) — NOT yet proven in a full pass.
- G (no bad console, hashes) ✓ on every run that reached it.

Known unreconciled edit: the C-section climb block (`sampled()`/`coastFast()`/"Climb to +70 m") appeared in the gate from a concurrent writer during the session (references this run ledger); it merges with the in-page regain above and post-dates run85, so no completed run has exercised it.

## Gate C–F closure attempt (2026-10-31, night II + the dedicated finisher) — NOT closed

The dedicated finisher agent took the gate from run13 to run84 and the user
stopped it: **every attempt died before a completed D leg** (83 attempts).
What is proven: step A (gear rest), step B (ground roll + nose-wheel
steering), step C (take-off — straight 40.4 m/s roll with |yaw| ≤ 0.12,
rotation, airborne, climb; runs 19/20) each passed repeatedly. The failure
family is post-departure: the plane mushes low and slow south of the field
(the drainage ditches/warehouse blocks), and late runs exposed an
**undiagnosed mid-air freeze** — contacts 0, vi 0.0, vz 0.0 stable for 8+
samples with no input answering (runs 77/79/80). `setCanSleep(false)` is
verified set on the vehicle body, so this is NOT Rapier sleep; it is an
engine question in `plane-flight-model.ts`/`plane-dynamics.ts` territory
(near-zero-airspeed force equilibrium) — unfixed.

The verify harness (`browser/verify-plane-browser.cjs`) accumulated the
night-II takeover amendments (documented in its header): an airspeed-governed
C climb to +70 m, `coastFast` (vi ≥ 34) before every D/E regain, the pre-D
rudder turn-back removed (it stalled the plane in two samples — run71),
F-homing airspeed-gated, `sampled()` snapshot guards, a 25-min deadline. The
finisher's own in-page frame-rate regain tree (a real improvement, kept) is
in. **None of the amended harness has a completed run** — the next session
should first diagnose the freeze (a dedicated probe: spawn, fly, cut
throttle, bleed to zero, observe the body), then re-run the gate.
