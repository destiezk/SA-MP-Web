# Trains: audit of open items and the 2026-11-05 slice

Run artefacts (screenshots, logs, raw proof.json) were removed on 2026-11-05 to save space; the numbers and conclusions in this README are the record.

Continuation of [train-track](../train-track-2026-11-03/README.md) and train-dynamics (historical report `train-dynamics-2026-11-03`, removed from the repository).
Status: pure functions + unit tests + a prepared (NOT run) browser gate. **There is no browser verification**;
the wiring hunks for `canvas-host.tsx` were written as a patch description at the time (the file was not mine); they are now applied in
`opensa-main/apps/web/src/ui/canvas-host.tsx`. Nothing below
is a "playable train" and none of it has been accepted by a browser.

Labels: **[native]** — confirmed by the bytes of `gta_sa.exe` (SHA-256 `a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26`,
read, not run; file offset = VA − 0x400C00 in `.text`, sections read from the PE table; disassembler — `objdump -d`
on the file) and/or gta-reversed (`gta-reversed-master/source/game_sa/Entity/Vehicle/Train.cpp`); **[JUDGEMENT]** — my decision without
native evidence. Raw bytes and disassembly: [evidence/](evidence/).

## 1. Audit: open items

| Item | What is needed | Native evidence | Size | Outcome |
|---|---|---|---|---|
| (a) Speed on capture (captured speed) | seed `state.speed` from the stream instead of 0 | **Have** the tail of `FindPositionOnTrackFromCoors` (speed magnitude from `m_vecMoveSpeed`, sign by segment and `bClockwise`). **Missing**: what stock SA-MP does when capturing a moving server train; whether the sender puts `m_fTrainSpeed` into the packet 200 union | S | Done as a pure part + seed policy [JUDGEMENT]; wiring — in `canvas-host.tsx` (applied) |
| (a) Authority | who simulates after exit; an unoccupied train | **Partial**: after exit natively `RemoveDriver → STATUS_ABANDONED` ⇒ the autopilot branch (cruise speed, station stops; timings 10/18/22 s, Streak 20/28/32 s — from gta-reversed only). `FindMaximumSpeedToStopAtStations` 0x6F5BA0 is delegated to the exe in the reversed code, bytes not analysed | M-L | **Not done**. Currently: braking to zero and exit [JUDGEMENT], no autopilot. Request: bytes of 0x6F5BA0 + samp.dll behavior |
| (b) Derailment | condition + reaction | **Have**: block `[0x6f8c41,0x6f8e25)`: STATUS_PLAYER, `abs(speed) > 1.0`, `dot(norm(n-p), norm(p-pp)) < 0.996f`, no carriage in a tunnel, then `bNotOnARailRoad` on all carriages | S (condition) / L (physics after derailment) | The condition, node choice, boarding ban — **done**. The rigid body after derailment (CPhysical::ProcessControl) — **not done**: a dynamic rigid body for the train is needed |
| (b) Stop conditions | | Stations and the "forbidden crossing" (`bForceSlowDown`, `CGameLogic::CalcDistanceToForbiddenTrainCrossing`) belong to the autopilot/scripts; for the player (`STATUS_PLAYER`) only the brake pedal remains (already present) | — | Nothing added for the player; station logic not ported |
| (c) Carriages / coupling | placement, force divisor, attachment | **Have**: `CreateMissionTrain` (carriage length = COL bbox `max.y−min.y`, `m_fLength`: −L(own) clockwise, +L(previous) counter-clockwise), `ProcessControl` a carriage copies the speed and `dist = prev.dist + m_fLength`; divisor = carriages + 3 (already existed). **Missing**: which server vehicles form the chain (the dossier only says "569/570 attach to the previously created one"), stream-in order on the web client, authority over carriage positions | M (math) / L (wiring) | The chain math is **done**. Wiring and attachment — **not done**: disassembly work on samp.dll and a decision on entities 569/570/590 (currently `unsupported`) are needed |
| (d) Visual exit | | gta-reversed has no train-specific exit task (grep `IsTrain/AsTrain`: the only hit is `TaskComplexEnterCar.cpp:522`, the ban on boarding a derailed one). So the exit is natively generic; the observed invisibility of the player is a client problem (hull, camera), not native semantics | ? | **Not done**, nothing to prove it with. A separate client diagnosis is needed (exit frames) |
| (d) Camera | distance/clipping | Only: `CCamera::SetColVarsVehicle` for `VEHICLE_TYPE_TRAIN` selects the set `camVehicleZoom+24` (Camera.cpp:1762); rows 24-26 of `gCamColVars` @0x8CC8E0 (6 floats) are byte-for-byte equal to rows 10/11 (row SHA-256 `a834de45662f250f…`), i.e. not train-specific. The follow camera `Process_FollowCar_SA` 0x5245B0 is not reversed | L | **Not done**. Request: disassembly of 0x5245B0 (distance from model length). Additionally native (not implemented): shake at `abs(speed) > 0.95` (calls 0x53fb70/0x50a9f0, constant 0x858ef0=0.95f) |
| Passenger (pose-follow) | browser gate | no native equivalent; [JUDGEMENT] from 2026-11-04 | — | The gate is prepared (phase `passenger`), not run |
| Derailment flag on the wire | so observers know about the derailment | None (packet 200 does not contain it) | — | Local only [JUDGEMENT]; request: samp.dll |

