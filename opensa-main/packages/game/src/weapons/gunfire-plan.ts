import type { Vec3 } from '../interfaces/world-adapter.interface';

import { firesGunshotFx, GUNSHOT_FX_RANGE_SQ } from './gunshot-fx';

/**
 * Firearm muzzle flash + brass decisions (docs/weapon-area-ammo-2026-11-05, "Wave 3 (code)"). Pure: no three.js.
 *
 * Pinned to `gta_sa.exe` 1.0 US (SHA-256 a559aa77...cbd26), raw offset = VA - 0x400C00:
 * - `CWeapon::FireInstantHit` [0x740c8c, 0x740e3a): for types 22-32, 34, 38 (jump tables 0x741334/0x741348) it sets a
 *   per-type pair (back-offset, brass size), calls `CPointLights::AddLight` (0x7000E0 at 0x740d68: point light, radius
 *   3.0, RGB 0.25/0.22/0.0) and, after `Fx_c::TriggerGunshot`, `CWeapon::AddGunshell` (0x73A3E0 at 0x740e35) at
 *   `firingPoint - V * backOffset` (V is the shot-direction vector local of FireInstantHit [INF]).
 * - `AddGunshell` 0x73A3E0: returns unless the creator is on screen and within 10 m of the camera (squared 100.0, float
 *   0x858628); velocity = (matrixRight.xy * 1.0, rand * 1.2 + 0.4) (floats 0x858624/0x858c7c/0x859934/0x858ba4/0x862d50);
 *   shotgun (25/27 at 0x73A4D9/0x73A4DE) tint goes red; FxPrtMult is (0.5, 0.5, 0.5, 1.0, size, 1.0, 1.0).
 * - `effects.fxp` `prt_gunshell` [DATA]: particle life 1.0 s, force Z -20, ground bounce 0.81, speed multiplier 0.8,
 *   size 0.1, colour 160/255, texture `gunshell`, alpha blended. `gunflash` [DATA]: additive sprite, sprite rect about
 *   0.2 x 0.5, emission window 0.1 s, particle life 0.02 s, colour (255,255,128) -> (255,0,0) by 70 % with alpha 128 -> 0.
 */

/** Native `AddLight` for every FireInstantHit round: radius 3.0, RGB (0.25, 0.22, 0.0) [EXE 0x740d04-0x740d0e]. */
export const MUZZLE_LIGHT_RADIUS_M = 3;
export const MUZZLE_LIGHT_COLOR: readonly [number, number, number] = [0.25, 0.22, 0];
/** [JUDGEMENT] The native light is re-submitted per game frame (one frame, ~33 ms at the 30 Hz cap): ~1.5 frames. */
export const MUZZLE_LIGHT_DURATION_S = 0.05;

/** Flash lifetime = `gunflash` emission window 0.1 s + particle life 0.02 s [DATA]. */
export const MUZZLE_FLASH_DURATION_S = 0.12;
/** `gunflash` sprite rect extent (about 0.5-0.6 along the barrel, 0.2 across) [DATA]; a round star of this diameter. */
export const MUZZLE_FLASH_SIZE_M = 0.5;
/** `gunflash` SIZEX/SIZEY keys over particle life: 0 -> 1 at 5 %, 1 until 45 %, -> 0 at 100 % [DATA]. */
export const MUZZLE_FLASH_SIZE_KEYS: readonly (readonly [number, number])[] = [
  [0, 0],
  [0.05, 1],
  [0.45, 1],
  [1, 0],
];
/** `gunflash` colour keys: RGB (1, 1, 0.5) at 0, (1, 0, 0) at 0.7; alpha 0.5 -> 0 at 0.7 [DATA]. */
export const MUZZLE_FLASH_COLOR_END_AT = 0.7;
export const MUZZLE_FLASH_ALPHA_START = 128 / 255;

/** `AddGunshell` camera gate, squared metres (float 0x858628 = 100.0, `fcomps` at 0x73A442) [EXE]. */
export const SHELL_RANGE_SQ = 100;
/** `prt_gunshell` particle life [DATA]. */
export const SHELL_LIFE_S = 1;
/** `prt_gunshell` FORCEZ [DATA]; the unit (m/s^2) is [JUDGEMENT]. */
export const SHELL_GRAVITY = -20;
/** `prt_gunshell` ground collide BOUNCE / SPEEDMULT [DATA]. */
export const SHELL_BOUNCE = 0.81;
export const SHELL_SPEED_MULT = 0.8;
/** `prt_gunshell` SIZEX/SIZEY base [DATA]; the world size is this x the weapon's brass size. */
export const SHELL_BASE_SIZE_M = 0.1;
/** Vertical launch speed = rand * 1.2 + 0.4 m/s ([EXE] 0x73A47F-0x73A499 : 1/32768 * 0.06 * 20 + 0.4). */
export const SHELL_LAUNCH_Z_MIN = 0.4;
export const SHELL_LAUNCH_Z_SPAN = 1.2;
/** Horizontal launch speed along the shooter's right vector (float 0x858624 = 1.0) [EXE]. */
export const SHELL_LAUNCH_SIDE = 1;
/** [JUDGEMENT] a bouncing brass below this vertical speed (m/s) comes to rest instead of micro-bouncing. */
export const SHELL_REST_SPEED = 0.5;
/** [JUDGEMENT] muzzle height above the floor when the host gives no ground height (a standing ped's muzzle). */
export const SHELL_DEFAULT_DROP_M = 1.3;

