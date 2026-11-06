# Planes slice (low priority) - 2026-11-05

Run artefacts (screenshots, logs, raw proof.json) were removed on 2026-11-05 to save space; the numbers and conclusions in this README are the record.

Scope guard: parachute, offline respawn and the PLANE FREEZE investigation were NOT touched. Nothing here claims gate C-F progress.
Evidence legend as in [aircraft-quads](../NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30): **exe** = the user's `gta_sa.exe`
(SHA-256 `a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26`, read as bytes with `python3 -I`, never executed; `.text` file offset = VA - 0x400C00,
data via the PE section table), **reversed** = `gta-reversed-master`, **[JUDGEMENT]** = a labelled seam.

**Status: unit-tested only. Browser verification: NOT RUN** (a gate is prepared, see section 4; it also needs a host hook in `canvas-host.tsx`; at the time of writing it was only a patch description, the hunks are now applied in
`opensa-main/apps/web/src/ui/canvas-host.tsx`).

## 1. Audit - open plane items

Code state read first: the flight model (`plane-flight-model.ts`), input/gear machine (`plane-control.ts`), dynamics (`physics/plane-dynamics.ts`),
the visuals (`aircraft-visual*.ts`, `local-aircraft-visual.system.ts`), the observer copy (`RemoteVehicleEntity`, `remote-vehicle-aircraft.test.ts`) and the `plane` hits in
`canvas-host.tsx` (read only: wire fields 2023-2053, gear key 4332, `LocalAircraftVisualSystem` 5000, plane twin 5299-5314). Re-diffed the plane branch of
`FlyingControl` against reversed `Vehicle.cpp:3440-3595`: every term matches (the remaining differences are the already labelled seams: no wind,
`GROUND_LIFT_ENGAGE`, ground pitch-stab gate). `CPlane::PreRender` props (exe 0x6C9C94-0x6C9D62): the static prop frames 12/14 are rotated by `+-2 * propAngle` at alpha 255 and the
moving frames 13/15 get alpha 0 - exactly what `AircraftVisual.updateProps` does (moving copies hidden), so there is no alpha cross-fade to port.

| # | open item | native evidence? | size | outcome |
|---|---|---|---|---|
| 1 | Throttle bleed above the flight ceiling (`accel = max(accel - HeightAboveCeiling*0.04, -1)`) was missing from `flyPlane` | yes: exe 0x6CC2A0-0x6CC2CE | S | **DONE** (section 2) |
| 2 | The local pilot's propeller ignored the pilot's throttle (`throttle: 0` fixed idle) although observers already follow W/S | yes: exe 0x6CC1A6-0x6CC200 | S | **DONE** (section 3) |
| 3 | Gate read-out of the local prop state | n/a (test hook) | S | **DONE** as `LocalAircraftVisualSystem.snapshotOf`; host line in `canvas-host.tsx` (applied) |
| 4 | Prop-target ceiling factor (exe 0x6CC265-0x6CC282) | decoded literally: `target *= max(HeightAboveCeiling*0.02, 0)` (NOT `1 - ...`; the intent is unclear) | S | **not applied**: cosmetic, only above 800 m, literal reading looks like a native quirk |
| 5 | Drowning plane: prop speed and accel zeroed, engine-on flag cleared (exe 0x6CC2D8-0x6CC318, bit 6 of +0x42B) | partial (field names unconfirmed) | M | not done: needs the drowning flag in the twin (physics-world, not owned) |
| 6 | Damage-degraded control path (`GetAeroplaneCompStatus`, exe 0x6CB7C0-0x6CBE0B) | not decoded; and no aircraft component-damage state exists in the client | L | not done |
| 7 | Stall audio (`StallCounter`, reversed `Vehicle.cpp:3548`, consumer `m_vehicleAudio.m_DoCountStalls`) | counter yes, sound bank/mapping no | M | not done (`stalling` is already in the snapshot) |
| 8 | Smoke ejector (Cropduster 512 / Stunt 513, right-stick toggle; reversed `Plane.cpp:377-428` is marked "untested") | partial, no wire field, no FX layer | M | not done |
| 9 | Gear raised => wheels MISSING => belly landing | **negative**: `SetGearUp` (reversed `Plane.cpp:292-300`) only sets the damage-manager wheel status; `Automobile.cpp:1760-1781` still processes all four wheel lines without a status check | - | not implemented (no evidence that contact is disabled) |
| 10 | Hydra VTOL collective is not ceiling-bled (`PlaneDynamics` model-6 branch passes the raw accel) | yes (same bytes: the bleed precedes model selection) | S | needs a one-line change in `physics/plane-dynamics.ts` (not owned): section 5 |
| 11 | RC Baron remote-control mode | separate system | L | not done |
| 12 | Gate C-F in the browser (D response, E gear in the air, F observer copy) | browser matter, not a code item | - | untouched here (excluded freeze work); no browser may run in this slice |

