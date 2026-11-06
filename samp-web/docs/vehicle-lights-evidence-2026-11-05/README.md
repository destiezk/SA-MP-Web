# Broken vehicle lights (RPC 106 LightStatus) - evidence and slice, 2026-11-05

Run artefacts (screenshots, logs, raw proof.json) were removed on 2026-11-05 to save space; the numbers and conclusions in this README are the record.

Scope: remote vehicles dim the corona of a lamp reported broken by RPC 106
`LightStatus`. Local damage, wire changes and `samp-web/src` are untouched.

## Binary under test

`GTA San Andreas/gta_sa.exe`, 14,383,616 bytes (PE32, image base 0x400000, `.HOODLUM`
section present), SHA-256
`a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26`.
Read as bytes only (`python3 -I`); the binary was never executed.

## VA to file offset

PE section `.text`: VA 0x401000, raw offset 0x400, raw size 0x455E00. For both
functions: `file_offset = VA - 0x400000 - 0x1000 + 0x400 = VA - 0x3FFC00`.

| Range (VA) | File offset | Bytes | SHA-256 of the raw bytes |
|---|---|---|---|
| `CVehicle::DoVehicleLights` entry, 0x6E1A60..0x6E1A80 | 0x2E0E60..0x2E0E80 | 32 | `aed23563d7eef3d78cc201629f1b0f4798ea95aee5a8bf344b41e6037261c0ae` |
| `DoVehicleLights` light-status block, 0x6E1CD4..0x6E1DB6 | 0x2E10D4..0x2E11B6 | 226 | `af5e80678a4c506b1ea177c7cd6f11d06858637bc8383eeb296a05f74385cea0` |
| `CDamageManager::GetLightStatus`, 0x6C2130..0x6C2145 | 0x2C1530..0x2C1545 | 21 | `3c8ff09afd11c19c244fa74254c7ffe6f8e77410f537f5b3bf575f1ed23c19b7` |

Raw bytes:

- 0x6E1A60 (32): `a018ccc10083ec3c84c0535556578bf10f85790e0000e8453bffff8a9e280400`
- 0x6C2130 (21): `8bc18b401033c98a4c2404d0e1d3e883e003c20400`
- 0x6E1CD4 (226):
  `8b869005000080e1f033ff85c0888e8405000075028bfe8b5c24548beb83e504751c85ff74116a018d8fa0050000e82904feff85c07407c644241400eb05c6442414018bc383e0018944241c741f85ed751485ff7417558d8fa0050000e8fa03feff85c07507c644241801eb05c64424180085ed751c85ff74116a038d8fa0050000e8d503feff85c07407c644241000eb05c6442410018b44241c85c0742085ed751585ff74186a038d8fa0050000e8a803feff85c07507c644241101eb05c644241100f6c310740ac644241800c644241400f6c320740ac644241100c644241000`

(The 0x6E1CD4 start is an instruction boundary; the 0x6E1CD0 start would cut `84 05 00 00`
mid-instruction.) The digests are those printed by the extraction script on the same
file; recompute with the `file_offset` formula above.

## What the bytes show (hand-decoded x86, no disassembler)

1. `GetLightStatus` at 0x6C2130 = `mov eax,ecx; mov eax,[eax+10h]; xor ecx,ecx; mov cl,[esp+4];
   shl cl,1; shr eax,cl; and eax,3; ret 4`. So `status = (m_nLightsStatus >> 2*light) & 3`
   with the field at +0x10 of the damage manager. This matches
   `gta-reversed-master/source/game_sa/DamageManager.cpp:320`.
2. Inside 0x6E1A60..0x6E2900 there are exactly four `call 0x6C2130` (E8 rel32), at
   0x6E1D02, 0x6E1D31, 0x6E1D56, 0x6E1D83. Each is `lea ecx,[edi+5A0h]` (the damage manager
   of the automobile) preceded by the light id push:
   - 0x6E1D02: `6a 01` = light 1 = FRONT_RIGHT -> stack flag `[esp+14]`
   - 0x6E1D31: `push ebp` with ebp known 0 on that path = light 0 = FRONT_LEFT -> `[esp+18]`
   - 0x6E1D56: `6a 03` = light 3 -> `[esp+10]` (the first rear flag, rear-right)
   - 0x6E1D83: `6a 03` = light 3 -> `[esp+11]` (the second rear flag, rear-left)
   Status 0 (`test eax,eax` zero) stores 1 (OK) in the flag byte.
