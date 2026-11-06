import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { SampBodyPart, WeaponHitTarget } from './hit-events';
import type { WeaponPhysicsRay } from './weapon-system';

import { attackClipsOf, type MeleeArmData, type MeleeCombo, type MeleeMoveKey } from './melee-dat';
import { crossedMeleeMarker, meleeMarkerSeconds } from './native-melee-timing';

/**
 * The first melee slice: a local fist/knife swing on the existing fire path
 * (evidence: `samp-web/docs/NATIVE_EVIDENCE.md#melee-evidence-2026-10-23`, recommended
 * first slice + the roadmap 3.2 hard rule).
 *
 * What is AUTHORED (melee.dat, byte-identical in both roots): the move
 * sequence `ATTACK1 → ATTACK2 → ATTACK3` of a combo, the damage column
 * (UNARMED_1 = 6/9/15), the per-move `radius` (0.4) and the `RANGES` reach
 * (1.6). What is NOT established and therefore labelled here, never invented
 * silently:
 * - Hit marker conversion/crossing now follows the native unit-rate clock
 *   (`native-melee-timing.ts`). Native blend/task selection and speed changes
 *   are not established by this bounded correction.
 * - [JUDGEMENT — OPEN 2] the contact test. A segment (`RANGES` long) from the
 *   attacker against the target's hit AABB expanded by the move `radius`
 *   (see {@link meleeContact}); the nearest eligible target wins; the world
 *   raycast seam, when supplied, vetoes an obstructed contact (blocked = miss).
 * - [JUDGEMENT — OPEN 3] the reported body part is TORSO (native melee
 *   hit-level → body-part mapping is unevidenced).
 *
 * The wire consequence stays exactly the proven 0.3.7 melee model: NO bullet
 * sync 206 (non-shootable weapons are rejected there), the ATTACK is reported
 * through RPC 115 OnPlayerGiveTakeDamage with `Taking=false` (the Give path —
 * the victim's own client owns Take authority and all health), and a swing
 * with no eligible target sends nothing.
 */

/** The strike body part reported to the server — [JUDGEMENT] Torso (OPEN 3). */
const STRIKE_BODY_PART: SampBodyPart = 3;

/** Existing provisional chain-input window; not the native authored chain gate. */
export const LEGACY_CHAIN_FRACTION_OF_CLIP = 0.5;

/** The fire-path hook {@link WeaponSystem} drives (absent = no melee behavior at all). */
export interface MeleeDriver {
  /** Drop any in-flight swing (control-suspension boundaries). */
  abort(): void;
  /** One per-frame tick on the fire path; `armed` null = no melee weapon out. */
  update(nowMs: number, fireDown: boolean, armed: MeleeArmData | null): void;
}

/** One eligible contact resolved at a strike instant — what the host reports. */
export interface MeleeStrike {
  readonly bodypart: SampBodyPart;
  readonly combo: string;
  /** The melee.dat damage column of the move (authored data, not a constant). */
  readonly damage: number;
  readonly move: MeleeMoveKey;
  /** The target's id (a remote SA-MP player id in the host's registry). */
  readonly playerId: number;
  readonly weaponId: number;
}

/** Everything the swing state machine needs from the host (all injectable for tests). */
export interface MeleeSwingsDeps {
  /** Parsed melee.dat combos by name (an unknown combo name refuses to swing). */
  readonly combos: ReadonlyMap<string, MeleeCombo>;
  /** Clip durations in seconds (0 = unknown clip) — the local controller's library. */
  readonly durationOf: (clip: string) => number;
  /** The strike direction, normalized GTA Z-up — [JUDGEMENT] the camera-ray seam reused. */
  readonly forwardOf: () => Vec3;
  /** The player's feet position (GTA Z-up). */
  readonly originOf: () => Vec3;
  /** The player's rigid-body handle (excluded from the obstruction raycast). */
  readonly playerBody?: number;
  /** Optional world-collision raycast — [JUDGEMENT] an obstructed contact is a miss. */
  readonly raycast?: WeaponPhysicsRay['raycast'];
  /** Hittable entities (the same {@link WeaponHitTarget} registry the guns use). */
  readonly targetsOf: () => readonly WeaponHitTarget[];
  /** Diagnostic sink for a swing whose clip is not loadable (reported once each). */
  warn?: (message: string) => void;
}

