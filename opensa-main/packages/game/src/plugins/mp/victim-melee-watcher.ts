import type { Vec3 } from '../../interfaces/world-adapter.interface';
import type { MeleeCombo, MeleeMoveKey } from '../../weapons/melee-dat';

import { meleeArmOf } from '../../weapons/melee-dat';
import { crossedMeleeMarker, meleeMarkerSeconds } from '../../weapons/native-melee-timing';
import {
  type VictimMeleeReaction,
  meleeReactionQuarter,
  meleeStrikeReach,
  victimMeleeDamage,
  victimMeleeReaction,
} from '../../weapons/victim-melee';

/**
 * Inferred victim-side melee detection, one state machine per remote player.
 * The SA-MP wire carries NO strike event (evidence:
 * `samp-web/docs/NATIVE_EVIDENCE.md#melee-victim-native-2026-10-27` "Wire honesty": foot
 * sync 207 delivers only pose + fire bit + an optional AnimationID), so every
 * strike here is a documented inference from the attacker's own sync stream.
 * The recovered native victim rules (`weapons/victim-melee.ts`) stay pure —
 * this watcher only decides WHEN they would fire and returns the structured
 * result; the caller owns `MpHealth` and the knockdown roll.
 *
 * Documented inferences (nothing on the wire establishes them):
 * - Trigger: a Keys fire-bit off→on EDGE while the remote's weapon id maps to a
 *   parsed melee.dat combo via `meleeArmOf` (the attacker side's own mapping).
 *   A remote observed already holding fire on arrival is NOT an attack — only
 *   an observed edge starts one. A re-press during a live move is a fresh
 *   native attack command (SetMove re-dispatch; the previous move's pending
 *   hit is discarded, its animation association is replaced).
 * - Chain: while fire is HELD the attack advances ATTACK1→2→3 at the recovered
 *   native chain markers (strict `crossedMeleeMarker` on `meleeMarkerSeconds`);
 *   ATTACK3's chain crossing ends the chain (the native AGROUND continuation is
 *   outside this slice's ATTACK1..3 vocabulary). A fire release past the
 *   current move's chain marker also ends it.
 * - Clock: unit-rate wall time anchored at the observing update. Native
 *   blend/task speed factors are unrecovered, and the exact SetMove instant
 *   lies between syncs, so a chain advance re-anchors at the observing update.
 * - Detection: at each move's hit marker the strike reaches
 *   `meleeStrikeReach(modelRadius, row.radius, hitLevel)` from the attacker's
 *   synced position — hit iff that distance is strictly below the reach. There
 *   is NO facing test and NO world raycast: native FightStrike (0x6240B0) has
 *   neither (facing is enforced upstream by the control layer). The melee.dat
 *   hitLevel column IS parsed but only as a verbatim letter token ('H'/'L'/…),
 *   and the native numeric hit-level byte (row+0x50+move) mapping is not
 *   established in-tree, so `null` is passed — no ≥4 half-radius extension is
 *   applied and the 7-never-strikes case cannot arise.
 * - Style: the remote's native fighting style is unknown to this watcher and
 *   the combo data exposes no style byte, so the standard style 4 is assumed
 *   for the reaction selector (style >= 4 is the flinch branch's gate; with
 *   moves 0..2 that is the whole assumption).
 * - Reaction: on a detected hit the recovered alive-selector outcome
 *   (`victimMeleeReaction`) rides the detection; the caller presents the clip
 *   on the victim's own ped (partial pose channel). The KO branch's
 *   ApplyMoveForce shove and the flinch's root-motion are recorded, not
 *   simulated (no external-impulse seam on the local character).
 */

/** The foot-sync Keys fire bit — the same bit `footControls` encodes for our own sync. */
const KEY_FIRE = 4;

/** The last strike instant the watcher saw, for the `window.__opensaMp` diagnostic. */
export interface VictimMeleeAttackRecord {
  readonly atMs: number;
  readonly attackerId: number;
  /** The damage the caller should apply; 0 on a miss. */
  readonly damage: number;
  /** False = the move's hit marker crossed but the attacker was out of reach. */
  readonly detected: boolean;
  /** The caller presents this on the victim's own ped (null on a miss / unresolvable). */
  readonly reaction: null | VictimMeleeReaction;
  /** The presented clip (diagnostic via `noteReaction`), null until noted. */
  reactionPresented: null | string;
  readonly move: MeleeMoveKey;
  readonly weaponId: number;
}

