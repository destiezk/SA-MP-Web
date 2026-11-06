/**
 * SA-MP weapon-fire FX rules: which `effects.fxp` system each non-INSTANT_HIT weapon draws, where the
 * system is placed and what triggers it. Mirrors `plugins/mp/explosion-rules.ts` for the six-effect
 * slice of `samp-web/docs/NATIVE_EVIDENCE.md#weapon-effects-evidence-2026-10-30/` (molotov flame, flamethrower, spray can,
 * extinguisher, camera flash; the grenade/explosion smoke row of that doc is the RPC 79 path the
 * accepted explosions slice already draws, and the thrown-projectile smoke stays silent — no
 * projectile wire, evidence README §6 item 5).
 *
 * Native production ([EXE] reads in the user's `gta_sa.exe`, pinned in the evidence folder):
 *
 *   All four looping/one-shot systems go through `g_fxMan.CreateFxSystem(name, pos, matrix, …)` (0x4A9BE0)
 *   with the system names as hard-coded exe strings; the FX audio hangs off the same names and is out of
 *   scope (evidence README §2 "Details", §6 "Not covered").
 *
 *   Molotov flame in hand (18 MOLOTOV): `CPed::AddWeaponModel` 0x5E5ED0, block 0x5E5F61-0x5E6005 requires
 *   pedType ∈ {0,1} (IsPlayer), active weapon type 18 MOLOTOV and model 344, then
 *   `CreateFxSystem("molotov_flame", 0,0,0, R_HAND bone matrix)` + `SetLocalParticles(true)` (the
 *   particles ride the hand) — created when the molotov MODEL is created (arming), not when fired;
 *   `CWeapon::StopWeaponEffect` (0x73B360) explicitly skips MOLOTOV. Destroyed by
 *   `CPed::RemoveWeaponModel` 0x5E3990 (0x5E39B7-0x5E39C9). So the gate is the held MODEL, exactly the
 *   existing held-weapon visibility gate (evidence README §2/§3).
 *
 *   Flamethrower (37 FTHROWER) / spray can (41 SPRAYCAN) / extinguisher (42 EXTINGUISHER):
 *   `CWeapon::DoWeaponEffect` 0x73E690 — type 0x25 → "flamethrower" (string 0x872C50), 0x29 →
 *   "spraycan" (0x872C44), 0x2A → "extinguisher" (0x872C34) — created with
 *   `CreateMatFromVec(origin, dir)` (0x49E950) and killed by `StopWeaponEffect` whenever the weapon
 *   state is not firing (Weapon.cpp:1101-1110). `CreateMatFromVec` puts the shot direction on the
 *   matrix up axis; the authored EMDIR of all three systems is (0,1,0) — the +Y column of the
 *   RenderWare matrix — so the stream follows the shot direction ([EXE] + [DATA] effects.fxp, the two
 *   halves of the evidence README §5 [OPEN] note; the roll about the direction stays arbitrary — the
 *   prims are camera-facing sprites, [JUDGEMENT]).
 *
 *   Camera flash (43 CAMERA): `CWeapon::TakePhotograph` 0x73C1F0 creates "camflash" at the firing
 *   point (ped matrix × (0, 0, 0.6)) and `PlayAndKill`s it, unconditional on the firing point being
 *   non-null; Playmode 0 one-shot, authored LENGTH 0.1 s. On the wire only a fire-bit RISING EDGE with
 *   weapon 43 is observable for a remote (evidence README §3).
 *
 *   Fire offsets are the weapon.dat FIRE OFFSET columns [DATA] (evidence README §2 rows; the fixture's
 *   `class-weapons` rows carry the same cells): FTHROWER (0.98, 0, 0.40), SPRAYCAN (0.20, 0, -0.10),
 *   EXTINGUISHER (0.45, 0.10, 0.15). Offsets are ped-local in the GTA heading frame this repo's
 *   `headingFromQuat` defines (forward = +Y at the heading, right = +X by the right-handed cross
 *   product with the +Z up) — [JUDGEMENT] on the frame derivation; the cells themselves are the data.
 *
 *   Grenade (16) / teargas (17) / molotov-throw (18) SMOKE is NOT here: the explosion smoke is the
 *   explosion systems' `smoke` prim, delivered by RPC 79 (the accepted explosions slice, type→system
 *   table in `explosion-rules.ts`); the thrown projectile itself has no wire, so its cloud stays
 *   undrawn by evidence, not by omission (evidence README §3/§6).
 */

import { NON_FIREARM_WEAPONS } from '../weapons/non-firearm-weapons';

/** The effect plan for one weapon id: what the vanilla client attaches, where and when. */
export interface WeaponFireEffect {
  /** Ped-local fire offset (weapon.dat FIRE OFFSET columns) — the system origin. Molotov/camera carry their own. */
  readonly fireOffset: readonly [number, number, number];
  /** True when the native system is parented to the R_HAND bone with local particles (molotov only). */
  readonly handAttached: boolean;
  /** The triggering mode (see the native paths in the header). */
  readonly mode: WeaponFireEffectMode;
  /** `effects.fxp` system name (lowercased, as the exe passes it to CreateFxSystem). */
  readonly system: string;
  /** True when the native system follows a moving world matrix (CopyParentMatrix) rather than riding a bone. */
  readonly worldMatrix: boolean;
}