## 2. Native facts (VA / SHA-256 of raw bytes)

| What | VA | Bytes | SHA-256 |
|---|---|---|---|
| Derailment block `CTrain::ProcessControl` | `[0x6f8c41, 0x6f8e25)` | 484 | `47c1ffd3a6dedc9e2c51f014469df4821519cdba526a0315fe44dd2892a5cae3` |
| Tail of `FindPositionOnTrackFromCoors` (speed from `m_vecMoveSpeed`) | `[0x6f6ff6, 0x6f7085)` | 143 | `1eeadbbc7d7f0b73b7799e0603524d968c52bc2ee6373cbecb958eef4522d745` |
| `CreateMissionTrain` tail (carriage lengths, prev/next links) | `[0x6f7715, 0x6f78f0)` | 475 | `fa5887a1ba4daab1bba369e22497f106b58c574ce4e671ae6308efc5ca5e7415` |
| `CreateMissionTrain` whole | `[0x6f7550, 0x6f78f2)` | 930 | `e36c6fa56a40b7bc3049c7cc8130460c14f1c75fd4264f38bca54a516da57fa7` |
| Carriage branch (non-front) in ProcessControl | `[0x6f8e25, 0x6f8e7b)` | 86 | `7fc3412b017b493632d9aa95545f800781c4499524095f2fd28773991ec68692` |
| Entry ban (`CTaskComplexEnterCar::CreateFirstSubTask`: type 6 and `0x5b9` bit 0) | `[0x643adc, 0x643af7)` | 27 | `9065bac20556f16ad08b7a660b3d77a24afeb8b142c81782c1a39fb16e159bdb` |
| `CTrain::IsInTunnel` (vertical ray up by 100.0, constant 0x858628) | `[0x6f6320, 0x6f636c)` | 76 | `9054180a647a48334d1f6b2417ec5a5f2aa7d82c29486d4b3d61aa1df9046fad` |

Constants (4 bytes, little endian): `0x8d4944` = `0000803f` (1.0, derailment speed threshold) SHA `e00e5eb9444182f352323374ef4e08ebcb784725fdd4fd612d7730540b3e0c8c`;
`0x8d4940` = `dbf97e3f` (0.996f, turn threshold) SHA `2633a34f99c9b4d2882344e348d7c2576bb63685c230d3582df5c76fd3ad9de4`;
`0x858ef0` = `3333733f` (0.95f, shake threshold) SHA `1db1f0f344b58605d168fb4a2fc7df167d331adc0dc13979949425d10bb577bf`;
`0x858b50` = `00000000` (0.0, constant in dot and in the comparison) SHA `df3f619804a92fdb4057192dc43dd748ea778adc52bc498ce80524c014b81119`;
`0x858628` = `0000c842` (100.0) SHA `2238f30df488055daf5e8f362cf904e370011a172d20df193c1b7ae8e5db8e01`;
`0x872500` = `0000008014aeef3f` (f64 0.99, damping of a carriage with no predecessor) SHA `79e0637b2549c386ae7ee63a5dab585ce58041451378d96b01ed3aaa7656dd37`.