/** Same trigger repeated within this window is one pull (a shotgun relays one 206 per pellet) [JUDGEMENT]. */
export const GUNFIRE_MIN_INTERVAL_MS = 25;
/** `ftol((loopEnd - loopStart) * 900) < 50` makes brass eject on every other shot (0x740c8c-0x740cb0) [EXE]. */
export const SHELL_FAST_FIRE_DELAY_MS = 50;

export type ShellSpec = Readonly<{
  /** Metres behind the firing point along the shot direction (the 0x1c local) [EXE]. */
  backOffset: number;
  /** FxPrtMult size (the 0x20 local) [EXE]. */
  size: number;
  /** Types 30/31/38: brass ejects on every other shot when the weapon.dat cadence is under 50 ms [EXE]. */
  throttled: boolean;
  /** FxPrtMult colour (AddGunshell) [EXE]; the shotgun/SPAS-12 arms set (0.6, 0.1, 0.1). */
  tint: readonly [number, number, number];
}>;

const GREY: readonly [number, number, number] = [0.5, 0.5, 0.5];
const RED: readonly [number, number, number] = [0.6, 0.1, 0.1];

const PISTOL_SPEC: ShellSpec = { backOffset: 0.2, size: 0.25, throttled: false, tint: GREY };
const SHOTGUN_SPEC: ShellSpec = { backOffset: 0.3, size: 0.45, throttled: false, tint: RED };
/** Sawn-off (26) shares the shotgun arm but AddGunshell only reddens types 25 and 27 (cmpl $0x19 / $0x1b) [EXE]. */
const SAWNOFF_SPEC: ShellSpec = { ...SHOTGUN_SPEC, tint: GREY };
const SMG_SPEC: ShellSpec = { backOffset: 0.2, size: 0.3, throttled: false, tint: GREY };
const RIFLE_SPEC: ShellSpec = { backOffset: 0.65, size: 0.25, throttled: true, tint: GREY };

/**
 * Index table 0x741348 (types 22..38 -> arm) and the arms 0x740cda/0x740cec/0x740cc8/0x740c8c [EXE]:
 * 22/23/24/34 pistols+sniper, 25/26/27 shotguns, 28/29/32 SMGs, 30/31/38 rifles + minigun. Types 33/35/36/37 skip.
 */
const SHELL_SPECS: ReadonlyMap<number, ShellSpec> = new Map([
  [22, PISTOL_SPEC],
  [23, PISTOL_SPEC],
  [24, PISTOL_SPEC],
  [25, SHOTGUN_SPEC],
  [26, SAWNOFF_SPEC],
  [27, SHOTGUN_SPEC],
  [28, SMG_SPEC],
  [29, SMG_SPEC],
  [30, RIFLE_SPEC],
  [31, RIFLE_SPEC],
  [32, SMG_SPEC],
  [34, PISTOL_SPEC],
  [38, RIFLE_SPEC],
]);

export type CasingLaunch = Readonly<{
  position: Vec3;
  spec: ShellSpec;
  velocity: Vec3;
}>;

export type GunfirePlan = Readonly<{
  casing: CasingLaunch | null;
  flash: boolean;
  light: boolean;
  /** Where flash/light/smoke go (muzzle, else origin); null when nothing is drawn. */
  position: null | Vec3;
  smoke: boolean;
}>;

export type GunfireShot = Readonly<{
  /** Camera position, GTA Z-up. */
  cameraPosition: Vec3;
  /** Shot direction (need not be normalised), GTA Z-up; null = brass is skipped. */
  direction: null | Vec3;
  /** weapon.dat cadence (`fireDelayMs`) for the fast-fire brass rule; absent = not fast. */
  fireDelayMs?: number;
  /** Floor height under the shooter for the brass; absent = muzzle height - {@link SHELL_DEFAULT_DROP_M}. */
  groundZ?: number;
  /** The held model's authored `gunflash` frame, GTA Z-up (null = model not ready). */
  muzzle: null | Vec3;
  /** The relayed/local shot origin, GTA Z-up: the [JUDGEMENT] fallback when the model gives no muzzle. */
  origin: null | Vec3;
  /** Who fires (player id or 'local'): repeated pellets of one pull collapse to one effect. */
  shooterKey: number | string;
  weaponId: number;
}>;