/** A move of the attack chain in flight (the state machine's only state). */
interface Swing {
  readonly clip: string;
  readonly combo: MeleeCombo;
  readonly durationMs: number;
  hitDone: boolean;
  /** The instant the single contact test fires. */
  readonly hitSeconds: number;
  /** 0..2 = ATTACK1..ATTACK3. */
  readonly index: 0 | 1 | 2;
  /** Game-clock timestamp of the update this state was last advanced with (passive browser diagnostic). */
  lastUpdateMs: number;
  readonly moveKey: MeleeMoveKey;
  previousSeconds: number;
  readonly startedAtMs: number;
  readonly weaponId: number;
}

/**
 * The swing state machine + strike seam. Owns no animation, no damage and no
 * wire: presentation is polled via {@link presentation} (the upper-body pose
 * channel scrubs the clip), and eligible contacts are pushed to the
 * {@link onStrike} subscribers — the host turns them into RPC 115 Give
 * reports for remote SA-MP players and nothing else.
 */
export class MeleeSwings implements MeleeDriver {
  private armed: MeleeArmData | null = null;
  private lastFire = false;
  private readonly missingReported = new Set<string>();
  private readonly strikeCbs = new Set<(strike: MeleeStrike) => void>();
  private swing: null | Swing = null;
  private readonly warnedGroups = new Set<string>();

  constructor(private readonly deps: MeleeSwingsDeps) {}

  abort(): void {
    this.swing = null;
  }

  /** Subscribe to eligible contacts (returns an unsubscriber). */
  onStrike(cb: (strike: MeleeStrike) => void): () => void {
    this.strikeCbs.add(cb);

    return (): void => {
      this.strikeCbs.delete(cb);
    };
  }

  /** The in-flight swing's pose source for the upper-body channel (null = none). */
  presentation(nowMs: number): null | { clip: string; startedAtMs: number } {
    const swing = this.swing;
    if (swing === null || nowMs - swing.startedAtMs >= swing.durationMs) {
      return null; // self-expiring: a stalled updater can never present a stale clip
    }

    return { clip: swing.clip, startedAtMs: swing.startedAtMs };
  }

  /** Diagnostics snapshot (the `window.__opensaMp` precedent) for browser verification. */
  snapshot(nowMs: number): {
    armed: null | { combo: string; weaponId: number };
    clip: null | string;
    contact: null | { done: boolean; lastUpdateMs: number; markerMs: number; startedAtMs: number };
    phase: 'idle' | 'striking';
  } {
    const swing = this.swing;
    const live = swing !== null && nowMs - swing.startedAtMs < swing.durationMs;

    return {
      armed: this.armed === null ? null : { combo: this.armed.combo, weaponId: this.armed.weaponId },
      clip: live && swing !== null ? swing.clip : null,
      contact:
        live && swing !== null
          ? {
              done: swing.hitDone,
              lastUpdateMs: swing.lastUpdateMs,
              markerMs: swing.hitSeconds * 1000,
              startedAtMs: swing.startedAtMs,
            }
          : null,
      phase: live ? 'striking' : 'idle',
    };
  }