/** One resolved hit — what the caller applies (MpHealth + its own reaction). */
export interface VictimMeleeDetection {
  readonly attackerId: number;
  /** The authored melee.dat damage column of the move through `victimMeleeDamage`. */
  readonly damage: number;
  /** The recovered native reaction selector (0x4B3A60) outcome; null when unresolvable. */
  readonly reaction: null | VictimMeleeReaction;
  readonly move: MeleeMoveKey;
  readonly weaponId: number;
}

/** One foot-sync observation of a remote attacker (the watcher derives the fire bit). */
export interface VictimMeleeObservation {
  /** The remote's raw foot-sync Keys word (fire bit 4). */
  readonly keys: number;
  /** The local player's current health — the recovered impact-FX roll input. */
  readonly localHealth: number;
  /** The local player's GTA heading in radians ([ped+0x558] convention, the sync rotation source). */
  readonly localHeading: number;
  /** The local player's position (GTA Z-up). */
  readonly localPosition: Vec3;
  /** The remote's synced position (GTA Z-up). */
  readonly position: Vec3;
  /** The remote's armed weapon id (the foot sync's low 6 bits). */
  readonly weaponId: number;
}

export interface VictimMeleeWatcherDeps {
  /** Parsed melee.dat combos by name (the shared attacker/victim vocabulary). */
  readonly combos: ReadonlyMap<string, MeleeCombo>;
  /** The local player's collision-sphere radius (the character's half-extent x). */
  readonly modelRadius: number;
}

/** One move of the inferred chain in flight (the per-remote attack state). */
interface InferredAttack {
  readonly combo: MeleeCombo;
  hitDone: boolean;
  /** 0..2 = ATTACK1..ATTACK3. */
  readonly index: 0 | 1 | 2;
  readonly startedAtMs: number;
  readonly weaponId: number;
}

interface RemoteState {
  attack: InferredAttack | null;
  /** The last observed fire-bit state; the first observation seeds without an edge. */
  fire: boolean;
  previousAtMs: number;
}

export class VictimMeleeWatcher {
  private last: null | VictimMeleeAttackRecord = null;
  private readonly remotes = new Map<number, RemoteState>();

  constructor(private readonly deps: VictimMeleeWatcherDeps) {}

  /** The remote despawned/left: drop its inferred state (the diagnostic record stays). */
  forget(attackerId: number): void {
    this.remotes.delete(attackerId);
  }

  /** Store the caller's reaction presentation outcome (diagnostics; null = not presented). */
  noteReaction(presented: null | string): void {
    if (this.last !== null) {
      this.last.reactionPresented = presented;
    }
  }

  /**
   * Feed one foot-sync observation. Returns a detection only on a hit (in
   * reach at the move's hit marker); misses are recorded in `snapshot()` with
   * `detected: false`. The caller applies the damage and notes the knockdown.
   */
  observe(attackerId: number, nowMs: number, observation: VictimMeleeObservation): null | VictimMeleeDetection {
    let state = this.remotes.get(attackerId);
    if (state === undefined) {
      // A remote streamed in mid-swing is not an attack start: seed the fire
      // baseline so only an observed off→on edge can trigger.
      state = { attack: null, fire: (observation.keys & KEY_FIRE) !== 0, previousAtMs: nowMs };
      this.remotes.set(attackerId, state);

      return null;
    }

    const arm = meleeArmOf(observation.weaponId);
    if (arm === null || (state.attack !== null && state.attack.weaponId !== observation.weaponId)) {
      state.attack = null; // weapon change aborts the swing like a native weapon switch
    }

    const fireDown = (observation.keys & KEY_FIRE) !== 0;
    const edge = fireDown && !state.fire;
    state.fire = fireDown;
    let detection: null | VictimMeleeDetection = null;
    if (edge && arm !== null) {
      // The edge starts ATTACK1 — or, during a live move, restarts it as a
      // fresh attack command (the previous move's pending hit is discarded).
      state.attack = this.start(nowMs, arm.combo, observation.weaponId);
    } else {
      detection = this.advance(attackerId, nowMs, observation, state);
    }
    state.previousAtMs = nowMs;

    return detection;
  }

  /** Local death (or session end): drop every per-remote state and the record. */
  reset(): void {
    this.remotes.clear();
    this.last = null;
  }

  /** The last inferred strike instant (hit or miss), for the `window.__opensaMp` precedent. */
  snapshot(): null | VictimMeleeAttackRecord {
    return this.last;
  }

