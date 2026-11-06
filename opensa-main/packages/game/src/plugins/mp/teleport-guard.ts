/**
 * Defensive guards for server-driven placement (M5-9 browser bug fallout).
 *
 * Wire background: open.mp's `Vehicle::putPlayer` calls `player.setPosition(
 * vehicle->pos)` whenever the player carries a STALE server-side vehicle
 * reference (ours, from a script seating — our foot sync flips the server
 * state to OnFoot but never clears the reference), and scripts like the derby
 * re-seat drivers on the state flip — the result is SetPlayerPos ping-pong to
 * spots the client may not be able to stand on. The guard makes a single bad
 * teleport non-fatal and the respawn fully recover.
 */

/** A teleport target this far BELOW sampled ground counts as buried. */
export const TELEPORT_BURY_TOLERANCE = 1.5;
/** The ground probe casts from this far above the wire z (clears small props). */
export const TELEPORT_RAY_MARGIN = 6;
/** The ground probe's reach below the wire z (no hit in range = unknowable). */
export const TELEPORT_RAY_REACH = 300;

export type SpawnHoldPosition = Readonly<{ x: number; y: number; z: number }>;

/** Bounded protection for the class spawn only; a server teleport supersedes it. */
export class SpawnPlacementGuard {
  private hold: null | SpawnHoldPosition = null;
  private until = 0;

  begin(position: SpawnHoldPosition): void {
    this.hold = { ...position };
    this.until = 0;
  }

  cancel(): void {
    this.hold = null;
    this.until = 0;
  }

  holdOf(): null | SpawnHoldPosition {
    return this.hold;
  }

  settled(nowMs: number): void {
    this.hold = null;
    this.until = nowMs + 6000;
  }

  shouldRescue(currentZ: number, spawnZ: number, nowMs: number): boolean {
    return nowMs < this.until && currentZ < spawnZ - 8;
  }
}

/** A ready server destination this far BELOW the target counts as a hole fall. */
export const SERVER_TELEPORT_FALL_DEPTH = 15;
/** Bounded rescues per server destination; then the fall stays visible. */
export const SERVER_TELEPORT_FALL_RESCUES = 2;

/**
 * Bounded rescue for a server teleport that landed over a streamed-collision
 * hole (e.g. a missing .col trimesh triangle): the ped free-falls through a
 * world that renders fine. Re-issuing the same ready destination re-runs the
 * placement pipeline while the fall is under the bound; a grounding or a NEW
 * server destination resets the count, and after the final rescue the fall
 * stays visible (never a teleport loop).
 */
export class ServerTeleportFallGuard {
  private rescues = 0;

  /** New allowance: a fresh server destination arrived or the ped grounded. */
  reset(): void {
    this.rescues = 0;
  }

  /** True while the ped has fallen more than {@link SERVER_TELEPORT_FALL_DEPTH} below the target. */
  shouldRescue(currentZ: number, targetZ: number): boolean {
    return this.rescues < SERVER_TELEPORT_FALL_RESCUES && currentZ < targetZ - SERVER_TELEPORT_FALL_DEPTH;
  }

  /** Records one issued rescue. */
  noteRescue(): void {
    this.rescues++;
  }
}

/**
 * Sanitize a teleport's z against sampled ground: a target buried deeper than
 * {@link TELEPORT_BURY_TOLERANCE} snaps UP to the ground; everything else
 * (above ground, near-ground, or no ground sample in range) keeps the wire z —
 * the guard never pushes the player DOWN.
 */
export function snapTeleportZ(wireZ: number, groundZ: null | number): number {
  if (groundZ === null) {
    return wireZ;
  }

  return wireZ < groundZ - TELEPORT_BURY_TOLERANCE ? groundZ : wireZ;
}