  update(nowMs: number, fireDown: boolean, armed: MeleeArmData | null): void {
    if (armed === null || armed.combo !== this.armed?.combo || armed.weaponId !== this.armed.weaponId) {
      // Weapon/life/seat changes abort the swing like a native weapon switch.
      this.armed = armed;
      this.swing = null;
    }
    const edge = fireDown && !this.lastFire;
    this.lastFire = fireDown;
    if (this.swing !== null) {
      this.advance(nowMs, edge);

      return;
    }
    if (!edge || this.armed === null) {
      return;
    }
    const combo = this.deps.combos.get(this.armed.combo);
    if (combo === undefined) {
      return; // melee.dat had no such combo (or no melee.dat at all)
    }
    const clips = attackClipsOf(combo);
    if (clips === null) {
      this.warnOnce(
        `melee combo ${combo.name}: anim group ${combo.animGroup} is outside the first melee slice (no swing)`,
      );

      return;
    }
    this.start(nowMs, combo, clips, 0, this.armed.weaponId);
  }

  /** Advance the unit-rate marker clock; preserve the provisional chain policy and clip lifetime. */
  private advance(nowMs: number, edge: boolean): void {
    const swing = this.swing;
    if (swing === null) {
      return;
    }
    if (nowMs - swing.startedAtMs >= swing.durationMs) {
      this.swing = null; // clip end; the next press edge restarts at ATTACK1

      return;
    }
    const currentSeconds = (nowMs - swing.startedAtMs) / 1000;
    if (!swing.hitDone && crossedMeleeMarker(swing.previousSeconds, currentSeconds, swing.hitSeconds)) {
      swing.hitDone = true;
      this.resolve(swing);
    }
    swing.previousSeconds = currentSeconds;
    swing.lastUpdateMs = nowMs;
    // Preserve the existing provisional chain window independently of the corrected marker.
    // Native command queueing/chain eligibility is outside this slice.
    if (edge && swing.index < 2 && nowMs - swing.startedAtMs >= LEGACY_CHAIN_FRACTION_OF_CLIP * swing.durationMs) {
      const clips = attackClipsOf(swing.combo);
      if (clips !== null) {
        const next: 1 | 2 = swing.index === 0 ? 1 : 2;
        this.start(nowMs, swing.combo, clips, next, swing.weaponId);
      }
    }
  }

  private report(strike: MeleeStrike): void {
    for (const cb of this.strikeCbs) cb(strike);
  }

  /** Contact resolution: nearest eligible target, obstruction veto, one Give report. */
  private resolve(swing: Swing): void {
    const damage = swing.combo.moves.get(swing.moveKey)?.damage ?? null;
    if (damage === null || damage <= 0) {
      return; // no authored damage (e.g. ABLOCK) — nothing to report
    }
    const origin = this.deps.originOf();
    const forward = normalize(this.deps.forwardOf());
    const range = swing.combo.ranges ?? 0;
    const radius = swing.combo.moves.get(swing.moveKey)?.radius ?? 0;
    let best: null | { distanceSq: number; target: WeaponHitTarget } = null;
    for (const target of this.deps.targetsOf()) {
      if (!meleeContact(origin, forward, range, radius, target)) {
        continue;
      }
      const center = target.center();
      const distanceSq = (center[0] - origin[0]) ** 2 + (center[1] - origin[1]) ** 2 + (center[2] - origin[2]) ** 2;
      if (best === null || distanceSq < best.distanceSq) {
        best = { distanceSq, target };
      }
    }
    if (best === null) {
      return; // near/miss negative: no eligible target, nothing is reported
    }
    const center = best.target.center();
    const toTarget: Vec3 = [center[0] - origin[0], center[1] - origin[1], center[2] - origin[2]];
    const distance = Math.hypot(...toTarget);
    if (distance > 0 && this.deps.raycast !== undefined) {
      const hit = this.deps.raycast(origin, normalize(toTarget), distance, this.deps.playerBody);
      if (hit !== null) {
        return; // [JUDGEMENT] solid world between attacker and target: blocked = miss
      }
    }
    this.report({
      bodypart: STRIKE_BODY_PART,
      combo: swing.combo.name,
      damage,
      move: swing.moveKey,
      playerId: best.target.id,
      weaponId: swing.weaponId,
    });
  }

