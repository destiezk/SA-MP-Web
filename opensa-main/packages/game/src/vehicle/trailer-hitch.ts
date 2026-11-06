import { Quaternion, Vector3 } from 'three';

/**
 * Driver-initiated trailer hitching (docs/trailers-planes-2026-10-30). Pure rules, native Z-up metres.
 *
 * Native rule: `CTrailer::ScanForTowLink` (exe 0x6CF030, reversed `Trailer.cpp:200-222`). A trailer with no tow
 * vehicle (and not FARMTR1) takes its hitch point (`GetTowHitchPos(.., false)` = the model dummy `hookup`,
 * DUMMY_TRAILER_ATTACH = 9) and looks at every vehicle whose position is within 10 m (2D); the first one whose tow
 * bar (`GetTowBarPos(.., false, trailer)`) is within 0.4 m (2D) and 1.0 m (|dz|) of the hitch becomes the tow vehicle.
 * `CAutomobile::GetTowBarPos` (0x6AF250) gives a tow bar only to ROADTRAIN / LINERUNNER / PETRO(tanker) (their
 * `misc_a` frame), UTILITY with UTILTR1, and BAGGAGE with the baggage trailers; every other automobile has none.
 * TOWTRUCK / TRACTOR use hoist/collision-bound formulas and ARTICT3 chains are out of scope here.
 * Dummy positions are the `hookup` / `misc_a` frames of the user's DFFs (evidence/hitch-and-runway.txt).
 */
export const HITCH_SCAN_RADIUS = 10;
/** RELINK_TRAILER_DIFF_LIMIT_XY (exe 0x8D3470). */
export const HITCH_LIMIT_XY = 0.4;
/** RELINK_TRAILER_DIFF_LIMIT_Z (exe 0x8D3474). */
export const HITCH_LIMIT_Z = 1.0;
/** FARMTR1 never scans for a tow vehicle (it is attached by script / tractor rules). */
export const FARMTR1 = 610;
/** [JUDGEMENT] after a manual unhitch the same trailer stays ignored until the tow bar is this far from its hitch. */
export const REARM_DISTANCE = 2;

export type Vec3 = readonly [number, number, number];
export type TowPose = { model: number; position: Vector3; rotation: Quaternion };
export type HitchCandidate = TowPose & { id: number };

export type HitchLink = {
  /** Planar distance bar-to-hitch at the moment of linking (metres). */
  distanceXY: number;
  /** Rigid link seed in the cab frame, hitch snapped exactly onto the tow bar. */
  offsetPosition: [number, number, number];
  offsetRotation: Quaternion;
  trailerId: number;
};

/** `misc_a` frame of each tow-bar cab, `trailers` = the only trailer models it may tow (absent = any hookup model). */
const TOW_BARS: ReadonlyMap<number, { bar: Vec3; trailers?: ReadonlySet<number> }> = new Map([
  [403, { bar: [0, -2.882, -0.185] }], // LINERUN
  [514, { bar: [0, -3.549, -0.185] }], // PETRO
  [515, { bar: [0, -3.327, -0.596] }], // RDTRAIN
  [552, { bar: [0.003, -3.218, -0.252], trailers: new Set([611]) }], // UTILITY + UTILTR1
  [485, { bar: [0, -1.704, -0.158], trailers: new Set([606, 607, 608]) }], // BAGGAGE + baggage trailers
]);

/** `hookup` frame (DUMMY_TRAILER_ATTACH) of every scanning trailer model. */
const HITCHES: ReadonlyMap<number, Vec3> = new Map([
  [435, [0, 6.139, -0.096]], // ARTICT1
  [450, [0, 6.139, -0.096]], // ARTICT2
  [584, [0, 6.818, -0.685]], // PETROTR
  [591, [0, 6.139, -0.096]], // ARTICT3
  [606, [0, 2.247, -0.558]], // BAGBOXA
  [607, [0, 2.247, -0.559]], // BAGBOXB
  [608, [0, 2.621, -0.965]], // TUGSTAIR
  [611, [0.003, 2.085, -0.252]], // UTILTR1
]);

/** Models that may be offered as trailers to a hitching driver. */
export function isHitchTrailerModel(model: number): boolean {
  return HITCHES.has(model) && model !== FARMTR1;
}

/** `CAutomobile::GetTowBarPos(.., false, trailer)`: the cab-local tow bar, or null when it has none for this trailer. */
export function towBarLocal(cabModel: number, trailerModel: number): null | Vec3 {
  const entry = TOW_BARS.get(cabModel);
  if (!entry) return null;
  if (entry.trailers && !entry.trailers.has(trailerModel)) return null;

  return entry.bar;
}