What the bytes showed beyond (and in places against) gta-reversed:
- Derailment: `bNotOnARailRoad` is set on **every carriage** of the list (`0x5b9 |= 1` in a loop over `+0x5d4`); the reversed text has `trainFlags.bNotOnARailRoad = true` on `this`. The port follows the bytes.
- Derailment node: `m_nNodeIndex` (uint16 `+0x5a0`) is the distance node of the **previous frame**; at indices 0 and 1 the native code reads the node numbered `count` (past the array). The port wraps around the ring [JUDGEMENT]; on real tracks nodes 0/1 of tracks2/tracks4 give dot −0.05/−0.62 (a sharp joint), so this is not a trifle.
- Speed capture: the magnitude is the 3D `sqrt(vx²+vy²+vz²)`; the sign: dot = `dx·vx + dy·vy + vz·0.0`; the stored speed is **negated exactly when `clockwise == (dot > 0)`**. With the convention accepted everywhere (`distance += speed·step`, `speed > 0` = distance growth) this gives the opposite sign for a "clockwise" train moving toward growing distance. `trainProjectionSpeedNative` repeats the bytes literally and is pinned by a test; the seed policy uses the sign by direction of motion [JUDGEMENT], not this result. Units: `m_vecMoveSpeed` is metres per 1/50 s (`SetTrainSpeed` divides by 50).

Real tracks (source SHA in the train-track dossier): nodes with `dot < 0.996`: tracks 153/926, tracks2 18/67, tracks3 158/300, tracks4 78/656
(minimum dot 0.9604 / −0.6235 / 0.752 / −0.3816; computed by a script on quantised coordinates). The speed limit of a carriage-less locomotive at full pedal is ≈ 2.66 m/frame
(255/256·0.002/3 versus damping 1−0.99975), i.e. the threshold 1.0 is reachable: an estimate from my Python simulation for the fixture (537, node 330, counter-clockwise, full throttle) — derailment near node 245 at ~47 s,
speed ≈ 1.19 (no tunnels and no frame jitter; an estimate, not a measurement).

## 3. Implemented (opensa-main/packages/game/src/vehicle/)

| File | API | Status |
|---|---|---|
| `train-derail.ts` | `trainDerails`, `trainDerailsAfterStep`, `trainTurnDot`, `trainNodeIndexAt`, `trainBoardingAllowed`, constants 1.0 / `fround(0.996)` | native + [JUDGEMENT] for the wrap of nodes 0/1, a zero segment → no derailment, tunnel = input from the caller |
| `train-capture.ts` | `trainMoveSpeedMagnitude`, `trainProjectionSpeedNative` (literally the bytes), `trainTravelSpeed`, `trainNativeVelocity`, `seedTrainSpeed`, `TRAIN_SPEED_BOUND`≈2.66, `TRAIN_SEED_MAX_AGE_MS`=500 | the first three native; the seed and bounds are [JUDGEMENT] |
| `train-chain.ts` | `trainCarriageLength`, `trainChainDistances`, `trainChainPoses` | native (formulas); attaching carriages to the locomotive — no |
| `train-wire.ts` | `trainSpeedFromWire` | the inverse of `trainSpeedWire`; NaN/∞/non-uint32 → null |
| `train-twin-mode.ts` | optional `capture` in driver mode (the passenger does not get it) | [JUDGEMENT]; old result shapes unchanged |

Seed policy [JUDGEMENT]: (1) only fresh driver data (age ≤ 500 ms; otherwise a standing train would "jerk" from a stale union); (2) a non-zero float32 from the packet 200 union if |v| ≤ 2.66;
(3) otherwise the speed from velocity (m/s→m/frame) with the sign by segment; (4) otherwise rest. Invalid data does not throw but falls through to the next source.

## 4. Tests

