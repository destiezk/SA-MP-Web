import type { Vec3 } from '../../interfaces/world-adapter.interface';
import type { VictimBullet } from './victim-hit-history';

export interface VehicleCombatPose {
  position: Vec3;
  rotation: [number, number, number, number];
}
export interface VehicleHitDecision {
  accepted: boolean;
  matchedAgeMs: null | number;
  reason: 'before-reset' | 'expired' | 'hit' | 'invalid' | 'no-pose' | 'position-mismatch' | 'shape-miss';
}
export type VehiclePoseRaycast = (pose: VehicleCombatPose, origin: Vec3, dir: Vec3, maxToi: number) => null | number;
type PoseSample = VehicleCombatPose & { at: number };

/** Receipt-age matching, not shooter-time rewind: packet206 has no shot clock.
 * Geometry belongs to the host's actual authored chassis query. No AABB fallback.
 * Offset is the world-space HitPos minus the sender-observed vehicle root. */
export class VehicleHitHistory {
  private readonly poses: PoseSample[] = [];
  private resetAt = 0;

  constructor(readonly windowMs = 500) {}

  clear(at: number): void {
    this.poses.length = 0;
    this.resetAt = at;
  }

  record(at: number, pose: VehicleCombatPose): void {
    if (![at, ...pose.position, ...pose.rotation].every(Number.isFinite)) return;
    const rotationLength = Math.hypot(...pose.rotation);
    if (rotationLength < 1e-6) return;
    const last = this.poses[this.poses.length - 1];
    if (last && (at < last.at || distance(last.position, pose.position) > 5)) this.clear(at);
    this.poses.push({
      at,
      position: [...pose.position],
      rotation: [
        pose.rotation[0] / rotationLength,
        pose.rotation[1] / rotationLength,
        pose.rotation[2] / rotationLength,
        pose.rotation[3] / rotationLength,
      ],
    });
    while (this.poses.length > 64 || this.poses[0]?.at < at - this.windowMs) this.poses.shift();
  }

  resolve(
    bullet: VictimBullet,
    receivedAt: number,
    now: number,
    maxRange: number,
    castAtPose: VehiclePoseRaycast,
  ): VehicleHitDecision {
    const reject = (reason: VehicleHitDecision['reason']): VehicleHitDecision => ({
      accepted: false,
      matchedAgeMs: null,
      reason,
    });
    const origin: Vec3 = [bullet.Origin.x, bullet.Origin.y, bullet.Origin.z];
    const hit: Vec3 = [bullet.HitPos.x, bullet.HitPos.y, bullet.HitPos.z];
    const offset: Vec3 = [bullet.Offset.x, bullet.Offset.y, bullet.Offset.z];
    const length = distance(origin, hit);
    if (
      ![...origin, ...hit, ...offset, receivedAt, now, maxRange].every(Number.isFinite) ||
      maxRange <= 0 ||
      length < 1e-6 ||
      length > maxRange + 0.15 ||
      Math.hypot(...offset) > 10 ||
      receivedAt > now + 10
    )
      return reject('invalid');
    if (receivedAt <= this.resetAt) return reject('before-reset');
    if (now - receivedAt > this.windowMs) return reject('expired');
    const candidates = this.poses.filter((pose) => pose.at >= now - this.windowMs && pose.at <= receivedAt + 50);
    if (!candidates.length) return reject('no-pose');
    const reference: Vec3 = [hit[0] - offset[0], hit[1] - offset[1], hit[2] - offset[2]];
    const eligible = candidates
      .filter((pose) => distance(pose.position, reference) <= 0.75)
      .sort((a, b) => distance(a.position, reference) - distance(b.position, reference) || b.at - a.at);
    if (!eligible.length) return reject('position-mismatch');
    const dir: Vec3 = [(hit[0] - origin[0]) / length, (hit[1] - origin[1]) / length, (hit[2] - origin[2]) / length];
    for (const pose of eligible) {
      const toi = castAtPose({ position: [...reference], rotation: [...pose.rotation] }, origin, dir, length + 0.15);
      if (toi !== null && Number.isFinite(toi) && toi >= 0 && Math.abs(toi - length) <= 0.15)
        return { accepted: true, matchedAgeMs: Math.max(0, now - pose.at), reason: 'hit' };
    }

    return reject('shape-miss');
  }
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