/** True when this model has a tow bar for at least one trailer (the cab-side gate of the per-frame scan). */
export function hasTowBar(cabModel: number): boolean {
  return TOW_BARS.has(cabModel);
}

function toWorld(pose: TowPose, local: Vec3): Vector3 {
  return new Vector3(local[0], local[1], local[2]).applyQuaternion(pose.rotation).add(pose.position);
}

/**
 * The hitch the driven cab would take, or null. `trailers` must already exclude trailers that have a tow vehicle
 * (see {@link HitchTracker}); the nearest tow bar within the native limits wins (native takes the first in scan order).
 */
export function findHitch(cab: TowPose, trailers: readonly HitchCandidate[]): HitchLink | null {
  let best: HitchLink | null = null;
  for (const trailer of trailers) {
    if (trailer.model === FARMTR1) continue;
    const hookup = HITCHES.get(trailer.model);
    const bar = towBarLocal(cab.model, trailer.model);
    if (!hookup || !bar) continue;
    const hitch = toWorld(trailer, hookup);
    if (Math.hypot(cab.position.x - hitch.x, cab.position.y - hitch.y) > HITCH_SCAN_RADIUS) continue;
    const barWorld = toWorld(cab, bar);
    const distanceXY = Math.hypot(barWorld.x - hitch.x, barWorld.y - hitch.y);
    if (!(distanceXY < HITCH_LIMIT_XY) || !(Math.abs(hitch.z - barWorld.z) < HITCH_LIMIT_Z)) continue;
    if (best !== null && best.distanceXY <= distanceXY) continue;
    const offsetRotation = cab.rotation.clone().invert().multiply(trailer.rotation);
    const hookupInCab = new Vector3(hookup[0], hookup[1], hookup[2]).applyQuaternion(offsetRotation);
    best = {
      distanceXY,
      offsetPosition: [bar[0] - hookupInCab.x, bar[1] - hookupInCab.y, bar[2] - hookupInCab.z],
      offsetRotation,
      trailerId: trailer.id,
    };
  }

  return best;
}

/**
 * Per-driver hitch bookkeeping: which trailers are already towed (server RPC 148 / our own links) and which one was just
 * manually unhitched (ignored until the cab backs away, [JUDGEMENT] — natively links only break on overturn/inconsistency).
 */
export class HitchTracker {
  private blocked: null | number = null;
  /** trailer id -> the cab that tows it. */
  private readonly towedBy = new Map<number, number>();

  /** RPC 148 / our own link: this trailer has a tow vehicle. */
  attach(cabId: number, trailerId: number): void {
    this.towedBy.set(trailerId, cabId);
  }

  /** RPC 149 / stream-out of the cab: whatever it towed is loose again. */
  detach(cabId: number): void {
    for (const [trailerId, cab] of this.towedBy) if (cab === cabId) this.towedBy.delete(trailerId);
  }

  /** The driver unhitched `trailerId`: it is loose but ignored until {@link REARM_DISTANCE} separates the pair. */
  unhitch(trailerId: number): void {
    this.towedBy.delete(trailerId);
    this.blocked = trailerId;
  }

  isTowed(trailerId: number): boolean {
    return this.towedBy.has(trailerId);
  }

  reset(): void {
    this.blocked = null;
    this.towedBy.clear();
  }

  /** One scan for the driven cab; the caller then marks the returned trailer towed and seeds its rigid link. */
  scan(cab: TowPose, trailers: readonly HitchCandidate[]): HitchLink | null {
    if (!hasTowBar(cab.model)) return null;
    const eligible = trailers.filter((trailer) => !this.towedBy.has(trailer.id) && !this.isBlocked(cab, trailer));

    return findHitch(cab, eligible);
  }

  private isBlocked(cab: TowPose, trailer: HitchCandidate): boolean {
    if (this.blocked !== trailer.id) return false;
    const hookup = HITCHES.get(trailer.model);
    const bar = towBarLocal(cab.model, trailer.model);
    if (!hookup || !bar) return true;
    const hitch = toWorld(trailer, hookup);
    const barWorld = toWorld(cab, bar);
    if (Math.hypot(barWorld.x - hitch.x, barWorld.y - hitch.y) < REARM_DISTANCE) return true;
    this.blocked = null;

    return false;
  }
}
