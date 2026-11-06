# Local AREA_EFFECT ammunition + firearm muzzle smoke (2026-11-05)

Run artefacts (screenshots, logs, raw proof.json) were removed on 2026-11-05 to save space; the numbers and conclusions in this README are the record.

Scope: (1) local ammunition spend, reload and cadence for flamethrower (`FTHROWER`, 37), spray can (41) and
extinguisher (42); (2) `gunsmoke` for firearm shots (local weapon bus + relayed packet 206, no new wire).
Labels: **[EXE]** raw bytes of the user's `gta_sa.exe` (read, disassembled with `llvm-objdump -d`, never executed),
**[SRC]** gta-reversed-master, **[DATA]** the user's data files, **[JUDGEMENT]** a choice without evidence,
**[OPEN]** not established. Browser gate: **prepared, NOT run** (no browsers were allowed this session).

## 1. Sources and re-pinned ranges

Recomputed in this session with `python3 -I` from the exe bytes (`evidence/pin-ranges.py` ->
[`evidence/ranges-2026-11-05.json`](evidence/ranges-2026-11-05.json); raw offset = VA - 0x400C00 in `.text`).

| Artifact | SHA-256 |
|---|---|
| `GTA San Andreas/gta_sa.exe` (1.0 US) | `a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26` |
| `data/weapon.dat` | `033b3db45a00464fd95cb28870c97b45b0712f0ac53f3e8c586c88aaa0a420f8` |
| `models/effects.fxp` | `23000555e825e31f92aac477eacd11e9e87cbb525504862433a8f5e879d08eb4` |

| Range (VA) | What | SHA-256 of raw bytes |
|---|---|---|
| `[0x742300, 0x742a00)` | `CWeapon::Fire` (matches the 2026-11-04 dossier) | `470d9e3fed496b2f0d6966d55ef98285bea4e3fdd9881b46c44ee2dbdd3125d5` |
| `[0x742a0c, 0x742a71)` | `Fire` jump tables (type arms 0x742a0c/0x742a30, ammo arms 0x742a4c/0x742a58) | `ecba528293cd22a86596a4fb3ffebc50c9470fe091cb0969b3ede43720c041d6` |
| `[0x73e800, 0x73ec40)` | `CWeapon::FireAreaEffect` (matches the dossier) | `af4fa40d16bc2809fe6c9bf85ded6a95fc70cb463c2721e539f11823d9cce58e` |
| `[0x73c1f0, 0x73c240)` | `CWeapon::TakePhotograph` head | `f72af6e378dbdb161db91e655b79d8207199b9e3bbdf32c2d66fe8a339e004a7` |
| `[0x4a0de0, 0x4a0f9d)` | `Fx_c::TriggerGunshot` (code up to its `retl 0x10` at 0x4a0f9a) | `9bd42ac0da7ce8f8d53825aadc244aa67d27975acad5d06c9fb56bab1434b1f3` |
| `[0x740c55, 0x740dac)` | `CWeapon::FireInstantHit` dispatch + `TriggerGunshot` call (0x740da7) | `d2ba66c61b2fc2132dcf0cfb87faf0c2782739bbaadb2aea1201cc66a2c88ea6` |
| `[0x741334, 0x741359)` | `FireInstantHit` weapon-type jump tables | `f669609311af0e9af870cf7b7e7ed2c00bd162f32fc8ba80fb54a15ad2b2512f` |
| `[0x5df340, 0x5df3f2)` | `CPed::DoGunFlash` | `7293c40666241689b0f558dee6de3a15b59a57702671b183af80f399f9d00de0` |
| `[0x5e5f19, 0x5e5f4a)` | `CPed::AddWeaponModel` gunflash frame lookup | `028688c5ee9e179aea64188cda2c680b476bef20daf18a8750ca5257810b8ef5` |

