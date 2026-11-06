import type { Vec3 } from '../interfaces/world-adapter.interface';

/**
 * Firearm muzzle FX decision, pinned to `gta_sa.exe` 1.0 US (docs/weapon-area-ammo-2026-11-05, section 3):
 * `CWeapon::FireInstantHit` reaches `Fx_c::TriggerGunshot` (0x4A0DE0) only for weapon types 22-32, 34 and 38
 * (jump table 0x741334/0x741348); the call passes `doGunflash = 0` when the shooter is a ped whose weapon model
 * already owns a `gunflash` frame (CPed+0x4F8), and TriggerGunshot drops both systems beyond 625 squared metres of
 * the camera. The `gunsmoke` system is created unconditionally past those gates.
 */

/** Squared camera distance above which TriggerGunshot returns (float 0x85A6E8 = 625.0, `fcomps` at 0x4A0E1E). */
export const GUNSHOT_FX_RANGE_SQ = 625;
export const GUNSHOT_SMOKE_SYSTEM = 'gunsmoke';
export const GUNSHOT_FLASH_SYSTEM = 'gunflash';
/** `effects.fxp` gunsmoke emission-rate keys: 100/s at t=0 falling to 0 at t=0.2 s. */
export const GUNSHOT_SMOKE_EMISSION_S = 0.2;

export type GunshotFxPlan = Readonly<{ flash: boolean; smoke: boolean }>;

const TRIGGER_GUNSHOT_WEAPONS: ReadonlySet<number> = new Set([22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 34, 38]);

export function distanceSquared(a: Vec3, b: Vec3): number {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

/** Whether this eWeaponType / SA-MP weapon id reaches `TriggerGunshot` through FireInstantHit. */
export function firesGunshotFx(weaponId: number): boolean {
  return TRIGGER_GUNSHOT_WEAPONS.has(weaponId);
}

export function gunshotFxPlan(input: {
  cameraDistanceSq: number;
  hasModelGunflash: boolean;
  weaponId: number;
}): GunshotFxPlan {
  const reaches =
    firesGunshotFx(input.weaponId) &&
    Number.isFinite(input.cameraDistanceSq) &&
    input.cameraDistanceSq <= GUNSHOT_FX_RANGE_SQ;

  return { flash: reaches && !input.hasModelGunflash, smoke: reaches };
}
