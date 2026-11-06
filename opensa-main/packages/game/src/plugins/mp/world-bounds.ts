/** Planar rectangle in GTA world metres. An unbounded axis uses +-Infinity. */
export type WorldBounds = Readonly<{ xMax: number; xMin: number; yMax: number; yMin: number }>;

/**
 * SA-MP RPC 17 SetPlayerWorldBounds. Wire (open.mp Shared/NetCode/core.hpp SetWorldBounds,
 * Natives.cpp SetPlayerWorldBounds): one Vector4 written as {x: xMax, y: xMin, z: yMax, w: yMin}.
 * Clearing is the same RPC with +-20000 on both axes (omp_player.inc remarks).
 */
export type WorldBoundsWire = Readonly<{ w: number; x: number; y: number; z: number }>;

/** SA-MP "no bounds" magnitude (the reset value on the wire). */
export const WORLD_BOUNDS_RESET_LIMIT = 20000;

/** Holds the server's current rectangle for the local player; reset on disconnect/new session. */
export class WorldBoundsState {
  private bounds: null | WorldBounds = null;

  current(): null | WorldBounds {
    return this.bounds;
  }

  reset(): void {
    this.bounds = null;
  }

  /** Apply an RPC 17 payload; an unusable or "no bounds" value removes any clamp. */
  set(wire: null | Readonly<Partial<WorldBoundsWire>> | undefined): void {
    this.bounds = parseWorldBounds(wire);
  }
}

/**
 * Horizontal displacement limited so a body never moves further outside the rectangle.
 * Motion along the wall and any motion back inward is untouched; a body already outside
 * is not pulled in or teleported. Non-finite input yields no motion.
 */
export function limitMotion(
  position: readonly [number, number],
  delta: readonly [number, number],
  bounds: null | WorldBounds,
): [number, number] {
  if (!position.every(Number.isFinite) || !delta.every(Number.isFinite)) return [0, 0];
  if (!bounds) return [delta[0], delta[1]];

  return [
    limitAxis(position[0], delta[0], bounds.xMin, bounds.xMax),
    limitAxis(position[1], delta[1], bounds.yMin, bounds.yMax),
  ];
}

/**
 * Wire value to an active rectangle, or null when it constrains nothing or is unusable.
 * Non-finite or inverted/empty axes are ignored rather than trapping the player; the
 * native client behaviour for those inputs is not evidenced locally.
 */
export function parseWorldBounds(wire: null | Readonly<Partial<WorldBoundsWire>> | undefined): null | WorldBounds {
  if (!wire) return null;
  const { w, x, y, z } = wire;
  if (![w, x, y, z].every((value) => typeof value === 'number' && Number.isFinite(value))) return null;
  const [xMax, xMin, yMax, yMin] = [x as number, y as number, z as number, w as number];
  if (xMax <= xMin || yMax <= yMin) return null;
  const xFree = xMax >= WORLD_BOUNDS_RESET_LIMIT && xMin <= -WORLD_BOUNDS_RESET_LIMIT;
  const yFree = yMax >= WORLD_BOUNDS_RESET_LIMIT && yMin <= -WORLD_BOUNDS_RESET_LIMIT;
  if (xFree && yFree) return null;

  return {
    xMax: xFree ? Infinity : xMax,
    xMin: xFree ? -Infinity : xMin,
    yMax: yFree ? Infinity : yMax,
    yMin: yFree ? -Infinity : yMin,
  };
}

function limitAxis(position: number, delta: number, min: number, max: number): number {
  if (delta > 0) return Math.min(delta, Math.max(0, max - position));
  if (delta < 0) return Math.max(delta, Math.min(0, min - position));

  return delta;
}