`cd opensa-main && npx vitest run packages/game/src/vehicle/train` — **9 files, 62 tests, all passed** (new files: derail 11, capture 12, chain 8; wire extended (+2) and twin-mode (+1)).
Neighbouring: `npx vitest run packages/game/src/vehicle packages/game/src/plugins/mp` — 128 files, 2112 tests, all passed. `npx tsc -b --pretty false` (through the mutex, the last run after all edits): 0 errors (an intermediate run caught 16 errors in someone else's `weapon-area-fire.test.ts` and my typing in `train-capture.test.ts`; both were fixed/went away).
The tests were written before the implementation (negatives first: strict bounds 1.0/0.996, STATUS_PLAYER, tunnel, garbage union words, stale seed, zero/negative lengths);
a separate "red" run before the implementation was not recorded. The integration test drives `stepTrainRailBody` at full throttle: on 6-degree bends derailment at speed 1.0–1.01 after >1500 frames; on 3-degree bends, in a tunnel and under autopilot there is no derailment.

## 5. Gate (prepared, NOT run)

`verify-trains-browser.cjs` (in this directory; modelled on `verify-train-passenger-browser.cjs`, the original gates were not changed). Requires: Vite :5173, static server, relay, the open.mp container with **fixture v6** as is
(PWN SHA `ccd0d426e46b0cdcf8946a10e2bdcdd6fe68b6d8d30f8b94b352d98b7324cf65`; the commands `/trainsetup`, `/trainwatch`, `/vopass` are already there — no additive copy of the fixture was needed), Brave, `--mute-audio`,
no `/tmp/samp-overnight.lock` and `/tmp/verify-public-run.lock` (the script creates its own lock and removes it).

```
ENGINE_PROOF_OUTPUT_DIR=<new directory> TRAINS_PHASE=passenger caffeinate -dimsu node samp-web/docs/trains-2026-11-05/verify-trains-browser.cjs
ENGINE_PROOF_OUTPUT_DIR=<new directory> TRAINS_PHASE=derail    caffeinate -dimsu node samp-web/docs/trains-2026-11-05/verify-trains-browser.cjs   # needs the `canvas-host.tsx` hooks (applied)
```
`TRAIN_MODEL=538|449` — other locomotives. Phase `passenger`: the same checks as the original passenger gate (driver and passenger advance, 200 → passenger, 211 → driver, the passenger does not publish 200/209).
Phase `derail` (requires the hooks `window.__opensaMp.trainRail/trainSeed/trainDerail` installed in `canvas-host.tsx`): boarding a standing train ⇒ seed `rest/0`; holding W for up to 150 s; asserts: derailment happened, `|speed| > 1.0`, `turnDot < 0.996`,
outside a tunnel; after derailment the driver does not move (<1 m in 2 s), the observer receives union = 0; exit is an observation; re-boarding is rejected. What the gate does NOT cover: a seed from a moving
train (the fixture cannot move a server train — the `wire`/`velocity` path is verified only by unit tests), carriages, the camera, visual exit (frames are saved, to be judged by eye).
Screenshots must be inspected personally; do not count `completed:true` as acceptance without inspecting the frames.

## 6. Not done and evidence requests

1. Autopilot/authority after exit: bytes of `FindMaximumSpeedToStopAtStations` 0x6F5BA0, `IsNextStationAllowed` 0x6F7260, `SkipToNextAllowedStation` 0x6F72F0; samp.dll behavior for a driverless train.
2. Chains: analysis of samp.dll `[0x100b1e70,0x100b231d)` (attaching 569/570 to the "previous train"), stream-in order; a decision on how the client owns the carriage pose; models 569/570/590 are currently `unsupported` (no twin). A server scenario is also needed (an additive copy of the fixture with `/trainchain`) — I did not prepare it: without wiring it cannot run.
3. Behavior after derailment: a dynamic body (mass/inertia of the train), releasing the controller; what the server/observers see (there is no flag on the wire).
4. Camera: disassembly of `CCam::Process_FollowCar_SA` 0x5245B0; shake at >0.95.
5. Visual exit: a client diagnosis is needed (ped position/visibility after exit), not native evidence.
6. The sign of the seed in stock SA-MP when capturing a moving train and the union contents from stock senders.
7. `CanBeDriven` (Vehicle.cpp:3012: `IsSubTrain() && m_nTrackId != 0` ⇒ false) — from the reversed code only, bytes not verified; SA-MP probably bypasses it; not used.

## 7. What is not verified

No browser, vite, docker, build or full vitest was run. When this slice was written the `canvas-host.tsx` wiring had not been compiled (the hunks are now applied in `opensa-main/apps/web/src/ui/canvas-host.tsx`); types were reconciled by reading: `trainMode.capture` is narrowed by the `driver` branch, `projection.segmentIndex` exists,
`PhysicsWorld.raycast(origin, dir, maxToi, excludeBody)` is public). The Rapier tunnel ray is an approximation of `IsInTunnel`.

