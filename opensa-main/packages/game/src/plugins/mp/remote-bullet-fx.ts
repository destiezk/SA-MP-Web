import type { Vec3 } from '../../interfaces/world-adapter.interface';
import type { GunfireShot } from '../../weapons/gunfire-plan';

export type RemoteBulletContext = Readonly<{
  cameraPosition: Vec3;
  fireDelayMs?: number;
  /** Floor under the shooter (e.g. remote ped root z minus its standing height), when known. */
  groundZ?: number;
  /** The remote ped's held-model `gunflash` frame, GTA Z-up; null when the model is not ready. */
  muzzle: null | Vec3;
  playerId: number;
}>;

/** Only the already-decoded packet 206 (bulletSync) fields used here; no new wire. */
export type RemoteBulletFields = Readonly<{
  HitPos: Readonly<{ x: number; y: number; z: number }>;
  Origin: Readonly<{ x: number; y: number; z: number }>;
  WeaponID: number;
}>;

/** Shots shorter than this carry no usable direction (muzzle-touch or an all-zero HitPos). */
const MIN_DIRECTION_M = 0.05;

/** Map one relayed 206 onto a {@link GunfireShot}: origin = packet Origin, direction = Origin -> HitPos. */
export function remoteBulletShot(data: RemoteBulletFields, context: RemoteBulletContext): GunfireShot {
  const { HitPos, Origin } = data;
  const dx = HitPos.x - Origin.x;
  const dy = HitPos.y - Origin.y;
  const dz = HitPos.z - Origin.z;
  const usable = Number.isFinite(dx + dy + dz) && Math.hypot(dx, dy, dz) >= MIN_DIRECTION_M;

  return {
    cameraPosition: context.cameraPosition,
    direction: usable ? [dx, dy, dz] : null,
    fireDelayMs: context.fireDelayMs,
    groundZ: context.groundZ,
    muzzle: context.muzzle,
    origin: [Origin.x, Origin.y, Origin.z],
    shooterKey: context.playerId,
    weaponId: data.WeaponID,
  };
}
