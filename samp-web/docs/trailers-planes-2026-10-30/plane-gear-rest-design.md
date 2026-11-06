# Plane gear rest — why the Rustler settles belly-first, and the exact seams (2026-10-30)

Status: **design only — nothing implemented.** The plane gate (`/tmp/plane-gate-run2`) is blocked on step A:
the Rustler (476) twin settles belly-first (origin 11.0647, nose down 5.39°, **0 of 4 grounded wheels**).
This document measures the geometry (read-only parse of the user's `gta3.img`), states the native rule
(`CAutomobile::SetupSuspensionLines`) and the client's deviation, and specifies the minimal seams that give
planes the native three-point taildragger rest. Evidence legend as in [README.md](README.md):
**data** = the user's `gta3.img` / `handling.cfg` / `vehicles.ide` read by an independent python parser
(method of [evidence/plane-gear-geometry.py](evidence/plane-gear-geometry.py) — its COL section offsets need
the [parsers/binary/col.ts](../../../opensa-main/packages/renderware/src/parsers/binary/col.ts) layout, so the
numbers below were regenerated read-only (stdout, in place, nothing executed); `gta3.img` SHA-256
`ff7c6608d3e2590be660803fbd13a782bfee4896345cf04af5017805040c0b4f`, `rustler.dff` SHA-256 `59a8b2c6…`,
`quad.dff` SHA-256 `e5a31f71…`); **reversed** = `gta-reversed-master`; **measured** = the gate proof
(`/tmp/plane-gate-run2/proof.json`, step A); **[JUDGEMENT]** = a labelled seam.

## 1. Measured geometry (rustler.dff, read-only parse)

### 1.1 Wheel dummies — local AND composed

The client's physics wheel `connection` is the **composed** (parent-chain) frame position
([build-vehicle.ts](../../../opensa-main/packages/renderware/src/three/build-vehicle.ts) `worldMatrix`, lines
984-998; `addWheels` line 592). The earlier note that "the front-wheel dummy is the tail wheel at local z ≈ 0.01"
is **not** what the parse shows — the local-only z (−0.88) used by the old `/airfield` spawn formula misses the
`gear_l`/`gear_r` strut frames:

| frame | local (x, y, z) | parent | composed (vehicle space) | role |
|---|---|---|---|---|
| `wheel_lf_dummy` / `wheel_rf_dummy` | (±0.170, −0.002, −0.883) | `gear_l` / `gear_r` | (−1.617 / +1.617, **+1.165**, **−1.670**) | **main gear** (under the wing) |
| `wheel_lb_dummy` / `wheel_rb_dummy` | (0, −5.151, −0.212) | root `rustler` | (0, **−5.151**, **−0.212**) | **tail wheel** (both at x = 0 — one centre wheel, two dummies) |

The struts are pure translations (identity rotation), so composed = local + strut. `wheelPlacement`
(build-vehicle.ts:968-976) makes `*f` the steering front pair → the **mains are "front"**, the tail wheel "rear".
So the Rustler is a textbook taildragger natively: mains at y +1.165, tail wheel 6.3 m behind at y −5.151.

### 1.2 Collision bounds (COL3 `rustler_col`, embedded in the DFF)

* bounds min (−5.516, −5.645, **−1.258**) max (5.516, 4.225, +1.647), bound radius 5.900;
* **27 spheres, 0 boxes**, 10 faces. Hull bottom = the big belly sphere, centre (0, −0.123, −0.228) r 1.030 →
  **bottom z −1.258**; next lowest are five r-0.55 spheres at y +0.595, z −0.629 (bottom −1.179/−1.180).
* The client hull is exactly these spheres + boxes → `toModelColliders` (gta-sa-world.adapter.ts:831) →
  `addAuthoredVehicleHull` (physics-world.ts:1317).

### 1.3 Wheel radius (client)

Shared `wheel` atomic, geometry 7 (111 verts): bounding radius **0.3385** (three.js `computeBoundingSphere`
rule — box-centre + max distance; the vertex-average variant is 0.3359). vehicles.ide 476 wheel scales
**0.6 front / 0.3 rear** ([data-handling.txt](../NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30) line 46)
with the in-engine `WHEEL_SCALE_BOOST` 1.25 (build-vehicle.ts:102):

* client front radius = 0.3385 · 0.6 · 1.25 = **0.254**; rear = 0.3385 · 0.3 · 1.25 = **0.127**
  (native sizes are 0.6/0.3 → radii 0.30/0.15 — the client draws/rolls slightly smaller wheels; pre-existing, untouched).

### 1.4 The arithmetic of the belly rest

Constants: `SUSPENSION_REST` 0.15 (physics-world.ts:41), connection raised by it (physics-world.ts:451), so the
wheel ray runs from `dummy + 0.15` down `rest + radius` → **ray end = dummy − radius**:

| wheel | dummy z | client ray end (body) | native line end = dummy + lower − r (§2) |
|---|---|---|---|
| mains (front) | −1.670 | −1.670 − 0.254 = **−1.924** | −1.670 − 0.20 − 0.30 = **−2.170** |
| tail wheel (rear) | −0.212 | −0.212 − 0.127 = **−0.339** | −0.212 − 0.20 − 0.15 = **−0.562** |

* The **tail-wheel rays stop 0.92 m above the hull bottom** (−0.339 vs −1.258): the tail can never ground first.
  The mains reach 0.67 m *below* the hull bottom — they could ground first, but only if the body arrives level.
* At the authored spawn (z = 11.8, level): mains ray end at world 9.876 vs the runway ≈ **9.82–9.85**
  (vegasS.ipl tiles 9.82-9.91; player-derived 9.85) → the rays **miss by 3-6 cm**; the hull is 0.69-0.72 m up.
  Nothing catches the body, it free-falls onto the belly sphere (contact point essentially under the COM, so the
  pitch is nearly free), and the nose-heavy front end pitches down.
* At the measured rest (origin **11.0647**, quaternion x −0.047034 → nose-down **2·asin(0.047034) = 5.39°**):
  the mains' connection points sit at world z ≈ 9.44 — **0.4 m below the runway surface** — so their rays start
  under the terrain and find nothing (`wheelIsInContact` = 0 for all four, the gate's own record); the tail rays
  end at 11.21, still 1.36 m above the road. The pitched hull minimum is
  min(−y·sinθ + z·cosθ) = −1.245 over the belly sphere → origin 11.0647 − 1.245 = **9.820** — the twin is resting
  on its belly at the tile height. ("origin − 1.21 vs ground 9.85" in the earlier note is the same measurement at
  the ±3 cm precision of the player-derived ground estimate.)

## 2. The native rule vs the client

### 2.1 Native — `CAutomobile::SetupSuspensionLines` (0x6A65D0; reversed `Automobile.cpp:2535-2598`)

RUSTLER handling row (handling.cfg line 296): suspension **force 2.0, damping 0.15, upper 0.50, lower −0.20**;
wheel sizes 0.6/0.3 (vehicles.ide) → native radii 0.30/0.15. Per wheel i (reversed, lines 2562-2567):

```
colLine.start = (wheel.x, wheel.y, wheel.z + upper)                    // −1.170 / +0.288
colLine.end   = (wheel.x, wheel.y, wheel.z + lower − size/2)           // −2.170 / −0.562
springLength  = upper − lower                                          // 0.70, same for all four
lineLength    = start.z − end.z
```

Rest pose (`CalculateHeightAboveRoad`, lines 2575-2587): `heightAboveRoad = (1 − 1/(4·force))·springLength +
size/2 − line.start.z` — the **origin's** height above the road at that axle's static droop (road plane at body
z = −heightAboveRoad): front (1 − 1/8)·0.70 + 0.30 + 1.170 = **2.0825**; rear 0.6125 + 0.15 − 0.288 = **0.4745**.
Both axle contact points on one flat road → slope (2.0825 − 0.4745)/6.316 = 0.2546 → **native rest: nose-up
14.3°, origin 1.786 m above the road, three contact points** (two mains + the centre tail wheel), belly clearance
1.786 − 1.258 = 0.53 m. `m_wheelPosition[i] = size/2 − heightAboveRoad` (lines 2585-2587) is the drooped hub
(start − 0.6125): native **moves the drawn wheel down with the suspension** (front hub −1.7825, rear −0.3245).
Both native line ends sit far *below* the hull bottom (front −2.170 = 0.912 m below −1.258; rear −0.562 = 0.696 m
below) → natively the wheels always ground before the belly. That is the whole rule: **the suspension line is derived from the handling limits, not a
shared constant, and it is long enough to clear the authored hull.**

### 2.2 Client — where it differs

| native | client |
|---|---|
| line start = dummy + upper (0.50) | connection = dummy + `SUSPENSION_REST` 0.15 (physics-world.ts:451) |
| line end = dummy + lower − r (−2.170 / −0.562) | ray end = dummy − r (−1.924 / −0.339); rest length is the shared 0.15 (physics-world.ts:454) |
| spring 0.70 from the model's row | stiffness/travel from the shared car tuning (physics-world.ts:42-45); static compression = g/(4·120) ≈ 0.020 m, mass cancels (Bullet/Rapier mass-normalised spring) |
| drawn hub at the drooped position (`m_wheelPosition`) | [vehicle-rig.ts](../../../opensa-main/packages/game/src/vehicle/vehicle-rig.ts) `update` (lines 61-75) **spins and steers only** — nothing reads the suspension length, so the drawn hub stays at the dummy. It is invisible on cars only because raise = rest makes the resting hub land at dummy + compression ≈ the dummy. |
| handling row read per model | `resolveGtaVehicleHandling` ([gta-sa-vehicle-handling.ts](../../../opensa-main/packages/game/src/adapters/gta-sa-vehicle-handling.ts) lines 6-54) never reads cfg columns 20-26 — `VehicleHandling` has no suspension fields (world-adapter.interface.ts:64-86) |

## 3. The fix — exact seams (minimal diff)

One rule, four seams: **the plane wheel ray must span the native line** (start = dummy + raise, end =
dummy + `lower` − radius). Because `raise + restLength` fixes the ray end, it is enough to keep the shared raise
(0.15) and extend the plane's **rest length** to `0.15 − lower` (RUSTLER: 0.15 − (−0.20) = **0.35**). Physics is
then identical to the native line (same ray segment, same resting hub dummy + lower + compression); Rapier's
mass-normalised spring with the existing stiffness 120 rests each axle ~0.033/0.008 m into the 0.35 spring.

**Seam 1 — `world-adapter.interface.ts`** (`VehicleHandling`, after `steeringLock`):

```ts
  /** Native handling.cfg suspension limits (car-row columns 23/24); absent in older fixtures. */
  suspensionLowerLimit?: number;
  suspensionUpperLimit?: number;
```

**Seam 2 — `gta-sa-vehicle-handling.ts`** (`resolveGtaVehicleHandling`, in the returned object):

```ts
    suspensionLowerLimit: number(24, -0.35),
    suspensionUpperLimit: number(23, 0.35),
```

Defaults are a typical car row (matching today's implicit geometry), so **every car/bike/boat/heli is
bit-identical**: nothing consumes the fields except the plane branch below.

**Seam 3 — `physics-world.ts`** (the physics fix; three small hunks):

```ts
/** Native plane suspension rest length: keep the shared connection raise, extend the spring to the
 *  native line end dummy + lower - radius (CAutomobile::SetupSuspensionLines, Automobile.cpp:2562-2563).
 *  RUSTLER: 0.15 - (-0.20) = 0.35. Falls back to the shared car constant without row limits. */
export function planeSuspensionRest(handling: VehicleHandling): number {
  const lower = handling.suspensionLowerLimit;

  return typeof lower === 'number' && Number.isFinite(lower) && lower < 0
    ? SUSPENSION_REST - lower
    : SUSPENSION_REST;
}
```

```ts
  createDynamicVehicle(
    position: Vec3,
    heading: number,
    shape: ModelColliders['shape'] | null,
    mass: number,
    wheels: readonly VehicleWheelSpec[],
    halfExtents: [number, number, number],
    authoredCollisionOnly = false,
    suspensionRestLength: number = SUSPENSION_REST, // planes pass planeSuspensionRest(handling)
  ): { body: number; controller: VehicleController } {
```

```ts
      controller.addWheel(
        { x, y, z: z + SUSPENSION_REST },
        { x: 0, y: 0, z: -1 },
        { x: 1, y: 0, z: 0 },
        suspensionRestLength, // was SUSPENSION_REST
        wheel.radius,
      );
```

and in `createDynamicPlane` (physics-world.ts:315) pass it through:

```ts
    const vehicle = this.createDynamicVehicle(
      position, heading, shape, mass, wheels, halfExtents, false, planeSuspensionRest(handling),
    );
```

`createDynamicHeli` (line 267) and every car call site stay argument-less → unchanged. `SUSPENSION_MAX_TRAVEL`
0.25 keeps the clamp window [0.10, 0.35] around the resting 0.317 — no change needed. Native-derived expected
pose, RUSTLER (mains y +1.165 z −1.670, tail y −5.151 z −0.212, mass 5000, ground ≈9.82-9.85):

* **3 of 4 wheels grounded** (two mains + the centre tail wheel pair; the gate's `contacts >= 3` assertion at
  verify-plane-browser.cjs:69 then passes untouched);
* **nose-up ≈ 13.9°** (client 0.247 slope vs native 0.2546 → 14.3°): the dummies support the taildragger attitude;
* **origin ≈ 1.80 m above the road** (native 1.786) → the twin settles from the 11.8 spawn to ≈ 11.63-11.65 —
  no fixture/spawn-height change needed (it drops the last ~0.15 m onto its gear);
* belly clearance ≈ 0.54 m; mains ray ends reach 0.17-0.20 m below the road already at the level spawn, so the
  gear catches during the drop instead of the hull.

**Seam 4 — wheel visuals (canvas-host.tsx, plane spawn branch only) [JUDGEMENT].** The drawn wheel does **not**
follow the ray compression (vehicle-rig has no suspension channel — §2.2), and seam 3 moves the resting hub to
`dummy + lower + compression` ≈ dummy − 0.167 (mains) / − 0.192 (tail). Without a visual hunk the parked plane
floats ~0.17-0.19 m on its gear (wheel bottoms 0.17 above the tarmac contact). Static offset, matching native's
`m_wheelPosition` static part (compression 2-3 cm residual, the same order as the car offset ignored today):

```ts
// after the plane twin's wheels are built (kind === 'plane'):
const lower = handling.suspensionLowerLimit ?? -0.2;
for (const wheel of built.wheels) wheel.spinner.position.z += lower;
```

Valid as-is for the Rustler because its `gear_l`/`gear_r` strut frames are identity rotations (verified §1.1);
a model with rotated strut frames would need the pivot offset instead (BuiltWheel exposes only `spinner`,
build-vehicle.ts:50-60) — note for the implementer, not a blocker for the gate model. In flight the drawn hub
stays at the (offset) dummy while the physics hub rides the spring — the same static-approximation every car
already ships.

### 3.1 Unit tests (negatives first; real Rapier like quad-dynamics.test.ts)

New `packages/game/src/physics/plane-suspension.test.ts` (harness of `quad-dynamics.test.ts`: `initRapier`,
`PhysicsWorld`, a `ColliderShape` HULL built from the parsed rustler spheres — at minimum the belly sphere
(0, −0.123, −0.228) r 1.030 and two r-0.55 spheres — a ground cuboid top at G, spawn G + 1.95, STEP 1/60,
240 steps to settle):

* describe `planeSuspensionRest` (pure): **negative** — handling without limits → `SUSPENSION_REST` (0.15, no
  throw); **negative** — NaN / ≥ 0 lower limit → 0.15; RUSTLER row (0.50 / −0.20) → **0.35**.
* describe `rustler belly grounds first without the seam` (real Rapier, documents the defect): today's
  `createDynamicVehicle` (no override) settles with **grounded wheels < 3** (observed 0) and the hull bottom at
  the road (origin + pitched min within 0.05 of G) — this test fails if someone reverts seam 3 silently.
* describe `rustler three-point rest with the seam` (real Rapier): `createDynamicPlane` + RUSTLER handling →
  after settling: **contacts ≥ 3**; nose-up pitch (from the quaternion about the body right axis) ∈
  **[0.20, 0.28] rad** (native 0.2494 / client 0.2421); `origin.z − G ∈ [1.74, 1.86]` (native 1.786, client
  1.803); `|linvel| < 0.05`.
* describe `cars unchanged` (regression): a Sentinel-like set (hub z −0.4, radius 0.35) through
  `createDynamicVehicle` still rests 4-grounded at the pre-change pose — the existing physics-world car suite
  stays green (the new parameter is default-valued).
* mutation checks to run: rest formula sign (`+ lower`), the plane branch dropped (default 0.15 back), the
  `lower < 0` guard removed (NaN into Rapier), the pitch band and the `contacts ≥ 3` bound.

## 4. Quad suspension rider (filed, not in this slice)

The accepted quad residual — rear wheels unground for one sample at peak straight-brake decel
(aircraft-quads §10 tuning, `minGrounded: 1`) — is the same class of cause: the quad rides the shared
car-calibrated `SUSPENSION_STIFFNESS` 120 (physics-world.ts:42), which is mass-normalised, so its static
compression is g/(4·120) ≈ **2.0 cm** exactly as for a 1500 kg car; a ≈1° brake dive lifts the rear connections
(y −0.609, half-wheelbase) by 0.609·sin 1° ≈ **1.1 cm ≈ the whole static compression**, so a rear ray blinks out
for one sample. The lever is a quad-specific branch in `createDynamicVehicle`'s wheel configuration (e.g.
stiffness ≈ 60 → 4.1 cm of static droop, or the native-limits path of §3 with QUADBIKE's force 0.8 / damp 0.10 /
±0.15, which is natively *softer* than a car row); expected effect: the rear wheels hold contact through the
dive at the cost of a slightly softer ride and a 2-4 cm deeper parked droop (visually negligible, unlike the
plane's 0.17-0.19 m). Gate passes today; a separate physics-world slice.

## 5. What NOT to change

* **Heli hull rest stays** (accepted H5, aircraft-quads §9): helicopters ship no wheel rig (`buildWheels` → []),
  rest on their COL hull and ground through `isHeliGrounded` (physics-world.ts:291-296). The seam's default
  parameter leaves `createDynamicHeli` byte-identical; do not "fix" the heli onto the plane path.
* **No gate edits**: `verify-plane-browser.cjs` already asserts the target behaviour (`dynamics.contacts >= 3`,
  line 69); the fixture `/airfield` spawn height 11.8 stays (the twin settles ~0.15 m onto its gear).
* **No netcode**: the 200 pose/velocity/keys stream unchanged; remote copies follow as today; no new fields, no
  fixture/AMX change, config.json untouched.
* **No flight-model or PlaneDynamics changes**: thrust/brake/steer logic and `tailY` are independent of the
  suspension line; the wheel controller keeps engine force 0 and the shared `WHEEL_FRICTION_SLIP`.
* **No shared suspension constant changes**: `SUSPENSION_*` remain the car calibration (seams J1/J3 of the quad
  report are a separate slice); cars/helis must stay bit-identical.

## 6. Residuals / risks

* Landing: the deeper ray (ends 0.454 below the dummy) reaches 0.67 m below the hull bottom, so a flat-ish
  touchdown still finds the mains before the belly — the native ordering. A hard flat landing belly-strikes,
  as natively.
* Take-off roll at the 14° rest attitude: the flight model lifts the nose from there; if tail-wheel friction
  drags the roll, `WHEEL_FRICTION_SLIP` is the separate lever (out of scope).
* Other taildraggers (513 stunt, 553 nevada, 460 skimmer, 512 cropdust) get the branch through their own
  handling rows automatically — per-model rest poses unverified; the gate covers the Rustler.
* The ≈9.82-9.85 ground uncertainty (±3 cm) moves every world-space number above by the same ±3 cm; all
  assertions in §3.1 are relative to G.