## 8. Camera, exit, wheels and coupling (code, unit-tested) — 2026-11-05, static + unit, BROWSER NOT RUN at this stage

Nothing below has been accepted by a browser. Diagnosis: [diagnosis/](diagnosis/) (all scripts are read-only; run from `opensa-main`: `node --import tsx ../samp-web/docs/trains-2026-11-05/diagnosis/<script>`).

### 8.1 Grey plates above the cab (freight, driver mode)

**Conclusion: there are no extra meshes. The plates are the locomotive's regular geometry, visible from inside: the driver camera ends up inside the hull.** [JUDGEMENT] on the point "which exact camera pose": the pose was not logged in the frames; the rest is confirmed by facts.

Facts:
- `freight.dff` (gta3.img, 217002 bytes, SHA-256 `0892099c69d650cb49ce7b942f5149e2da7512dda01c2ac51da57c3a6f071a09`; [full dump](diagnosis/train-dff-dump.txt)): 27 frames, 6 atomics. Drawn: `chassis` (frame 7, 3172 vertices, 11 materials, bbox y −9.07…9.08, z −2.52…2.25), `bogie_front` (frame 8), `door_lf_ok`/`door_rf_ok` (frames 13/12). Hidden: `chassis_vlo` (frame 6, LOD). 537 has no extra/`_dam`/`extra` atomics; building the clone (`dump-built-visual.ts`) confirms: 6 meshes visible, `chassis_vlo` hidden.
- The native train component table (`ms_vehicleDescs[6]` in gta_sa.exe, VA 0x8A7068, exe SHA-256 `a559aa77…cbd26`, table SHA-256 `587712ac…3631`; [output](diagnosis/train-desc-exe.txt)) contains nothing `chassis`-specific, `_vlo` is rendered through `RenderVehicleReallyLowDetailCB_BigVehicle` (only at a distance), `_dam` is hidden — this matches our `buildVehicle`.
- The hull consists of single-sided surfaces (backface cull): `chassis` consists of 512 disconnected plane components (the bonnet ±0.89 m, roof fans z 2.02–2.25 at y −7.1…−0.1, the end wall y=−3.47, z 1.27–1.91, etc.). From inside only the faces turned toward the camera are visible: the inner sides of the fan housings and of the end wall; the outer walls are culled.
- Reproduction without a browser ([raster-train-camera.ts](diagnosis/raster-train-camera.ts), a CPU rasteriser with culling over the same triangles, the camera in model-local coordinates): a camera at (0, −6.4, +1.0) [inside the bonnet] gives a picture whose horizontal boundaries of the three "plates" match the frame `run-passenger-2/entry-driver.png` to within ±5 px (a flat slab x 520–760, a housing x 585–695 vs 580–700, side "fins" x 380–470 / 810–900 vs 375–480 / 800–905); the triangles identified: the slab — `chassis` mat 9, y −3.99…−3.94, z 2.02…2.19; the housing — mat 7, y −1.21…−1.04, z 2.02…2.20; the "fins" — mat 1 (secondary paint), y=−3.47, x ±0.89…1.35, z 1.27…1.91. The same scene with the nominal camera (0, −6.4, +4.06) above the roof (picture) produces no "floating" plates — a normal roof is seen.
- Why the camera is inside: `CameraController` orbits at `followDistance 7` around the **model origin**, which is the middle of the 18.4-metre locomotive (COL y −9.21…9.19); at 7 m the camera is 6.4 m behind the centre, i.e. above the bonnet. The height = followHeight 1.2 + 7·cos(polar). In the frame the horizon is ~7° above the centre (nominal 24°), i.e. polar is noticeably larger than the nominal 1.15 (the angle is carried over from walking on foot): the camera drops to roof level and enters the hull. A static probe ([probe-station-camera.mts](diagnosis/probe-station-camera.mts), the same map collision loading as `ground-probe-driver.mts`): above the station there is no ceiling in the authored collision (no overhead slabs), the nominal camera is not clipped (hit=null, z=+4.06 above the roof at 2.25). I.e. "inside the hull" is reached precisely through a low pitch, not through a sweep clip. In `derailed-driver.png` the camera is above the roof: the roof and a fan housing are visible, these are not floating slabs.
- Side findings of the same check (unrelated to the plates): (a) for 537/538/449 **the wheels and the rear bogie were not drawn**: the native table clones `bogie_front` onto the empty `bogie_rear` (flag TRAIN_REAR_BOGIE, gta-reversed `VehicleModelInfo.cpp:683`) and the main wheel `wheel` onto all 12 `wheel_*N_dummy`; our `wheelPlacement` does not know the numeric suffixes (`wheels: 0`). (b) The tram's `extra1..4` (8 vertices each, texture `tram92signs128`, the same bbox under the floor) are absent from the train table (in the car table they have the EXTRA flag and a choice of one) — all four are drawn; I did not change this.