  private start(
    nowMs: number,
    combo: MeleeCombo,
    group: { bank: string; clips: readonly [string, string, string] },
    index: 0 | 1 | 2,
    weaponId: number,
  ): void {
    const clip = group.clips[index];
    const durationMs = this.deps.durationOf(clip) * 1000;
    if (durationMs <= 0) {
      // The evidenced clip is not loadable (e.g. knife_1 lives in the non-PED
      // `knife` library, which ped.ifp verifiably does not carry): no swing at
      // all rather than an invented timing anchor.
      if (!this.missingReported.has(clip)) {
        this.missingReported.add(clip);
        this.deps.warn?.(`melee combo ${combo.name}: clip ${clip} is not loadable (no swing)`);
      }

      return;
    }
    const moveKey = attackKeyOf(index);
    const move = combo.moves.get(moveKey);
    const hitSeconds = move === undefined ? null : meleeMarkerSeconds(move.hit);
    if (hitSeconds === null || hitSeconds * 1000 >= durationMs) {
      return;
    }
    this.swing = {
      clip,
      combo,
      durationMs,
      hitDone: false,
      hitSeconds,
      index,
      lastUpdateMs: nowMs,
      moveKey,
      previousSeconds: 0,
      startedAtMs: nowMs,
      weaponId,
    };
  }

  private warnOnce(message: string): void {
    if (this.warnedGroups.has(message)) {
      return;
    }
    this.warnedGroups.add(message);
    this.deps.warn?.(message);
  }
}

/**
 * One upper-body pose slot serves both partial combat anims — the attack swing
 * scrub and the victim reaction (hita_N flinch / KO stagger): the most recent
 * start wins (the documented deviation from the native layered associations,
 * evidence: `samp-web/docs/NATIVE_EVIDENCE.md#melee-reactions-native-2026-10-28`). Both
 * inputs are the self-expiring presentations ({@link MeleeSwings.presentation}
 * and the host's reaction presentation); null = not live. Pure: the weapon pose
 * channel and the outgoing foot-sync AnimationID derivation share this single
 * rule, so the sent id always names the clip the own ped scrubs.
 */
export function composeMeleePose(
  swing: null | { clip: string; startedAtMs: number },
  reaction: null | { clip: string; startedAtMs: number },
): null | { clip: string; startedAtMs: number } {
  if (swing === null) {
    return reaction;
  }
  if (reaction === null) {
    return swing;
  }

  return reaction.startedAtMs > swing.startedAtMs ? reaction : swing;
}

/**
 * [JUDGEMENT — OPEN 2] the contact test: the target's hit AABB expanded by the
 * move's authored `radius` must intersect the `RANGES`-long strike segment
 * from the attacker (slab test). Pointing away from the target fails it
 * naturally (the "behind" case); the effective reach is `range + radius`.
 */
export function meleeContact(
  origin: Vec3,
  forward: Vec3,
  range: number,
  radius: number,
  target: Pick<WeaponHitTarget, 'center' | 'halfExtents'>,
): boolean {
  const center = target.center();
  const extents = target.halfExtents;
  let entry = 0;
  let exit = 1;
  for (let axis = 0; axis < 3; axis++) {
    const min = center[axis] - extents[axis] - radius;
    const max = center[axis] + extents[axis] + radius;
    const displacement = forward[axis] * range;
    if (Math.abs(displacement) < 1e-9) {
      if (origin[axis] < min || origin[axis] > max) {
        return false;
      }

      continue;
    }
    let near = (min - origin[axis]) / displacement;
    let far = (max - origin[axis]) / displacement;
    if (near > far) {
      const swap = near;
      near = far;
      far = swap;
    }
    entry = Math.max(entry, near);
    exit = Math.min(exit, far);
    if (entry > exit) {
      return false;
    }
  }

  return true;
}

function attackKeyOf(index: 0 | 1 | 2): MeleeMoveKey {
  return index === 0 ? 'ATTACK1' : index === 1 ? 'ATTACK2' : 'ATTACK3';
}

function normalize(v: Vec3): Vec3 {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;

  return [v[0] / length, v[1] / length, v[2] / length];
}