/** Whether `weaponId` ejects brass (the FireInstantHit arms 0..3). */
export function shellSpecFor(weaponId: number): null | ShellSpec {
  return SHELL_SPECS.get(weaponId) ?? null;
}

const NONE: GunfirePlan = { casing: null, flash: false, light: false, position: null, smoke: false };

/** One brass particle: lightweight ballistics (gravity, one floor plane, fixed bounce) - no Rapier. */
export interface CasingBody {
  ageS: number;
  floorZ: number;
  position: Vec3;
  resting: boolean;
  velocity: Vec3;
}

/** Stateful gunfire decisions: the repeat window per shooter and the native global brass alternation byte. */
export class GunfirePlanner {
  private alternate = 0;
  private readonly lastMs = new Map<number | string, number>();

  constructor(private readonly random: () => number = Math.random) {}

  /** Forget a shooter (stream out / disconnect). */
  forget(shooterKey: number | string): void {
    this.lastMs.delete(shooterKey);
  }

  plan(shot: GunfireShot, nowMs: number): GunfirePlan {
    if (!firesGunshotFx(shot.weaponId)) return NONE;
    const position = shot.muzzle ?? shot.origin;
    if (position === null || !position.every(Number.isFinite)) return NONE;
    const last = this.lastMs.get(shot.shooterKey);
    if (last !== undefined && nowMs - last < GUNFIRE_MIN_INTERVAL_MS) return NONE;
    this.lastMs.set(shot.shooterKey, nowMs);
    const distSq = distanceSq(shot.cameraPosition, position);
    if (!Number.isFinite(distSq) || distSq > GUNSHOT_FX_RANGE_SQ) return NONE;

    return { casing: this.casing(shot, position, distSq), flash: true, light: true, position, smoke: true };
  }

  private casing(shot: GunfireShot, position: Vec3, distSq: number): CasingLaunch | null {
    const spec = shellSpecFor(shot.weaponId);
    if (spec === null || shot.direction === null || distSq > SHELL_RANGE_SQ) return null;
    if (spec.throttled && (shot.fireDelayMs ?? Infinity) < SHELL_FAST_FIRE_DELAY_MS) {
      this.alternate += 1;
      if (this.alternate % 2 === 1) return null;
    }

    return casingLaunch(position, shot.direction, spec, this.random);
  }
}

/** Brass launch: back along the shot, thrown to the shooter's right (matrix right = (dir.y, -dir.x) when facing it). */
export function casingLaunch(
  position: Vec3,
  direction: Vec3,
  spec: ShellSpec,
  random: () => number,
): CasingLaunch | null {
  const length = Math.hypot(direction[0], direction[1], direction[2]);
  if (!Number.isFinite(length) || length < 1e-6) return null;
  const unit: Vec3 = [direction[0] / length, direction[1] / length, direction[2] / length];
  const flat = Math.hypot(unit[0], unit[1]);
  const right: [number, number] = flat < 1e-3 ? [1, 0] : [unit[1] / flat, -unit[0] / flat];

  return {
    position: [
      position[0] - unit[0] * spec.backOffset,
      position[1] - unit[1] * spec.backOffset,
      position[2] - unit[2] * spec.backOffset,
    ],
    spec,
    velocity: [
      right[0] * SHELL_LAUNCH_SIDE,
      right[1] * SHELL_LAUNCH_SIDE,
      random() * SHELL_LAUNCH_Z_SPAN + SHELL_LAUNCH_Z_MIN,
    ],
  };
}

/** `gunflash` size key at normalised life `u` (piecewise linear [DATA]). */
export function muzzleFlashScale(u: number): number {
  if (!(u >= 0 && u < 1)) return 0;
  const keys = MUZZLE_FLASH_SIZE_KEYS;
  for (let i = 1; i < keys.length; i += 1) {
    const [t1, v1] = keys[i];
    if (u <= t1) {
      const [t0, v0] = keys[i - 1];

      return v0 + ((v1 - v0) * (u - t0)) / (t1 - t0);
    }
  }

  return 0;
}

export function stepCasing(body: CasingBody, dt: number): void {
  body.ageS += dt;
  if (body.resting) return;
  body.velocity[2] += SHELL_GRAVITY * dt;
  body.position[0] += body.velocity[0] * dt;
  body.position[1] += body.velocity[1] * dt;
  body.position[2] += body.velocity[2] * dt;
  if (body.position[2] > body.floorZ) return;
  body.position[2] = body.floorZ;
  if (Math.abs(body.velocity[2]) < SHELL_REST_SPEED) {
    body.velocity = [0, 0, 0];
    body.resting = true;

    return;
  }
  body.velocity = [
    body.velocity[0] * SHELL_SPEED_MULT,
    body.velocity[1] * SHELL_SPEED_MULT,
    -body.velocity[2] * SHELL_BOUNCE,
  ];
}

function distanceSq(a: Vec3, b: Vec3): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}