Fix (the cause is the camera inside the hull, which is also item 4 "camera"):
- `core/follow-clearance.ts` + `CameraController`: the orbit takes `max(distance, target.userData.followClearance)`. The old behavior without the key is unchanged.
- `vehicle/train-camera.ts`: `trainFollowClearance(COL bounds) = max(|min.y|,|max.y|) + 2`; the adapter (`gta-sa-world.adapter.ts`, `loadVehicle`) sets it on the model root for `kind==='train'` (537 → 11.2 m, 538 → 10.3 m, tram 6.4 < 7 — unchanged). The sizes are [JUDGEMENT]: the native camera (`Process_FollowCar_SA` 0x5245B0) is not reversed, so "+2 m" is my decision.
- Rendering: `buildVehicle` clones `bogie_front` onto `bogie_rear` and `wheel` onto the numeric `wheel_*_dummy` (no rotation/scale; `wheels` stays empty). Checked on the real DFF: the wheel edges z −2.50…−1.34 (the rail at z −2.52), the rear bogie y −7.65…−2.88 — a mirror of the front one (2.84…7.61).
- Not fixed/not verified: the camera can still be pulled in by `FollowCameraCollision` (an obstacle near the orbit), and then it is inside the hull again; a browser frame is needed.

### 8.2 Exit from the train: the ped is not visible

The cause per the code (not observed directly, the camera pose was not written in the frames):
- `finishExit` places the player in the doorway (`−(hx+0.35)` from the axis, hx = 1.67 per the freight COL; the hull sphere r=1.5, a gap of 0.2 m) and calls `aimCamera(outward)` — "the camera behind the player, looking away from the vehicle", i.e. the camera RETURNED to the player but is turned toward the hull. Right after exit `mpReleaseTwin` for a train does `mpFinishRelease` (the twin is destroyed, not an "unowned" rolling), and the server's copy gets collision enabled (`RemoteVehicleCollision`); `sweepCamera` does not exclude it (only the seated twin is excluded). The hull is 4.7 m high: a sweep from a point 1.2 m above the ped backward-and-up hits it within tens of centimetres, the camera collapses into the ped's head (distance → 0), and the ped's body is culled from inside. The frames `exit-after-derail.png`/`reboard-attempt.png`: the camera at grass level, the pistol barrel visible at the lower edge, no ped — consistent.
- A test with real Rapier (`train-camera.test.ts`): hull spheres as for freight, the ped in the doorway; a backward sweep above the hull (`aimCamera(outward)`) gives < 1 m of 7, a sweep along the hull gives the full 7 m.
- For ordinary cars the behavior did not change: the hull is low, the sweep passes over it.
- Fix: `trainExitCameraAzimuth` — for `kind==='train'` the camera aims along the hull axis (`heading`, as when boarding), otherwise the previous `outward` (`enter-vehicle.system.ts` `finishExit`, a test on the EnterVehicleSystem facade). The ped's position did not change (doorway + `findVehicleExitPosition`; if the doorway is occupied the exit stays cancelled and the player sits). Side effect [JUDGEMENT]: the first "forward" after exit goes along the train, not away from it.
- Not verified: that the camera along the hull does not hit the terrain (derailment on a slope, as in `run-derail-3`).

### 8.3 Carriage coupling — wiring (without changes to `canvas-host.tsx`)