Constants read from `.rdata` (file offset = VA - 0x858000 + 0x456800): `0x85a6e8 = 625.0f`, `0x86c2fc = -900.0f`,
`0x858628 = 100.0f`. Disassembly (`llvm-objdump`): [`weapon-fire-0x742300.txt`](evidence/weapon-fire-0x742300.txt),
[`trigger-gunshot-0x4a0de0.txt`](evidence/trigger-gunshot-0x4a0de0.txt),
[`fire-instant-hit-dispatch-0x740c55.txt`](evidence/fire-instant-hit-dispatch-0x740c55.txt),
[`ped-do-gun-flash-0x5df340.txt`](evidence/ped-do-gun-flash-0x5df340.txt).

## 2. Ammunition, reload, cadence (task 1)

### 2.1 Decoded from `CWeapon::Fire` [EXE]

* **Type dispatch** (`jmpl *0x742a0c(,idx,4)` at 0x742476 with the byte index table 0x742a30): types 37, 41 and 42 all land on
  **0x742757**, which calls `FireAreaEffect` (`calll 0x73e800` at 0x742761) and then **`movb $0x0, 0x13(%esp)` at 0x742768**.
  Types 22-32/38 land on 0x7424f8 (instant hit), 34 on 0x7424a6, 35/36 on 0x7425ac, 43 (camera) on 0x742787
  (`calll 0x73c1f0` = `TakePhotograph`), 40 on 0x74276f.
* **Preconditions**: weapon state (+4) must be 0 or 1 (0x742412-0x742426, else `retl` false); clip (+8) > 0, or clip == 0 with total
  (+0xc) > 0 and state != 2 (RELOADING), in which case the clip is refilled from the total up to the weapon.dat clip size
  (0x742429-0x742459).