/** How a mapped effect is triggered and placed (the per-weapon native creation above). */
export type WeaponFireEffectMode = 'fire-loop' | 'fire-once' | 'held-loop';

const effect = (
  mode: WeaponFireEffectMode,
  system: string,
  fireOffset: readonly [number, number, number],
  worldMatrix: boolean,
  handAttached = false,
): WeaponFireEffect => ({ fireOffset, handAttached, mode, system, worldMatrix });

/** Weapon id → effect plan. Every other id maps to nothing (the native client creates no FX for it). */
const WEAPON_FIRE_EFFECTS: ReadonlyMap<number, WeaponFireEffect> = new Map([
  [18, effect('held-loop', 'molotov_flame', [0, 0, 0], false, true)], // MOLOTOV: R_HAND bone, local particles
  [37, effect('fire-loop', 'flamethrower', [0.98, 0, 0.4], true)], // FTHROWER: DoWeaponEffect 0x25
  [41, effect('fire-loop', 'spraycan', [0.2, 0, -0.1], true)], // SPRAYCAN: DoWeaponEffect 0x29
  [42, effect('fire-loop', 'extinguisher', [0.45, 0.1, 0.15], true)], // EXTINGUISHER: DoWeaponEffect 0x2A
  [43, effect('fire-once', 'camflash', [0, 0, 0.6], false)], // CAMERA: TakePhotograph firing point
]);

/** The effect plan for a SA-MP weapon id, or null when the vanilla client draws none. */
export function weaponFireEffectOf(weaponId: number): null | WeaponFireEffect {
  return WEAPON_FIRE_EFFECTS.get(weaponId) ?? null;
}

/** Weapon name of a MAPPED weapon id (diagnostics/tests), or null when the id draws no effect. */
export function weaponFireEffectWeaponName(weaponId: number): null | string {
  return WEAPON_FIRE_EFFECTS.has(weaponId)
    ? (NON_FIREARM_WEAPONS.find((weapon) => weapon.id === weaponId)?.name ?? null)
    : null;
}

/** The foot-sync Keys fire bit — the same bit the melee watcher keys on. */
export const WEAPON_FIRE_KEYS_BIT = 4;

/**
 * The stream direction for one firing remote: the aim camera's front vector (GTA, includes pitch)
 * while aim sync is fresh, else the heading's horizontal forward (evidence README §3: "direction
 * from Rotation (heading) + AimZ/CamFrontVector pitch"). The result is unit-length when the inputs
 * are; a degenerate input falls back to the heading forward.
 */
export function gtaFireDirection(
  heading: number,
  aimFront: null | readonly [number, number, number],
  aimFresh: boolean,
): [number, number, number] {
  const fallback = gtaHeadingForward(heading);
  if (!aimFresh || aimFront === null) {
    return fallback;
  }
  const length = Math.hypot(aimFront[0], aimFront[1], aimFront[2]);

  return length < 1e-6 ? fallback : [aimFront[0] / length, aimFront[1] / length, aimFront[2] / length];
}

/**
 * The system origin for one effect: the ped position plus the fire offset rotated into the GTA
 * world by the ped heading. The molotov (bone matrix) and camera ((0,0,0.6) — heading-invariant)
 * offsets pass through unchanged by construction.
 */
export function gtaFirePoint(
  position: readonly [number, number, number],
  heading: number,
  offset: readonly [number, number, number],
): [number, number, number] {
  const cos = Math.cos(heading);
  const sin = Math.sin(heading);

  return [
    position[0] + offset[0] * cos - offset[1] * sin,
    position[1] + offset[0] * sin + offset[1] * cos,
    position[2] + offset[2],
  ];
}

/**
 * GTA heading frame of this repo (`headingFromQuat`): the forward (+Y) at heading `h` radians is
 * (−sin h, cos h, 0) — the rotated +Y the heading is measured from — and the ped-local right (+X) is
 * the right-handed cross product forward × up = (cos h, sin h, 0). Rotating a ped-local offset by the
 * heading is then the standard rotation about +Z. [JUDGEMENT] frame derivation; `headingFromQuat`
 * itself is the recovered native convention.
 */
export function gtaHeadingForward(h: number): [number, number, number] {
  return [-Math.sin(h), Math.cos(h), 0];
}

/** True while the fire key is held in a raw foot-sync Keys word. */
export function isWeaponFireHeld(keys: number): boolean {
  return (keys & WEAPON_FIRE_KEYS_BIT) !== 0;
}

/** Seconds an aim-sync direction stays fresh (the remote-player AIM_FRESH_MS convention). */
export const AIM_DIRECTION_FRESH_MS = 500;
