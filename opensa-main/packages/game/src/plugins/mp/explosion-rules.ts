/**
 * SA-MP RPC 79 `CreateExplosion` {vec, type, radius} -> what the vanilla client draws and plays.
 *
 * The samp.dll handler hands the three floats and the type to the game script command 0x0948
 * (`ADD_EXPLOSION_VARIABLE_SHAKE x y z type shake`, reference-samp-source `ScrCreateExplosionTransfer`). The exe's
 * handler for 0x0948 (0x4774DA) calls
 * `CExplosion::AddExplosion(victim 0, creator 0, type, pos, lifetime 0, usesSound 1, cameraShake = 5th parameter,
 * invisible 0)`. So the wire "radius" is the CAMERA-SHAKE argument, not a size: the visible effect depends on the
 * TYPE only. `CExplosion::AddExplosion` (0x736A50, gta-reversed `Explosion.cpp`) then switches on the type:
 *
 *  type  name         FX system           sound  note
 *    0   GRENADE      explosion_small     yes
 *    1   MOLOTOV      explosion_molotov   -36 dB (near silent), no FX/sound when the ground point is under water
 *    2   ROCKET       explosion_small     yes
 *    3   WEAK_ROCKET  explosion_small     yes
 *    4   CAR          explosion_medium    yes
 *    5   QUICK_CAR    explosion_medium    yes
 *    6   BOAT         explosion_large     yes
 *    7   AIRCRAFT     explosion_large     yes
 *    8   MINE         (none)              yes    "No fx for this"
 *    9   OBJECT       (none)              yes
 *   10   TANK_FIRE    explosion_large     yes
 *   11   SMALL        explosion_small     yes
 *   12   RC_VEHICLE   explosion_tiny      yes
 *  other (negative, 13+): the switch has no case -> no FX and no sound (only the registry entry, shadow and shake).
 *
 * The explosion's damage radius, victim throwing and fires are server business in SA-MP (health/damage RPCs); nothing
 * here applies damage.
 */

/** The decoded RPC 79 payload (GTA Z-up). */
export interface ExplosionEvent {
  /** The wire "radius" — the native camera-shake argument (see header); never a visual size. */
  radius: number;
  type: number;
  vec: { x: number; y: number; z: number };
}

/** The effects.fxp systems an explosion type can spawn. */
export type ExplosionFxName =
  | 'explosion_large'
  | 'explosion_medium'
  | 'explosion_molotov'
  | 'explosion_small'
  | 'explosion_tiny';

/** What the host should do for one explosion. */
export interface ExplosionPlan {
  /** The listener is farther than the system's authored cull distance: do not spawn the FX. */
  culled: boolean;
  /** Play the explosion sample at all. */
  sound: boolean;
  /** Linear gain for the explosion sample (1 for all but the molotov). */
  soundGain: number;
  /** FX system to spawn, or null (no visual for this type / invalid event). */
  system: ExplosionFxName | null;
}

/** Highest explosion type the vanilla switch handles (`EXPLOSION_RC_VEHICLE`). */
export const EXPLOSION_TYPE_MAX = 12;

/** Authored CULLDIST in `models/effects.fxp`: 255 m, the tiny RC-vehicle system 100 m. */
export function explosionFxCullDistance(system: ExplosionFxName): number {
  return system === 'explosion_tiny' ? 100 : 255;
}

/** `CreateAndPlayFxWithSound("explosion_molotov", -36.f)` — volume offset in dB on top of the event default. */
const MOLOTOV_VOLUME_DB = -36;

const SYSTEM_BY_TYPE: readonly (ExplosionFxName | null)[] = [
  'explosion_small', // 0 GRENADE
  'explosion_molotov', // 1 MOLOTOV
  'explosion_small', // 2 ROCKET
  'explosion_small', // 3 WEAK_ROCKET
  'explosion_medium', // 4 CAR
  'explosion_medium', // 5 QUICK_CAR
  'explosion_large', // 6 BOAT
  'explosion_large', // 7 AIRCRAFT
  null, // 8 MINE (sound only)
  null, // 9 OBJECT (sound only)
  'explosion_large', // 10 TANK_FIRE
  'explosion_small', // 11 SMALL
  'explosion_tiny', // 12 RC_VEHICLE
];

/** The FX system for an explosion type, or null for types without a visual (MINE, OBJECT, unknown). */
export function explosionFxSystem(type: number): ExplosionFxName | null {
  return isKnownExplosionType(type) ? (SYSTEM_BY_TYPE[type] ?? null) : null;
}

/** Whether the vanilla client plays the explosion sample for this type (every handled type; unknown = silent). */
export function explosionMakesSound(type: number): boolean {
  return isKnownExplosionType(type);
}

/** Linear sample gain for a type: the molotov explosion is -36 dB below the default, everything else 1. */
export function explosionSoundGain(type: number): number {
  return type === 1 ? 10 ** (MOLOTOV_VOLUME_DB / 20) : 1;
}

/** Whether `type` is one of the 0..12 explosion types the vanilla client handles. */
export function isKnownExplosionType(type: number): boolean {
  return Number.isInteger(type) && type >= 0 && type <= EXPLOSION_TYPE_MAX;
}

/** Decide FX + sound for one RPC 79. `listener` (GTA Z-up) enables the authored cull-distance test. */
export function planExplosion(event: ExplosionEvent, listener?: readonly [number, number, number]): ExplosionPlan {
  const { x, y, z } = event.vec;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    return { culled: false, sound: false, soundGain: 1, system: null };
  }
  const system = explosionFxSystem(event.type);
  const culled =
    system !== null &&
    listener !== undefined &&
    Math.hypot(listener[0] - x, listener[1] - y, listener[2] - z) > explosionFxCullDistance(system);

  return { culled, sound: explosionMakesSound(event.type), soundGain: explosionSoundGain(event.type), system };
}
