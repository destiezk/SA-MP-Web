import type { Vec3 } from '../../interfaces/world-adapter.interface';

import { classifyPedHitPoint, type PedHitZone, raycastPedHitZones } from './ped-hit-zones';

export interface VictimBullet {
  HitPos: { x: number; y: number; z: number };
  Offset: { x: number; y: number; z: number };
  Origin: { x: number; y: number; z: number };
}
export interface VictimHitDecision {
  accepted: boolean;
  bodypart: null | PedHitZone['bodypart'];
  /** The matched pose's zones translated to the sender-observed root, on accepted hits only.
   * Shotgun victims regenerate their own pellets against these; the shooter never sees them. */
  zones?: readonly PedHitZone[];
  matchedAgeMs: null | number;
  reason: 'before-reset' | 'expired' | 'hit' | 'invalid' | 'no-pose' | 'position-mismatch' | 'zone-miss';
}
interface Pose {
  at: number;
  origin: Vec3;
  zones: readonly PedHitZone[];
}

/** Packet206 has no shot timestamp. Match its target-relative offset to a bounded
 * local pose history; never pretend receive time is the shooter's firing time. */
export class VictimHitHistory {
  private readonly poses: Pose[] = [];
  private resetAt = 0;

  constructor(
    readonly windowMs = 500,
    private readonly positionTolerance = 0.75,
  ) {}

  clear(at: number): void {
    this.poses.length = 0;
    this.resetAt = at;
  }

  record(at: number, origin: Vec3, zones: readonly PedHitZone[]): void {
    if (!Number.isFinite(at) || !origin.every(Number.isFinite)) return;
    const last = this.poses[this.poses.length - 1];
    if (last && (at < last.at || Math.hypot(...origin.map((v, i) => v - last.origin[i])) > 5)) this.clear(at);
    this.poses.push({ at, origin: [...origin], zones: zones.map((zone) => ({ ...zone, center: [...zone.center] })) });
    while (this.poses.length > 64 || this.poses[0]?.at < at - this.windowMs) this.poses.shift();
  }

  resolve(bullet: VictimBullet, receivedAt: number, now: number): VictimHitDecision {
    const reject = (reason: VictimHitDecision['reason']): VictimHitDecision => ({
      accepted: false,
      bodypart: null,
      matchedAgeMs: null,
      reason,
    });
    const origin: Vec3 = [bullet.Origin.x, bullet.Origin.y, bullet.Origin.z];
    const hit: Vec3 = [bullet.HitPos.x, bullet.HitPos.y, bullet.HitPos.z];
    const offset: Vec3 = [bullet.Offset.x, bullet.Offset.y, bullet.Offset.z];
    if (
      ![...origin, ...hit, ...offset, receivedAt, now].every(Number.isFinite) ||
      receivedAt > now + 10 ||
      Math.hypot(...offset) > 3
    )
      return reject('invalid');
    if (receivedAt <= this.resetAt) return reject('before-reset');
    if (now - receivedAt > this.windowMs) return reject('expired');
    const reference: Vec3 = [hit[0] - offset[0], hit[1] - offset[1], hit[2] - offset[2]];
    const candidates = this.poses.filter(
      (pose) => pose.at >= now - this.windowMs && pose.at <= receivedAt + 50 && pose.zones.length > 0,
    );
    if (!candidates.length) return reject('no-pose');
    candidates.sort((a, b) => distance(a.origin, reference) - distance(b.origin, reference) || b.at - a.at);
    const eligible = candidates.filter((pose) => distance(pose.origin, reference) <= this.positionTolerance);
    if (!eligible.length) return reject('position-mismatch');
    const length = distance(origin, hit);
    if (length < 1e-6) return reject('invalid');
    const dir: Vec3 = [(hit[0] - origin[0]) / length, (hit[1] - origin[1]) / length, (hit[2] - origin[2]) / length];
    for (const pose of eligible) {
      const resolved = historicalBodyPart(pose, reference, origin, dir, hit, length);
      if (resolved.bodypart !== null)
        return {
          accepted: true,
          bodypart: resolved.bodypart,
          matchedAgeMs: Math.max(0, now - pose.at),
          reason: 'hit',
          zones: resolved.zones,
        };
    }

    return reject('zone-miss');
  }
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** Keep the captured bone pose, translated to the sender-observed target root.
 * An explicit8cm margin accounts for independently advanced remote animation.
 * The translated zones are returned so shotgun victims can regenerate pellets against them. */
function historicalBodyPart(
  pose: Pose,
  reference: Vec3,
  origin: Vec3,
  dir: Vec3,
  hit: Vec3,
  length: number,
): { bodypart: null | PedHitZone['bodypart']; zones: readonly PedHitZone[] } {
  const zones = pose.zones.map(
    (zone): PedHitZone => ({
      ...zone,
      center: [
        zone.center[0] + reference[0] - pose.origin[0],
        zone.center[1] + reference[1] - pose.origin[1],
        zone.center[2] + reference[2] - pose.origin[2],
      ],
    }),
  );

  return {
    bodypart: raycastPedHitZones(origin, dir, length + 0.08, zones)?.bodypart ?? classifyPedHitPoint(hit, zones, 0.08),
    zones,
  };
}