The coupling is not transmitted over the wire (packet 200 carries only the locomotive speed in the union; carriages are separate server vehicles with a static pose). Derivation:
- `vehicle/train-chain-links.ts` `resolveTrainChains`: a carriage (569/570/590) attaches to the "previously created train" (the samp.dll dossier `[0x100b1e70,0x100b231d)`), creation order = ascending vehicleId, unrelated vehicles between them are skipped; the sets: 537 ← 569/590, 538 ← 570, the tram nothing [JUDGEMENT]; an incompatible carriage breaks the chain. A hole in vehicleId (a vehicle not loaded in the stream) breaks the chain — a limitation.
- `plugins/mp/remote-train-chain.ts` `TrainChainSystem`: every frame it takes the locomotive's distance along the rail — the live twin state (when we drive) or the pose of the displayed vehicle projected onto the nearest track (`closestTrainTrackNode` + `projectTrainOnTrack`, direction by the sign of `forward·(next−current point)`), computes the carriage poses with `trainChainPoses` (native length/sign formulas) and sets them through `RemoteVehicleEntity.applyChainPose`. Poses are recomputed only when the distance changes.
- `RemoteVehicleEntity`: `applyChainPose` (replaces the interpolation history so the carriage does not lag by the interpolation delay), `releaseChainPose`, `isChainDriven`; while a carriage is attached, server sync/teleport for it are ignored; it does not work when a twin claims it.
- Needed from `canvas-host.tsx` (hunks applied in `opensa-main/apps/web/src/ui/canvas-host.tsx`): model sizes, tracks, the system, `carriagesPulled` from `trainChain.carriageCountOf`.
- Not done: boarding/driving a carriage (no twin is created for 569/570/590), carriage collision like the locomotive's (an ordinary server copy is used, which follows the pose), carriages derailing together with the locomotive (carriages stay on the rails), carriage speed in observer synchronisation (the pose is from the projection, speed 0), 590/569 in the `vehicle-models` menu.

### 8.4 Camera in the train

Described in 8.1 (a single cause). The native behavior is not recovered (0x5245B0 is not reversed); I did not touch the shake at |speed|>0.95. What is missing: the camera does not scale to the model length other than through the `followClearance` key.

### 8.5 Tests and types

`npx vitest run packages/game/src/vehicle packages/game/src/plugins/mp packages/game/src/core` — 140 files, 2217 tests, all passed (new: `train-camera` 9 (including real Rapier), `train-chain-links` 9, `remote-vehicle-chain` 5, `remote-train-chain` 9, +4 in `camera-controller`, +1 in `enter-vehicle.system`). `packages/renderware/src/three/build-vehicle.test.ts` 47 (+4 new). `npx tsc -b --pretty false`: 0 errors. A `vitest` run over `adapters` and `renderware/three` showed 25 failures — all ENOENT (`tests/original/*`, `gta-sa-world.adapter.integration`), as in earlier runs (final-2026-11-05-recheck phaseA); unrelated to the edits.

### 8.6 What to check in a browser

1. Driver mode at the station (fixture v6, TRAIN_MODEL=537, then 538/449): a frame after boarding and in motion — no "floating plates"; the lower mouse pitch (lowering the camera to the horizon) — the camera stays behind the end of the train, the hull is visible in full; the wheels and the rear bogie are visible to the observer and the driver (they were absent before).
2. Exit: after climb-out the ped is visible next to the train, the camera on it; the same after derailment (`TRAIN_PHASE=derail`) on a slope; check `__opensaCamera.snapshot()` (`lastQuery.hit`, `requestedDistance`, position).
3. Coupling (needs the `canvas-host.tsx` wiring, now applied): a server scenario with a locomotive and 569/590 consecutive by id (not in fixture v6 — an additive copy with `/trainchain` is needed): the carriages stand in a chain on the rails from the first frame; when the driver drives they follow closely with no gap/overlap on straights and bends; `window.__opensaMp.trainRail` and the carriage poses on the observer; the traction force decreases with carriages (divisor carriagesPulled+3).
4. Regression: ordinary vehicles (camera, exit) unchanged.

## 9. Browser result (2026-11-05): PASS (items 8.6.1, 8.6.2 and 8.6.4; coupling 8.6.3 was NOT checked)

