# Native evidence

Condensed record of the native (`gta_sa.exe`, `samp.dll`) and source-reading evidence behind code that cites these dossier names in
comments. Each `##` heading is the old dossier directory name, so a comment such as `melee-native-2026-10-27` can be looked up here.
Written on 2026-11-06 from the original dossiers, which were then deleted. Every address, hash and number below was machine-checked
to occur verbatim in the originals; where the originals held only a truncated digest it stays truncated and says so.
The condensation drops procedures, failed attempts, raw dumps, screenshots and the browser gate scripts of these dossiers; the
scripts that derived the digests are kept in [evidence-tools/](evidence-tools/). Rules for new native claims: [VERIFICATION.md](VERIFICATION.md).

- [melee-evidence-2026-10-23](#melee-evidence-2026-10-23)
- [melee-native-2026-10-27](#melee-native-2026-10-27)
- [melee-victim-native-2026-10-27](#melee-victim-native-2026-10-27)
- [melee-reactions-native-2026-10-28](#melee-reactions-native-2026-10-28)
- [nametag-native-2026-10-29](#nametag-native-2026-10-29)
- [night-brightness-native-2026-10-30](#night-brightness-native-2026-10-30)
- [native-fonts-2026-10-23](#native-fonts-2026-10-23)
- [held-parachute-2026-10-30](#held-parachute-2026-10-30)
- [weapon-effects-evidence-2026-10-30](#weapon-effects-evidence-2026-10-30)
- [explosions-sound-2026-10-30](#explosions-sound-2026-10-30)
- [aircraft-quads-2026-10-30](#aircraft-quads-2026-10-30)
- [inference-evidence-2026-10-23](#inference-evidence-2026-10-23)

---

Executable for all native claims: `GTA San Andreas/gta_sa.exe` (PC 1.0 US), SHA-256 `a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26` (read-only `objdump -d` plus python byte reads; never executed or modified). Section math: imagebase 0x400000; first .text VA 0x401000 raw 0x400 (raw = VA - 0x400C00); .rdata VA 0x858000 raw 0x456800; .data VA 0x8A4000 raw 0x4A1C00. Digests are `hashlib.sha256` over the raw bytes of the stated VA range. In every dossier the raw dumps (.txt/.json/.bin), screenshots and logs were removed in the 2026-11-06 docs cleanup (some earlier, 2026-11-05); the numbers below are the record.

## melee-evidence-2026-10-23

Source-only evidence (gta-reversed-master, open.mp-master, in-tree code, melee.dat/weapon.dat/ped.ifp). No binary disassembly was performed or permitted for this dossier (disassembly of gta_sa.exe / samp.dll was refused on 2026-10-23), so there are no byte hashes. Paths below are relative to `gta-reversed-master/source/game_sa/` unless marked `open.mp-master/`.

**What it establishes**
- melee.dat holds the authored per-move data (hit/chain/radius/hitlevel/damage); native fight-task internals were NOT recoverable from gta-reversed (thunks), which is why the later native dossiers exist.
- 0.3.7 melee wire model: no melee packet; fire bit in foot sync 207 plus trusted client report RPC 115; open.mp never relays or subtracts HP.
- Code cites: PROVEN 3, 3-4, 5 (melee-dat.ts, melee-dat.test.ts); [JUDGEMENT - OPEN 2] contact test and [JUDGEMENT - OPEN 3] TORSO body part (melee-swing.ts); OPEN 4 (207 animation fields); first-slice scope (canvas-host.tsx).

**PROVEN (source reference)**
1. Native melee input/routing/task ownership: pad codes, fight commands 11/12/2/15/0/1, task creation + `ControlFight`, stealth-kill precondition (`Tasks/TaskTypes/TaskSimplePlayerOnFoot.cpp:205-321,437-447`; `Pad.cpp:908-948`). Pad: `CPad::GetMeleeAttack` (0x540340) 1 = ButtonCircle (fire), 2 = Cross, 3 = Square, 4 = Triangle; `MeleeAttackJustDown` (0x540390). Untargeted `new CTaskSimpleFight(target, cmd, 2000u)` into `TASK_SECONDARY_ATTACK` (`:315-321`).
2. `CTaskSimpleFight` behaviour (strike timing, collision, damage) is a thunk shell, NOT recoverable from gta-reversed (`TaskSimpleFight.cpp:6-50`; ctor 0x61C470, `ControlFight` 0x61C5E0, `LoadMeleeData` 0x5BEDC0, `MakeAbortable` 0x6239F0, `ProcessPed` 0x629920). Same for `CProjectileInfo` create/update (`ProjectileInfo.cpp`) and the throw tasks' `ProcessPed`. `CMeleeInfo` size 0x88, `m_aComboData` = `std::array<CMeleeInfo, 12>` at 0xC170D0 (`TaskSimpleFight.h:23-40,60`).
3. melee.dat: 12 live combos, per-move hit/chain/radius/hitlevel/damage; UNARMED_1 = 6/9/15 (+25 ground, 5 moving), RANGES 1.6, radius 0.4; melee.dat:21-33; both roots byte-identical (cmp), 221 lines; unit of hit/chain not stated in data (resolved later, see melee-native-2026-10-27).
4. weapon.dat melee rows: parse is real source (`WeaponInfo.cpp:158-343`): weaponRange 1.6 -> `m_fWeaponRange`, baseCombo -> `eMeleeCombo` 0x4..0x10 (`Enums/eMeleeCombo.h:8-19`), numCombos, stealth anim group. Melee damage is in melee.dat, not weapon.dat.
5. Anim mapping (`Animation/AnimAssocDefinitions.cpp:43-46`, `Animation/AnimAssocAnimations.h:553-603`): melee_1 -> bank `ped`, melee_2/3/4 -> fight_b/c/d; clips FightX_1/2/3/G/M, HitX_1/2/3, FightX_Block, FIGHT(X)IDLE; all melee_1 clips present as bytes in `anim/ped.ifp` (both roots identical).
6. open.mp: `Shared/NetCode/core.hpp:1258-1281` RPC 115 (`bit Taking, u16 PlayerID, f32 Damage, u32 WeaponID, u32 Bodypart`); `Server/Source/player_pool.hpp:186-289` handler: Take path accepts weapons up to 54 incl. fists (`:226-235`), Give path needs a valid slot (`:266-270`), neither relays nor subtracts HP; 206 dropped for non-shootable weapons (`:942`). IDs: PlayerAimSync 203, PlayerBulletSync 206, PlayerFootSync 207, OnPlayerGiveTakeDamage 115, CreateExplosion 79 (`samp-web/src/netcode/ids.ts:283-299,149,145`).
7. No projectile sync in open.mp NetCode/server (grep zero); remote grenades are client-simulated; server sees RPC 115 (weapon 51 explosion / 37 fire, [DOC] `omp_player.inc:3113/3146/3192`) and RPC 79 (`core.hpp:1194-1211`, server->client only).
8. Launcher fire path is real source (`Weapon.cpp:1410-1545`): LOS gate, 0.3 forward push-out, homing direction for locked rockets, blocked-throwable fallback, `AddProjectile` handoff.
9. `eExplosionType` 0..12 (`Explosion.h:13-28`); pools 32 projectiles (0xC89110) / 16 explosions (0xC88950).
10. Engine (as of 2026-10-23): melee inventory + native weapon cycle incl. fists; fire path hard-gated INSTANT_HIT (`weapons/weapon-system.ts:565`); fire-bit plumbing for fists (`plugins/mp/local-player-sync.ts:31-41`); melee_1 clips loadable via PED route; fight_b/c/d/e in the flag-gated animation-library `fighting` tier (`plugins/mp/animation-library-policy.ts:54-56`, 133 anim.img libraries manifest-verified); remote `AnimationID` -> clip route flag-gated; RPC 79 explosion audio only (`canvas-host.tsx:2366-2373`, provisional sample 0 of bank 52).

**OPEN (as recorded 2026-10-23; items 1-3 and part of 4 were later answered by the native dossiers below)**
1. Strike window: hit/chain units and the anim time at which `FightStrike` tests contact.
2. Contact test: which collision query `FightSetUpCol` builds, own-body/solid occlusion, once-per-strike policy, block resolution.
3. Damage math: `GetStrikeDamage` use of the melee.dat damage column; whether SA-MP passes melee.dat values unmodified in RPC 115; the native receiver's remote-melee reconstruction from 207.
4. 207 animation fields for melee: what AnimationID/Flags a native client sends during a fist/knife attack (1-based table indexing itself [INF]; `AnimationFlags` unexplained).
5. Fighting styles: which of UNARMED_1..4/knife SA-MP selects per player (RPC 89 sets a style id); targeted-combo/ground-attack behaviour.
6. `WeaponSlotData::shootable()` slot table (cpp-sdk submodule empty locally). 7. Projectiles: everything between the `AddProjectile` thunk and the explosion; whether RPC 79 `type` is `eExplosionType` verbatim. 8. Weapon-cycle gates not modelled (mouse wheel, camera modes, out-of-ammo auto-switch).

**Recommended first slice (decisions)**
- Melee: local untargeted UNARMED_1 first-strike presentation only; no contact, no damage, no new wire. Evidence names: `fighta_1` (knife: `knife_1`), `hita_1`.
- One press = one presentation from the packed ped.ifp; no hold-combos, chain, ground/moving attacks (native selection thunked, so guessing refused).
- Near/miss negatives asserted on the wire: zero 206, zero RPC 115 Give/Take, zero remote health writes, zero AnimationID emission in 207 (what native sends is OPEN 4, so nothing is sent).
- Stays stubbed: contact detection, damage numbers, victim health change, RPC 115, remote-visible melee, combos/styles/targeting/block/stealth. Gate for slice 2 named as a bounded native observation at `CTaskSimpleFight::ProcessPed` (RVA 0x629920).
- Projectiles: "None until evidence"; no browser grenade, because creation args beyond weapon.dat, fuse, physics ownership and the wire content of a throw sit in thunked bodies and the protocol carries no projectile state.

**Not proven**: everything under OPEN above; `[INF]` (1-based anim-index table indexing, RPC 79 type = `eExplosionType`) and `[DOC]` (weapon 51/37 convention) are labelled as in the original.

**Checked / lives now**: one-client gate `samp-web/scripts/verify-melee-first-slice-browser.cjs` (first slice). Raw dumps removed in the 2026-11-06 docs cleanup.

## melee-native-2026-10-27

**What it establishes**
- `LoadMeleeData` (0x5BEDC0) multiplies every authored melee.dat hit/chain frame by float32 `0x3D088889` (about 1/30 s) on load. Stored values: frame 5 -> `0.1666666716337204` s (fist ATTACK1), frame 8 -> `0.2666666805744171` s (knife ATTACK1); frames 10 / 10.5 match `meleeMarkerSeconds` to the last float32 bit (stored 0.3333333432674408 / 0.3500000238418579).
- `CPed::ProcessPed`-side fight processing (0x629920) registers a hit only on strict crossing: `current > marker && previous <= marker`; equality does not cross.
- Implemented as `opensa-main/packages/game/src/weapons/native-melee-timing.ts` (`meleeMarkerSeconds`: double `Math.fround`; `crossedMeleeMarker`) used by `melee-swing.ts` for the contact instant; `melee-dat.ts` documents the converted columns. Timing correction only: no damage is applied or invented.

**Native evidence** (summary file `native-evidence.json` plus verifier `verify-native-evidence.py`; the hashes below were read from `native-evidence.json`, not the README, which only gives the truncated exe hash `a559aa77…cbd26`)

| Claim | Function / VA | SHA-256 of raw bytes (VA range) | Note |
|---|---|---|---|
| frame x factor on load | LoadMeleeData 0x5BEDC0 | `dec58e4d71cdc183d089e5262ec1bb17de885966bac9ada6d571e304b5c9fddf` | 0x5bedc0..0x5bf328, 1384 bytes |
| strict crossing | fight ProcessPed 0x629920 | `2809f6a59bf959d3c3d4d4438059da6f174eda8e86e703a904d334424d83740a` | 0x629920..0x62a093, 1907 bytes |
| damage byte read (used later) | GetStrikeDamage 0x61C740 | `a6cee56c4eeb835e6f65f4d0844a7f1fed4c494a48f7d8db814873e7fb19be3f` | 0x61c740..0x61c7e4, 164 bytes |
| victim reaction path (used later) | FightHitPed 0x61CBA0 | `12e99f5fc967c7c055e5dce88a7cc0ca050267f3262d45701d13d1e638b51d65` | 0x61cba0..0x61d0a9, 1289 bytes |
| strike geometry (used later) | FightStrike 0x6240B0 | `c012f047fb78566a7d5d27f00e5dfc5d1a10a33dc84059db411080d09a1c1c41` | 0x6240b0..0x62470a, 1626 bytes |
| factor constant | float32 at 0x858f10 | bytes `8988083d` | factor read as `0.03333333507180214` |
| operand bytes in LoadMeleeData | 0x5bf1c4 / 0x5bf1c8 / 0x5bf1dc | `d9442420` / `d80d108f8500` / `d999d870c100` | load field, multiply by factor, store (verifier asserts) |
| crossing operands | 0x629dfc / 0x629e0e | `d94220d85c8f08` / `d94228d86a20d85c8f08` | current > hit, then current - dt <= hit |

Negative controls in the verifier: wrong factor (1/60) rejected; wrong field (`d999ec70c100`) rejected.

**[JUDGEMENT] / not proven**
- Victim-side melee damage was still incomplete at this slice (later dossiers). Contact geometry/radius test, outgoing damage-amount mapping, body-part selection, chain/task gating beyond the witnessed ATTACK1 (knife ATTACK2/3 chain unit-proven only) remained provisional. No native Windows SA-MP client was available to capture remote task/input/attack selection. The gate is a timing gate on an empty front, not a victim-damage gameplay gate.
- Reference-source evidence (43%-byte-verified samp-source reference, report removed) shows only samp.dll damage-report routing; no gta_sa.exe internals; no reference code copied.

**How checked / where it lives**
- Gate `samp-web/scripts/verify-melee-marker-browser.cjs` (real ControlLeft/Q input): fist marker 166.6667 ms, last not-done 158.5 ms, first done 176.1 ms (max gap 22.1 ms); abort Q-switch 69.3 ms < 166.67, no shot; knife marker 266.6667 ms, last not-done 261.2 ms, first done 277.8 ms (max gap 78.9 ms); vitals 100 HP / 50 armour unchanged, 0 bulletSync, 0 Give. The proof brackets on the processing clock (`lastUpdateMs - startedAtMs`), since the witness rAF runs before the game loop. Attempt 1 failed only because a newly selected gun with fire held fires immediately (`weapon-system.ts:350`); harness releases fire before the Q hold.
- Tests 65/65 affected (26 in `melee-swing.test.ts`); `native-melee-timing.test.ts` pins stored float32 markers and no-cross-on-equality; ESLint clean; strict typecheck keeps exactly the two pre-existing textdraw-test errors; build ok. Raw dumps, screenshots, before/after copies removed.

## melee-victim-native-2026-10-27

**What it establishes**
- Victim-side native rules recovered from the exe and implemented as pure functions in `opensa-main/packages/game/src/weapons/victim-melee.ts`: strike reach (`meleeStrikeReach` / `meleeStrikeBlocked`), damage (`victimMeleeDamage`), armour-then-health chain (`nativeDamageOutcome`), blood-roll math (`victimKnockdownChance` / `victimKnockdown`; see correction).
- Death rule: armour absorbs fully first, remainder overflows to health, all float, no rounding; death when remaining health < 1.0. `MpHealth.applyHit` (`mp-health.ts`) lethality aligned (remainder below one HP is lethal for every weapon).
- Wire honesty (cited by `victim-melee-watcher.ts`): foot sync 207 carries only pose + fire bit + optional AnimationID; no strike moment, move/chain index, damage amount or body part. Detection is therefore a [documented inference] from the remote fire bit. Remote fight anim playback: foot-sync AnimationIDs naming ped.ifp `fight*` clips play via the library store (`remote-ped-rig.ts`); whether native peers send them is OPEN 4.
- Server visibility: open.mp 1.5.8.3079 (commit c6759bd8) ignores the client-pushed foot-sync health byte and its Take handler (`player_pool.hpp:186`) only dispatches to the script callback; so server-visible damage on the local fixture needed `derby.pwn` `OnPlayerTakeDamage` to apply the chain for weapons 0/1/4 only (user-approved 2026-10-28). The raw two-u8 client->server health form is the real 0.3.7 protocol (no change made).

**Native evidence** (VA ranges from `AGENT-fight-task-rules.md`; digests over raw bytes of the VA range)

| Claim | Function / VA | SHA-256 | Note |
|---|---|---|---|
| strike reach: model col-sphere radius + row radius, +0.5 radius when hit level >= 4, level 7 never strikes, no facing dot; ped-sphere test `d2 < (sphereR + rowRadius)2`; extension +1.5 x radius x forward, max 2 | FightStrike 0x6240B0 | `c012f047fb78566a7d5d27f00e5dfc5d1a10a33dc84059db411080d09a1c1c41` | range 0x6240b0..0x62470a (1626 bytes); FightHitPed call with hitlevel arg 3 |
| damage base = row byte row+0x55+move; row table 0xC170D0, 136-byte rows, index = style-4; player-victim 50.0 special | GetStrikeDamage 0x61C740 | `a6cee56c4eeb835e6f65f4d0844a7f1fed4c494a48f7d8db814873e7fb19be3f` | range 0x61c740..0x61c7e4; also inside 0x61C5E0..0x61C7F0 `85a5416d9f6fba8b21abe4a14c736680dc67f2568e7525a5f6dc293c5dfe0b30` (528 bytes) |
| armour first, overflow to health, no rounding | AccountForPedArmour 0x4AD550 | `057522ba276620f5d690b960477d94683de94aab2947758fba0cdf2747d0ac09` | cluster 0x4AD3F0..0x4AD6B0 (704 bytes), incl. AccountForPedDamageStats 0x4AD430 |
| death when remaining health < 1.0 (0x858624 = 1.0f); FALL floors at 5.0 HP | ComputeWillKillPed 0x4B3210 | `a54e05b1d1b499622283ba3b808af0dcb6f84cd4424e7d3c8dcd6e70ae09b5f1` | 0x4B3210..0x4B33A0 (400 bytes) |
| eligibility predicate (pure) | CEventDamage::AffectsPed 0x4B35A0 | `e76cac4cabd01072421c5e8855d11eba350f80935b92a15ec3cd0be5297cd792` | 0x4B35A0..0x4B38D0 (816 bytes) |
| response order (stats, armour, kill) | ComputeDamageResponse 0x4B5AC0 | `fc915544371d55902755c3a7be9d05e08f335959b72898d54d722402ff5715c5` | head 0x4B5AC0..0x4B5C30 |
| move progression: hit marker -> FightStrike, chain marker advances only while lastCommand in [0xB..0xE]; anims BlendAnimation(clump, animGroup, 0xD6+move, 8.0) | CTaskSimpleFight::ProcessPed 0x629920 / SetMove 0x623B10 | part 1 `03df7001545a30301c0f5421fd5fe17ccffe950425312e7579c680d16b13a270` (0x629920..0x629D80); part 2 `25ea50ecd20e7dc3f95bab8a33eb88acbeae6afd5bf265d90af78d84ad9797c8` (0x629D80..0x62A090); SetMove `7b9646af0eb01a05dab28fe14247c4db8504b0f4cfeae35ad2e68ab92ada7934` (0x623B10..0x623C60) | task layout: style +0x24, move +0x25, lastCommand +0x26, nextCommand +0x27 |
| command choice | ChooseAttackPlayer 0x624710 / ChooseAttackAI 0x624A40 / CalcMoveCommand 0x624B50 | `b9162ff88754a844e82bbe96eb3e2f84a303e8a11a5911798e3ac1bcf1955f47` / `3a9085426efbe114ee1c6b6d5b002c91557342290463d1acd1101f3faf049a4e` / `43d0a5dad61013680e27cb4ce11ae410a4362da60ee17c67fd49c69a9111f036` | heads only for the first two |
| ControlFight, strike column | ControlFight 0x61C5E0; FightSetUpCol 0x61D5F0 | `85a5416d9f6fba8b21abe4a14c736680dc67f2568e7525a5f6dc293c5dfe0b30` ; `a878490b3bf92f3680c397baf9a61a950a6a12537ac34e5afc7fd1523a69788a` | 0x61C5E0..0x61C7F0; 0x61D5F0..0x61D6E0 |
| hit processing | FightHitPed 0x61CBA0 | `0ac77aed0b5edf99497c972c85d5fb564b5bf3599756b9c3ab3a6f98396753af` | full body 0x61CBA0..0x61D0A6, see melee-reactions-native-2026-10-28 |

Other digests in the same table (CEventDamage cluster 0x4AD830..0x4AE060 `590cb07ced44d8856e7f143c4b7efb3acde91fe9c082cafdadafc585c73e2cee`; helper 0x5DF8F0 `56efdee673afb7998582d0de59cb3d89a8c0bf7bdc634d53d630ea14ffcd1994`; helper 0x5E0170 `70e2c9565e8d3b9289d7c07f3ff2d864d2608e310f2a09872432c4ecc50f608d`; helper 0x5F7F40 `01e3c798c8a2f18d3e459fad5aa918866fbdd2b21b00aa719605d8a2030e5caa`) are supporting reads. `AGENT-strike-rules.md` is an unfinished stub (only entry-point notes).

Fixture identity (SHA-256): before `derby.pwn` `2837ca70444f8f74fafba637378f80a86e8b1b108b97343d83c5ff92c0e64d67`, `derby.amx` `72de24928aaf53e5f0b406fa4346f58326d6c2a98751d454846158a13692a8d5`; after `derby.pwn` `5d4c255ae9e153dbcee9fb896d70f0b96b73b39d07385dd969d1629ea0d9101e`, `derby.amx` `4372c3f4b9a09e1e1279725477229b4b77ad0ec2047f6f862e60511ba73f621f` (pawncc 3.10.11).

**[JUDGEMENT] / not proven**
- Stat multiplier of GetStrikeDamage (0x559AF0 case 4) unrecovered, treated x1. Player-victim x0.33 and friendly-fire cap min(x0.1, 12.0) exist in AccountForPedDamageStats 0x4AD430 (gating not fully traced), NOT applied.
- Detection is a [documented inference] (remote fire bit); our client still sends AnimationID=0 (OPEN 4); no native client captured. Contact slab test remains [JUDGEMENT - OPEN 2]; body part TORSO [JUDGEMENT - OPEN 3].
- SUPERSEDED (2026-10-28 correction): the Knockdown row ("styles 8..0xC and (style 4, move 4) always; otherwise chance = 100 - health; fall task via 0x49EB00") is wrong: that branch gates only the blood burst and 0x49EB00 is a blood/FX helper; gate attempts 8/15/16 witnessed the blood-roll formula under a "knockdown chance" label (21 = 100 - 79). Reaction model: see melee-reactions-native-2026-10-28.
- AGENT UNKNOWN list items: 0xB7CEE6 per-player flag; 16-slot lists at CPedIntelligence+0xA0/+0x130; 0x564A20 scan; `[0xC0B034]` and `[0x8D2E60]` default 0.0 (runtime writes unverified); producer of fight commands 0xB-0xE not disassembled.
- Server-visible damage on live legacy 0.3.7 servers (no fixture script) remains an open live-evidence question; fixture applies melee weapons 0/1/4 only.

**How checked / where it lives**
- Gate `samp-web/scripts/verify-melee-victim-browser.cjs` (two real clients, real input). attempt8 (local ledger): V1 punch 6.0, ledger 100 -> 94, Give receipt `[dmg] give 0 to 1 amount=6.0 weapon=0 bodypart=3`; V2 miss at >0.7 m no change; V3 chain 94 - 6 - 9 - 15 = 64. attempt15 (server-visible): server `[dmg] melee applied player=1 issuer=0 amount=6.0 weapon=0 armourLeft=0.0 health=94.0 death=0`, received-sync `health=94.00000` then `health=64.00000`; 53 victim sync lines. attempt16 death path: ledgers 64 -> 34 -> 28 -> 19 -> 13 -> 4, killing Take `amount=4.0 ... health=0.0 death=1`, respawn at 100. attempt14 failed only because `/pmtrace` print budget (250 updates) expired; harness re-arms it.
- Sync-loop finding: `PortRateLoop` (MessageChannel ping-pong, `samp-web/src/client/port-rate-loop.ts`) replaced throttled `setInterval` loops (662/662 samp-web tests); the victim stream no longer dies when its page hides (`samp-session.ts` cited for this).
- Unit tests 167/167 affected (remote-ped-rig 44); ESLint clean; `tsc -b` only the two pre-existing textdraw-test errors. Raw dumps, screenshots, fixture before/after copies removed.

## melee-reactions-native-2026-10-28

**What it establishes**
- Direction quarter (0x5F13F0): `floor(wrapPositive(atan2(-dx,dy) - victimHeading + pi/4) x 2/pi)`; 0 = attacker within +-45 degrees of victim facing. Constants 0x859AB0 (pi/4), 0x858CBC (2pi), 0x858FB8 (2/pi).
- Front-combo reaction (quarter 0, attacker fight task, melee.dat flags & (0x10<<move), style >= 4, move <= 2): BlendAnimation(clump, row.animGroup, 219+move, 16.0) = the combo's own `hita_N` (FIGHT_HIT_1/2/3 = 219/220/221).
- Everything else (alive-hit selector 0x4B3A60 weapon-case switch, group 0, blend 4.0): fist-family (case 0, force 0.5) and bat-family (case 1, force 1.5) KO stagger 24+quarter (KO_SKID_FRONT/SPIN_R/SKID_BACK/SPIN_L); knife (case 2, force 0) same, forceDeath -> 19 (KO_SHOT_FACE). Default id 15; gun piece anims 22/23/24/26 (case 9); 140 (case 10); 17 (case 11).
- Knockdown is not a fall task: KO anim + `[ped+0x46C] &= ~3` + ApplyMoveForce(dir2D x param x -5.0, z=5.0). The old "chance = 100 - health" branch gates only the blood burst (count 8 vs 16, direction x1.5; 0x49EB00 = blood/FX helper). Blocked hits (BeHitWhileBlocking 0x61C650: blocking, block anim played through, forward dot > 0.3 (0x858C24), style rules) never reach InflictDamage.
- CEventDamage anim id is the dword at +0x2C (default 0xBF "none"), group at +0x28, filled by the selector, not the ctor. InflictDamage 0x73A530 is cdecl (victim, damager, weaponType, damageInt, direction, posn, pieceType, flags) and blends the id immediately.
- Code: `victim-melee.ts` `meleeReactionQuarter` + `victimMeleeReaction`; `victim-melee-watcher.ts`; `canvas-host.tsx` `presentVictimReaction`; `remote-ped-rig.ts:223` window note; `melee-swing.ts:326`; gate re-derives the quarter from measured geometry.

**Native evidence** (digests over VA ranges; raw offset in the third column where the source gives it)

| Claim | Function / VA range | SHA-256 | Raw offset / len |
|---|---|---|---|
| FightHitPed full body (block gate, InflictDamage call, blood roll) | 0x61CBA0..0x61D0A6 | `0ac77aed0b5edf99497c972c85d5fb564b5bf3599756b9c3ab3a6f98396753af` | 0x21BFA0 / 1286 |
| block rule | BeHitWhileBlocking 0x61C650..0x61C740 | `3fc40ced556f06b2f4053e0b6641607d5c53853b4ef4474c9b85fac916dfe93d` | 0x21BA50 / 240 |
| direction quarter | 0x5F13F0..0x5F1500 | `0c0c4197a95535386b19d45fb4b94ae2ced4dac4b7a47dfd769b8f357485e244` | 0x1F07F0 / 272 |
| alive reaction selector, byte map 0x4B3F3C, case table 0x4B3F08 | 0x4B3A60..0x4B3F08 | `f7f3ed6661bc1b2601f20b301efc130f6df95bdc49e244da176ab174d5fdb9b1` | 0xB2E60 / 1192 |
| death selector head | 0x4B3FC0..0x4B4060 | `1fae88f73a87187c9f5169e763236ad489c1547025a40123a13dc2b9c8cea2e5` | 0xB33C0 / 160 |
| anim application / event add | InflictDamage 0x73A530..0x73A8D0 | `dae6798d616b27f9d8edcedaaca7be828e2acbbc309d4244f322fad2439d5dff` | 0x339930 / 928 |
| event ctor (+0x28 = 0, +0x2C = 0xBF, +0x30 = 8.0f, +0x34 = 1.0f) | CEventDamage ctor 0x4AD830..0x4AD910 | `649a8afbf125b02bd707857aa04fa993dbdd73e9939ade75d4b7f564345d4705` | 0xACC30 / 224 |
| BlendAnimation(group, id, blend) | 0x4D4610..0x4D47C0 | `ae00b7fa9bfe2978df1c2c89b612a6ddac4abfb8bfd7bc6835075dca19f05e07` | 0xD3A10 / 432 |
| combo anim group + IsComboSet | 0x4ABDA0..0x4ABDF0 | `2ca610864ee9090e372f6645b8795b3109baf222029bcd5c98b202523a361566` | 0xAB1A0 / 80 |
| blood/FX helper (not a fall task) | 0x49EB00..0x49F040 | `dbefd824e6fb3d50e6faa47a007d9e0939d63eca102bd4eeeeed39f3e535e226` | 0x9DF00 / 1344 |
| task-fight lookup (task type 0x3F8) | 0x600F30..0x600F90 | `ad4f370603660338b2a191536a47d7c714ca2feddd2451ff0661929fce4b337f` | 0x200330 / 96 |
| EventHandler head / fall blood | 0x4C0170..0x4C0210; 0x4C0860..0x4C0930 | `5db1f4f0702d73d9a398081a745c6baa4dda662a590c557a00f7169bcab12136`; `a0a3f2f13fe7cf9b518600e741450e64435ecba333e8c8b989b673de2e574348` | 0xBF570 / 160; 0xBFC60 / 208 |
| FightStrike call site of FightHitPed | 0x6244CC..0x6244F7 | `f796a87b49365736307054e578a6d1c642cf566928b873cb2c68d6c6d47aa493` | 0x2238CC / 43 |
| MEGA_PUNCH landpad | 0x406365..0x406370 | `c9a571624168be5ba442bf6d1a64a4ee6aca2a8707a81ea14acac712b3e44c5c` | 0x5765 / 11 |
| gun-path InflictDamage caller | 0x73AFE0..0x73B079 | `d74a42765f501dd449a017da66ab8aa7cf6f36189ccd3c429563d363e7b1eb37` | 0x33A3E0 / 153 |
| naming aids | FightHitVehicle 0x61D0B0..0x61D3F6 `633439a3ec1d9a300277d42eec1269eaca067a064d56905de084305b294397a2`; FightHitObject 0x61D400..0x61D5EF `5c90f1f00135513b8873e728d1a78c3e372a20fd11b76e8834aa1980f727a91f`; _ftol2 0x821B40..0x821BB0 `cfe8cdcf18c69d9dfe3ae04716556159a509c57c0e931146f44e457b6d17b5ec` | | 0x21C4B0, 0x21C800, 0x420F40 |

Other constants read: 0x858B14 (1/32768), 0x858628 (100.0), 0x858CE8 (1.5), 0x85A6E8 (625.0), 0x858FC8 (-5.0), 0x858BA4 (20.0), 0x85901C (-0.05), 0x858C80 (5.0).

**[JUDGEMENT] / not proven**
- Quarter 1/3 chirality unknown (needs a runtime capture or an original unrepacked ped.ifp; front-quarter behaviour unaffected). Anim name mapping (214 = KO_skid_front in file order) is anchored by gta-reversed `AnimationEnums.h`/`AnimAssocDescriptions.h` as a naming aid; the user's ped.ifp is alphabetically repacked, file order != native id order.
- Producers of anim ids 28-31, 0x4B3FC0 beyond head, EventHandler beyond head/fall branch, exact x/y factor chain of the ApplyMoveForce argument: unresolved or low confidence. Recorded deviations: KO shove and hita root-motion have no local seam (kinematic body); one pose slot serves reaction and own swing (latest start wins); remote observers do not see the reaction (OPEN 4); blocked-hit presentation unimplemented (no blocking in our client).
- Corrections to melee-victim-native-2026-10-27: 0x49EB00 is not a fall-task creator; "+0x2A anim id (u16)" wrong; ctor takes no group/id; FightHitPed head "event type 0xCD" is victim task type TASK_SIMPLE_FALL.

**How checked / where it lives**
- Gate `samp-web/scripts/verify-melee-victim-browser.cjs` (extended victim gate, two real clients), attempt6 full PASS: V1 front punch, ledger 100 -> 94, selector ko_skid_front (UNARMED_1 authors no FALL flags), server received-sync 94; V3 chain ledger 94 -> 64, geometry witness heading 0.532 rad; V4 death/respawn at 100; V5 knife chain authored 10/10/25 at weapon 4, ledger 100 -> 55, three server `melee applied ... weapon=4` receipts, ATTACK3 front hit presents hita_3 (animId 221, blend 16). Attempts 1-5, 7-11, 13 failed on harness/geometry issues and were fixed (victim now faces the attacker).
- Tests: 408 affected engine tests; samp-web 691/691; `tsc -b` only the two pre-existing textdraw-test errors. Later relay gates: `verify-melee-animid-browser.cjs`, `verify-melee-reaction-browser.cjs` (OPEN 4, docs melee-animid-2026-10-29). Raw dumps, screenshots, `final-sha256.json` removed in the 2026-11-06 docs cleanup.

## nametag-native-2026-10-29

Read-only evidence pass of 2026-10-29 on SA-MP 0.3.7 (2015 build) `samp.dll`; nothing was executed (`objdump -d -M intel` + python byte reads). Raw excerpts and the address map were removed in the 2026-11-06 docs cleanup; this section keeps what the map held.

### What it establishes
- The server decides nothing per frame. RPC 139 `PlayerInit` sends `SetNameTagDrawDistance` (float, config `game.nametag_draw_radius`, default 70.0), `DisableNameTagLOS` (bit, `!game.use_nametag_los`) and `ShowNameTags` (bit, `game.use_nametags`); per-player toggle is RPC 80 `ShowPlayerNameTagForPlayer`. RPC 32 `PlayerStreamIn` carries no nametag field. The client applies distance cull and LOS every frame, per streamed remote.
- R1 distance cull: remote is skipped when distance (local player to remote ped; vehicle in the state-19 RC case; not camera-to-tag) exceeds the float at settings+0x27. Hard cull, no fade/shrink. R2 LOS: when the byte at settings+0x2F is set, SCM opcode 0x06BD IS_LINE_OF_SIGHT_CLEAR runs from camera position to the tag anchor with flags (1, 0, 0, 1, 0) = solid=1, vehicle=0, actor=0, object=1, fx=0: walls/buildings and server objects block, vehicles and peds do not; blocked only for that frame (no hysteresis evidenced). Flag byte clear = no LOS test at all.
- R3 anchor: state byte `[remote+0x9]` non-zero and `[remote+0xB3]` non-zero; if state == 0x13 and `[remote+4]` non-null and the RC gate 0x100B18B0 is true the anchor is the vehicle matrix position (models 0x1B9, 0x1D0, 0x1D1, 0x252, 0x1F5, 0x234 = 441, 464, 465, 594, 501, 564, the six RC toys); otherwise the ped must be added and the anchor is `GetBonePosition(8, ...)` (bone 8 = jaw). Both draws then raise it: `TagPos.z += 0.2 + 0.0475 x distance`. R4: no draw when `Out.z > 1.0` after `D3DXVec3Project`.
- R5 text `"%s (%d)"` (name + id), player colour (alpha included), Arial default (config "fontface"), size 14 px (screen width < 1024) / 16 (< 1400) / 18 (< 1600) / 20, plus 2 x config "fontsize"; FW_BOLD unless config "fontweight" == 1; constant screen size; `rect.bottom = Out.y`, `rect.top = Out.y + 17 - textHeight`, centred on `Out.x`, `DT_NOCLIP`; shadow = four black draws at +-1 px in 0xFF000000 (1 px 4-direction outline). Name draw skipped when `[remote+0xB]` is non-zero (semantics unresolved). Not the GTA fonts.txd atlas.
- R6 health bar: drawn whenever the tag draws (no "health < 100 only" rule); only early-out `fHealth < 0.0`. Geometry relative to `Out` (px): black border x -20..+21, y +18..+24 (41 x 6) XRGB(0,0,0); background x -19..+19, y +19..+23 (38 x 4) XRGB(75,11,20); fill x -19..right edge, same y, XRGB(185,34,40). Fill right edge = `Out.x + min(health,100) x (1/2.6) - 19`; drains right to left; no segments, no green-to-red thresholds. One quad per element, FVF 0x44, no depth test. Health `[esi+0x1BC]`, armour `[esi+0x1B8]`.
- R7 armour bar only when `fArmor > 0.0`: health assembly shifts down 8 px (8.0 at 0x100D390C), armour bar in the vacated slot, bg XRGB(40,40,40), fill XRGB(200,200,200), same right-edge maths. R8: no alpha fade, colour change or scale change with distance beyond R1 and the R3 anchor rise.
- Anchor height examples quoted by the source: about 0.9 point-blank, about 2.3 at 30 units, about 4.1 at the 70-unit default radius.

### Native evidence
Targets: `gta_sa.exe` SHA-256 `a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26` (1.0 US, not needed for the nametag path); `samp.dll` SHA-256 `7e30f3c9cd99d5e2932410f486e8139affa2dad19bd65ad9c328f6a4071943f7` (MD5 `1d22eaa2605717ddf215f68e861de378`, size 2,199,552, 2015-05-01; the 0.3.7 original build, not the R5-1 build of SA-MP-main, so addresses differ). Image base 0x10000000; `.text` 0x10001000 .. 0x100D2A44, `.rdata` 0x100D3000, `.data` 0x100EC000, all raw = VA - 0x10000000. `.poop0/1/2` sections (0x1021D000+) are obfuscator code, not statically readable; the nametag functions are clean `.text`. The source stores only truncated digests (first/last hex digits) for function ranges; they are copied as written. Digest method: sha256 over `data[VA-0x10000000 : END-0x10000000]`.

| claim | function / VA | SHA-256 (as stored) | note |
|---|---|---|---|
| label pass, per-player loop | 0x10070D40-0x10070FBB | 635 B, `79b4badf…da4bbc180` | R5 decomp name sub_10075330 |
| health-bar pass loop | 0x1006FC30-0x1006FE82 | 594 B, `2a749026…5b18108` | not reconstructed in R5 |
| `CNewPlayerTags::Draw` label | 0x100686C0-0x100689B0 | 753 B, `098381fa…e94c1ab0` | R5 decomp 0x1006CDA0 |
| `CNewPlayerTags::Draw` health/armour | 0x100689C0-0x10068F6D | 1454 B, `6079cc43…728ac41` | |
| RC-vehicle gate (thiscall) | 0x100B18B0-0x100B18FC | 77 B, `e26e35d6…ddf04832` | R5 decomp sub_100B7E00 |
| `GameGetInternalAim` wrapper | 0x10098320 | 6 B, `c4e246b9…0cbcc5` | returns `[0x100F1590]` = gta 0xB6F32C |
| float constant block (.rdata) | 0x100D8200-0x100D8240 | 64 B, `5c6a7c46…6cc92a7` | |
| LOS ScriptCommand descriptor (.data) | 0x100D8348-0x100D8363 | 28 B, `6ea87eb3…0f984c39` | bytes `bd 06` + `ffffffiiiii` |
| health-bar vertex globals (.data) | 0x100F0458-0x100F0547 | 240 B, `9c6d1885…bfa10` | |
| distance compare | 0x10070E0B call 0x1009A7D0; 0x10070E1C `fcomp [edx+0x27]` | - | health pass repeats at 0x1006FD0C |
| LOS flag read | 0x10070ED4 `cmp byte [edx+0x2F]`; pushes 0x10070ED9-0x10070F15; descriptor push 0x100D8348; call 0x100ABCD0; result test 0x10070F36 | - | health pass 0x1006FDC4 |
| global gate byte | settings+0x38 read at 0x10070D60, 0x1006FC50 | - | ShowNameTags |
| z-raise | 0x100686CD-0x10068706, 0x100689C7-0x100689FD | - | |
| behind-camera return | 0x100687DE-0x100687ED, 0x10068ABC-0x10068AC7 | - | `Out.z > 1.0` |
| fill math | 0x10068C2F-0x10068C71; armour 0x10068DD4-0x10068F63 | - | |
| armour compares | 0x10068C7E, 0x10068DB6 | - | `fArmor > 0.0` |
| vitals read | 0x1006FE31-0x1006FE5B | - | `[esi+0x1BC]` health, `[esi+0x1B8]` armour |
| name layout | 0x10068842-0x10068878 | - | |
| name-skip flag | 0x10070F53-0x10070F5B | - | `[remote+0xB]` |
| status glyph (out of scope) | 0x1006889A-0x100689A6 | - | `nonametagstatus` / `/nametagstatus`, `[pNetGame+0x224]` |

Constants (python byte reads; VA / bytes / value):

| VA | bytes | value / use |
|---|---|---|
| 0x100D7958 | `cd cc 4c 3e` | 0.2f, z base offset |
| 0x100D8218 | `5c 8f 42 3d` | 0.0475f, z per-distance |
| 0x100D821C | `4f ec c4 3e` | 0.38461539f = 1/2.6, fill scale |
| 0x100D8224 | `00 00 98 41` | 19.0f, fill right-edge offset |
| 0x100D8228 | `00 00 a8 41` | 21.0f, border right |
| 0x100D822C | `00 00 c0 41` | 24.0f, border bottom |
| 0x100D8230 | `00 00 90 41` | 18.0f, border top |
| 0x100D390C | `00 00 00 41` | 8.0f, armour shift |
| 0x100D3E64 | `00 00 c8 42` | 100.0f, health/armour clamp |
| 0x100D3B24 | `00 00 80 3f` | 1.0f, Out.z clip |
| 0x100D3940 | `00 00 00 00` | 0.0f, `fHealth < 0` / `fArmor > 0` |
| 0x100D8348 | `bd 06` + `ffffffiiiii` | LOS descriptor, opcode 0x06BD |
| 0x100D835C | `'%s (%d)'` | tag text format |

Colour immediates: fill `0xFFB92228` (0x10068B0B), bg `0xFF4B0B14` (0x10068B32), armour fill `0xFFC8C8C8` (0x10068DD4), armour bg `0xFF282828` (0x10068DFF), border written once as XRGB(0,0,0).

Settings struct (`struc_41` inside CNetGame, pointer at `[pNetGame+0x3C5]`; pNetGame global 0x1021A0F8, pNewPlayerTags 0x1021A0B0, buffers 0x1012C90C..0x1012C940 / 0x1012C848): +0x27 float draw distance, +0x2F byte LOS enabled, +0x38 byte nametags enabled. gta_sa.exe addresses used as naming aid only (from repos, not byte-read here): `CPed::GetBonePosition` 0x5E4280, bone 8 = BONE_JAW (std object-space Z +0.7, table 0x8D13A8 index 8), `CWorld::ProcessLineOfSight` 0x56BA00, camera-aim struct 0xB6F32C with `pos1` at +0xC.

### [JUDGEMENT] / not proven
- The RPC 139 handler that writes settings+0x27/+0x2F/+0x38 is inside the obfuscated region: the wire-to-offset mapping is cross-evidenced (loop offsets, R5 struct, open.mp wire struct), not byte-evidenced in this dll.
- Per-player state byte values (17/19/32/33), `[remote+0xB]` override semantics, and whether the vehicle anchor also fires for passengers: R5 decomp only, not traced in this binary.
- Exact on-screen font size rounding (GDI `D3DXCreateFont` height vs browser font-size) needs a pixel comparison.
- Delta-table labels in the original: alpha currently forced opaque is [JUDGEMENT] (keep opaque unless the gate shows otherwise); collider-class mapping for LOS is a [JUDGEMENT] seam (our physics raycast hits vehicles too, native ignores them; the trimesh holds buildings and server objects together); the `fHealth < 0` guard is a dead guard (native value is a sync byte, health >= 0 in practice), "needs-[JUDGEMENT]", do not invent a hide-on-death rule; text-rect-vs-bar-stack placement is a [JUDGEMENT] seam calibrated in the gate (comment in `nametag.ts`).

### How it was checked / where it lives now
Code: `opensa-main/apps/web/src/ui/mp/nametag.ts` (R5-R8 renderer, constants), `opensa-main/packages/game/src/plugins/mp/mp-world.ts`, `mp-connection.ts`, `remote-player.ts`; unit tests `nametag.test.ts`, `mp-world.test.ts`, `mp-connection.test.ts`, `remote-player.test.ts` in the same trees. The original proposed a two-client browser gate (phases: visible-at-range, hidden-behind-wall incl. a vehicle-in-between case, health-bar thresholds); no run is recorded in the dossier and no nametag gate script exists under `samp-web/scripts` (only `public-probe.ts` mentions nametags). Raw `objdump` excerpts and the address map were removed in the 2026-11-06 docs cleanup.

## night-brightness-native-2026-10-30

Read-only evidence pass of 2026-10-30 (`objdump -d -M intel` + python byte reads; nothing executed). Names (CTimeCycle, CGamma, ...) are gta-reversed-master labels; every address was re-read in the binaries. Labels in the original: [B] byte-pinned, [R] read from gta-reversed only, [U] unevidenced. Raw dumps (per-function `.txt`, `gate-reference.json`, timecyc comparison) were removed in the 2026-11-06 docs cleanup; the reference numbers are kept below.

### What it establishes
- N1 [B] game clock: `CClock::Update` 0x52CF10 advances minutes when CTimer ms minus last tick exceeds `[0xB7015C]`; `CClock::Initialise(1000)` (`push 0x3E8; call 0x52CD90` at 0x5BA363, again 0x53BDF0) so 1 game minute = 1000 ms, one game day = 24 real minutes. Seconds (u16 at 0xB70150) are recomputed inside the same function.
- N2 [B] SA-MP freezes the clock: `CGame::ToggleThePassingOfTime` 0x1009C0F0 writes `0xC3` (ret) over the original `0x56` at gta_sa 0x52CF10 and keeps the flag in `[game+0x5D]` (1 running, 0 frozen); `CGame::EnableClock` 0x1009CA00 calls it and blanks/restores the HUD format string at 0x859A6C. RPC 30 handler 0x1000C5C0 reads one byte and calls `EnableClock`; session reset 0x1000A230 calls `EnableClock(0)`. Result: default frozen and hidden; RPC 30 {1} runs at 1 min/s; RPC 30 {0} freezes again.
- N3 [B] RPC 29 (handler 0x1000C4E0) reads hour, minute and calls `CGame::SetWorldTime` 0x1009C0A0 (writes `[0xB70153]` hour, `[0xB70152]` minute, runs script command `set_current_time`, descriptor 0x100DA16C). Other call sites: console `/set_time` (0-23 / 0-59) and game-start default `SetWorldTime(12, 0)` at 0x1009A017.
- N4 [B] weather: RPC 152 handler 0x1000C430 calls `CGame::SetWorldWeather` 0x1009C130: always writes `ForcedWeatherType` `[0xC81318]`; only when time is not passing (`[game+0x5D]==0`, default) also writes `[0xC8131C]` and `[0xC81320]`, i.e. instant, no blend. With the clock on, `CWeather::Update` 0x72B850 uses `InterpolationValue = (sec/60 + min)/60` and at the hour wrap does `Old = New; New = Forced` (if `Forced >= 0`): change lands at the next game hour.
- N5 timecyc blend: `CTimeCycle::CalcColoursForPoint` 0x5603D0; keyframe hours are the bytes `00 05 06 07 0c 13 14 16 18` at 0x8CDECC (0,5,6,7,12,19,20,22,24), `t = (h - k0)/(k1 - k0)`, `h` clamped to 23.999.
- N6 [B] day/night vertex balance (what `hour-window.test.ts` pins): `UpdateDayNightBalanceParam` 0x5D7F80 and `GetDayNightBalance` 0x6FAB30 with constants 0x859E2C = 360, 0x86BE9C = 420, 0x86BE98 = 1200, 0x86BE94 = 1260 (minutes, incl. `seconds/60`): `<06:00 -> 1`, `06:00-07:00 -> (420-m)/60`, `07:00-20:00 -> 0`, `20:00-21:00 -> 1-(1260-m)/60`, `>=21:00 -> 1`. Stored in `[0x8D12C0]`. Dusk is 20-21 (the engine at that time used 19-20), dawn 06-07 matches.
- N7-N10: dynamic-object light `SetLightsWithTimeOfDayColour` 0x7354E0 and `SetLightColoursForPedsCarsAndObjects` 0x735D90 (three distinct brightness-added globals 0xB79E38/34/30); N8 ambient brightness pref `[0xBA6784]` (slider 0-384; `<256 -> ambient *= b/256*0.8+0.2`; `>=256` lifts the max channel by `((b-256)/128+1)` then `+0.06*(f-1)`; default 256 neutral, set by `mov [esi+0x3C], 0x100; CGamma::SetGamma(0.5f, 1)` at 0x573B77); N9 `CGamma::SetGamma` 0x747200: `level = gamma*0.7`, `power = 1 - level + 0.2`, `ramp[i] = ((i+1)/256)^power * 65535`, `SetBrightness(b)` passes `b/512` (callers 0x5734E1/0x576D68/0x576EEC/0x57CBFF multiply by 0.001953125 at 0x863A44); default b=256 gives level 0.35, power 0.85; N10 `CPostEffects::ColourFilter` 0x703650: two additive full-screen quads (SRCBLEND=SRCALPHA(5), DESTBLEND=ONE(2)) from timecyc RGB1/alpha1 and RGB2/alpha2.
- Related findings: the game reads only `TIMECYC.DAT` (string at 0x86A778, referenced at 0x5BBADA; the exe has no `timecyc_24h` string); the engine prefers `data/timecyc_24h.dat`. Night means over hours 21..5, 21 weathers (vanilla vs 24h file): amb luma 21.8 vs 34.2 (ratio 1.57), skytop 29.1 vs 19.1 (0.66), ambobj 165.9 vs 165.1; day keyframes identical in 60 of 63 cells.

### Native evidence
Targets: `gta_sa.exe` `a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26` (file offset = VA - 0x401000 + 0x400 in `.text`; `.rdata` 0x858000 raw 0x456800; `.data` 0x8A4000 raw 0x4A1C00); `samp.dll` `7e30f3c9cd99d5e2932410f486e8139affa2dad19bd65ad9c328f6a4071943f7` (raw = VA - 0x10000000); `data/timecyc.dat` (40,037 B) `0efce1a3d36aac22bf5276f65f7a8aa411ce34bdcbe5128cef4c800f82d5754b`; `data/timecyc_24h.dat` (95,347 B) `64f8e72a435345442fa43247dbff139d2d7ace5f161c9e9332cacfb52ecc1fad`; `timecycp.dat` (40,520 B) `34989779a9868a0e54f64edb2b5813d65eabe18f1ecf01bcbb9188a5a6964584`. Digest = SHA-256 over raw bytes of [start, end).

| function | VA range | bytes | SHA-256 |
|---|---|---|---|
| CClock::Initialise | 0x52CD90-0x52CDD2 | 66 | `d297eb4d2331bff94ddaca50b6036e5861dd25b5d220bbd2e627f59e020a122f` |
| CClock::Update | 0x52CF10-0x52D020 | 272 | `b078fb2111c0a3285aaf2d33f044b7874f2428e72398221c48188a4be0c50204` |
| CColourSet::CColourSet(timeId,weatherId) | 0x55F4B0-0x55F823 | 883 | `7125ba81f5e0fcc31db0da5e1620d4cdc6bf46ab82b272dc814d9160cc528da0` |
| CColourSet::Interpolate | 0x55F870-0x55FEBA | 1610 | `6884be86d0ced8cc988188c5a17d1a852df55af3dab8af81df52fdb6dfbe63fc` |
| CTimeCycle::GetAmbient{Red,Green,Blue,Red_Obj,Green_Obj,Blue_Obj} | 0x560330-0x560387 | 87 | `970669116bd956a62c18674e2eb8b488db28651a93ab3fc8dcb5cba74473b752` |
| CTimeCycle::CalcColoursForPoint | 0x5603D0-0x5616D2 | 4866 | `4b927f8b55e4dd1b0d9b617612107bd435f6aab7d28207cbc489ab28666b7131` |
| CTimeCycle::Update | 0x561760-0x5617BA | 90 | `da763499daa2f6d0950b932b6125bb296cafd03e887c2310811c212a9565aba8` |
| CTimeCycle::Initialise (reads TIMECYC.DAT) | 0x5BBAC0-0x5BC518 | 2648 | `5989a62b3ea1973a49c7497844b74faf826aa81e533fa5df3977e34b2aafa412` |
| CCustomBuildingRenderer::UpdateDayNightBalanceParam | 0x5D7F80-0x5D8049 | 201 | `b62ca806339bdc1db332b22af22d5f8ad034e2c5236ff36c51202ca3dbf10dfb` |
| GetDayNightBalance | 0x6FAB30-0x6FABE1 | 177 | `aeaf93a48beda2eb04ad2d8d757118f5ca8976a794799d85c00a9dfbcc94daee` |
| SetLightsWithTimeOfDayColour | 0x7354E0-0x7357DD | 765 | `c7de30da64ad4f4b704c289f442dc4d9f678a6c338424bfbbef77ca541a8baa1` |
| SetLightColoursForPedsCarsAndObjects | 0x735D90-0x735E3B | 171 | `0ce2117dae9228334c860e0cdcfa4060b8fb27bb04730214024bb5d7cc0a20a9` |
| CPostEffects::ColourFilter | 0x703650-0x7037BF | 367 | `799cfe45585f670139655f2c5b303ad9ac13b8881e5902db91368121a0cd3efe` |
| CGamma::SetGamma | 0x747200-0x7472FC | 252 | `0c48d604d020dd92d46543c403822c2fd14bc85ccb66457f9241ce3d715038c3` |
| CWeather::ForceWeatherNow | 0x72A4F0-0x72A508 | 24 | `4447c8e3b8b5d2d4183215447ff60fe16b4eeeb88df4f00511396c5ba0d188e2` |
| excerpt: CWeather::Update head | 0x72B850-0x72B96E | 286 | `83e57472c3109f12934aae1bb97adcb28c056020785431814b7708104c5a90e4` |
| excerpt: prefs reset brightness=0x100 + SetGamma(0.5f, 1) | 0x573B77-0x573BA6 | 47 | `4e835605d18f238896dc05cc4e3af11bfbba3658b1d8cfc82288cfb36587c531` |
| excerpt: CalcColoursForPoint brightness block | 0x561468-0x56157F | 279 | `f2ee079314875a3310cbada1977b08f159c9740b012822e059e2dd9b2bafd370` |
| excerpt: CClock::Initialise call site | 0x5BA35E-0x5BA368 | 10 | `a40598bb414f07c75927ebb510fabde36345cd44547a1051b0473fd2356f4bd2` |
| samp.dll CGame::SetWorldTime | 0x1009C0A0-0x1009C0C5 | 37 | `34c29c1bc450ca479c373f1ff97251aad62e023584ee8407f587c59bffd2cc93` |
| samp.dll CGame::GetWorldTime | 0x1009C0D0-0x1009C0EA | 26 | `9efaf0c1cedae12866e8fa2ee8014107877a0fea8946fde3729db6dd933a6aa3` |
| samp.dll CGame::ToggleThePassingOfTime | 0x1009C0F0-0x1009C12E | 62 | `6e2a6b51904fcddf1b4bebbb97eb5a35cb98117d1da23285d292bcb0f9e9e729` |
| samp.dll CGame::SetWorldWeather | 0x1009C130-0x1009C14D | 29 | `b0bba20552e761149863d0dd5832548db00326727469a33a4cf70103d219bd35` |
| samp.dll CGame::EnableClock | 0x1009CA00-0x1009CABB | 187 | `49540c7a87aadf56c575982fe79758d62fac88da26146fd4662bd5ded11aa3b9` |
| samp.dll RPC 152 SetPlayerWeather handler | 0x1000C430-0x1000C4D8 | 168 | `c8a942665f1373412fc4d1a079fd9ddbb40948c37e3461a5941568973cdeade3` |
| samp.dll RPC 29 SetPlayerTime handler | 0x1000C4E0-0x1000C5B3 | 211 | `d08b5be38b49a9352a43d82489e850afd7d424bdad9f425eeff603000b4464e7` |
| samp.dll RPC 30 TogglePlayerClock handler | 0x1000C5C0-0x1000C69A | 218 | `fe40177bbc49b0220523b1e0a9c191f4b0a1f27b3ca1a55fea7796db204c2ffd` |

RPC id variables (.rdata dword reads): 0x100D3BD4 = 30 -> 0x1000C5C0; 0x100D3BD8 = 29 -> 0x1000C4E0; 0x100D3BDC = 152 -> 0x1000C430; 0x100D3BEC = 94 -> handler in obfuscated `.poop*` (0x10014540 jmp 0x10229c87), unreadable; 0x100D3C10 = 139 -> 0x1000D710 (PlayerInit, calls no CGame time function directly). Call sites: `SetWorldTime` 0x1000C55F (RPC 29), 0x10065331 (console), 0x1009A017 (default 12:00), plus one obfuscated hit 0x10296FC6; `SetWorldWeather` 0x1000C4AA (RPC 152), 0x100652A5 (console `/set_weather`), 7 obfuscated hits; `EnableClock` 0x1000A230, 0x1000C625 (RPC 30), 3 obfuscated hits; `GetWorldTime` 0x1000C66C.

Constants and variables (gta_sa.exe): 0x8CDECC `000506070c13141618`; 0x8CDED8 `1e1e1e323c3c3223`; 0x859044 `8988883c` (1/60); 0x859E2C `0000b443` (360.0); 0x86BE9C `0000d243` (420.0); 0x86BE98 `00009644` (1200.0); 0x86BE94 `00809d44` (1260.0); 0x858FB4 `00008043` (256.0); 0x858B88 `0000003c` (0.0078125, 1/128); 0x859AA0 `0000803b` (0.00390625, 1/256); 0x858C98 `cdcc4c3f` (0.8); 0x858CC4 `cdcc4c3e` (0.2); 0x859934 `8fc2753d` (0.06); 0x858CB0 `3333333f` (0.7); 0x874B00 `00000000e0ffef40` (65535.0 double). Variables: 0xB70150 seconds, 0xB70152 minutes, 0xB70153 hours, 0xB70158 last clock tick, 0xB7015C ms per game minute, 0xB7CB84 CTimer ms, 0xBA6784 `m_PrefsBrightness`, 0xC92134 CGamma instance, 0x8D12C0 `m_fDNBalanceParam`, 0xC8130C `InterpolationValue`, 0xC81318 `ForcedWeatherType`, 0xC8131C `NewWeatherType`, 0xC81320 `OldWeatherType`, 0x8D4B5C `CCoronas::LightsMult`. Format string at 0x86A6D8 is the 52-field timecyc layout; the user's `timecyc.dat` rows carry 51 tokens.

Reference values from `gate-reference.json`. The file now lives at `opensa-main/packages/game/src/time/native-day-night-reference.json`, and `hour-window.test.ts` compares `NATIVE_DN_BALANCE` against it (no silent skip any more); the values are also copied here:
- `native_day_night_balance` (hour: balance): 0: 1.0, 3: 1.0, 5.5: 1.0, 6: 1.0, 6.5: 0.5, 7: 0.0, 12: 0.0, 19: 0.0, 19.5: 0.0, 20: 0.0, 20.5: 0.5, 21: 1.0, 22: 1.0, 23: 1.0.
- `engine_current_clockNightFactor_litFade_6_7_19_20` differed only at 19: 0.0, 19.5: 0.5, 20: 1.0, 20.5: 1.0 (old engine window 19-20).
- `gamma_ramp`: default_brightness 256, level 0.35, power 0.85; output for input 0.02 / 0.05 / 0.1 / 0.2 / 0.35 / 0.5 / 0.75 = 0.0417 / 0.0833 / 0.1455 / 0.258 / 0.4122 / 0.5566 / 0.7839.

### [JUDGEMENT] / not proven
- [U] RPC 94 / PlayerInit hour effect on the clock in this build (handler obfuscated); weather ids >= 23 (arrays are `[hour][23]`, no clamp seen); colour-filter numeric scale (alpha `*2` wrap; needs `CTimeCycle::Initialise` 0x5BBAC0 and `CPostEffects::Render` 0x7046E0); `CustomPipeRenderCB` 0x5D6480 prelit scale; radiosity 0x702080; sun-vector arc (0x560A67, not byte-verified); dynamic-object surface lighting (`GetLightingFromCol` not pinned); vanilla directional multiplier (column absent in the user's `timecyc.dat`).
- [JUDGEMENT] D8: keep curated `timecyc_24h.dat` vs vanilla parity (the `timecyc_24h.dat` author is inferred, not proven). [JUDGEMENT] D14: whether to apply the `x^0.85` ramp (needs the user's brightness slider value and display mode; `gta_sa.set` was not in the tree). D6 (weather at hour boundary with clock on) and D7 (id >= 23) are "needs-[JUDGEMENT]".
- The engine's net darkness vs native was not derivable statically; the original says decide by gate G2 numbers, not by reading.
- Stale note recorded: a memory file claimed `convertTo24h(timecyc.dat)` equals `timecyc_24h.dat` byte for byte; measured 60/63 day keyframes equal, night rows differ.

### How it was checked / where it lives now
Evidence pass only; the original recommends "slice A" (SA-MP clock policy: freeze on connect, RPC 30 sets 1.0 s per game minute, instant weather while frozen) and designs gates G0-G3 (clock semantics, night-level screenshots, dusk window); the dossier records no browser run and no lighting gate script was found under `samp-web/scripts`. Native dusk window constants and the balance table live in `opensa-main/packages/game/src/time/hour-window.ts` and are tested in `hour-window.test.ts`; its reference-file test returns silently when this evidence folder is absent, so after the 2026-11-06 deletion the table above is the surviving reference. Raw dumps were removed in the 2026-11-06 docs cleanup.

## native-fonts-2026-10-23

Read-only research on 2026-10-23 plus the un-wired prototype module `opensa-main/packages/game/src/textdraws/native-font.ts`. Run artefacts (screenshots, logs, raw proof.json) were already removed on 2026-11-05; atlas PNGs, tools, proof PNGs and `after/` copies were removed in the 2026-11-06 docs cleanup.

### What it establishes
- The install's `models/fonts.txd` holds only two textures: `font2` (1024x1024, DXT3, 1 mip; style 0 GOTHIC and style 2 MENU sub-font 2, FONTS.DAT table 0) and `font1` (512x512, DXT3, 1 mip; style 1 SUBTITLES and style 3 PRICEDOWN sub-font 1, table 1). Glyph channel = alpha. Atlas: 16 columns x 12.8 rows, cell = `width/16` x `width/12.8` (font2 64x80, font1 32x40); quad 32 x 20 units; pen advance = FONTS.DAT width of the slot; slot = `byte - 0x20` for plain fonts, sub-fonts via `FindSubFontCharacter` (letters share slots 155-180, digits 144-153).
- Slots 0x60-0x8F (bytes 0x80-0xAF) hold 48 Cyrillic glyphs (the code's `EXTENDED_CYRILLIC` string: Cyrillic letters WITHOUT a Latin look-alike, plus В Т М Н twice); western accented letters are not in the atlas. Letters Cyrillic shares with Latin (`А Е К О Р С У Х а е к о р с у х`) have no glyph of their own and use the Latin glyph. Sub-font map: byte 0x97 -> slot 181 (б), 0xAD/0xAE -> 204 (Н), 0xAF -> 205 (М). Latin A-Z a-z 0-9 exist at ASCII slots in both atlases; MENU and PRICEDOWN are caps only.
- This is not the 1C Russian font and not CP1251 (CP1251 Cyrillic at 0xC0-0xFF goes to slot 0 / width 0 in the stock engine: `GetCharacterSize` `> 155 -> 0`); SA-MP text arrives as Unicode, so the renderer encodes per character (ASCII identity, Cyrillic table position 0x80+i or Latin look-alike, accented Latin to base letter, anything else not drawable -> web-font path).
- FONTS.DAT does not describe this atlas everywhere (slots 96-143 and 181-205 carry western accent widths; font1 Pricedown letters/digits wider than their widths, 23 of 26 letters). Three advance modes: `'dat'` (engine-faithful), `'ink-cyrillic'` (default; Cyrillic slots use measured ink, ink right edge + 2 units, Latin slots average 1.3-2.1) and `'ink-all'` (also never narrower than ink in MENU/PRICEDOWN; used for Pricedown / HUD money fonts).
- Bug finding (cited by `font-metrics.test.ts` as section 4): `findSubFontCharacter` returned `letterId - 128` for digits (letterId 16..25), negative in JS where C `uint8` wraps to 144..153, so every MENU (2) / PRICEDOWN (3) digit measured 0 wide (`0=0 5=0 9=0`). Fix: `(letterId - 128) & 0xff`. Second: Pricedown `!` (slot 208) reads `m_spaceValue` (10 in both tables) and 209 reads `m_unpropValue`, because `tFontData` is `{m_propValues[208]; m_spaceValue; m_unpropValue}`; `0xFE` -> 0 (slot 222) stays correct.

### Native evidence
Mostly file reads of the install, no VAs. Digests as stored in the source (the two install files appear only truncated):

| claim | file | SHA-256 | note |
|---|---|---|---|
| fonts atlas source | `GTA San Andreas/models/fonts.txd` | `5fbed579...b6ec6b0` | 1,311,016 bytes, dated 2017-04-01 (every other model file 2005) |
| widths table | `data/fonts.dat` | `0b6ecb44...c913c` | 2005, stock western file; `font-metrics.ts` is a verbatim copy |
| font1 alpha dump | `atlases/font1-alpha.png` | `0e53a79f1bf1db16c11d57d88625b95dd88334eccf263711e233c2daaa072a30` | removed |
| font1 slot sheet | `atlases/font1-slots.png` | `567e0555b33133dbacc77cc7aae57c1d97ac74ee9550bba4a0844b67c61608c8` | removed |
| font2 alpha dump | `atlases/font2-alpha.png` | `5b13689ef0d5eacda773e74c73375d7a114fb9d94712cda0a4f20e1615962f40` | removed |
| font2 slot sheet | `atlases/font2-slots.png` | `25954e373b5539c680d5239b8ec65d4718ae72ec5dc92a18cc26fdaa9bd927f7` | removed |
| digit-bug probe | `tools/font-metrics-digit-probe.ts` | `6399030740299239296ff1b6404c97ada4ed0aef4ce52def2000e64e4a8150d7` | probe printed `charAdvanceUnits` for `0 5 9 A $ !` in styles 0-3 |

Layout read from the atlas pictures: slots 0x00-0x5F ASCII (slot 0 a bold `!` duplicate; 0x3F `_` and some font2 cells 0x03, 0x3B, 0x40, 0x5D-0x5F blank); 0x90-0xCF digits and a second Latin/Cyrillic set (sub-font digits 0x90-0x99, `A-Z` 0x9B-0xB4, Cyrillic 0xB5-0xCD, `.` at 0xCF in font1). Code-side numbers pinned in `font-metrics.test.ts`: `charAdvanceUnits('0', 2, true, 0)` 27 (table 0 slot 144), `'1'` 16, `'9'` 27, `'0', 3` 20, `'1', 3` 18, `'!', 3` 10.

### [JUDGEMENT] / not proven
- Advance `ink-cyrillic` rule (ink right edge + 2 units) is labelled JUDGEMENT; whether the user's real game shows the same overlap is unknown (a matching `fonts.dat` would remove the need).
- Shadow = one copy at (+s,+s), outline = 8 copies at edge radius, both in drop colour: JUDGEMENT (outline/shadow passes are `plugin::Call`s, not in the reversed tree; only proportions come from `CFont`, where `GetCharacterSize` adds the outline to each advance).
- Origin of the pack (2017 file, Beats logo glyph at `]`, Pricedown/Subtitles art squared Bank-Gothic-like, open.mp names styles 1/3 Aharoni Bold / Pricedown) is recollection, not proven. Accented Latin (CP1252 `é ü ñ ç ß`), CJK and emoji are not in the atlas (base-letter fallback only).
- Known artefacts: stray pixels in a few Pricedown digit cells (`4`, `8`, atlas bleed), Pricedown `'` sits high.

### How it was checked / where it lives now
At the time: Node render from the real atlases (`tools/render-proof.ts`, 4 fonts x Latin/outline/yellow/Cyrillic, three advance modes), `native-font.test.ts` 55 synthetic-atlas tests, `native-font-install.test.ts` 6 tests on the real files, `npx tsc --noEmit -p tsconfig.json` clean, `npx vitest run packages/game/src/textdraws` 25 files, 430 tests pass. Browser verification was NOT done in the original. Code now lives in `opensa-main/packages/game/src/textdraws/` (`native-font.ts`, `native-text-render.ts` lazy renderer loading `models/fonts.txd`, `font-metrics.ts` and its test); the `samp-web/scripts/verify-native-text-browser.cjs` and `verify-native-gametext-browser.cjs` gate scripts exist but are not referenced by the dossier. Scale mapping for textdraws: `scaleX = LetterSize.x`, `scaleY = LetterSize.y / 2`, `pxPerUnitX/Y = viewport / (640, 448)`. Raw dumps/screenshots were removed in the 2026-11-06 docs cleanup.

## held-parachute-2026-10-30

Evidence plus bounded slice of 2026-10-30, from the user's `gta_sa.exe` / `samp.dll` (nothing executed) and the SA-MP vendor script source. Screenshots, logs and raw proof.json were removed on 2026-11-05; the extracts, evidence JSON, pin script and browser gate script were removed in the 2026-11-06 docs cleanup.

### What it establishes
- Pack = weapon object (type 46, model 371 `gun_para`): `RenderWeaponPedsForPC` (0x732F30) draws it for every ped with a weapon object, bone `type == 0x2E ? SPINE1 : R_HAND`, then `RwMatrixTranslate(0.1,-0.15,0)` and `RwMatrixRotate(Y, +90)`, both PRECONCAT: Three `bone(3) * T(0.1,-0.15,0) * Ry(+pi/2)` (sign re-derived from helper 0x7F1D00). No animation, task, free-fall or deployed test in that function or in the `CPed::Render` weapon tail (0x5E780F-0x5E787C), so pack lifetime = "weapon 46 is the active weapon". Pack stays drawn on the ground, in free-fall and under the open canopy; hidden seated/entering (engine removes the model, samp.dll unarms 46 before entry), dead, spectating, swimming.
- Canopy = separate object (model 3131 `PARACHUTE`, DFF `parachute`, TXD `paracx`, object clips `PARA_*_O` in `parachute.ifp`). Remote: `ApplyAnimation` 0x100A9070 maps the sync animation id to `"LIB:NAME"` (table `id*36 + 0x100F158C`, 1812 ids) and for library `PARACHUTE` calls `ApplyParachuteAnim` 0x100A7EE0, acting only while the ped's current weapon is 46 (opcode 0x0470, `cmp al,0x2E`): `PARA_OPEN` creates the canopy (0x100A7D90: opcode 0x0107 model 0xC3B, 0x069B attach, 0x0750 hidden, 0x08D2 scale 0, `PARA_OPEN_O` 1000, then visible) and plays sound 1039; `PARA_DECEL`, `PARA_FLOAT`, `PARA_STEERR`, `PARA_STEERL` ensure the canopy and set `PARA_*_O` (loop, lockF 1); `PARA_LAND_WATER` sets `PARA_LAND_WATER_O` (lockF 0). Canopy dies when the weapon is no longer 46 (0x100A7D00, tail-called at 0x1001166B) or on remote state 0x13 (0x10013678); it touches only the canopy object (`[ped+0x2B9]`), never the weapon object.
- Vendor script `PLAYER_PARACHUTE` (excerpt of `main.txt` lines 18463-19262, cited by `parachute.ts` for `PARACHUTE_MOTION`): canopy created hidden and attached, `armed_weapon_to 46` at free-fall start (`FREEFALL_STAGE 1`, `PED:FALL_SKYDIVE` then `PARACHUTE:FALL_SKYDIVE*`); `PLCHUTE_406` free-fall entry tests `-10.0 > $1509` (vertical velocity) while in air; open: `scale_model 0.0` then `PARA_OPEN_O` 1000.0, scale `elapsed/500.0` until 500 ms (`PLCHUTE_3184`), then `scale_model 1.0`; landing roll when `-4.0 > $1509` (`PLCHUTE_5108`); `remove_weapon 46` and canopy destroy only in cleanup. The motion globals `$1500` (canopy forward), `$1501` (float vz), `$1503` (decel vz), `$1504` (free-fall vz cap), `$1505` (free-fall boost) are set in `SA-MP-main/scm/main.txt` lines 1224-1229 (outside the excerpt; their values are in the `parachute.ts` comments).
- Wire: parachute is not a special action. Observable state = weapon byte 46 + AnimationID. Ids (1-based wire ids): 958 `PARACHUTE:FALL_SKYDIVE`, 959 `_ACCEL`, 960 `_DIE`, 961 `_L`, 962 `_R`, 963 `PARA_DECEL`, 964 `_O`, 965 `PARA_FLOAT`, 966 `_O`, 967 `PARA_LAND`, 968 `_O`, 969 `PARA_LAND_WATER`, 970 `_O`, 971 `PARA_OPEN`, 972 `_O`, 973-975 `PARA_RIP_*`, 976 `PARA_STEERL`, 977 `_O`, 978 `PARA_STEERR`, 979 `_O`; 1134 `PED:FALL_SKYDIVE`; 1132 `PED:FALL_GLIDE`; 638 `GOGGLES:GOGGLES_PUT_ON`. Free-fall = {958-962, 1134}; deployed = latest id in {971, 963, 965, 976, 978, 969}. open.mp `player_impl.hpp:1091-1109` removes weapon 46 on `SetPlayerPos` for ids 958-962 or 1134. Receiving samp.dll 0x10012F9F-0x10013000 arms `weaponByte & 0x3F` (`SetArmedWeapon`, else `GiveWeapon(..., 9999)` and arm again), applies animation at 0x1001304A-0x10013060.
- Both sides drop weapon 46 before a vehicle: 0x10006DF5, 0x100A6B8C, 0x100A6D19, 0x1009EAAF, 0x100A787C call `SetArmedWeapon(0)` when the current weapon is 46.
- Goggles (44 NIGHTVISION / 45 INFRARED): native local only (`CTaskSimplePlayerOnFoot` 0x6861BC-0x686254 starts `CTaskComplexUseGoggles` ctor 0x634EF0 when weapon type in (0x2B, 0x2D] and fire just pressed; `PutOnGoggles` 0x5E3AE0 sets `m_DontPlaceInHand` (`[slot+0x15] = 1`); `TakeOffGoggles` 0x5E6010 reverses). No wire field; put on and off use the same animation. samp.dll `StartGoggles`/`StopGoggles` (0x100AA730 / 0x100AA7E0, flag `[this+0x2E6]`) have no references in `.text`, `.rdata` or `.data`. Weapon.dat puts 44, 45, 46 all in slot 11.
- Implemented (`opensa-main/packages/game/src/weapons/`): `HELD_NON_FIREARMS` = all 29 weapon.dat non-firearm rows incl. 46 (model 371), `HELD_SPINE_WEAPON_ID = 46`, `HELD_WEAPON_MODELS` = 14 + 29 = 43; `heldWeaponAttachment(weaponId, hand)` puts weapon 46 on SAMP bone 1 (HAnim 3) with `T(0.1,-0.15,0) * Ry(+pi/2)`; goggles stay on R_HAND with identity.

### Native evidence
Targets: `gta_sa.exe` `a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26` (exe raw = VA - 0x400C00); `samp.dll` `7e30f3c9cd99d5e2932410f486e8139affa2dad19bd65ad9c328f6a4071943f7` (`.text` raw = VA - 0x10000000; `.rdata` raw = VA - 0x100D3000 + 0xD3000; `.data` raw = VA - 0x100EC000 + 0xEC000); `samp.saa` (SAA2 encrypted, not decoded) `596895c61a70f558a9ad6b9b44cb5c9ac4b374e95ee2266ac9c88585898f8ae7`; vendor script `main.txt` `f15ec0bb9ffd4f754b7f3ba46d78e3368b090e9e5e2f41eaf161eec4d03ee5bc`, `main.scm` `2d76209e77d27a8f6dcc754a1e9c21016c3a7fd7a1be11bfc654c083ec94af3b`, `script.img` `845b2e526447af09d022e4298f818b0fa90d97425ab67db747045b0c4d47fc9b`; `script.img` entry `player_parachute.scm` (offset 106496, 6144 B) `7febabe1bbc6f92a78db643719673093244302835e03779d5b538f4b847ec2c9`; excerpt `main.txt` lines 18463-19262 `0f1717f401631cad7dd0ca18459403963aaf38bf1b26b3f2646364a16db58d7b`. The pin script `pin-parachute-evidence.py` regenerated these digests (`python3 -I evidence/pin-parachute-evidence.py > evidence/parachute-evidence.json`; both removed).

| claim | function / VA range | bytes | SHA-256 |
|---|---|---|---|
| pack draw, bone + T * Ry | exe `RenderWeaponPedsForPC` 0x732f30-0x733152 (binding 0x732FC1-0x733065) | 546 | `6c48efd701ba2052267de4c614ca1d41363bfa261e8f8a0249e1435acb36337a` |
| exe `CPedIntelligence::GetUsingParachute` | 0x6011b0-0x601227 | 119 | `39087110283531f677134bbb061a3e4bdc1cdbce5c7f13065d93ad45cc4839f8` |
| exe `CPed::PutOnGoggles` | 0x5e3ae0-0x5e3b5c | 124 | `22a8e1d029916cebd21abc869851609f56fbb43a91d99121d80b2dda6d501807` |
| exe `CPed::TakeOffGoggles` | 0x5e6010-0x5e6078 | 104 | `0687bb72600470848ee6d09bd06efb6e52fbc0d74fc53dd874a590ee2343ed3c` |
| exe `CTaskComplexUseGoggles::CreateNextSubTask` | 0x634f40-0x634f82 | 66 | `7825c08713399e988c68ec5e7fd88a86dde6e96e8388c1ae07f7e3ff378d2ea9` |
| exe on-foot goggles branch | 0x6861bc-0x686254 | 152 | `6a8ced4f0f9757ff6829aa175c76621c18f6189725930a8b4a6024426faf885f` |
| dll `ApplyAnimation` (id to `LIB:NAME`, parachute hook) | 0x100a9070-0x100a91f5 | 389 | `44041e24cf8879e8ce5a0b723507fafa133c6fc90c382ea86d3f0b579a3186f1` |
| dll `ApplyParachuteAnim` (only while weapon == 46) | 0x100a7ee0-0x100a811b | 571 | `9553dc8c7f448d0e0361cb19d100906264bf99c72b53348c76b1cd7547eb1c5d` |
| dll `CreateParachuteObject` (model 0xC3B, scale 0, `PARA_OPEN_O`) | 0x100a7d90-0x100a7ed7 | 327 | `c48cd57485f066e4da5fc13eb280bb4e3309978011dd079ebe5a3bf1cf257af6` |
| dll `DestroyParachuteIfNotArmed` | 0x100a7d00-0x100a7d83 | 131 | `d75c617fb2c4d111d61c84135bdb2a5523e0d94a7209003afea7f466450f5eb8` |
| dll `DestroyParachuteObject` | 0x100a7ca0-0x100a7cfa | 90 | `803bbf0672f9de7d5957b1e2b9a3a999dec2f3fde380a13ce07f8255256ed276` |
| dll remote special-action tail (cleanup tail-jump 0x1001166B) | 0x10011624-0x10011670 | 76 | `29c01242b3995319db347d38b5946e8a2f9fdd8e9b0590ea8b8af723ebac6720` |
| dll remote on-foot update (weapon byte & 0x3F; sync anim) | 0x10012f9f-0x100130b2 | 275 | `dceb3579e54106f4e3dd910218d075d5b2c6d3f863cc6e7b4e15f34252e1b2ac` |
| dll remote state 0x13 path (DestroyParachuteObject call) | 0x10013620-0x1001367d | 93 | `b308ff9032fdd2c323d6668ed283f5d5ad0360e8ef7315dadeb0cf9b7c2cd73f` |
| dll local enter-vehicle key unarm 46 | 0x10006df3-0x10006e09 | 22 | `4bb4ef30dcc433cc6e5688aeeefd266fad7adda4b295d18cf5d06a20d76265d8` |
| dll unarm 46 (put/enter vehicle) | 0x100a6d08-0x100a6d28 | 32 | `a6d7a424d377248296f9316783fb8d3b32517d9b10f826db36823a7967e1f015` |
| dll unarm 46 (vehicle weapon re-apply) | 0x100a7850-0x100a788e | 62 | `9a4fcdc576117156083186ebd4c4f7004df07ca8d3fc188c23b2963db5f691d8` |
| dll `StartGoggles` (unreferenced in .text) | 0x100aa730-0x100aa7db | 171 | `639926b1f18ca430e4300ec42bb2eec4a7638af5b7a3b5581e6cb0d3864470e7` |
| dll `StopGoggles` (unreferenced in .text) | 0x100aa7e0-0x100aa81d | 61 | `48e0cc2dc4ceee1115e9ed03d3ae08152ae203fdb25d1be1e1f2953ba2802909` |
| dll animation id to `LIB:NAME` string (id*36 + 0x100F158C, id 1..0x714) | 0x10098870-0x10098892 | 34 | `3ba74212b8ae218f221c721789a619ef3772108a162d007baa07902b8f3d9ee3` |

samp.dll script-opcode descriptors (VA, opcode, format): `get_armed_weapon` 0x100da934 0x0470 `iv`; `create_object` 0x100da984 0x0107 `ifffv`; `attach_object_to_actor` 0x100dab00 0x069B `iiffffff`; `set_object_visibility` 0x100dab14 0x0750 `ii`; `scale_model` 0x100dab50 0x08D2 `if`; `set_object_animation` 0x100daaec 0x075A `issfii`; `detach_object` 0x100dab3c 0x0682 `ifffi`; `destroy_object_with_fade` 0x100dab28 0x09A2 `i`; `destroy_object` 0x100dabb4 0x0108 `i`; `play_sound_at` 0x100da998 0x018C `fffi`.

Sources after the slice (`source-after-SHA256SUMS.txt`): `held-weapon-models.ts` `0e1105d6f42b0da33326b68515422f250fda1d57b0629738d80f2f27ec04002c`; `held-weapon-models.test.ts` `0742e0fe0e2434b0fb7ba4bc70a7980a891d2e7cf5a6b87c2555e335e7166262`; `held-weapon-presentation.ts` `e9355b0900bc2e19e33afba787748f8811384f19d057982e2971ebb81d3e68ae`; `held-weapon-presentation.test.ts` `0af58fed7b6070aaa424d0dfc2c36a43b90ee1986683627606cb825aff37e0b3`; `non-firearm-weapons.test.ts` `32c636e25e80d239f9eff7466fedb5ec39f64de9004616e0ed95f0212e8d1423` (point-in-time hashes of the 2026-10-30 versions).

### [JUDGEMENT] / not proven
- [JUDGEMENT] P3 (pack never hidden by free-fall/deployed) is established by absence: the renderer, vendor script and every samp.dll canopy function read touch no weapon object; samp.dll's obfuscated `.poop*` sections were not decoded (none of the pinned functions jumps into them); the wire carries no "deployed" bit beyond the animation id. `samp.saa` not decoded, vendor script used as reference (the dll canopy code corroborates model, clips, weapon-46 gating).
- [JUDGEMENT] goggles worn state is unobservable remote state (by absence): nothing observable drives `StartGoggles`/`StopGoggles` for remote peds (whether obfuscated code reaches them is unknown); a remote never runs `CTaskComplexUseGoggles`, so the goggles weapon model stays in the hand, which is what the client draws; local goggles toggling not implemented; no code change.
- [JUDGEMENT] `scripted`/`special` rig sources keep hiding every held non-firearm incl. the pack (native has no animation gate).
- Whether the pack's authored orientation sits right on the back was to be shown by gate phase A. OPEN: canopy object and `_O` clips (P6), local parachute control and sending ids 958-979 (P8), goggles worn toggle, effects (molotov flame, spray, flamethrower), hide-after-throw.

### How it was checked / where it lives now
Gate script `samp-web/docs/held-parachute-2026-10-30/browser/verify-held-parachute-browser.cjs` lived inside this dossier (two clients, fixture commands `/heldview`, `/resetw`, `/erwep 46 1`, `/armed 46`, `/fallproof 100`, `/kill`; takes `/tmp/samp-overnight.lock`; run with `ENGINE_PROOF_OUTPUT_DIR=/tmp/held-parachute-gate`); it is deleted with the folder. Accepted run (2026-10-30, attempt 2): exit 0, `completed: true`, no page errors/drift, owned teardown; phase A pack on the back for remote + local, model 371 `status: ready`, bone 3 (SPINE1), matrix = `SPINE1·T(0.1,-0.15,0)·Ry(+90°)`; phase B 46 -> fists -> knife -> 46 reloads; phase C 26 airborne frames with pack still bound to SPINE1 (rig source `locomotion`; claim rests on data, not the screenshot); phase D death hides the pack. Attempt 1 failed because `/fallproof` teleports its caller to (2536,-1692,~114 m) while the observer stayed at spawn (out of stream range). Not exercised (fixture cannot produce them): open canopy and PARA_* poses. Unit verification 2026-10-30: `npx tsc -b` clean; `npx vitest run packages/game apps/web` 4161 pass (only the 4 known `gta-sa-world.adapter.integration` ENOENT cases fail); touched suites 66/66; samp-web `npm test` 725/725. Code: `opensa-main/packages/game/src/weapons/held-weapon-models.ts`, `held-weapon-presentation.ts` and `opensa-main/packages/game/src/character/parachute.ts`. Raw dumps/extracts were removed in the 2026-11-06 docs cleanup.

## weapon-effects-evidence-2026-10-30

Labels: **[EXE]** read in the user's `gta_sa.exe` (objdump/byte reads, nothing executed), **[SRC]** gta-reversed, **[DATA]** user's data files, **[INF]** inference, **[OPEN]** not evidenced. Raw file offset = VA - 0x400C00 (.text), per `pin-native-ranges.py`.

### 1. What it establishes
- Molotov flame, flamethrower, extinguisher, spray can, camera flash, teargas smoke all go through the FxSystem engine (`CreateFxSystem` = 0x4A9BE0); systems are data in `effects.fxp`, names are hard-coded exe strings; no separate particle code.
- Molotov flame (weapon 18) is created when the molotov MODEL is created (arming), not when fired: `CPed::AddWeaponModel` block needs pedType 0/1, weapon type 0x12, model 0x158; `StopWeaponEffect` (0x73B360) skips MOLOTOV; removed by `CPed::RemoveWeaponModel` 0x5E3990. Code gates it on the held-model gate.
- Flamethrower 37 / spray 41 / extinguisher 42: `CWeapon::DoWeaponEffect` (0x73E690) with `CreateMatFromVec(origin, dir)` (0x49E950), killed by `StopWeaponEffect` whenever not firing. Camera flash 43: `CWeapon::TakePhotograph` (0x73C1F0) creates `camflash` at ped matrix x (0, 0, 0.6) then `PlayAndKill`, unconditional on a non-null firing point.
- weapon.dat fire offsets: flamethrower (0.98, 0, 0.40), spray (0.20, 0, -0.10), extinguisher (0.45, 0.10, 0.15). Flags: flamethrower `30238` (hex), extinguisher `0038`, spray `0431`, camera `4`, teargas projectile `100`. Authored EMDIR of the three area systems = (0, 1, 0), agreeing with `CreateMatFromVec` putting the shot direction on the matrix up axis.
- Remote observers see only weapon id + fire bit (`Keys & 4`) in on-foot sync (207), aim in 203, instant-hit in 206, RPC 79 (vec, type u32, radius). NO projectile sync exists in 0.3.7/open.mp, so thrown grenade/molotov/teargas clouds stay undrawn "by evidence, not by omission". Vanilla remote fires on fake ammo (`GiveWeapon(w, 9999)`).
- `CWeapon::FireAreaEffect` creates a `CShotInfo` (call 0x739c30 at 0x73eb20) then the FX (0x73e690 at 0x73eb4d). Reversed source: the four optional AREA_EFFECT columns are speed, radius, lifespan (ms), spread. Native `Fire` clears `delayNextShot` at 0x742768.

### 2. Native evidence
| Claim | Function / VA | SHA-256 | Note |
|---|---|---|---|
| exe | `gta_sa.exe` | `a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26` | ranges below are raw bytes of it |
| effects.fxp | `models/effects.fxp` | `23000555e825e31f92aac477eacd11e9e87cbb525504862433a8f5e879d08eb4` | 82 systems have `FILENAME:`; file's count line says 109 |
| effectsPC.txd | `models/effectsPC.txd` | `a2f11535f09e…` (truncated in source) | sprites present |
| weapon.dat | `data/weapon.dat` | `033b3db45a00464fd95cb28870c97b45b0712f0ac53f3e8c586c88aaa0a420f8` | |
| FX name per type | `CWeapon::DoWeaponEffect` 0x73e690-0x73e7f0 (352 bytes) | `d6e3788e1e85818e599baff7b1d0f53b3168c96a12985ad839232ab364c691e5` | 0x25 -> string 0x872C50 flamethrower, 0x29 -> 0x872C44 spraycan, 0x2A -> 0x872C34 extinguisher; handle at `CWeapon+0x18` |
| camflash | `CWeapon::TakePhotograph` head 0x73c1f0-0x73c240 (80 bytes) | `f72af6e378dbdb161db91e655b79d8207199b9e3bbdf32c2d66fe8a339e004a7` | string 0x872c24, xref 0x73c203; `PlayAndKill` 0x4AA3D0; camera-mode check 0x73C22A |
| teargasAD | `CProjectileInfo::AddProjectile` (0x737C80) branch 0x7386a7-0x7386e0 (57 bytes) | `ed79233cf8f9ad636cafc7b76e22770c91062e6fdae63d3983ed8e558fb214b6` | type 0x11; string 0x872bf0, xref 0x7386bb, `call 0x4A9BE0` then `0x4AA2F0` |
| molotov_flame in hand | `CPed::AddWeaponModel` 0x5E5ED0, range 0x5e5f10-0x5e6010 (256 bytes) | `71555480dcc56d2a0a0b5cb54b146063d2e1382fa69135de99dde8474ff8f6b3` | block 0x5E5F61-0x5E6005; string 0x85aa44, xref 0x5E5FBE; R_HAND matrix + `SetLocalParticles(true)`; slot handle `+0x18`; removal 0x5E39B7-0x5E39C9 |
| FireAreaEffect | [0x73e800, 0x73ec40) | `af4fa40d16bc2809fe6c9bf85ded6a95fc70cb463c2721e539f11823d9cce58e` | range end is an evidence boundary, not a function-length claim |
| CShotInfo::AddShot | [0x739c30, 0x739de0) (432 bytes) | `3e96de6e6b70619d8435adbe1ccabce168128a4e5cd859322960e3c43c545180` | stores radius, uses spread/speed |
| CWeapon::Fire | [0x742300, 0x742a00) (1792 bytes) | `470d9e3fed496b2f0d6966d55ef98285bea4e3fdd9881b46c44ee2dbdd3125d5` | |
| weapon.dat loader | [0x5be670, 0x5bf750) (4320 bytes) | `16ebff95dd97098c8cf4f8d197a21dba1baae56965134273107220a081ab6c40` | initialises missing optional fields to zero |
| FX-name xrefs | `fx-name-xrefs.txt` | - | explosion_small 0x736ce0, 0x73719c; explosion_molotov 0x736df6; explosion_medium 0x736f5e; explosion_large 0x736fcd, 0x737115; explosion_tiny 0x737234; explosion_fuel_car 0x737aaa; gunflash 0x5e5f2a, 0x4a0f2e; teargas 0x4aad29 (audio key only); `DoFxAudio` table 0x4AAC90; `ProcessPlayerWeapon` 0x6859A0 |

Authored parameters (effects.fxp): molotov_flame PLAYMODE 2 cull 15, rate 50, life 0.5; flamethrower PLAYMODE 2 cull 25, 4 prims (`heathaze` skipped), rate 20 each; spraycan PLAYMODE 2 cull 15, rate 70, life 0.8; extinguisher PLAYMODE 2 cull 20, rate ramp 0 to 20 / 0 to 50; camflash PLAYMODE 0 cull 60 LENGTH 0.1; teargasAD PLAYMODE 1 cull 150 LENGTH 5. Explosion type -> system ([SRC] `Explosion.cpp:227-362`): 0/2/3/11 small, 1 molotov, 4/5 medium, 6/7/10 large, 12 tiny.

### 3. [JUDGEMENT] / not proven
- PLAYMODE meaning is [INF] from authored use. Remote `CPlayerPed` hitting the player-only molotov block is [INF].
- Roll about the fire direction is arbitrary [JUDGEMENT]; authored cone look needs a screenshot calibration [OPEN]. Loop phase = 0.5 s chunk cadence, not authored LENGTH; `StopWeaponEffect` rendered as "stop emitting, live particles die out".
- Local presentation of 37/41/42/43 (2026-11-03) is a **[JUDGEMENT]** approximation: no ammo use, firing pose, fire/choking/extinguishing, photograph or damage. `areaEffect` is kept only for rows with four complete finite nonnegative columns; rejecting incomplete rows is **[JUDGEMENT]**. Data preparation only.
- [OPEN]: bullet-sync shootable ids, FX audio, creeping fire, choking damage, firearm `gunflash`/`gunsmoke`, thrown-projectile smoke.

### 4. How it was checked / where it lives now
Code: `opensa-main/packages/game/src/effects/weapon-fire-rules.ts`, `weapon-attached-fx.ts` (+ tests), `apps/web/src/ui/canvas-host.tsx`. Unit gates 2026-11-01: effects 56/56, weapons 443/443; weapon-info 54/54. Browser gate `docs/weapon-effects-evidence-2026-10-30/browser/verify-weapon-fx-browser.cjs` PASS 2026-11-02 (flamethrower: spawned 1, active 1, particles 110, chunks 11; spray: spawned 2, active 1, particles 70; extinguisher: spawned 3, active 1, particles 70; camera `cameraFlash().count` 0 to 1; molotov: spawned 1, active 1, particles 50); local variant `verify-local-weapon-fx-browser.cjs` passed on attempt 3 (2026-11-03). Playwright mouse events do not reach game input: the gate synthesizes canvas PointerEvents. Raw dumps, `.bin` range copies and screenshots were removed in the 2026-11-06 docs cleanup; re-pin by hashing the raw exe bytes of the ranges above.

## explosions-sound-2026-10-30

Labels: **[EXE]**, **[SRC]** gta-reversed, **[REF]** `reference-samp-source` (SA-MP 0.3.7 R5 client reconstruction), **[JUDGEMENT]**, **[OPEN]**.

### 1. What it establishes
- RPC 79: [REF] `ScrCreateExplosionTransfer` reads X Y Z (floats), type (int), Radius (float) and runs script command `{0x0948, "fffii"}`; [EXE] handler 0x4774DA collects 5 parameters and calls `CExplosion::AddExplosion(victim 0, creator 0, type, pos, lifetime 0, usesSound 1, cameraShake = parameter 5, invisible 0)`. **The wire "radius" is the native camera-shake argument, not a size**; no radius-to-scale rule.
- Type -> FX / sound / native damage radius (AddExplosion switch, 0x736A50): 0 explosion_small / yes / 9; 1 explosion_molotov / -36 dB, no FX and no sound when the ground point is under water / 6; 2,3 small / yes / 10; 4,5 explosion_medium (+ explosion_fuel_car sparks) / yes / 9; 6,7 explosion_large / yes / 25; 8 MINE and 9 OBJECT none / yes / 10; 10 explosion_large / yes / 10; 11 small / yes / 3; 12 explosion_tiny / yes / 3; any other type: no FX, silent.
- Camera shake (code cites it): strength `(1 - dist/100)*shake*0.35`, force clamped to <= 2, decays 0.28/s; per frame three random nibbles `(n-7)*force*0.1` added to the camera position in `CCamera::Process`. A shake added before the camera's follow-lerp is eaten by it.
- Light flash ([SRC] `CPointLights::AddLight` every other frame): radius 20 pale yellow for GRENADE/ROCKET/AIRCRAFT/MINE/OBJECT, radius 15 orange for CAR/QUICK_CAR/BOAT, for 0.75 s / 4.25 s / 3 s. Ground decal: `AddPermanentShadow(SHADOW_DEFAULT, gpShadowHeliTex, pos, 8 m, intensity 200, 30 s)`.
- Particle budget (fxp keys in seconds; rate falls to 0 at 0.1 s): total particles / longest life: small 72 / 3.3 s; medium 74 / 3.3 s; large 99 / 4.3 s; molotov 74 / 3.3 s; tiny 27 / 1.3 s; camflash 6 / 0.2 s. Step ([SRC]): `vel += force(age)*dt; vel *= friction(age)^(dt*50); pos += vel*dt`.
- `PlayerPlaySound`: 0/1 nothing; 2..999 streamed music (not served); 1000..1999 script `0x018C play_sound` -> `ProcessMissionAudioEvent` (0x4ECCF0); >= 2000 SCRIPT pak (bank `147 + (id-2000)/200`, sample `(id-2000)%200`; not served). `SERVER_SOUNDS` 14 -> 25 ids, only ids with exe evidence AND a served bank.

### 2. Native evidence
| Claim | Function / VA | SHA-256 | Note |
|---|---|---|---|
| exe | `gta_sa.exe` | `a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26` | no per-range hashes in this dossier |
| samp.dll | `samp.dll` (code virtualized in `.poop0/1/2`, not disassembled) | `7e30f3c9cd99d5e2932410f486e8139affa2dad19bd65ad9c328f6a4071943f7` | |
| effects.fxp | `models/effects.fxp` | `23000555e825…` (prefix in source) | full value in weapon-effects above |
| script 0x0948 | [0x4774DA .. 0x477545]; table 0x8A6168 entry 23 -> 0x4762D0, jump table 0x477C0C | - | params [0xA43C78..0xA43C88]; type [A43C84], shake [A43C88] |
| CamShake | `CCamera::CamShake` [0x50A9F0 .. 0x50AB00] | - | ecx+0x5C = m_nCamShakeStart, ecx+0x12C = m_fCamShakeForce; `fmul dword ptr [0x858f9c]` at listing address 50aae1 (0.35 per README) |
| per-frame shake | `CCamera::Process` [0x52C7CE .. 0x52C8B6] | - | adds to [esi+0x9A4/0x9A8/0x9AC]; 0x863280 = 0.0002800000074785203 (decay per ms), 0x858b1c = 0.10000000149011612, 0x858ca0 = 2.0 (max), 0x858b50 = 0.0 (min) |
| sound walk | compare tree, range 0x4eccf0-0x4eea00 | - | handler kinds: FRONTEND 0x506EA0, RESIDENT 0x4EC550, MISSION BANK 0x4EC6D0, ambience 0x4D6D50, weapon 0x506F40; HOODLUM push-thunk value = 143 |

New sound ids (`play-sound-handlers.txt` handler call tail -> README mapping): 1009 BONNET_DENT and 1148 MAGNET_VEHICLE_COLLISION (`Resident['eax', '0x27', '0x2']`) -> `rand(20..28)` of GENRL COLLISIONS bank 39; 1130 PUNCH_PED (`'0x3a', '0x8f', '0x5'` + `'0x28', '143', '0x5'`) -> WEAPONS bank 143, 58 KNUCKLE + 40 BOX_FACE1 layered; 1131 (`'0x21', '0x27', '0x2'` + `'0x32', '0x27', '0x2'`) -> COLLISIONS 33; 1133 (`Frontend 0x2e`) -> frontend 46 -> FRONTEND_GAME 9; 1134 (`Frontend 0x10`) -> frontend 16 -> WEAPONS 28 SPRAY_PAINT; 1135 (`'0x22', '0x8f', '0x5'`, +5 dB) -> WEAPONS 34; 1136 (`'0x52', '143', '0x5'`, -3 dB) -> WEAPONS 82 (bank 143 via the obfuscated push thunk, evaluated from the file image); 1141 (`'0x41', '0x27', '0x2'`) -> crash 20..28 + SOLID_METAL 65; 1149 (`Frontend 0x2b`) -> frontend 43 -> FRONTEND_GAME 18; 1150 (`Frontend 0x7`) -> frontend 7 -> FRONTEND_GAME 16. The walk also confirms 13 earlier ids (e.g. 1056 -> frontend 44, 1057 -> 45, 1058 -> 43, 1083/1084/1085 -> 1/2/4, 1052/1054 -> 40, 1053/1055 -> 14). Silent/unplayable: mission-bank ids, ids with start offset (1027, 1095, 1100/1101, 1145), `if (physical)` ids 1132/1157/1144, bare returns (1002 1003 1004 1005 1099 1146), ambience ids 1062, 1068, 1076, 1097, 1142, 1181.

### 3. [JUDGEMENT] / not proven
- 5th script slot has format `i` but the call site passes a float (varargs double; callee reads the low 32 bits, shake 0.0 for "round" floats) - [REF]/[OPEN]; shipped R1 DLL is virtualized and unverifiable, so the code reads the wire value as the shake argument directly.
- Sim seams: emission volume = ball of `emsize.radius` plus min/max box; cone = uniform solid angle between `emangle.min/max` around `emdir` (default +Z, max 15 degrees); wind and sprite rotation not simulated.
- [OPEN]: ground decal, creeping fires, fuel sparks, molotov-under-water rule, per-type explosion sample (`CAEExplosionAudioEntity` unrecovered), wire-radius conversion inside samp.dll, types 0..11 live (fixture only has `/boom` = type 12), frontend sample choices from reversed `AddAudioEvent` (untested upstream), which ids servers send, https mixed-content path (unit-proven only). Native damage/throw is deliberately not implemented. Light flash and camera shake were unimplemented when written; code now cites section 1 (`effects/camera-shake.ts`, `explosion-flash.ts`, `canvas-host.tsx`).

### 4. How it was checked / where it lives now
Code: `opensa-main/packages/game/src/plugins/mp/explosion-rules.ts`, `server-sounds.ts`, `audio-stream-diagnostics.ts`, `adapters/gta-sa-one-shot-fx*.ts`, `effects/camera-shake.ts`. Units 72 (rules 13, sim 15, one-shot 10, sounds 18, streams 16); `vitest run packages/game apps/web` 4234 passed, 4 failed (known ENOENT); samp-web 725/725. Gate `docs/explosions-sound-2026-10-30/browser/verify-explosions-sound-browser.cjs` accepted 2026-10-30: `/boom` (type 12) 27 particles, FX at the server position, sample bank 52 sound 0; 1130 plays bank 143 sounds 58+40; 1059, 1062, 1132, 2000, 4203, 17802 silent; `/stream %s` -> `rejected`; dead `http://127.0.0.1:9` -> `error`. Raw exe listings, handler walk, sim counts and screenshots were removed in the 2026-11-06 docs cleanup; regenerate with objdump over the VA ranges and the compare-tree walk of 0x4eccf0-0x4eea00.

## aircraft-quads-2026-10-30

Legend: **exe** = read-only `objdump -d -M intel` of `gta_sa.exe` (HOODLUM-unpacked v1.0, image base 0x400000, never executed), **reversed** = gta-reversed, **data** = user's handling.cfg / vehicles.ide / gta3.img, **[JUDGEMENT]** = labelled seam. Units: 1 frame = 1/50 s, `GAME_GRAVITY` 0.008 (0x863984). File offset = VA - 0x400C00 for every .text range below.

### 1. What it establishes
- Quad (vehicles.ide 471, `QUADBIKE`) is a four-wheel raycast automobile: `CQuadBike::CQuadBike` calls `CAutomobile::Constructor` (0x6B0A90), vtable 0x871AE8, bike handling pointer `+0x988`, subtype `+0x594` = 2; `+0x590` stays 0.
- Quad lean (code cites Q6/Q9/s10): `LeanFwd += (-padUpDown/128 - LeanFwd)*dt*0.2` (0x858CC4, 0x858B88), clamp +-1. `ProcessAI` (local player only): contact lean `Force*LeanFwd*min(0.1,|v|)`, airborne `LeanFwd*0.0015`, airborne steer `turnMass*0.0015*steer`, rider `LeanAngle = d^dt*LeanAngle - FullAnimLean*steer/lock*(1 - d^dt)`. Offsets: `LeanFwd` `[this+0x99C]`, brake `[+0x4A0]`, handbrake bit 0x20 of `[+0x428]`, contact wheels `[+0x960]`, turn mass `[+0x90]`. **Two corrections to gta-reversed**: air-steer levers are `com + forward` (handbrake) / `com + up` (otherwise); second branch runs when `CPad::GetAccelerate() == 0` (0x6CE961). The exe wins.
- `CQuadBike::ProcessControl` damping (local quad; `bDoQuadDamping` 0x8D3450 = 1; `vecQuadResistance` (0.995, 0.995, 1.0) at 0x8D3458): `fx = A/(1 + K*wx^2)`, `fy = 0.995/(1 + wy^2)`. A/K: normal 0.995/0.5; wheelie (fronts off, rear touching, `fwd.z > 0`) `0.995 - min(0.07, |wheelieAng - fwd.z|*0.25)`/0.995; fronts off otherwise 0.995/0.995; stoppie (both rear timers == 1.0, `fwd.z < 0`) `0.995*(0.9 + min(0.1, |stoppieAng - fwd.z|*0.3))`/0.995. Constants 0x858CA8/0x858C84 (0x6CDD82..0x6CDDAD), 0x858C20/0x858B1C/0x858C24 (0x6CDDF3..0x6CDE1E), block 0x871ABC..0x871ACC; handling angles are sines in memory (0x6F5290); stoppie `== 1.0` fires only when a whole native frame elapses per step.
- Quad uses automobile damage/fire code: vtable 0x871AE8 (file offset 0x4702E8) vs CAutomobile 0x871120 (0x46F920): 59 of 71 slots identical, the 12 differing are the quad overrides; `VehicleDamage` slot 56 (0x6A7650), `BlowUpCar` slots 41/42 (0x6B3780 / 0x6B3BB0) shared; `InflictDamage` 0x6D7C90 test at 0x6D81B6 is `m_nVehicleType == 0`; `ProcessCarOnFireAndExplode` 0x6A7090 singles out subtypes 3/4 (0x6A70F9 / 0x6A7114).
- Quad has ONE tandem passenger seat: `ped_backseat` (0, -0.667, 0.391), `ped_frontseat` (0, -0.353, 0.393); flags 0x281300 carry TANDEM_SEATS 0x200; `GetMaximumNumberOfPassengersFromNumberOfDoors` 0x4C89B0 -> 1; clips `quad_ride`, `quad_geton_lhs`, `quad_getoff_lhs`, `QUAD_passenger`, `QUAD_driveby_*` in `quad.ifp`.
- `CVehicle::FlyingControl` (0x6D85F0) is the whole flight model (6 call sites; gravity not inside). Literals: 0.008, 7.76 (0x871F88), -9999.99 (0x871F8C), 3.5 (0x871F98), caps 1.5 m/frame and 0.2 rad/frame, ceilings 800 / 500 / 950 / 1500. Models: 1 RC plane, 2 RC heli, 3 plane, 6 heli. Heli: rotor thrust `(accel*Thrust + 0.45 - thrustAxisSpd*ThrustFallOff)*mass*0.008`, hover `(0.5 - vz)*mass*0.008`.
- Heli input (`ProcessControlInputs`, keyboard path 0x6C4A4E-0x6C4B4F): `[+0x998] = (GetAccelerate - GetBrake)/255` collective; `[+0x990] = GetSteeringUpDown/128` pitch; `[+0x994] = -GetSteeringLeftRight/128` roll (clamped, NOT smoothed); `[+0x98C] = GetLookRight` (0/1), -1 on `GetLookLeft` (rudder). `ProcessFlyingCarStuff` calls `FlyingControl(6, [+0x98C], [+0x990], [+0x994], [+0x998])` gated by rotor speed > 0.15 and (< 4 contact wheels or collective > 0 or any |move| >= 0.02). Rotor `[+0x84C]` +0.001/frame (RC 465/501 +0.003) while < 0.22, no dt factor, decay `0.00055*dt` (0x8717AC, 0x8717B0, 0x858CDC, 0x859CD8, 0x858FCC, 0x858B38). `ApplyAirResistance`: `move *= (1 - |move|*airRes)^dt`, `turn *= 0.99`. Rudder key bits LOOK_RIGHT 64 / LOOK_LEFT 256.
- Plane: steer smoothing 0.2, accel `[+0x994]`, Hydra nozzle `[+0x86C]` range 0..5000 (0x8D33C4), switch limit 3000 (0x8D33C8); gear toggles on right-stick click only with all four suspension ratios == 1.0, `m_LandingGearAngle` `[+0x9CC]` rate 0.02/frame; `m_fPropSpeed` min 0.05 / std 0.18 / max 0.34 / roc 0.01 (0x8D33CC-0x8D33D8). Local HYDRA 520 with nozzle >= 3000 uses model 6 with the HUNTER's flying row (accel x0.25, 0x8D341C); RCBARON 464 -> 1; others -> 3. Only gear bit and Hydra nozzle (u32) are on the wire.
- Trailers/trains (not implemented): `ScanForTowLink` 0x6CF030 scans 10 m for tow bar within XY < 0.4 (0x8D3470), |dz| < 1.0 (0x8D3474); `TRAILER_TOWED_MINRATIO` 0.9 (0x8D346C); plain cars cannot hitch (`GetTowBarPos` 0x6AF250).

### 2. Native evidence
Exe SHA-256 `a559aa772fd136379155efa71f00c47aad34bbfeae6196b0fe1047d0645cbd26`; hashes are over raw bytes of the VA range.
| Function | VA range | SHA-256 |
|---|---|---|
| `CQuadBike::CQuadBike` ctor | [0x6ce370 .. 0x6ce460) | `e05b672ab980382604bb60b71d1152d2516144064eef4c2afb6b216473b4c08b` |
| `CQuadBike::ProcessControl` (not reversed) | [0x6cdcc0 .. 0x6ce011) | `fef39181570534356cf313c64a4ac2b0cf62c930794890c586b7a4a1e54d58c1` |
| `CQuadBike::ProcessControlInputs` | [0x6ce020 .. 0x6ce270) | `c1bc8b6bdaaa18e104d193d7818dc12ce6645e531efd178a9a5be039f12c5118` |
| `CQuadBike::ProcessAI` | [0x6ce460 .. 0x6cead0) | `5bd526880eb41a7edcba2bdd970fda5b7ea89e8d41d291afe9a66d1fa1eb60d4` |
| data bDoQuadDamping / vecQuadResistance | [0x8d3450 .. 0x8d3464) | `c0cb32d7a837ddaf1c866ecd90053dbeb1f534f8468e34281415fec4a4248c49` |
| data (0.995, 0.5, 1.0, 1.0) | [0x871abc .. 0x871acc) | `814d66938b34ce02488bee4e43924b44ffd3577eea3bbbe8bca7fe842b477cad` |
| vtables quad 0x871AE8 / automobile 0x871120 | - | `fd557ab1...2041d` / `e155e34f...88313e` (truncated in source) |
| `CVehicle::FlyingControl` (ret 0x14 @0x6DAEE1) | [0x6d85f0 .. 0x6daef0) | `4defe0705e84f23bde502c778320d30b3242dc97b2f5c1187c1c6fd828c74525` |
| `CVehicle::HeightAboveCeiling` | [0x6d2600 .. 0x6d2700) | `d2fe8d05374f29f1aff1ffe5c566898bc227bc77c02843d3ab108d4fdbdd0aeb` |
| `CHeli::ProcessControlInputs` (not reversed) | [0x6c4830 .. 0x6c4e60) | `1f13562ae73efb6863a95f6d21a3c8a2535f0797bdf6d87813c87d5f415b8f1c` |
| `CHeli::ProcessFlyingCarStuff` (FlyingControl call 0x6C4F82-0x6C5018) | [0x6c4e60 .. 0x6c5420) | `ca7e983e91fccf05e678cf5fde444892a30f58ecea5c70daf33ee037fe2c4c4e` |
| `CHeli::PreRender` (section 3 says not decoded, section 8 says constants decoded) | [0x6c5420 .. 0x6c58e0) | `b972cda13b7c5102b5cadfcd708b1dc2d7abb6c10c08707b57aa410db39f136e` |
| `CPhysical::ApplyAirResistance` | [0x544c40 .. 0x544d50) | `3e58eb2a8b101df27d8525b2b094c4e7fa1c871e017c386729e26d0c7b9747df` |
| `CPlane::ProcessControlInputs` (gear 0x6CB2F4-0x6CB4F3) | [0x6cadd0 .. 0x6cb7c0) | `94cf9ba3f9a23164642cc4da98ea5fd5e6cf0b0dc922d31003bfb42337a49a85` |
| `CPlane::ProcessFlyingCarStuff` (calls 0x6CC352 / 0x6CC44C / 0x6CC47B) | [0x6cb7c0 .. 0x6cc4b0) | `c72eedd9405d39955ab7460734a0c01f3db27fbcb9f900495362a0092644dde8` |
| `CPlane::SetGearUp / SetGearDown` | [0x6cac20 .. 0x6cacb0) | `ba32f94c6ecf978816418e18d2e2420cbbe5e44bd0c3f9c62b658cac18e944d8` |
| `CPlane::ProcessControl` | [0x6c9260 .. 0x6c94a0) | `77e46238999941ccbf982da9f3f101f9ba77f421db5e2d0ac8fbc110ad81e772` |
| `CPlane::PreRender` | [0x6c94a0 .. 0x6cab70) | `817179cba5544cc64d1f9c50a9b63a0b6c17a2ec930dffc043d8aa8546564ae4` |
| data CPlane statics | [0x8d33bc .. 0x8d33e4) | `1b79974afa65fc6580295f342993c9069ef5e673001c2838adb3bb19997b1b11` |
| `CTrailer::ScanForTowLink` | [0x6cf030 .. 0x6cf1a0) | `6bbf93862f3dbc9c676337e8d9e4500cc9ab66cbc31501df9304946c6af2ad75` |
| `CTrailer::GetTowHitchPos` / `GetTowBarPos` | [0x6ceea0 .. 0x6cefb0) / [0x6cfd60 .. 0x6cfdf0) | `2c9bea334aa654562b861f03ee5d9ed416ecb7e2c80babe44116b1923d024204` / `ce5c2adcee0d63a72d4205c4f447daaa81418227759cb0abe4c4ca7edade504f` |
| `BreakTowLink` / `SetTowLink` / `CTrailer::ProcessControl` | [0x6cefb0 .. 0x6cf030) / [0x6cfdf0 .. 0x6cffd0) / [0x6ced20 .. 0x6cee50) | `839fbae754ad65c1558197f1e98cd7b7a4f033e213efaac68f5fd96d4dff5b62` / `65eed84d706ac493123e342e77a8f283c3c29310045e75c78ec56d088e4c8ff3` / `d33565ddbaf989902524ccbd3983d40f4cb18f75ab626413ba7be84add671448` |
| `CAutomobile` tow fns / `CAutomobile::SetTowLink` | [0x6af1d0 .. 0x6af2f0) / [0x6b4410 .. 0x6b45e0) | `d5f1c9a554e848e261114839dc3d272085580e6a9bfbf15927a97604e3e88cc4` / `90d0eaa90b62ad1a819aed816c8b8149e6892e5ed1fe55904d005fab2f1949db` |
| data trailer constants | [0x8d346c .. 0x8d3478) | `be7df4f708e40e02542bc2b302a86e1a4771cfb666c5cbfd52d87a07b93143bd` |
| `CTrain::SetTrainSpeed/SetTrainCruiseSpeed` / `CTrain::ProcessControl` | [0x6f5e20 .. 0x6f5e70) / [0x6f86a0 .. 0x6f8a00) | `5f6705d40481e357bbabf83aa881382d58ca4921d78070ca4460dc11b8976b3f` / `81dcd89701dc03a989a3af75a81f8a4e377f5e99ebf2e997a5f495ba7dd755a0` |

### 3. [JUDGEMENT] / not proven
- Quad: J1 brake calibration (car budget would give about 67 m/s2; final `QUAD_BRAKE_FACTOR` 0.75 -> 6.0 m/s2 from native 8.0, browser-tuned); J5 held-lean pitch cap `QUAD_LEAN_PITCH_CAP` 0.5 rad (native relies on 20 m/s2 gravity, this world 9.81; back lean flipped the quad); J6 brakePedal from keyboard S; J7 rider timeout 0.25 s; J8 airborne = zero contact wheels (native: four ratios == 1.0). Lean ANIMATION (`CBike::ProcessRiderAnims`) not decoded; drive-by clips not wired. Residual: one-sample rear-unground at peak brake decel.
- Aircraft: gravity scale 20/9.81 on aircraft bodies; wind omitted; rotor spin-up dt-scaled (native has no dt factor); resting gate uses grounded-ness not `numContactWheels >= 4`; exit only when landed; remote rotor spin inferred from driver-sync freshness (not on the wire). Damage-degraded plane input not decoded; no heli damage/search-light/cargo hook/Hunter weapons/RC helis.
- Trailer hitching (dummy name behind `DUMMY_TRAILER_ATTACH` is an evidence gap) and trains are plan only.

### 4. How it was checked / where it lives now
Code: `opensa-main/packages/game/src/vehicle/{quad-lean,vehicle-controls,heli-flight-model,flying-handling,aircraft-visual-rules,aircraft-sync-fields}.ts`, `physics/{quad-dynamics,heli-dynamics}.ts`, `plugins/mp/vehicle-combat.ts`. Gates in `docs/aircraft-quads-2026-10-30/browser/` (`verify-quad-browser.cjs`, `verify-heli-browser.cjs`, `verify-quad-leftovers-browser.cjs`, `--mute-audio`). Quad accepted (attempt 7, 2026-10-30): S 3.6 -> -1.0 m/s along the old direction, copy travel 16.1 m within 0.01 m. Heli accepted: Maverick 487, gate 0.15 crossed at 2.4 s, climb about 23 m, copy within 0.09 m over 29.5 m. Quad leftovers tune 1 accepted: back-lean nose 0.258 rad vs 0.058 plain, brake -5.01 m/s. Units: heli-flight-model 17, heli-dynamics 14, quad-lean 32, quad-dynamics 15; `vitest run packages/game apps/web` 4473 passed + 4 known ENOENT; samp-web 725/725. Q7 full branch table (2026-11-01) is unit-tested, NOT browser-gated. Raw listings (`exe-*.txt`, `data-handling.txt`), `final-sha256*.json` and screenshots were removed in the 2026-11-06 docs cleanup; regenerate with objdump over the ranges above.

## inference-evidence-2026-10-23

Read-only survey (2026-10-23). Labels: **[EXE]** user's `gta_sa.exe`, **[SRC]** gta-reversed / open.mp, **[DOC]** community-wiki doc comment in a local include (not binary behaviour), **[STR]** string/table read from the user's `samp.dll` (header/strings/24-byte function-start level only, no disassembly), **[3P]** third-party MoonLoader Lua, **[SHOT]** user's stock-client screenshots, **[REC]** recollection, **[INF]** inference.

### 1. What it establishes
- `samp.dll` = SA-MP 0.3.7-R1: 2,199,552 B, PE timestamp 2015-05-01, entry RVA 0x31DF13 (the "R1" key in MoonLoader `offsets.lua`; R2 = 0x3195DD, R3 = 0x0CC4D0, R4 = 0x0CBCB0). `.text` not encrypted.
- Animation index table: `samp.dll` file offset 988592 (0xF15B0), 1,812 36-byte `LIB:CLIP` records (132 libs); positions reproduce `PED:IDLE_STANCE` 1189, `PED:FALL_FALL` 1130, `PED:JUMP_GLIDE` 1195 (LAND 1196, LAUNCH 1197); foot-sync `AnimationID` indexes it. 1-based indexing is documented by open.mp ("Animation index" page) and agrees with these anchors; not read from code. `animation-index-data.ts` is generated from it.
- Special-action clips (evidence tags in `special-action-animations.ts`: `string`, `documented`, `recollection`; all action->clip mappings are [INF]): HANDSUP 10 `PED:HANDSUP` idx 1169; USECELLPHONE 11 / STOP 13 `PED:PHONE_IN/TALK/OUT`; DRINK_BEER 20 / WINE 22 `BAR:DNK_STNDM_LOOP` / `DNK_STNDF_LOOP` (strings at 896264 / 896280) or `GANGS:DRNKBR_PRTL(_F)`; SMOKE_CIGGY 21 `GANGS:SMKCIG_PRTL(_F)` (896296); DRINK_SPRUNK 23 `VENDING:VEND_DRINK_P` / `VEND_DRINK2_P` (`VEND_EAT_P` at 868056); CARRY 25 `CARRY:CRRY_PRTIAL` (868035, idx 259; strongest); PISSING 68 `PAULNMAC:PISS_LOOP` (896343; `PETROLCAN` at 896308); DANCE1-4 (5-8) and CUFFED 24: no evidence (no "cuff" clip among the 1,812 names).
- Native text-box rect (`CFont::GetTextRect` VA 0x71A620, file offset 0x319A20): `left = x - 4`, `right = wrapx + 4`, `top = y - 4`, `bottom = y + 4 + lines*GetHeight()`, `GetHeight() = Scale.y*32*0.5 + 2*Scale.y = 18*Scale.y`; constants 0x858B8C = 0.5f, 0x858B90 = 4.0f, 0x85950C = 32.0f. [DOC] `omp_textdraw.inc:252` (and `:882`): box "starts 10.0 units up and 5.0 to the left". Two sourced candidates; which SA-MP draws is open.
- samp.dll special-action switch at RVA 0x30C0 (byte index table RVA 0x32F0, dword table 0x32AC): dedicated handlers for ids 0, 2, 5, 6, 7, 8, 10, 11, 13, 20, 21, 22, 23, 24, 25, 68; others (1, 3, 4, 9, 12) go to default 0x32A6. Case bodies unread.
- Other: `CPed::GiveWeapon` never touches the active slot, open.mp sends RPC 67 `setArmedWeapon(0)` at spawn (`player_pool.hpp:488`) so which weapon SA-MP arms is unevidenced; HUD clock/money x-scale 0.55, unprop advance 24.2 px, consistent with `sa-mp-032.png` (money fill x 999-1211 at 1280x960) to about 1 px/glyph; ClientCheck RPC 103 layout `{int8}, {int32}, {int8}` confirmed by [3P].

### 2. Native evidence (open.mp documentation extracts the code relies on)
Fetched 2026-10-23 from `https://open.mp/docs/scripting/...`; the requested `wiki.sa-mp.cc` failed TLS verification and the check was NOT bypassed. DOCUMENTATION, not client source: label "documented", never "native". samp.dll sha256 `7e30f3c9cd99d5e2932410f486e8139affa2dad19bd65ad9c328f6a4071943f7`; `CFont::ProcessCurrentString` 0x71A220 (file offset 0x319620, begins `81 EC 2C 01 00 00 ...`, wrap algorithm unread); samp.dll RVA 0x30C0 bytes `0F B6 44 24 04 83 F8 44 .. 0F B6 80 F0 32 00 10` (`cmp eax,0x44` = 68, then byte-indexed jump table).
| Page | Quoted rule | Note |
|---|---|---|
| `functions/TextDrawTextSize` | "the same 640x480 grid as TextDrawCreate"; box when UseBox on AND "the clickable area for TextDrawSetSelectable, whether a box is shown or not". Align 1: X,Y right-most corner, absolute; align 2: "they need to inverted (switch the two) and the x value is the overall width of the box"; align 3: left-most corner; font 4/5: X,Y become WIDTH and HEIGHT. **"The TextDraw box starts 10.0 units up and 5.0 to the left as the origin (TextDrawCreate coordinate)."** | native HUD stretch is 448 (`Hud.cpp:1229-1233`) |
| TextDrawLetterSize | "Sets the width and height of the letters."; multiply Y by 0.135 "to convert to TextDrawTextSize-like measurements"; best X:Y ratio 1:4 | 0.135 unreconciled with 9 design px per LetterSize.y |
| selectable | "It is the TEXT which will be highlighted when hovered over, NOT the box (if one is shown)." (`omp_textdraw.inc:1581`) | |
| `resources/gametextstyles` | style 0: 9 s, hides textdraws and other gametext; 1: fades after 8 s; 5: 3 s, refuses if spammed; 2,3,4,6 'N/A'; 7 vehicle names, 8 location names, 9/10 radio, 11 positive money, 12 negative money, 13 stunt bonuses, 14 clock, 15 notification. `~r~ ~g~ ~b~ ~p~ ~y~ ~l~ ~w~/~s~`, `~h~`, `~n~`, `~k~`; odd number of `~` can crash clients; codes beyond the 255th character may crash; trailing space can fail ("Headshot " fails, "Headshot_" works) | no position data |
| `resources/specialactions` | not settable: 1 DUCK, 3 ENTER_VEHICLE, 4 EXIT_VEHICLE, 12 SITTING. 5-8 DANCE1-4, 10 HANDSUP, 11 USECELLPHONE, 13 STOPUSECELLPHONE, 20 DRINK_BEER, 21 SMOKE_CIGGY, 22 DRINK_WINE, 23 DRINK_SPRUNK, 24 CUFFED (not on CJ skin), 25 CARRY (no sprint/jump/punch; not on CJ skin), 68 PISSING (not in the SA-MP includes) | page does not say which animations are used |
| `resources/animations` | index is **1-based** (`1 | AIRPORT | thrw_barl_thrw`), not contiguous (1-610, then 1762-1777, 1746-1761, 1778, resumes at 611); anchors BAR 5-16 (15 `dnk_stndF_loop`), CARRY 259-265 (259 `crry_prtial`), DANCING 403-415 (405 `dance_loop`); duration = frames / 60; `_O` animations are for objects | fetch truncated at index 676 |
| AddPlayerClass / GivePlayerWeapon / SetPlayerArmedWeapon | AddPlayerClass: 3 spawn weapons, docs do NOT say which is equipped; 320 classes max. GivePlayerWeapon: docs do NOT say whether it equips. SetPlayerArmedWeapon: "arms a player with a weapon they already have; it does not give them a new weapon" | |
| 3D labels / nametags | `testLOS` true = not visible through objects; alpha < 0xFF removes the background; virtual world -1 = never shown. ShowNameTags hides nametags, health and armour bars, only in OnGameModeInit; SetNameTagDrawDistance default **70.0** (open.mp config `nametag_draw_radius 70.0`, `use_nametag_los true`) | |

### 3. [JUDGEMENT] / not proven
- No SA-MP client code was read; the requested exe/samp.dll disassembly passes were refused by the permission system and not performed. [DOC] items are wiki text and can be wrong.
- 1-based indexing, every action->clip mapping and "last given weapon is armed" are [INF]/[REC]; DANCE1-4 and CUFFED unevidenced.
- Box origin (-10/-5 vs 4/4), documented 640x480 vs native 448, style-5 preview FOV/rotation/idle pose, SA-MP text wrapping, HUD glyph height / Y scale, GameText table and 3D-label fade are unsettled.
- The [SHOT] rows (4,385 distinct SA-MP-named PNGs, all GalaxY RPG 2012-2013, older than the 2015 DLL, no payloads) rest on reading outside the allowed workspace (scope correction accepted by the author). Browser acceptance: none claimed.

### 4. How it was checked / where it lives now
Survey only, no gate. Consumed by `opensa-main/packages/game/src/plugins/mp/animation-index-data.ts` (generated by `samp-web/scripts/generate-animation-index.mjs` from `samp-web/scripts/samp-r1-animation-index-table.tsv`, 1817 lines = 1,812 records plus header comments; `--check` compares a fresh generation) and `special-action-animations.ts` (tags per section 3.e). The TSV is a plain string read of `samp.dll` at file offset 988592; regenerating needs the user's own `samp.dll`. The raw TSV, HUD crop and extract file were removed in the 2026-11-06 docs cleanup.