3. No call passes 2 (LIGHT_REAR_RIGHT). The flag at `[esp+10]` is the rear lamp whose
   `isRight=true`; it is computed from LIGHT_REAR_LEFT. This is the same quirk as the
   source `Vehicle.cpp:4968` (`lightOkRR` checks `LIGHT_REAR_LEFT`; gta-reversed lists the fix
   as the optional bugfix `CDamageManager_GetLightStatus_IncorrectStatusCheckForLightRR`).
   Limit: I scanned for `call 0x6C2130` only; a direct read of the damage-manager word
   without calling it is not excluded by this scan.
4. `f6 c3 10 / f6 c3 20` at 0x6E1D96..0x6E1DB6 zero the front pair / rear pair when the
   disable-front / disable-rear flag bits (0x10 / 0x20) are set. Not used by this slice.
5. Whether a lamp is drawn is `status == VEHICLE_LIGHT_OK` (0). Any nonzero 2-bit field
   disables it natively. [JUDGEMENT] The decoder (`decodeVehicleDamageStatus`) only reads the
   low bit of each field (the SA-MP wire sets bits 0/2/4/6), so a field value of 2 or 3
   is not treated as broken. I left the decoder as is: the wire contract defines only the
   low bits and the existing decoder tests pin that.

## eLights order vs decoder bits

`DamageManager.h:107-114`: FRONT_LEFT 0, FRONT_RIGHT 1, REAR_RIGHT 2, REAR_LEFT 3, two bits
each, so wire bits 0, 2, 4, 6. `decodeVehicleDamageStatus` uses frontLeft 0, frontRight 2,
rearRight 4, rearLeft 6: the same mapping.

## Corona side

Native `DoLightEffectImpl(isRight)` draws `isRight=true` at the dummy as authored and the
other lamp mirrored (`tweakedDummy.x -= 2*dummy.x`). So the slice maps the lamp system's
corona indices by role, not by x sign: [frontRight, frontLeft, rearRight, rearLeft]. The
old comment in `vehicle-lamp.system.ts` listed them as left/right, which did not match
(index 0 is at +dummy.x).

## Decision on the RR/RL quirk [JUDGEMENT]

Reproduced, only in the remote adapter (`brokenLamps` in `remote-vehicle-lights.ts`); the
generic `VehicleLampSystem` honours a per-lamp `broken()` exactly. Reason: the browser
client should show what a native SA-MP client shows for the same wire bytes, and the
binary at hand has the quirk (above). Effect: wire bit 6 (rear-left) darkens both rear
lamps; wire bit 4 (rear-right) alone changes nothing. To drop the quirk, set
`rearRight: <decoded rearRight>` in that one function and flip the one test marked
`[JUDGEMENT]`. Not verified: what a real SA-MP server/script sets for "rear light broken"
(the wiki lists 1/4/64, i.e. bits 0, 2, 6, which is consistent with the quirk).

## What changed

- `opensa-main/packages/game/src/vehicle/vehicle-lamp.system.ts`: optional
  `VehicleLampSource.broken()`; a broken lamp's corona stays hidden. Glass tint is per
  material type (head/tail), so it is not changed per lamp.
- `opensa-main/packages/game/src/plugins/mp/remote-vehicle-lights.ts`: `broken` fed from
  the entity's stored RPC 106 status through the decoder, with the quirk above.
- Tests: `vehicle-lamp.system.test.ts` (describe "broken lamp coronas"),
  `remote-vehicle-lights.test.ts` (describe "remote broken lamps from RPC 106").
  `canvas-host.tsx` needs no change: it already builds `RemoteVehicleLampSystem` from the entity.

## Not done / not proven