  /** Advance the unit-rate marker clock of the live attack. */
  private advance(
    attackerId: number,
    nowMs: number,
    observation: VictimMeleeObservation,
    state: RemoteState,
  ): null | VictimMeleeDetection {
    const attack = state.attack;
    if (attack === null) {
      return null;
    }
    const moveKey = attackKeyOf(attack.index);
    const row = attack.combo.moves.get(moveKey);
    if (row === undefined) {
      state.attack = null; // a combo without the move cannot strike

      return null;
    }
    const previousSeconds = Math.max(0, (state.previousAtMs - attack.startedAtMs) / 1000);
    const currentSeconds = Math.max(0, (nowMs - attack.startedAtMs) / 1000);
    const hitSeconds = meleeMarkerSeconds(row.hit);
    const chainSeconds = meleeMarkerSeconds(row.chain);
    let detection: null | VictimMeleeDetection = null;
    if (!attack.hitDone && hitSeconds !== null && crossedMeleeMarker(previousSeconds, currentSeconds, hitSeconds)) {
      attack.hitDone = true;
      detection = this.strike(attackerId, nowMs, observation, attack, moveKey, row.radius, row.damage);
    }
    if (chainSeconds === null) {
      return detection;
    }
    const chainCrossed = crossedMeleeMarker(previousSeconds, currentSeconds, chainSeconds);
    if (state.fire) {
      if (chainCrossed) {
        // Held fire auto-advances at the native chain marker; ATTACK3's
        // crossing ends the chain (the native AGROUND continuation is out of
        // the slice's ATTACK1..3 vocabulary).
        const next: 1 | 2 = attack.index === 0 ? 1 : 2;
        state.attack = attack.index < 2 ? this.start(nowMs, attack.combo.name, attack.weaponId, next) : null;
      }
    } else if (currentSeconds > chainSeconds) {
      state.attack = null; // fire released past the chain window: nothing more can fire
    }

    return detection;
  }

  private start(nowMs: number, comboName: string, weaponId: number, index: 0 | 1 | 2 = 0): InferredAttack | null {
    const combo = this.deps.combos.get(comboName);
    if (combo === undefined) {
      return null; // melee.dat had no such combo (or no melee.dat at all)
    }

    return { combo, hitDone: false, index, startedAtMs: nowMs, weaponId };
  }

  /** The recovered FightStrike gate at the hit marker; records hit and miss alike. */
  private strike(
    attackerId: number,
    nowMs: number,
    observation: VictimMeleeObservation,
    attack: InferredAttack,
    moveKey: MeleeMoveKey,
    rowRadius: null | number,
    authoredDamage: null | number,
  ): null | VictimMeleeDetection {
    if (rowRadius === null || authoredDamage === null || authoredDamage <= 0) {
      return null; // no authored radius/damage — the recovered geometry cannot be evaluated
    }
    const reach = meleeStrikeReach(
      this.deps.modelRadius,
      rowRadius,
      null, // hit-level column parsed as a letter token only — the numeric mapping is not established in-tree
    );
    const distance = Math.hypot(
      observation.position[0] - observation.localPosition[0],
      observation.position[1] - observation.localPosition[1],
      observation.position[2] - observation.localPosition[2],
    );
    const detected = distance < reach;
    // The native reaction selector runs on hits only; the quarter keys on the
    // victim's live heading (0x5F13F0). The flinch branch also requires the
    // row to author the move's hit reaction (melee.dat FALL_N flags bit).
    const quarter = meleeReactionQuarter(
      observation.position[0] - observation.localPosition[0],
      observation.position[1] - observation.localPosition[1],
      observation.localHeading,
    );
    const reaction = detected
      ? victimMeleeReaction(quarter, attack.index, attack.combo.flags, attack.weaponId)
      : null;
    this.last = {
      atMs: nowMs,
      attackerId,
      damage: detected ? victimMeleeDamage(authoredDamage) : 0,
      detected,
      reaction,
      reactionPresented: null,
      move: moveKey,
      weaponId: attack.weaponId,
    };

    return detected
      ? {
          attackerId,
          damage: this.last.damage,
          reaction,
          move: moveKey,
          weaponId: this.last.weaponId,
        }
      : null;
  }
}

function attackKeyOf(index: 0 | 1 | 2): MeleeMoveKey {
  return index === 0 ? 'ATTACK1' : index === 1 ? 'ATTACK2' : 'ATTACK3';
}
