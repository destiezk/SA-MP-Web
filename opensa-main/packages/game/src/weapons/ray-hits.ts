import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { SampBodyPart, WeaponHitTarget } from './hit-events';

/** Nearest detailed target shape or ordinary target AABB along a ray. */
export interface TargetRayHit {
  readonly bodypart?: SampBodyPart;
  /** Unit outward normal from the detailed shape, when it supplies one. */
  readonly normal?: Vec3;
  readonly point: Vec3;
  readonly target: WeaponHitTarget;
  /** Distance along the (normalized) ray direction. */
  readonly toi: number;
}

/**
 * Query detailed animated geometry when supplied, otherwise the ordinary target AABB.
 * The caller compares the nearest target result against actual world-collision distance.
 */
export function nearestTargetHit(
  origin: Vec3,
  dir: Vec3,
  maxToi: number,
  targets: readonly WeaponHitTarget[],
): null | TargetRayHit {
  let best: null | TargetRayHit = null;
  for (const target of targets) {
    const detailed = target.raycast?.(origin, dir, maxToi);
    const toi = target.raycast
      ? (detailed?.toi ?? null)
      : rayBoxToi(origin, dir, target.center(), target.halfExtents, maxToi);
    if (toi !== null && Number.isFinite(toi) && toi >= 0 && toi <= maxToi && (best === null || toi < best.toi)) {
      const point = detailed?.point ?? pointAlong(origin, dir, toi);
      if (!point.every(Number.isFinite)) continue;
      best = {
        ...(detailed?.bodypart !== undefined ? { bodypart: detailed.bodypart } : {}),
        ...(detailed?.normal !== undefined ? { normal: detailed.normal } : {}),
        point,
        target,
        toi,
      };
    }
  }

  return best;
}

/** Point along a ray at distance `toi` (origin + dir·toi). */
export function pointAlong(origin: Vec3, dir: Vec3, toi: number): Vec3 {
  return [origin[0] + dir[0] * toi, origin[1] + dir[1] * toi, origin[2] + dir[2] * toi];
}

/**
 * Ray vs axis-aligned box (slab method), GTA Z-up. Returns the entry distance along `dir`, or
 * null when the ray misses / the box is entirely behind the origin / the entry is past `maxToi`.
 * A ray starting inside the box returns 0.
 */
export function rayBoxToi(
  origin: readonly [number, number, number],
  dir: readonly [number, number, number],
  center: readonly [number, number, number],
  halfExtents: readonly [number, number, number],
  maxToi: number,
): null | number {
  let enter = 0;
  let exit = maxToi;
  for (let axis = 0; axis < 3; axis += 1) {
    const distance = center[axis] - origin[axis];
    if (dir[axis] === 0) {
      // Parallel slab: outside → miss (inside → this axis constrains nothing).
      if (Math.abs(distance) > halfExtents[axis]) {
        return null;
      }

      continue;
    }
    let near = (distance - halfExtents[axis]) / dir[axis];
    let far = (distance + halfExtents[axis]) / dir[axis];
    if (near > far) {
      [near, far] = [far, near];
    }
    enter = Math.max(enter, near);
    exit = Math.min(exit, far);
    if (enter > exit) {
      return null;
    }
  }

  return enter;
}
