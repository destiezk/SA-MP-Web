import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { PedHitZone } from '../plugins/mp/ped-hit-zones';
import type { SampBodyPart } from './hit-events';

import { raycastPedHitZones } from '../plugins/mp/ped-hit-zones';
import { createShotgunPelletPattern } from './shotgun-pattern';

export { shotgunPelletCount } from './shotgun-pattern';

/** One pellet-segment collision witness, in the caller's entity geometry space. */
export interface ShotgunSegmentHit {
  readonly bodypart?: SampBodyPart;
}

export interface ShotgunPelletAggregate {
  /** Body part of the last successful pellet, as native damage aggregation uses. */
  readonly bodypart: null | SampBodyPart;
  /** Collided pellets (native counts collision fractions below 1). */
  readonly count: number;
  /** Total pellets in the pattern (15 pump/sawn, 8 SPAS). */
  readonly total: number;
}

export interface ShotgunPelletInputBase {
  /** weapon.dat accuracy scalar (column R). */
  readonly accuracy: number;
  /** Unit outward normal at the coarse entity collision. */
  readonly normal: Vec3;
  /** Shot muzzle in GTA Z-up. */
  readonly origin: Vec3;
  /** Ped forward for near-vertical shots; a horizontal fallback axis keeps the annulus valid. */
  readonly ownerForward?: Vec3;
  /** Coarse entity collision point in GTA Z-up. */
  readonly point: Vec3;
  /** Native rand()/32767-style closed [0,1] samples, injected for determinism. */
  readonly random: () => number;
  /** weapon.dat name (`SHOTGUN`, `SAWNOFF`, `SPAS12`). */
  readonly weapon: string;
}

/** NativeSetUpPelletCol entity branch plus per-pellet collision counting/aggregation.
 * The segment seam is the shooter's target raycast or the victim's own zone set. */
export function aggregateShotgunPellets(
  input: ShotgunPelletInputBase & {
    /** Collide one pellet segment [from, from + dir·length] against the entity. */
    readonly segmentHit: (from: Vec3, dir: Vec3, length: number) => null | ShotgunSegmentHit;
  },
): null | ShotgunPelletAggregate {
  const pattern = createShotgunPelletPattern(input);
  if (pattern === null) return null;
  let count = 0;
  let bodypart: null | SampBodyPart = null;
  for (const line of pattern.lines) {
    const delta: Vec3 = [line.to[0] - line.from[0], line.to[1] - line.from[1], line.to[2] - line.from[2]];
    const length = Math.hypot(delta[0], delta[1], delta[2]);
    if (!Number.isFinite(length) || length <= 0) continue;
    const hit = input.segmentHit(line.from, [delta[0] / length, delta[1] / length, delta[2] / length], length);
    if (hit === null) continue;
    count += 1;
    if (hit.bodypart !== undefined) bodypart = hit.bodypart;
  }

  return { bodypart, count, total: pattern.lines.length };
}

/** Coarse entity-collision normal for a victim-side reconstruction: the nearest zone entry
 * along the shooter's segment, else the nearest zone through the reported point. */
export function shotgunCoarseNormal(
  origin: Vec3,
  point: Vec3,
  zones: readonly PedHitZone[],
): null | Vec3 {
  const length = Math.hypot(point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]);
  if (!Number.isFinite(length) || length <= 1e-6) return null;
  const dir: Vec3 = [(point[0] - origin[0]) / length, (point[1] - origin[1]) / length, (point[2] - origin[2]) / length];
  const ray = raycastPedHitZones(origin, dir, length + 0.08, zones);
  if (ray !== null) return sphereNormal(ray.point, zones, dir);
  let best: null | { center: Vec3; distance: number } = null;
  for (const zone of zones) {
    if (!zone.center.every(Number.isFinite) || !Number.isFinite(zone.radius) || zone.radius <= 0) continue;
    const distance = Math.hypot(point[0] - zone.center[0], point[1] - zone.center[1], point[2] - zone.center[2]);
    if (distance <= zone.radius + 0.08 && (best === null || distance / zone.radius < best.distance)) {
      best = { center: [...zone.center], distance: distance / zone.radius };
    }
  }
  if (best === null) return null;
  const normal = subtract(point, best.center);
  const normalLength = Math.hypot(normal[0], normal[1], normal[2]);

  return normalLength <= 1e-6 ? [-dir[0], -dir[1], -dir[2]] : scale(normal, 1 / normalLength);
}

/** A horizontal fallback axis for near-vertical shots when no ped forward is available.
 * Any axis perpendicular to the shot keeps the native annulus geometry valid; the random
 * angles are uniform over the full turn, so the pellet distribution is unchanged. */
export function shotgunFallbackAxis(origin: Vec3, point: Vec3): Vec3 {
  const horizontal: Vec3 = [point[0] - origin[0], point[1] - origin[1], 0];
  const length = Math.hypot(horizontal[0], horizontal[1]);

  return length <= 1e-6 ? [1, 0, 0] : [horizontal[0] / length, horizontal[1] / length, 0];
}

function sphereNormal(point: Vec3, zones: readonly PedHitZone[], dir: Vec3): Vec3 {
  let best: null | { center: Vec3; distance: number } = null;
  for (const zone of zones) {
    if (!zone.center.every(Number.isFinite) || !Number.isFinite(zone.radius) || zone.radius <= 0) continue;
    const distance = Math.hypot(point[0] - zone.center[0], point[1] - zone.center[1], point[2] - zone.center[2]);
    if (distance <= zone.radius + 1e-6 && (best === null || distance < best.distance)) {
      best = { center: [...zone.center], distance };
    }
  }
  if (best === null) return [-dir[0], -dir[1], -dir[2]];
  const normal = subtract(point, best.center);
  const length = Math.hypot(normal[0], normal[1], normal[2]);

  return length <= 1e-6 ? [-dir[0], -dir[1], -dir[2]] : scale(normal, 1 / length);
}

function scale(vector: Vec3, scalar: number): Vec3 {
  return [vector[0] * scalar, vector[1] * scalar, vector[2] * scalar];
}

function subtract(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