Remote aircraft presentation (props, rotors, gear fold, Hydra nozzles from the 200 stream) was already implemented and unit-tested
(`remote-vehicle-aircraft.test.ts`, 8 tests); no further evidence-backed change found.

## 2. Ceiling throttle bleed (`plane-flight-model.ts`)

exe `CPlane::ProcessFlyingCarStuff` 0x6CC2A0-0x6CC2CE (46 bytes, SHA-256 `76a87e69095cd30c84fd2e83bc64f431aff8389f8f3c75b2e161bd1bd73de21a`):
`call HeightAboveCeiling; fmul [0x858CEC]; fsubr [esi+0x994]; fld [0x858C1C]; fcomp st1; ...; fstp [esi+0x994]`. Constants read from the PE data: dword 0x858CEC = 0.04
(file offset 0x4574EC, bytes `0ad7233d`), 0x858C1C = -1.0. The guard before it (0x6CC221-0x6CC244, `HeightAboveCeiling > 0`) uses argument
`edi = (model != 0x1D0) * 2 + 1` (RC Baron 1, others 3 - the same RC-band / 800 m split as `ceilingExcess`); the bleed is stored into `[+0x994]`, which is the
`accelerationBreakStatus` argument of the following `FlyingControl` call (0x6CC338 `mov ecx,[esi+0x994]`). The whole block runs for entity status 0 (player) and 8 only (0x6CC1A6 / 0x6CC207), i.e.
for the local pilot, which is exactly who `flyPlane` serves. `HeightAboveCeiling` 0x6D2600 (256 bytes, SHA-256 `d2fe8d05374f29f1aff1ffe5c566898bc227bc77c02843d3ab108d4fdbdd0aeb`) matches reversed
`Vehicle.cpp:1865-1887` and the existing `ceilingExcess`.

Port: `ceilingAccelBleed(accel, z, flightModel)` + `CEILING_ACCEL_BLEED = 0.04`, applied at the top of `flyPlane` to the throttle used by the grounded test, the
ground brake thrust, the airborne thrust and the Vortex branch. Effect: 25 m above 800 m a neutral throttle is already -1 (thrust 0); at full throttle the thrust fades to half at 25 m.
Below the ceiling nothing changes (the pre-existing plane/heli/physics suites pass unmodified).

## 3. Local propeller follows the pilot's throttle (`local-aircraft-visual.system.ts`)

exe 0x6CC1A6-0x6CC2CE (296 bytes, SHA-256 `8f16988680b323163b00cba24c4a182ff67f95486e7c5f6398ddd390ab483fa7`) and 0x6CC2CE-0x6CC2FB (45 bytes, `c5d0cab2030769e280eac1a86a7b85efd46eeaa68d33934c2ad87d1a40f39a00`):
for a powered plane the target is `0.18` (0x8D33D0) `+ accel * (0.34 - 0.18)` for accel > 0, `+ accel * (0.18 - 0.05)` for accel < 0 (0x8D33D4 / 0x8D33CC), taken from `[+0x994]` (the pilot's
accelerate - brake), and the speed closes 0.01 (0x8D33D8) of the gap per frame. `propSpeedTarget` / `propSpeedStep` already encoded this; the observer copy already fed it from the 200
`Keys`, but the local twin passed `throttle: 0`. The plane branch now passes `dynamics.accelInput` (non-finite -> 0, so the idle target is kept; the heli branch is unchanged).
Dependency to know: `accelInput` is the field `PlaneDynamicsSnapshot` marks `TEMP-DIAG` (`physics/plane-dynamics.ts`, not owned). If its owner removes it, rename it rather than delete it.

## 4. Tests and gate

* `vehicle/plane-ceiling-thrust.test.ts` - 2 `describe`s: `ceilingAccelBleed`, `flyPlane thrust above the ceiling`.
* `vehicle/aircraft-local-prop-throttle.test.ts` - 2 `describe`s: `LocalAircraftVisualSystem plane propeller throttle`, `LocalAircraftVisualSystem.snapshotOf (gate read-out)`.
* Written test-first (red for the missing exports/behaviour, then green). 21 new tests (negatives first in each block). Mutation-checked, 6 mutants all killed:
  bleed without the -1 floor, 0.04 -> 0.02, guard `above > 0` -> `>= -1`, bleed removed from `flyPlane`, throttle forced to 0, NaN throttle passed through.