* **Spend on a fired round** (`hasFired` = the arm's result in `%bl`, tested at 0x742798): unless the infinite-ammo byte `0x969178` is
  set (0x7428A6): `clip--` if > 0 (0x7428AF); `total--` when total > 0 and either (total < 25000 and non-player) or (player and
  (`CStats::GetPercentageProgress` (0x5591e0) < 100.0 or type == 0x28)) (0x7428B3-0x7428E6). State becomes FIRING (1) at 0x7428EE.
* **Empty clip after the shot** (0x7428F5/0x7428FB): clip != 0 -> next-shot timer path below; clip == 0 and total != 0 -> state 2
  RELOADING and `m_TimeForNextShotMs = now(0xb7cb84) + GetWeaponReloadTime (0x743d70)` (0x742942-0x742956), divided by 4 for the
  player when the player-info fast-reload byte is set (0x742984-0x74299e); clip == 0 and total == 0 -> only a camera-mode pad
  clear (0x742902-0x742932). Reload completion itself is `CWeapon::Update` (not in the pinned ranges).
* **Next-shot timer when the clip is not empty** (0x7429ab-0x7429ef): if the local byte `0x13(%esp)` ("delayNextShot") is 0 the timer is
  set to **now** (0x7429e9). If it is 1: camera (type 0x2b) = `now + 0x44c` = **1100 ms** (0x7429b3-0x7429c2), otherwise
  `now - ftol((loopEnd - loopStart) * -900.0f)` = `now + (loopEnd - loopStart) * 900` (0x7429c7-0x7429e4, loop fields +0x40/+0x44).
* **`delayNextShot` starts as 1** (`movb $0x1, 0x17(%esp)` at 0x74230d, the same slot after the `pushl %ebp` at 0x742464) and the
  AREA_EFFECT arm **clears it** (0x742768). Polarity cross-check: the instant-hit arm clears it at **0x7425a2** exactly when the shooter is
not in a vehicle (`testb $1, 0x46c+1(%eax)` at 0x742561), which is the [SRC] `if (!firedByPed->bInVehicle) return {fired, false}`; the
shotgun/sniper arms set it at 0x74249c/0x742526. **Side finding (not changed here):** for an on-foot ped the bytes also give instant-hit
guns `delayNextShot = 0`, i.e. their `(loopEnd-loopStart)*900` spacing in `FireRateLimiter` is not produced by `Fire` itself (it is
source-derived from the older slice; the real gate is the use-gun task). That existing hitscan cadence was left untouched.

### 2.2 Source-vs-bytes discrepancy (bytes win)

[SRC] gta-reversed `Weapon.cpp:1853-1859` returns `{FireAreaEffect(...), true}` for flamethrower/spray/extinguisher, i.e. it says the
anim-loop delay *is* applied. The pinned bytes (0x742761 -> 0x742768) clear it. The weapon.dat loops would give a spray delay of
`trunc((58-12)/30 snapped) * 900` ~ 1.37 s, which does not match the original game's continuous spray, so the byte reading is the
consistent one. Consequence: **no per-shot delay inside `Fire` for AREA_EFFECT** (timer = now), and `CWeapon::Update` returns the state to
READY on the next tick (`now > m_TimeForNextShotMs`). The 2026-11-04 task text ("loop delay for area effect") is therefore corrected here.

### 2.3 Camera (43)

`CWeapon::TakePhotograph` returns false (`xorb %al, %al`, 0x73c234) unless camera mode `0x2e` is active (0x73c22a), and `Fire`
skips the whole spend block when the arm returns false (0x74279a -> 0x7429f2). The firing path in `ProcessPlayerWeapon` [SRC]
additionally requires `MODE_CAMERA` and `now > m_TimeForNextShotMs` (1100 ms after a taken photo). **Nothing is implemented for the
camera**: there is no photo mode here, and without it the native weapon spends no ammunition and sets no delay. The existing
local camera flash stays a [JUDGEMENT] fire-edge presentation.

### 2.4 What the client does now

* `weapons/weapon-state.ts`: `AREA_EFFECT_SHOT_INTERVAL_MS = 1000/30`; rows with `fireType === 'AREA_EFFECT'` use it instead of
  `fireDelayMs` (the anim loop). Clip/total spend, final-round reload (reload time from the weapon.dat flags, existing
  `reloadTimeMs`) and empty behaviour reuse the existing `WeaponSlotState` machine, which matches 0x7428A6-0x742956 in structure.
* `weapons/weapon-system.ts`: with an AREA_EFFECT weapon out and the `fire` control held (same enabled/pause/context/blocked gates as
  every gun), one accepted round per cadence tick increments `presentation().areaShotSequence` and sets `areaFiring`
  (true while a round was accepted within 3 ticks and no reload is running). **No `weaponShot`/`weaponHit`, no ray, no
  `acceptedShotSequence` change (which feeds the held-weapon fire animation and the drive-by), no packet 206, no damage, extinguishing,
  paint or photo.** `aiming` stays false for these weapons.
* `canvas-host.tsx` (one hunk): the local 37/41/42 stream now follows `areaFiring`, so it stops during a reload and when empty
  (native `StopWeaponEffect` whenever the state is not FIRING, `Weapon.cpp:1101-1110`) instead of the old `clip + reserve > 0` guess.
  The camera flash keeps its previous gate.

Claim limited to: **local ammunition spend / reload / cadence only.**

### 2.5 [JUDGEMENT] list

* **Cadence tick 1/30 s.** Bytes give "timer = now" (no `Fire`-level delay) but the call rate of the use-gun task
  (`CTaskSimpleUseGun::ControlGun`/`ProcessPed`) is **not** in the pinned bytes. One accepted round per 30 Hz tick (the stock frame
  cap) keeps a 144 Hz browser from draining 5x faster; the native per-frame rate is a game-frame rate, not wall-clock.
* **Infinite-ammo cheat byte (0x969178), completion 100 % rule (`GetPercentageProgress`) and the player fast-reload flag are not modelled**
  (SA-MP has no stats completion; no cheats). Total 25000 cap rule is irrelevant at weapon.dat clip sizes.
* **Stream hold of 3 ticks** for `areaFiring` (frame jitter), not an authored value.
* The native cycle commit "waits while firing" is applied only to INSTANT_HIT guns by the existing code; area weapons do not delay it.

## 3. Firearm muzzle smoke / flash (task 2)

### 3.1 What the names are [EXE]

* `gunflash` (string 0x85a728) has five code xrefs. **0x5e5f2a** (`CPed::AddWeaponModel`, pinned range above) pushes the string for a call
  to `0x4c5400` and stores the result at **CPed+0x4f8**: it is `GetFrameFromName(weaponClump, "gunflash")`, the held model's own
  muzzle-flash **frame**, not an FX system. `CPed::DoGunFlash` (0x5df340) requires CPed+0x4f4 (weapon object) and +0x4f8 (flash frame),
  stores an alpha value at +0x504/+0x508 and rotates the frame by a random angle, i.e. the model flash fades in place [SRC]
  `CTaskSimpleUseGun::FireGun` calls `DoGunFlash(250, hand)` while the weapon is FIRING. The other xrefs (0x4c992b, 0x6d4b7a, 0x6d4c46) are
  outside the pinned ranges and were **not decoded** [OPEN] (likely other frame lookups / the vehicle gun path).
* **0x4a0f2e** is the only pinned `CreateFxSystem("gunflash", ...)`, inside `Fx_c::TriggerGunshot` (0x4A0DE0), and **0x4a0f5d**
  creates **`gunsmoke`** there.
* `prt_gunshell` (0x49e70a) is created once in the `Fx_c` initialiser and driven by `CWeapon::AddGunshell` (0x73a3e0, called at 0x740e35).

### 3.2 `TriggerGunshot` behaviour [EXE]

1. Returns immediately unless the squared distance between the camera (0xb6f03c matrix, else 0xb6f02c) and the origin argument is
   **<= 625.0** (0x4a0e1e `fcomps 0x85a6e8`, `testb $0x41,%ah; je` at 0x4a0e2a/0x4a0e2f).
2. If `doGunflash` (4th argument, `0x44(%esp)` at 0x4a0f1e): create `gunflash` and `PlayAndKill` (0x4a0f26-0x4a0f50).
3. Always (past the gate): create `gunsmoke` and `PlayAndKill` (0x4a0f55-0x4a0f7f). With a null entity the system gets a fresh FX
   matrix from origin/direction (0x49e950); with an entity it is created relative to the entity matrix.

### 3.3 The call site [EXE]

`CWeapon::FireInstantHit` calls `TriggerGunshot` at **0x740da7** with `doGunflash = 1`, forced to **0 when the firing entity is a ped
(`andb $7 == 3`) whose `CPed+0x4f8` (model flash frame) is non-null** (0x740d70-0x740d8a). It is reached only through the weapon-type
jump table (0x740c72-0x740c84, tables 0x741334/0x741348): types **22-32, 34 and 38** (`PISTOL`..`TEC9`, `SNIPER`, `MINIGUN`); types
33 (country rifle) and 35-37 skip to 0x740e3a with neither shell nor `TriggerGunshot`; the dispatch is also gated by the `muzzle`
argument (byte at 0x740c55, `true` for every call in `Fire`, [SRC] `Weapon.cpp:1744-1757`). It is not reached for melee, thrown,
area-effect, camera or USE weapons, which never enter `FireInstantHit`.

### 3.4 What the client does now

* `weapons/gunshot-fx.ts` (pure): `firesGunshotFx(weaponId)` = the 13 ids above, `gunshotFxPlan({weaponId, cameraDistanceSq,
  hasModelGunflash})` -> `{smoke, flash}` with the 625 gate; `flash` only when the shooter has **no** model gunflash frame.
* `canvas-host.tsx`: own `OneShotFx` pool (12 instances, 24 particles/prim, so gunfire cannot evict explosion instances) plays `gunsmoke`
  (authored emission window 0.2 s from the `effects.fxp` rate keys) at the held model's **authored `gunflash` frame position**
  (`muzzlePosition()`), (a) for the local `weaponShot` event, (b) for the relayed `remoteBullet` (packet 206) of the matching remote ped's visual.
  No model/muzzle -> no smoke (never a guessed origin). Because every drawn firearm owns the gunflash frame, `gunflash` FX is never spawned
  (that is the native outcome too); the probe `window.__opensaGunshotFx.counts()/stats()` exposes the counters.
* The 5 pinned conditions are unit-tested (`gunshot-fx.test.ts`): not for melee/thrown/rocket/flamethrower/area-effect/camera/country rifle,
  none beyond 25 m, no flash for a model-flash shooter.

### 3.5 [JUDGEMENT] / [OPEN] for task 2

* **Not implemented: the model's own muzzle flash** (the visible flash of every held gun). The `gunflash` node is hidden by
  `gta-sa-weapon-model.ts` (`node.visible = false`, comment: needs the native firing/alpha task); the alpha curve start value
  `m_sGunFlashBlendStart` (word 0x8d1370) is 0 in the file image and set at run time, so the 250 ms fade is not pinned. [OPEN]
* `gunsmoke` placement is world-fixed at the muzzle; native attaches it to the ped matrix and orients it with `CreateMatFromVec`
  (EMDIR +Z). `OneShotFx` has no matrix/orientation. [JUDGEMENT]
* That a vanilla SA-MP **remote** ped draws the smoke for packet 206 through the same `FireInstantHit` path is [INF] (samp.dll is not pinned);
  the relayed Origin is only used as a trigger, the position comes from the remote model's frame.
* `prt_gunshell` (brass casings, `AddGunshell`) is not implemented [OPEN]. Silenced-pistol (23) and sniper handling follow the table
  literally (smoke, no special silencing rule found in the pinned range).

## 4. Tests and checks

Tests were written before the implementation (negatives first, separate `describe` blocks).

* New: `weapons/weapon-area-fire.test.ts` (rows, slot cadence, WeaponSystem: no `weaponShot`/`weaponHit`/raycast/206 sequence, no spend
  when not held/paused/disabled, never below zero, cadence window, reload pause, empty without reserve, camera untouched, pistol untouched,
  no aim, exact spend per round, release, reload + continue, conservation), `weapons/gunshot-fx.test.ts`. Together **77/77**.
* Changed: `plugins/mp/class-weapons.test.ts` - SPRAYCAN/FTHROWER removed from the "never spends ammo" negative list (that behaviour is
  intentionally superseded; they are covered by the new file).
* Suites run: `packages/game/src/{weapons,effects,plugins/mp,adapters}` -> **2164 passed, 4 failed**: the 4 failures are the documented
  pre-existing `gta-sa-world.adapter.integration.test.ts` ENOENT cases. `npx tsc -b` (mutex): clean for these files; the only errors
  are in `vehicle/train-capture.test.ts` (another agent's file). eslint: the new files are clean; `weapon-state.ts`/`weapon-system.ts`
  keep only pre-existing `perfectionist` ordering errors.

## 5. Browser gate (prepared, not run)

[`browser/verify-area-ammo-browser.cjs`](browser/verify-area-ammo-browser.cjs) - see [browser/README.md](browser/README.md) for the exact
command and the assertions. **No browser verification of this slice exists**; claims above are unit-test + byte evidence only.

## 6. Not verified / open

Browser behaviour of both parts; the remote 206 smoke needs a second client (not in the one-client gate); model muzzle flash; casings;
native per-frame firing cadence of the use-gun task; any effect of area weapons on targets (damage, fire, paint, choking, extinguishing,
photographs) - none exists, per the 2026-11-04 boundary.

## 7. Muzzle flash, light stand-in, brass; remote 206 (code, unit-tested; 2026-11-05)

Scope: local, visual-only; **no new RPC/wire**, no browser run (code + unit only). Labels as above. The `canvas-host.tsx` wiring was
only a patch description at that point (the file was read-only for this agent); the hunks are now applied in `opensa-main/apps/web/src/ui/canvas-host.tsx`.

### 7.1 Native facts (new pins, `evidence/pin-wave3.py` -> `ranges-wave3-2026-11-05.json`; exe SHA-256 `a559aa77...cbd26`, offset = VA - 0x400C00)

| Range (VA) | What | SHA-256 |
|---|---|---|
| `[0x740c8c, 0x740cfc)` | `FireInstantHit` brass arms 0..3 + cadence throttle | `6ef3ca4e4d793515c15ab8759147e8b8398f4fc26764a996cc0653be4a5f1ac2` |
| `[0x740cfc, 0x740d6d)` | `CPointLights::AddLight` call arguments | `4f80d1119d242443d3d85478f16966a76a3401fee149074298689ff076217773` |
| `[0x740dac, 0x740e3a)` | brass position + `AddGunshell` call (0x740e35) | `a38c56a2eeecb4fe8e073b45592301359019f1ffcdbaa3dd5e9d2ff96e57cfe3` |
| `[0x73a3e0, 0x73a530)` | `CWeapon::AddGunshell` | `743c948786ad8715b8ef84ca1507f20a574635382b989d397e322ef2b390775f` |

Disassembly: [`fire-instant-hit-brass-light-0x740c8c.txt`](evidence/fire-instant-hit-brass-light-0x740c8c.txt), [`add-gunshell-0x73a3e0.txt`](evidence/add-gunshell-0x73a3e0.txt).

* **Muzzle light [EXE]**: `FireInstantHit` calls `0x7000E0` (`CPointLights::AddLight`, [SRC] hooks) at 0x740d68 with type 0, radius **3.0**, RGB **(0.25, 0.22, 0.0)**
  (`0x40400000`, `0x3e800000`, `0x3e6147ae`, `0` pushed at 0x740d04-0x740d0e) at the firing point, for every type in the TriggerGunshot set (22-32, 34, 38).
  The native light is re-submitted per game frame, i.e. it lives one frame.
* **Brass [EXE]**: same set. Per-arm pair (back offset, size) from the jump arms: pistols/Deagle/sniper 22-24, 34 = (0.2, 0.25); shotguns 25-27 = (0.3, 0.45);
  Uzi/MP5/Tec9 28, 29, 32 = (0.2, 0.3); AK/M4/minigun 30, 31, 38 = (0.65, 0.25) **and** `ftol((loopEnd-loopStart)*900) < 50` ejects only every other shot
  (global toggle byte 0xc8a80c, 0x740ca2-0x740cb0). Position = `firingPoint - V * backOffset` (V = shot direction local [INF]). `AddGunshell`: needs on-screen creator and
  camera distance squared <= **100.0** (0x73A442); velocity = (matrix right.xy * 1.0, rand * 1.2 + 0.4) (floats 0x858624, 0x858c7c, 0x859934, 0x858ba4, 0x862d50);
  FxPrtMult colour (0.5, 0.5, 0.5), shotgun/SPAS-12 (types 25/27 only, cmp 0x19/0x1b) (0.6, 0.1, 0.1). Types 33, 35, 36, 37 skip (arm 4 -> 0x740e3a).
* **`prt_gunshell` [DATA]** (`effects.fxp`): life 1.0 s, FORCEZ -20, ground bounce 0.81, speed mult 0.8, size 0.1 (x brass size), colour 160/255, alpha-blended, sprite `gunshell` (present in `effectsPC.txd`).
* **`gunflash` [DATA]**: additive `sphere`, emission window 0.1 s, particle life 0.02 s, size keys 0 -> 1 @5 %, 1 @45 %, 0 @100 %, colour (255,255,128) -> (255,0,0) @70 %, alpha 128 -> 0.
* **Model flash [SRC/EXE]**: `DoGunFlash(250)` (0x5DF340, called while FIRING) resets the model `gunflash` frame alpha to `m_sGunFlashBlendStart` and rotates it by a random angle;
  alpha = `min(255, 350 * a / start)`. Where `a` is decremented is not in the pinned ranges [OPEN]; the start value is set at run time.

### 7.2 What was built (all under `packages/game/src`)

| File | Role |
|---|---|
| `weapons/gunfire-plan.ts` | pure decisions: type set, brass table, 25 ms pull window, gates (625 sq m flash/light/smoke, 100 sq m brass), fast-fire alternation, launch vector, ballistics step, flash size keys |
| `weapons/muzzle-flash-fx.ts` | pool of 8 additive camera-facing flash sprites (0.12 s, gunflash size/colour keys, random roll) |
| `weapons/shell-casing-fx.ts` | pool of 24 brass sprites; gravity -20, one floor plane, bounce 0.81/0.8, rest, 1 s life; no Rapier |
| `weapons/gunfire-fx.ts` | facade `GunfireFx.fire(shot, nowMs)` -> `GunfirePlan` (also tells the host whether/where to play `gunsmoke`); light = existing `ExplosionFlashFx` pool |
| `weapons/gunfire-textures.ts` | DOM-free procedural flash star / brass disc (used when no authored `gunshell` sprite is passed) |
| `plugins/mp/remote-bullet-fx.ts` | maps the decoded 206 fields (`Origin`, `HitPos`, `WeaponID`) to a `GunfireShot` (origin, Origin->HitPos direction) |

Remote smoke premise: `canvas-host.tsx` **already** spawned remote `gunsmoke`, but only with a ready held-model muzzle. The applied `canvas-host.tsx` wiring routes local and remote through one decision
(flash + light + brass + smoke) and falls back to the relayed `Origin` when the model has no muzzle.

### 7.3 [JUDGEMENT] list

* **Light is a glow sprite, not a three.js `PointLight`** (same reason as `explosion-flash.ts`: adding/removing a light recompiles lit programs). Diameter 2 x radius 3 m, colour (0.25, 0.22, 0) additive; life 0.05 s (~1.5 frames at 30 Hz; native = 1 frame).
* **Flash**: round 4-spike star, diameter 0.5 m (authored rect is 0.2 x ~0.5 oriented along the barrel; a camera-facing sprite cannot be oriented), life 0.12 s from the FX emission window + particle life (not the 250 ms model-flash argument, whose decay is unpinned). Placed at the model `gunflash` frame; remote fallback = packet `Origin`.
* Flash/light share the TriggerGunshot 625 sq m gate (native light has none; the model flash is only render-culled).
* **Repeat window 25 ms per shooter** (one pull = one flash/brass; a shotgun can relay one 206 per pellet).
* Brass: `FORCEZ -20` read as m/s^2; floor = host `groundZ`, else muzzle height - 1.3 m; remote host hunk uses ped root z - 1; sub-1/120 s steps; rest below 0.5 m/s; last 0.2 s fade (authored alpha is constant); the on-screen test is skipped (only the 10 m camera gate); shooter's right = (dir.y, -dir.x) instead of the entity matrix; the alternation byte is shared by all shooters like the native global.
* Direction for remote brass = Origin -> HitPos; unusable (< 5 cm / non-finite) -> no brass. An all-zero HitPos on a far Origin would eject to a wrong side only.
* Local effects use the model muzzle only (no fallback to the ray origin, which may be the eye).
* Sawn-off 26 gets grey brass (bytes redden only 25/27) with the shotgun size/offset.

### 7.4 Tests

New, negatives first: `weapons/gunfire-plan.test.ts`, `weapons/gunfire-fx.test.ts`, `plugins/mp/remote-bullet-fx.test.ts` (85 tests). `packages/game/src/{weapons,plugins/mp,effects}` -> 2053 passed;
`npx tsc -b` clean; eslint on the new files: 0 errors (2 `explicit-function-return-type` warnings in tests).

### 7.5 Browser checks (NOT run when this section was written; see section 8)

1. One client, `/erwep 24 1` (Deagle) on foot, aim and fire: a short warm star at the barrel (~0.1 s), a faint yellow glow around the gun for ~3 frames, one small grey brass dropping to the right and bouncing 1-2 times,
   the grey `gunsmoke` as before; `__opensaGunshotFx.gunfire()` -> `shots.drawn` = shots fired, `casings.spawned` = `flashes.spawned` = `lights.spawned`.
2. `/erwep 25` shotgun: red brass, ONE flash per pull (not per pellet); `/erwep 31` (M4) held fire: brass on about every shot (cadence >= 50 ms); `/erwep 38` minigun: brass on every other shot.
3. Negative: `/erwep 41` spray, `/erwep 4` knife, `/erwep 33` country rifle: `gunfire().shots.refused` grows, nothing drawn.
4. Distance: step 12-30 m from a shooter (second client): flash/smoke yes, brass no beyond 10 m; > 25 m nothing.
5. Second client firing at the first: flash+smoke+brass at the remote hand (and at the relayed `Origin` while the remote held model has not loaded); `gunfire().casings` grows only for shooters within 10 m.
6. Lights: no frame hitch on the first shot (no lit-program recompile), pools stay bounded (`flashes.active <= 8`, `casings.active <= 24`).

## 8. Browser result (2026-11-05): PASS

Gate: [`browser/verify-gunfire-browser.cjs`](browser/verify-gunfire-browser.cjs) (two clients, shared `gate-common.cjs`, fixture v6, muted headless Brave). Passing run: `browser/run-b3a-4` (`completed:true`, exit 0, drift [], page errors []). Attempts 1-3 kept (run-b3a-1 / -2 / -3), all harness defects: 1 = booting the second client while the first was still in its derby car left the first seated (now boot + `/vpnear` per client in turn); 2 = my minigun assertion `drawn == accepted` ignored the documented 25 ms repeat window, and the observer camera (7 m behind) was 10.6 m from the shooter, outside the 10 m brass gate; 3 = the wheel zoom does not change the follow distance (now the shooter steps 2.5 m sideways, camera 7.5 m). No product code was changed.

Numbers (`__opensaGunshotFx.gunfire()` deltas; shooter = owner, remote = observer through packet 206; camera-to-shooter on the observer 7.49 m):

| scenario | accepted | owner drawn / flash / light / brass / smoke | observer drawn / flash / light / brass / smoke(remote) |
|---|---|---|---|
| Deagle 24 held | 4 | 4 / 4 / 4 / 4 / 4 | 4 / 4 / 4 / 4 / 4 |
| shotgun 25 single pull | 1 | 1 / 1 / 1 / 1 / 1 | 1 / 1 / 1 / 1 / 1 |
| shotgun 25 held | 4 | 4 / 4 / 4 / 4 / 4 | 4 / 4 / 4 / 4 / 4 |
| M4 31 held 3 s | 27 | 27 / 27 / 27 / 27 / 27 | 27 / 27 / 27 / 27 / 27 |
| minigun 38 held | 88 | 75 (+13 refused by the 25 ms window) / 75 / 75 / 37 (every other) / 75 | 61 (+27 refused) / 61 / 61 / 30 / 61 |
| negatives 41 spray, 4 knife | 0 | 0 / 0 / 0 / 0 / 0 (these never reach the planner: `refused` 0) | 0 |
| negative 33 country rifle | 3 | drawn 0, **refused 3**, no effects | drawn 0, refused 3 |
| distance, camera 20.1 m (observer) | 3 | 3 | drawn 3 / flash 3 / light 3 / **brass 0** / smoke 3 |
| distance, camera 39.1 m | 3 | 3 | drawn 0, **refused 3**, nothing |

Pools stayed within bounds (max active flashes 4 <= 8, brass 17 <= 24, lights 2 <= 6). M4 brass on every shot (its fire delay >= 50 ms, so no alternation); the minigun alternates (37 of 75). Frames inspected (21 jpg/png in the run dir + zoom crops in `zoom/`): the M4 and minigun frames (owner and observer) show a bright white flash/smoke puff at the muzzle, small bright brass specks to the shooter's right, and a yellow light disc on the street and the shooter; the shotgun zoom shows a reddish brass speck; the Deagle owner frames caught only the grey smoke puff after the 0.12 s flash had gone (`flashes.active` 0 at capture), the Deagle observer frame shows the small white flash. Negative frames (spray, knife, country rifle): the ped in the pose, no flash/smoke/brass. Mid-range observer frame: the shooter ~20 m away with a tiny flash, no brass; far frame: the shooter 39 m away, nothing visible.

Visual findings (not asserted): the light stand-in is a large additive disc with a **hard straight edge where it meets the ground** (visible on the road in the M4 and minigun frames) and a strong yellow wash over a 6 m circle; the flash is easy to miss on a semi-auto pistol in a 100-250 ms screenshot window. The 25 ms repeat window refuses 15-31 % of minigun shots (documented JUDGEMENT; every refused shot still counts in `shots.refused`).
Not measured: flash orientation along the barrel, the shot while the remote held model has not loaded (fallback to the relayed `Origin`), a frame-hitch measurement on the first shot.