- No browser gate was run; no screenshot of a darkened lamp exists.
- Local damage (impacts breaking your own car's lights) and the outgoing wire are out of scope.
- Native glass/model swap for broken lamp lenses, the headlight beam/reflection and the
  directional point light (`lightOkFR || lightOkFL` at the native call site) are not modelled.
- Bikes: resolved in the second slice below (they ignore the status natively; implemented as an
  opt-in `lightDamageApplies` option that still needs one line in `canvas-host.tsx`).

## Independent re-verification and status (root, 2026-11-05)

I recomputed every range/hash from `GTA San Andreas/gta_sa.exe` (SHA-256
`a559aa77…cbd26`, 14383616 bytes, read as bytes only) with offset = VA − 0x400C00:
the three SHA-256 values above reproduce exactly, and a scan finds exactly four
`call 0x6C2130` in 0x6E1A60..0x6E2900 (0x6E1D02, 0x6E1D31, 0x6E1D56, 0x6E1D83);
the immediate pushed before three of them is 1, 3, 3 (the second call’s argument was
not independently decoded; the subagent reports 0). The x86 decoding is manual.

**Status: implemented + unit-tested, NOT browser-verified.** 8 related test files
237/237, `tsc -b` clean (see the [final validation](../release-chromium-2026-11-04/README.md)).
No two-client gate with `/vdmg` (lights 3) was run, so there is no screenshot of a
dark lamp. The rear-right-follows-rear-left behaviour is a [JUDGEMENT] reproduction
of the binary’s quirk. Local-impact light breakage and outgoing wire are not part of
this slice.

## Second slice, 2026-11-05 (gaps closed, gate prepared, NOT run)

### (a) Per-frame decode cost: fixed

`brokenLamps` called `decodeVehicleDamageStatus` (builds four nested objects) every frame for every lit remote car.
`remote-vehicle-lights.ts` now holds a per-vehicle reader (`brokenLampReader`) that remembers the last light byte
(`LightStatus & 0xff`, the only part of the status the lamps use) and its result: one decode per distinct byte, an unchanged
byte returns the same object, other RPC 106 bytes (panels, tyres) do not trigger a decode, and there is no shared table, so no
growth or cross-vehicle leak. Tests ("remote broken lamps: per-frame cost", 5 cases) count the real decoder calls: 0 without a
status and while `lightDamageApplies` is false, exactly 1 over 50 frames, 0 after a panel/tyre-only change, 1 after a light-byte change.

### (b) Bikes: implemented, [JUDGEMENT] for everything that is not a bike

Callers of `CVehicle::DoVehicleLights` (0x6E1A60), found by scanning the `.text` of the same `gta_sa.exe` for `E8 rel32` to it
(5 hits): 0x6ABCB9, 0x6BD65F, 0x6F5592, 0x6F55A1, 0x6F55B4 (the last three push 5, 0x25, 0x15: a train, flags include TWIN).

| Caller | Range (VA) | File offset | Bytes | SHA-256 | What it pushes |
|---|---|---|---|---|---|
| in `CAutomobile::PreRender` (0x6AAB50) | 0x6ABC9D..0x6ABCBE | 0x2AB09D..0x2AB0BE | 33 | `39c9ec68e761d0611f1c2e8cf65d1f679f7f4efb151857323427d520b259ed7b` | `mov ax,[esi+22h]` (model index); model 0x214 (MODEL_COMBINE) or 0x1D7 (MODEL_QUAD) -> `push 0`, every other model -> `push 3` (TWIN, bit 1) = flags, then the matrix |
| in `CBike::PreRender` (0x6BD090) | 0x6BD654..0x6BD664 | 0x2BCA54..0x2BCA64 | 16 | `1c6a3fe39c9276255dc6f2f6284504d6c3ae11b52c33817798ba85b57b01a36f` | `push 4` = `VEHICLE_LIGHTS_IGNORE_DAMAGE`, then the matrix |

Raw bytes: automobile `668b4622663d1402740a663dd70174046a03eb026a008b46148bce50e8a25d0300`, bike
`6a048d8ecc050000518bcee8fc430200`. In the light-status block (`DoVehicleLights` 0x6E1CD4..) `and ebp,4` = flags and
IGNORE_DAMAGE: if set the flag byte is forced to 1 without calling `GetLightStatus`; if clear and `edi` (the automobile pointer)
is 0, the flag is 0 (lamp off). So a bike (flags 4) never reads the damage manager, and RPC 106 LightStatus on a bike changes
nothing natively. The source `IsLightOk` (Vehicle.cpp:4960) has the same shape (the `&&`/`||` precedence there is easy to misread).

Implementation: `remoteLightDamageApplies(vehicleType)` (false for vehicles.ide `bike`/`bmx`) and the optional
`RemoteVehicleLampOptions.lightDamageApplies`; unset keeps the old behaviour. Tests: "bike light damage exemption" (4 cases, incl.
negatives). Not modelled [JUDGEMENT]: quad (471) and combine (532) get flags 0 natively (no TWIN: only the right-hand lamps are
drawn, the left flags are forced to 0); monster trucks, trailers, aircraft and boats were not checked, they follow the automobile
branch here.

Wiring still to apply by the owner of `apps/web/src/ui/canvas-host.tsx` (not touched by this slice). In `loadVehicle`
(around the `new RemoteVehicleLampSystem(` call, ~line 2243), before it:
`const lightDamageApplies = remoteLightDamageApplies(mpVehicleDefs.find((def) => def.id === vehicle.ModelID)?.type);`
then add `lightDamageApplies: () => lightDamageApplies,` to the options object, and import `remoteLightDamageApplies` next to
`RemoteVehicleLampSystem` (line 118). Without it the new option is simply unset and bikes behave as before.

### (c) The second `GetLightStatus` call (0x6E1D31): decoded independently

| Range (VA) | File offset | Bytes | SHA-256 |
|---|---|---|---|
| 0x6E1D1C..0x6E1D41 | 0x2E111C..0x2E1141 | 37 | `888107f66ace7d8ff2978a72ceb2add937de833cb14261afe144b7a41e2d5f78` |

`8944241c741f85ed751485ff7417558d8fa0050000e8fa03feff85c07507c644241801eb05`:
`mov [esp+1Ch],eax` (eax = flags&1, TWIN); `jz +1Fh` (to 0x6E1D41, flag byte [esp+18h] = 0); `test ebp,ebp; jnz +14h` (to
0x6E1D3A: [esp+18h] = 1, IGNORE_DAMAGE); `test edi,edi; jz +17h` (0x6E1D41: 0); **`push ebp` at 0x6E1D2A**; `lea ecx,[edi+5A0h]`;
`call` at 0x6E1D31 with rel32 0xFFFE03FA = 0x6C2130 (`GetLightStatus`); `test eax,eax; jnz` sets [esp+18h]=0, else 1. That call is
reached only when `ebp == 0` (the `jnz +14h` was not taken), so the pushed argument is **0 = LIGHT_FRONT_LEFT**, the flag is the
front-left lamp's. This agrees with the first slice (lights 1, 0, 3, 3); nothing in the implementation or tests changed. A new
fact from the same decode: the left-hand flags (FL, and the second rear flag) are only computed when the TWIN bit is set, which
`CAutomobile::PreRender` does for every model except quad/combine (see above).

## Browser gate (revision 3, prepared, not run)

### Attempt 1 (attempt-1/, kept, failed before any lamp assertion)

The first design (`/tome` + `/vang` on a car the owner was assumed to stand beside) died in `mapBoth()`. Diagnosis from
`attempt-1/server-oracle.log` and the two failure screenshots:

- The fixture seats every player as DRIVER of his derby car (`OnPlayerSpawn`: `PutPlayerInVehicle(.., gPlayerVehicleID, 0)`); the
  log has `[enter] 1 vehicle=2 passenger=0` for the owner (and `[enter] 0 vehicle=1` for the observer). The "owner on foot" premise
  copied from the damage gate was wrong for this run.
- `/tome` then teleported the car (the occupied one) 4 m east and 0.5 m up at the arena rim (-275.9, 2166.9, 113.0). The owner's
  physics twin tumbled (his screenshot: car on its side), and the observer, who renders the driver's sync, saw it on its roof.
- The "two different poses" were two different objects, not two simulations: on the owner's client the remote entity is claimed
  and hidden, so its lamp system is idle and its 12 sprites stayed at 0,0,0 or at the pre-`/tome` pose (4.7 m from the lamp
  positions the wrapper reports); only the observer's wrapper carried the live pose (mapping distance 3e-5 m).

### Attempt 2-4 diagnosis (attempt-2, attempt-3, attempt-4, kept)

Revision 2 kept the car where the fixture puts it and tried to aim it with `/vang`. Findings (coordinator's runs):

- `/vang` on a car with a DRIVER turns nobody's car: `canvas-host.tsx` ~6194 says "zAngle on the twin is left to the next 200 (no
  body rotation setter)"; attempt-4 `turns[]` shows the observer-rendered heading stuck at 24.8 degrees for requests 188.9, 352.9 and
  156.8. The server marker prints the angle as float32 with `%.1f`, so it must be compared numerically.
- The natural pose is stable (upright, `settle` ok). The camera sits south of the arena cars, which face north, so the REAR pair faces
  the observer and is clearly visible, the front pair is not (attempt-4 `failure-observer.png`: red tail lamps visible).
- Aiming the car at the camera is therefore impossible with the fixture, and the existing `/vdmg` (LightStatus 3 = FL only) can only
  break a lamp that is not facing the camera. Hence rev 3: measure which pair faces the camera and drive the REAR pair, the one
  that can be seen, with a status byte chosen by us.

### Rev 3 design

- **Fixture (additive):** [`fixture/derby-lights-proposed.pwn`](fixture/derby-lights-proposed.pwn) = derby v6 (PWN `ccd0d426...cf65`)
  plus one command, `/vlights <0-255>`, right after `/vdetach`: `UpdateVehicleDamageStatus(own derby car, panels 0, doors 0,
  LightStatus <n>, tyres 0)` and the log `[rpc] vlights <name> vehicle=<id> lights=<n>` (`no-car` / `bad-lights=` otherwise). No
  existing command changed ([`fixture/lights.patch`](fixture/lights.patch) is additions only; the gate's preflight checks that).
  Proposed source SHA-256 `bf52df9a0c018a9142aaa0b6c258e32038c2ceb489734bf5c8b93202f9aac5e1`. `/vlights` cannot be shadowed: the
  only earlier prefix matchers are `/vw`, `/vhp`, `/vang`, `/vplate`, `/vint`.
- **Pose:** unchanged, never moved or turned: the owner is the car's driver (asserted from `[enter] <owner> vehicle=<id> passenger=0`),
  the observer renders his sync with `RemoteVehicleLampSystem`; `/tome`, `/vpos`, `/vang` are not used. The car must be upright and
  still (3 samples, < 0.02 m, < 1 degree, < 0.15 m/s) and stay put (< 0.05 m, < 2 degrees) through every step; the camera too.
- **Which pair is checked:** measured from the rendered pose, with the lamp system's own fade (`max(dot(lamp forward, direction to
  camera), 0)^2`, `pairFacing`); the larger pair is the facing pair and its fade must be >= 0.02.
- **Plan** (all assertions on the observer, every step has both clients' screenshots, an owner record that is NOT asserted, and
  zoomed crops of the facing pair): baseline (no RPC 106) -> `/vlights 64` (bit 6, rear-left field: [JUDGEMENT] native quirk, BOTH
  rear lamps go dark, front lamps unaffected) -> `/vlights 0` (everything back) -> `/vlights 16` (bit 4, rear-right field: the quirk
  means NOTHING goes dark) -> `/vlights 1` (FL only) -> `/vlights 0`.
- **State assertions, all four roles, every step:** decoded `lightsBroken` equals the wire bits (FL 0, FR 2, RR 4, RL 6); each corona
  sprite of the facing pair is visible exactly when it is not broken (quirk applied), restored ones at the baseline opacity (+-5 %);
  the other pair is asserted hidden. Expectations come from `expectedSprites`/`decodedBroken` in the predicates file (unit-tested).
- **Honest limit:** a lamp faded out by facing and a broken lamp look the same in the scene (`visible=false`), so the front pair
  (FL, FR) is NOT visually verified when the rear pair faces the camera: their intact/broken state is evidenced by the decoded status
  only. The quirk (bit 6 darkens both rear lamps, bit 4 none) IS visual, on the rear lamps. A front-facing run (camera in front of the
  car) is what would verify FL in the scene; the fixture cannot produce it because the car cannot be turned.
- **Pixels:** only for the facing pair, and only if both its lamps are rendered, in front of the camera, fit a 64x64 crop in the
  viewport and the pair fade is >= 0.1. Otherwise `proof.json` `pixel.reason` reads "not pixel-verified: ..." and no pixel assertion is
  made (the console prints it too). Metric: mean of the per-pixel max channel (a red corona raises R only) over the crop; per lamp,
  `lampPixelVerdict`: broken steps must dim >= max(0.6, 4 x baseline noise), intact steps (including the quirk step `/vlights 16`)
  must stay within max(4 x noise, 0.3), restored steps recover >= 50 % of the drop. [JUDGEMENT] thresholds, not calibrated; raw
  means and p99 per lamp and step are in `proof.json` `pixel.samples`.
- Brave `--mute-audio`, three fresh contexts (the third decodes screenshots), owned teardown (pid, profile), source hashes before
  and after (including the active `derby.pwn`/`derby.amx` and `fixture/compiled.json`), fresh `ENGINE_PROOF_OUTPUT_DIR`, lock taken
  with `wx` and removed by its owner, `/wtime 0` during the run and `/wtime 20` at the end, no gamma change.
- **Preflight:** accepts the active fixture as v6 (reports `readyToRun: false`) or as the lights fixture, which must match
  `fixture/compiled.json` exactly (exit code 0, source `bf52df9a...`, compile log hash, active PWN and AMX hashes). A real run refuses
  anything but the lights fixture.

### Compile, install, run (coordinator)

From the workspace root, container `omp-server` up:

1. `python3 samp-web/docs/vehicle-lights-evidence-2026-11-05/prepare-compile.py` (asserts the v6 pair and the proposed source hash,
   compiles `lights-proof-temp.pwn` inside the container, writes `fixture/compile.log` and `fixture/compiled.json`, does not install
   or restart; remove `omp-server/gamemodes/lights-proof-temp.*` afterwards).
2. Archive and install (the v6 pair is also kept in `fixture/derby-v6-before.*`):
   `cp samp-web/docs/vehicle-lights-evidence-2026-11-05/fixture/derby-lights-proposed.pwn omp-server/gamemodes/derby.pwn` and
   `cp omp-server/gamemodes/lights-proof-temp.amx omp-server/gamemodes/derby.amx` (or the `fixture/derby-lights-proposed.amx` copy the
   script writes), then restart the server container.
3. `node samp-web/docs/vehicle-lights-evidence-2026-11-05/verify-vehicle-lights-browser.cjs --preflight` must print
   `"fixtureState": "lights"` and `"readyToRun": true`.
4. `ENGINE_PROOF_OUTPUT_DIR="$PWD/samp-web/docs/vehicle-lights-evidence-2026-11-05/attempt-5" caffeinate -dimsu node samp-web/docs/vehicle-lights-evidence-2026-11-05/verify-vehicle-lights-browser.cjs`
   (needs vite :5173, the bridge and the server; first screenshot review is manual).
5. Afterwards restore v6: copy `fixture/derby-v6-before.pwn` / `.amx` back to `omp-server/gamemodes/derby.pwn` / `derby.amx`, check
   the SHA pair `ccd0d426...cf65` / `39693c4b...bb927`, restart.

Other limits, unchanged: there is no fixture command that sends field values 2/3, and the bike exemption cannot be exercised in the
browser (unit tests only). The unverified assumptions of this run: the observer camera frames both rear lamps at the natural spawn
poses; the rear coronas are bright enough for the uncalibrated pixel thresholds (rear opacity is 0.32 at full fade).

## Verification of the second slice

`tsc -b` (opensa-main) clean; `npx vitest run packages/game apps/web`: 4797 passed, 5 failed = the 4 known
`gta-sa-world.adapter.integration` ENOENT cases + `vehicle-models.test.ts` (stale expectation: `vehicle-kind.ts`, mtime
2026-11-04 08:58, now maps `train`; not touched here). Related files (lamp system, remote-vehicle-lights, vehicle-damage-status,
remote-vehicle-sync, mp-world-vehicle-tuning): 5 files, 125/125 (remote-vehicle-lights alone 23: 9 new). Gate helpers: 18/18
(`node --test`). **Status: still implemented + unit-tested, NOT browser-verified.**

## Browser gate result, 2026-11-05 (coordinator)

Attempts 1–10, all kept (attempt-1 … attempt-10):

- **attempt-1** failed at lamp mapping; **attempts 2–4** failed turning the car. Diagnosis (evidence in
  `proof.json`): the fixture seats every player as driver of a derby car, `/tome` flipped the occupied car, and
  **`/vang` (RPC 160) on a car with a driver is not applied by the driver’s client** — `canvas-host.tsx`
  (~6194) states “zAngle on the twin is left to the next 200 (no body rotation setter)”; the observer-rendered
  heading stayed 24.8° for requests 188.9/352.9/156.8 (attempt 4). That is a real client gap
  (server-side `SetVehicleZAngle` on a driven vehicle has no effect), not fixed here.
- **attempt-5** passed the first states, then tripped over 0.05 m/2° “car did not move” guards (the owner-driven car
  creeps cm over a step). **Attempts 6–9** failed on random spawn geometry (car side-on; camera guard 0.05 m / strict
  FOV equality, although camera x/z moved < 0.001 m). Guards were reduced to gross-movement bounds (0.5 m / 10° /
  0.5° FOV) with the measured values recorded.
- **Fixture:** additive `/vlights <0–255>` ([patch](fixture/lights.patch)): source `bf52df9a…ac5e1`, AMX
  `a0c24f7d…b857b`, compile exit 0; installed → tested → **v6 restored** (`ccd0d426…` / `39693c4b…`, logs in
  [install-logs/](install-logs/)).
- **attempt-10: `completed: true`** (no page errors, no source drift, owned browser gone,
  profile removed, `caffeinate -dimsu`). Observer view, rear pair facing the camera (fades .61/.58); decoded
  `lightsBroken` and corona sprites per step:

  | step | LightStatus | decoded | rr / rl corona |
  |---|---|---|---|
  | baseline | – | none | visible / visible (opacity .185/.196) |
  | `/vlights 64` | RL bit | rearLeft | **hidden / hidden** (quirk: both rear lamps follow RL) |
  | `/vlights 0` | none | none | visible / visible (restored, same opacity ±5 %) |
  | `/vlights 16` | RR bit | rearRight | visible / visible (RR bit alone darkens nothing — quirk) |
  | `/vlights 1` | FL bit | frontLeft | rear unchanged; front pair is not facing the camera |
  | `/vlights 0` | none | none | visible / visible |

  Server oracle shows exactly the five `[rpc] vlights` lines. All 26 frames/crops of attempt 10 were personally
  inspected.

**What this proves / does not prove (honest):**
- Proves, in a real browser against open.mp: RPC 106 `LightStatus` is received, decoded and drives the
  `HeadlightCorona` sprites of a *remote* vehicle as implemented (including the binary’s RR→RL quirk, the
  recovery, and that the RR bit alone does nothing).
- **Does not prove a visible change on screen.** The corona is a faint additive sprite (opacity ≈ 0.19) over a lens
  that is drawn red either way; zoomed crops are indistinguishable between baseline and broken, and the pixel verdict
  is informational only (`pixel.asserted:false`, rr drop −0.5 vs tolerance 1.35; rl drop 4.5 vs 9.8). The right crop
  also overlaps the FULLSCREEN button. Native visual fidelity (lamp glass/material change, light cone, reflection) is
  not modelled and not compared.
- The front lamps (FL bit) are checked only through the decoded status; the front pair never faced the camera
  (sprites faded out) so FL/FR corona states are **not** confirmed in the scene.
- The owner/driver’s own car uses the local twin and has no remote-lamp system; nothing is asserted there.
- Bikes’ native exclusion and quad/combine special cases are covered by unit tests only.