* Run: `npx vitest run packages/game/src/vehicle packages/game/src/plugins/mp/remote-vehicle-aircraft.test.ts packages/game/src/physics` -> 66 files / 814 tests passed (before the final eslint --fix of the two new tests;
  the plane/aircraft/heli/local-aircraft/remote-aircraft/plane-physics subset re-run after it: 12 files / 156 tests passed). `npx tsc -b`: no errors outside the in-flight `train-*` tests of another agent
  (`train-capture/chain/derail/wire` missing modules); `plane-flight-model.ts` keeps its pre-existing eslint findings (this slice added none of its own beyond the file's existing `!(x > 0)` style).
* Gate (PREPARED, NOT RUN): [browser/verify-plane-prop-throttle.cjs](browser/verify-plane-prop-throttle.cjs) - two clients, the existing `/airfield 476` fixture (**no fixture change**, derby.pwn/amx/config untouched), real keyboard:
  idle prop speed 0.18 +- 0.015, W raises it above 0.28 (never above 0.345), S brings it below 0.14 and >= 0.08 under the W peak, `dynamics.accelInput` follows the keys, observer streams the plane,
  zero page errors. It needs the `canvas-host.tsx` hook (now applied) and a fresh `ENGINE_PROOF_OUTPUT_DIR`; it takes the shared `/tmp/samp-overnight.lock` through the existing harness
  (`gate-common.cjs`, reused by path, not modified; `--mute-audio` comes from it). Command:

```
cd "/Users/roman/Downloads/SA webasm/samp-web" && caffeinate -dimsu env ENGINE_PROOF_OUTPUT_DIR=/tmp/plane-prop-gate \
  node docs/planes-2026-11-05/browser/verify-plane-prop-throttle.cjs
```

  The ceiling bleed has no gate: the only altitude fixture (`/plift`) adds 100 m and the field is at ~12 m, so 800 m is not reachable honestly; it is unit-pinned only.

## 5. Follow-up for the owner of `physics/plane-dynamics.ts` (not applied)

In the model-6 (Hydra VTOL) branch, `collective: this.controls.accel * VTOL_ACCEL_SCALE` should read the bled value, because the native bleed precedes the model selection:
`collective: ceilingAccelBleed(this.controls.accel, state.z, 3) * VTOL_ACCEL_SCALE` (import from `../vehicle/plane-flight-model`). Not applied: the file is outside this slice's ownership, and the Hydra VTOL
has no unit/browser coverage of the ceiling at all.

## 6. Files

| file | SHA-256 |
|---|---|
| `opensa-main/packages/game/src/vehicle/plane-flight-model.ts` (edited) | `d6edd1ddfb8b9de6f8ad5cb5c0c393da47d0a24009cb9906ec77126de0bc2350` |
| `opensa-main/packages/game/src/vehicle/local-aircraft-visual.system.ts` (edited; adjacent to the `aircraft*` glob, flagged to the caller) | `d5b1171ed9fff54ca1d1725c18959fc1bbafeedb78ab306dc1524ebd13637c01` |
| `opensa-main/packages/game/src/vehicle/plane-ceiling-thrust.test.ts` (new) | `c5e8d10f7fe0c0c4d75e3b03c8ebd27e92f91162d75b0de21fb729e46a9b077f` |
| `opensa-main/packages/game/src/vehicle/aircraft-local-prop-throttle.test.ts` (new) | `c36dba59da682d47ead9092b7a99b5d3235cd71d2919ba4d1657bd93d94a3181` |
| `samp-web/docs/planes-2026-11-05/browser/verify-plane-prop-throttle.cjs` (new, `node --check` only) | `a0661af50ae9a8381105a7f988356be8b06730e45c2360dd03b059ed34baa4b4` |
| `canvas-host.tsx` read only, SHA at read time | `f7b0e3f0a1dfd6fe8972ec4eaa5a4d4e5fb72eec7beee85eb2b6aff9fc9a5e66` |

## 7. Not verified

No browser run (prop gate unrun at the time of writing; its host hook is now applied in `canvas-host.tsx`); gate C-F, D/E/F and the freeze remain exactly as the [plane dossier](../trailers-planes-2026-10-30/README.md) left them.
The prop-target ceiling factor (row 4) is a literal decode, not a claim of intended behaviour.

## 8. Gear and damage (code, unit-tested)

**Status: unit-tested only. Browser verification: NOT RUN** (no browser/vite/bridge/docker was started; the host wiring in `canvas-host.tsx` and `remote-vehicle.ts`
was only a patch description at that point; it is now applied in `opensa-main/apps/web/src/ui/canvas-host.tsx` and `remote-vehicle.ts`). Evidence legend as in section header (**exe** bytes read with `python3 -I`, SHA-256 of `gta_sa.exe`
`a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26`; **reversed** = gta-reversed-master; **[JUDGEMENT]** = labelled seam).

### 8.1 Landing gear

Audit (Node script over the real `gta3.img` DFFs, read-only; hierarchy via the frame list, names via the 0x253F2FE extension; joined with the GearUpR column of `handling.cfg`):

| model | gear/misc frames in the DFF | GearUpR | wheel_*_dummy parents | folded by `gearPose` |
|---|---|---|---|---|
| rustler | gear_l gear_r | 0.2 | gear_l, gear_r (tail wheels on the root, fixed) | yes |
| shamal | gear_l gear_r misc_a | 0.3 | gear_l, gear_r, misc_a (nose) | yes |
| at400 | gear_l gear_r misc_a | 0.5 | same | yes |
| androm | gear_l gear_r misc_a misc_b | 0.5 | gear_l, gear_r, misc_a (misc_b has no wheel, not folded by the table) | yes |
| hydra | gear_l gear_r misc_a misc_b | 0.1 | gear_l, gear_r, misc_a, misc_b | yes |
| nevada | gear_l gear_r | 0.3 | gear_l, gear_r | yes |
| beagle / vortex / stunt | gear_l / gear_l misc_a misc_b / misc_a misc_b | 1.0 | none | no (fixed gear; `LandingGear.toggle` refuses `GearUpR >= 1`) |
| cropdust / dodo | none | 1.0 | none | no |

Result: the retract/extend path already existed end to end (key -> `LandingGear` machine -> `PlaneDynamics.gearAngle` -> wire `LandingGear` byte -> local and observer `AircraftVisual.updateGear`),
and the fold table matches exactly the retractable models whose DFFs have the frames (every wheel of those models hangs under a folded frame), so nothing was missing per model.
`aircraft-gear-wave3.test.ts` pins this audit as literals. **Wire:** no new field - 0.3.7 carries the gear as the `LandingGear` byte (1 whenever `m_LandingGearAngle != 0`), already used.

One real defect found and fixed: the local twin passed `gearRetracted = (gearAngle !== 0)` to the visual. During LOWERING the angle is negative (non-zero), so the visual kept folding the gear UP
until the angle reached 0 and then lowered it. `AircraftInputs.gearAngle` (new, optional) now carries the exact angle and the visual uses `min(1, |angle|)` (native `PreRender` reads `|m_LandingGearAngle|`,
see the existing note in `aircraft-visual-rules.ts`). `LocalAircraftVisualSystem` passes it. Observer copies still use the byte (they have nothing else).

Limits, kept honest: (a) the wire byte cannot distinguish raising from lowering, so an observer sees a lowering gear stay folded until the byte drops to 0 and then lower over 1 s (native would show
it lowering immediately) - **[JUDGEMENT]**, not improved (no signal to improve it with; the SA-MP client has the same ambiguity). (b) Gear-up does not disable wheel contact (row 9 of section 1, unchanged:
no evidence). (c) Hidden duplicate wheels (`CPlane` ctor: Shamal `wheel_lf`, Stunt `wheel_lb`/`wheel_rb` get `rwObjectSetFlags(.., 0)`) are not reproduced; the Shamal pair shares one position so nothing is visible; not checked for the Stunt.

### 8.2 Damage

What the client receives for an aircraft (no new RPC): vehicle health (RPC 164 seed, 147, `Health` of the 200 stream) and the RPC 106 status. The plane DFFs have **no `_dam` atomics** (only `door_lf_ok`/`door_rf_ok`),
so there is no wing/aileron/elevator/rudder mesh to swap and no native panel-damage presentation was decoded: `CPlane::VehicleDamage` (0x6CC4B0) and `GetAeroplaneCompStatus` are still not decoded (row 6 of section 1).
What IS native and evidenced is the engine smoke -> fire sequence (`CAutomobile::ProcessCarOnFireAndExplode`, 0x6A7090, reversed `Automobile.cpp:4857-4975`):
health < 250, not wrecked, not drowning, plane or heli: a `SmokeHuge` particle every 2nd native frame (25/s) at the position +-2 m XY with velocity +-1.5 XY / 0..1 Z (RC aircraft 0.7 / 0.5 / 0.4);
`m_fBurnTimer` accumulates; past 2500 ms `fire_large` at DUMMY_ENGINE (status PLAYER / REMOTE_CONTROLLED); past 5000 ms `BlowUpCar`; otherwise the timer resets and the fire is killed.
`CVehicle::AddDamagedVehicleParticles` (0x6D2A80, the 250..650 overheat smoke of cars) returns at once for planes (reversed `Vehicle.cpp:2025`), so planes get nothing between 250 and 1000.

* `vehicle/aircraft-damage-rules.ts` - pure rules: stage (`ok`/`smoke`/`fire`/`wrecked`), burn timer, 25/s emission accumulator, native spawn offsets/velocities (injectable RNG).
* `vehicle/aircraft-damage-fx.ts` - the presenter (`AircraftDamageFx`): smoke `Points` + additive fire `Points`, pooled (96 / 48 particles), children of the aircraft with a cancelling matrix so particles live in the aircraft's parent space (stay behind a moving aircraft), fire at the `engine` frame (a model without it, e.g. the Cropduster, falls back to the model origin **[JUDGEMENT]**), fire carries the aircraft velocity (`SetVelAdd`). Look (uniform point size, one soft sprite, grey/orange colours, lifetimes 3 s / 0.5 s) is **[JUDGEMENT]**: the `SmokeHuge`/`fire_large` tracks of `effects.fxp` are not decoded here and the existing `WeaponAttachedFx` was not reused (other owner, needs host plumbing).
* `AircraftVisual` gained optional inputs `health` and `gearAngle` (back-compatible), `damageSnapshot()` and `dispose()`; the effect is allocated only after a health below 250 was seen. Helicopters get the same effect (same native branch).
* `LocalAircraftVisualSystem`: `setHealth(body, health)`, `damageSnapshotOf(body)`, `remove` disposes. Host feed: `mpTwinHealth` in `canvas-host.tsx`. Observer copies: `aircraftInputs.health = this.health` in `remote-vehicle.ts`.
* Explosion at 5000 ms is NOT performed (the server's vehicle death / explosion traffic owns it; the stage saturates at `fire`); the host's `AutomobileBurn` (`vehicle-combat.ts`) is unchanged and was not checked for how it treats aircraft.
* RPC 106 reuse: doors/bumpers/windscreen already render through `applyVehicleDamageStatusVisual` on any model that has the atomics (planes: only the door pair). New, evidenced by exe: `CPlane::BurstTyre` (0x6C9150) is the 5 bytes `32 C0 C2 08 00` (`xor al,al; ret 8`, SHA-256 `8cad4061f7462df3586af0942fd0de860c94376587768a065839209dcaf67fd5`) - a plane's tyre never bursts - so `withoutPlaneTyreDamage(decoded, model)` strips the tyre nibble for the 13 `CPlane` models (applied in `canvas-host.tsx` and `remote-vehicle.ts`). Known unchanged edge: for a model with `door_*_ok` but no `_dam`, a `damaged` door state hides the door entirely (the shared function shows `_dam` only); native behaviour for that case was not verified, so the shared file was not touched.

### 8.3 Tests

`aircraft-damage-rules.test.ts` (16), `aircraft-damage-fx.test.ts` (13), `aircraft-gear-wave3.test.ts` (11); negatives first. `npx vitest run packages/game/src/vehicle packages/game/src/plugins/mp/remote-vehicle-aircraft.test.ts packages/game/src/physics`
-> 72 files / 888 tests passed; `npx tsc -b`: no errors; eslint clean on the new/edited files (pre-existing findings remain in `aircraft-visual-rules.ts`, `aircraft-sync-fields.ts`, `aircraft-visual.test.ts`, untouched).

### 8.4 What to check in a browser

* Gear (no host wiring needed): on the `/airfield 476` fixture take off, press the gear key (right-stick click) airborne: the gear folds over ~1 s; press again - it must LOWER smoothly (before: it kept folding for the whole lowering then dropped). Doable on the fixture (no altitude needed beyond clearing the wheels).
* Damage smoke/fire: needs the `mpTwinHealth` feed in `canvas-host.tsx` (+ the optional `aircraftDamage` read-out). Possible on the fixture WITHOUT 800 m: any server command that sets the pilot's vehicle health below 250 (`SetVehicleHealth` -> RPC 147 -> `mpTwinHealth`) while flying or even parked in the plane: expect grey smoke around the plane, orange fire at the engine after 2.5 s, and the smoke stopping within ~3 s after health is set back to 1000. Not doable without a fixture command that sets health (none checked here; the existing derby fixture was not modified). Observer copy additionally needs the `remote-vehicle.ts` health input and a second client.
* Plane tyre filter: send RPC 106 with the tyre nibble set for a plane (`UpdateVehicleDamageStatus`); with the `withoutPlaneTyreDamage` filter the wheels must not squash.
* The ceiling-related items of this change set are unchanged (800 m is still unreachable on the fixture).

### 8.5 Files (SHA-256)

| file | SHA-256 |
|---|---|
| `opensa-main/packages/game/src/vehicle/aircraft-damage-rules.ts` (new) | `0f12094c9cfda8e737b1bc77b9e61c355e0b83973882f3b2af3240e05cb31184` |
| `opensa-main/packages/game/src/vehicle/aircraft-damage-fx.ts` (new) | `73f0ba147fbc85ace337a4b8b110a9f8933d7a31ce55dbca2ce72e1bfe2fe083` |
| `opensa-main/packages/game/src/vehicle/aircraft-visual.ts` (edited) | `c636e5e767ab91fea58066c9b20fbfbe5dcadc60962d80a00d3adfa42f8aae2a` |
| `opensa-main/packages/game/src/vehicle/local-aircraft-visual.system.ts` (edited) | `752823e31dccfb73e898f0fa00928065c68c85e2b01d18e4b218606288bd3ad3` |
| `aircraft-damage-rules.test.ts` / `aircraft-damage-fx.test.ts` / `aircraft-gear-wave3.test.ts` (new) | `4569dd8c...43f0` / `000b7158...517f` / `045cf679...3ad1` |

## 9. Browser result (2026-11-05): gear PASS, damage NOT MEASURED

Gate: [`browser/verify-plane-gear-b3a.cjs`](browser/verify-plane-gear-b3a.cjs) (two clients through `gate-common.cjs`, fixture v6 unchanged, muted headless Brave). Retractable Rustler: `run-gear-b3a-2` (`completed:true`, exit 0, drift [], errors []; run-gear-b3a-1 passed with the earlier script before the fixed-gear branch was added, kept). Fixed gear Beagle 511: `run-gear-fixed511-2` (`completed:true`); run-gear-fixed511-1 failed on a harness assumption (the Beagle reports `contacts 0` at rest). No product code changed.

Method: the take-off is not exercised for the Rustler: the existing fixture command `/plift` (Rustler only) moves the seated stopped plane +100 m with zero velocity (an artificial airborne state, not gate C-F); an in-page rAF sampler reads `__opensaVehicles.snapshot().active.aircraft.retraction` (local visual fold 0..1) and `dynamics.gearAngle` (machine), keydown marks timestamp the KeyG presses.
Numbers (run 2): ground press refused (gearAngle 0, retraction 0); airborne raise: retraction reaches 1 in **0.98 s**; lower press: retraction starts falling **21 ms** after the key (<= 250 ms), maximum step up during lowering **0** (no re-fold; the pre-fix defect would have held it at 1), back to 0 in **0.98 s**; machine angle +1 while raising and −0.95 while lowering. Beagle (real take-off, 64 airborne samples at 4-26 m above the strip after the press): gearAngle and retraction stay 0 (key does nothing). Pristine plane: `aircraftDamage` null.
Frames (opened): A (seated Rustler on the runway, gear down, wheels under the wings), C1 (gear up: the wheels appear tucked at the trailing edge of the wing, no struts), C2 (0.45 s after the lower press: struts extended down with the wheels below the wing), C3 (the plane has fallen 100 m and rests belly-up on the runway with struts and wheels out; the attitude makes the frames hard to read, the telemetry is the evidence); Beagle F1 (airborne, nose high, fixed wheels, nothing folds).
**NOT MEASURED, unit-tested only:** engine smoke/fire from low health (no client or fixture path sets a plane's health without a fixture change: `/vhp` targets the derby car only, the local damage paths exclude aircraft kinds), the plane tyre filter, the observer-side gear fold (wire byte only). Finding for later: the Beagle's `dynamics.contacts` is 0 at rest on the strip.