Gate: [verify-trains-b3a.cjs](verify-trains-b3a.cjs) (phases `visual|pitch|derail|car`, `TRAIN_MODEL`), fixture v6, headless Brave `--mute-audio`, two clients (a driver + an observer on the platform; the observer aims the camera with a synthetic `pointermove` and walks to the train). Passing runs (all `completed:true`, exit 0, drift [], page errors []): run-b3a-visual537-4, run-b3a-visual538-1, run-b3a-visual449-1, run-b3a-pitch537-1, run-b3a-derail537-1, regression run-b3a-car-4. Failed attempts are kept, all harness defects: visual537-1 (the derby spawn-boarding did not finish in time, boot no longer requires it), -2 (completed, but the observer looked past the train: no evidence for the frame, replaced), -3 (the calibrated observer walk did not converge), car-1..3 (boarding in derby gives `enterState.busy` forever and an arena abort; the regression now goes through `/vcsetup` Elegy 560 in Ganton). No product changes.

Numbers (camera and train in the train's coordinate system, `__opensaCamera.snapshot()` + the twin pose):
- 537: the camera behind the end: locally (x 0, y −11.2, z +1.76), 11.34 m from the model origin (clearance 11.2), not inside the hull at boarding, in 9 s of motion and after braking (9 probes, `lastQuery.hit` null). 538: y −10.28, 10.43 m (10.3). Tram 449: y −6.99, 7.16 m (unchanged, 6.4 < 7).
- Motion in `visual`: speed up to −0.33; the observer stood at ~16 m, `angleToLook` 9–13° (the train is in frame).
- Pitch (537, synthetic look): the upper limit — the camera above the roof (y −2.77, z +12.07), the lower limit coincides with the default pose (z +1.76, y −11.2): the camera does not go lower, the hull is never entered.
- Exit at the station (537/538/449): the ped in the doorway, `targetToPed` 0, `cameraToPed` 7.16 m, the ped outside the hull (537: x −2.02, y +5.13 in the train frame).
- Exit after derailment (derail 537): derailment at node 226, speed −1.303, turnDot 0.991, no tunnel, driver drift 0; after exit `targetToPed` 0, `cameraToPed` 7.16 m, the camera beside the train at ped level; re-boarding refused (as in run-derail-3).
- Regression, ordinary vehicle (Elegy from `/vcsetup`): boarding and driving, stopping (speed 0.06), exit completed, `targetToPed` 0, `cameraToPed` 5.10 m, `requestedDistance` before/after driving 7 == 7. Code: for non-trains `trainExitCameraAzimuth` returns the previous `outward` (unit test).

Frames (all opened): `entry-driver` (537/538/449): the camera behind the end, not a single flat grey plate above the cab (before: three slabs and "fins", run-passenger-2/entry-driver.png); in motion (`moving-driver-1/2`) the same, the station recedes. `pitch-high-driver` (537): a view from above onto the roof, the regular hatches and fan housings on the roof are visible, not floating slabs; `pitch-low-driver` is identical to the boarding frame. `entry-observer` (537/538/449): the locomotive from the side on the rails; a large crop of 537 shows rows of brown wheel discs under the frame at both bogies (before there were no wheels or rear bogie); the frames of 538 ("Brown Streak") and the "Garcia" tram show the model from the side on the rails, the wheels on them were not enlarged separately (wheels are not claimed for 538/449). Exit (`exit-driver-0/1`): the ped stands next to the train, the camera on it looking along the hull (before — grass and a pistol barrel). `exit-after-derail-1`: the ped on gravel by the derailed locomotive, the camera to the side, a slope and a tree behind. The wheels and the rear bogie are not visible from the driver camera (the view behind the end is above the rails), proven on the observer frames.
Not verified: carriage coupling (needs a fixture copy), the observer after derailment, camera behavior on a slope when entering a tunnel (`run-160-driver`: the camera to the side at the portal, outside the hull, but this is only one frame).

Raw byte ranges (`evidence/*.bin`) of this dossier were removed on 2026-11-06 (they are cut from `gta_sa.exe`/`samp.dll`, which stay local). To re-check a digest, read the VA range named in the file name from the executable (`raw offset = VA - 0x400C00` in `.text`) and compare its SHA-256 with the value in the tables above.
