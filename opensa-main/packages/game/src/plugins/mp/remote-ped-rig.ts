import type { AnimationData } from '@samp-web/netcode/index.js';
import type { Matrix4, Object3D } from 'three';

import type { AnimationLibraryStore } from './animation-library-store';

import { resolvePedBoneWorldMatrix } from '../../adapters/gta-sa-ped-bones';
import { crouchLocomotion } from '../../character/crouching';
import { animationOfId } from './animation-index';
import { classifyAnimationLibrary } from './animation-library-policy';
import { createRetryGate } from './animation-library-retry';
import { libraryClipOfSpecialAction } from './special-action-animations';

/** Clip lookup the pure decision functions consult (`duration` 0 = unknown clip). */
export interface ClipLibrary {
  duration(name: string): number;
}

/** What `MpWorldDeps.loadPed` / `ActorSystemDeps.loadPed` resolve: the oriented ped wrapper + its rig (null = no skeleton). */
export interface LoadedPed {
  object: Object3D;
  /** Optional exclusive-resource owner; called after the rig stops on replacement, stream-out or stale load.
   * Omit for borrowed/cached model resources, which remain owned by their loader.
   */
  release?: () => void;
  rig: null | RemotePedRig;
}

/** What a state-driven channel is doing (diagnostics). `ignored` = a PED-library or unknown id, which stays pose-driven. */
export type PoseAnimationChannelState = 'ignored' | 'none' | 'pending' | 'playing' | 'unsupported';

export interface PoseAnimationState {
  animationId: number;
  id: PoseAnimationChannelState;
  special: PoseAnimationChannelState;
}

export interface RemotePedRigOptions {
  /**
   * Non-PED animation libraries (default-off, see `ANIMATION_LIBRARIES_ENABLED`). Omitted = only the
   * PED library plays, exactly as before; every other library is reported and ignored.
   */
  libraries?: AnimationLibraryStore;
  /** The animated model root — ties a live rig to its entity wrapper (the host's rig diagnostic reads it). */
  root?: Object3D;
  /** Diagnostic sink for unsupported animation libraries / unknown clips (reported once each, process-wide). */
  warn?: (message: string) => void;
}

export interface ResolveScriptedOptions {
  /** A `failed` library is requested again (a fresh ApplyAnimation); pending re-resolution never retries. */
  retryFailed?: boolean;
}

/**
 * The slice of `AnimationController` the rig drives — narrow so tests mock it
 * and the host hands the real controller in unchanged (it matches structurally).
 */
export interface RigController {
  /** Optional teardown (stop every mixer action); called by {@link RemotePedRig.dispose}. */
  dispose?(): void;
  /** Duration (seconds) of a clip, 0 when the library has no such clip. */
  duration(name: string): number;
  /** Crossfade to a clip; `loop` false plays it once and holds the last pose. */
  play(name: string, fade?: number, loop?: boolean): void;
  /**
   * Procedural recoil kick for the frame (1 at the shot, 0 at rest) — an
   * overlay on top of whatever clip plays, not a state. Optional: controllers
   * without it ignore {@link RemotePedRig.applyRecoil} (the rig still works).
   */
  setRecoilKick?(kick: number): void;
  /** Scale the current clip's playback rate (0 holds the current frame). */
  setSpeed(scale: number): void;
  update(delta: number): void;
}

/** What the rig picked for the frame (the mock controller in tests records the same). */
export interface RigDecision {
  /** Lowercased ped.ifp clip name, or a `"<lib>:<name>"` library clip key. */
  clip: string;
  /** Crossfade seconds. */
  fade: number;
  loop: boolean;
  source: RigSource;
  /** Playback scale (locomotion speed match; 0 holds the current frame). */
  speed: number;
}

/** The per-tick decision inputs — {@link RemotePedRig.apply} derives the `*SinceMs` clocks from {@link RigPose} changes. */
export interface RigInput {
  aiming: boolean;
  /** State-driven library clip from the foot-sync AnimationID (undefined/null = none). Outranks crouch, special actions and aiming. */
  animationClip?: null | ScriptedClip;
  dead: boolean;
  /** Rig clock (ms) when the RPC 26 enter announcement arrived; null = not entering. */
  enteringSinceMs: null | number;
  /** Received movement is behind the received ped facing (crouch locomotion only). */
  movingBackwards?: boolean;
  nowMs: number;
  scripted: null | ScriptedClip;
  seated: null | SeatRole;
  /** SA-MP special action id (0 = none). */
  specialAction: number;
  /** Rig clock (ms) when the current special action id was first seen. */
  specialActionSinceMs: number;
  /** Library clip of the special action (carry, smoke, drink); undefined/null = none. Plays after the ped.ifp special actions. */
  specialLibraryClip?: null | ScriptedClip;
  /** Planar ground speed (units/s). */
  speed: number;
}

/** What an entity knows about its remote each tick. */
export interface RigPose {
  aiming: boolean;
  dead: boolean;
  /** RPC 26 announced a vehicle entry that has not seated yet. */
  enteringVehicle: boolean;
  movingBackwards?: boolean;
  seated: null | SeatRole;
  /** SA-MP special action id (0 = none). */
  specialAction: number;
  /** Planar ground speed (units/s). */
  speed: number;
}

export type RigSource =
  | 'aim'
  | 'animation'
  | 'crouch'
  | 'dead'
  | 'entering'
  | 'locomotion'
  | 'scripted'
  | 'seated'
  | 'special';

/** An RPC 86 / 173 animation resolved onto a ped.ifp clip (or a `"<lib>:<name>"` library clip). */
export interface ScriptedClip {
  /** Crossfade seconds (from SA-MP's blend delta). */
  fade: number;
  /** Hold the last frame once the clip/timer ends (SA-MP `freeze`). */
  freeze: boolean;
  loop: boolean;
  /** Lowercased ped.ifp clip name, or the lowercased `"<lib>:<name>"` key of a library clip. */
  name: string;
  /** Rig clock (ms) when it started. */
  startedAt: number;
  /** SA-MP `time` (ms): 0 = natural length (loop forever / play once). */
  time: number;
}

/** The outcome of {@link resolveScripted}. */
export type ScriptedResolution =
  | { clip: ScriptedClip; kind: 'clip' }
  | { kind: 'pending'; lib: string }
  | { kind: 'unsupported'; reason: UnsupportedReason };

export type SeatRole = 'driver' | 'passenger';

/**
 * Why an RPC 86/173 animation cannot play. `blocked` (denied library) and `preload` (`<LIB>:null`) are
 * silent by design; `no-libraries` is a build without a store (the legacy "only PED" message).
 */
export type UnsupportedReason =
  | 'blocked'
  | 'failed'
  | 'no-libraries'
  | 'not-allowlisted'
  | 'preload'
  | 'unavailable'
  | 'unknown-clip';

/** An animation held back until its library has loaded. */
interface PendingAnimation {
  anim: AnimationData;
  /** The rig clock the animation arrived on — the clip starts as if it had played from here. */
  nowMs: number;
}

/** A state-driven library animation (foot-sync AnimationID or a special action); `clip` is null while its library loads. */
interface PoseAnimation {
  action?: number;
  anim: AnimationData;
  clip: null | ScriptedClip;
  nowMs: number;
}

/** Clip names (lowercased, matching `ped.ifp` — the only animation library the asset build packs). */
export const RIG_CLIPS = {
  aim: 'gun_stand',
  dead: 'ko_shot_front',
  driver: 'car_sit',
  enter: 'car_getin_lhs',
  idle: 'idle_stance',
  passenger: 'car_sitp',
  run: 'run_civi',
  walk: 'walk_civi',
} as const;

/** Crossfade between rig states (the local character uses the same). */
const FADE = 0.12;
/** Ground speed (units/s) the walk/run clips are authored at (root motion in ped.ifp) — see `character-animation.system.ts`. */
const AUTHORED_WALK_SPEED = 1.52;
const AUTHORED_RUN_SPEED = 4.31;
const MIN_PLAYBACK = 0.6;
const MAX_PLAYBACK = 2.2;
/** Below this planar speed a remote idles (interpolation jitter stays idle). */
const IDLE_MAX_SPEED = 0.5;
/** At/above this planar speed the run clip plays (the midpoint of the authored walk/run speeds). */
const RUN_MIN_SPEED = (AUTHORED_WALK_SPEED + AUTHORED_RUN_SPEED) / 2;
/** Clamp for the crossfade derived from SA-MP's blend delta (`1 / delta` seconds). */
const MIN_SCRIPTED_FADE = 0.05;
const MAX_SCRIPTED_FADE = 1;
/** How long a relayed bullet's (206) recoil kick lasts — a one-shot per shot. */
export const RECOIL_MS = 180;
/** The animation library that always plays (the others only through the opt-in library store). */
const PED_LIBRARY = 'PED';
/** The ped.ifp fight attack clips (fighta_* ...) admitted through foot-sync AnimationID. */
const FIGHT_CLIP = /^fight/i;
/**
 * The ped.ifp victim reaction clips admitted through foot-sync AnimationID: exactly the clips
 * `victimMeleeReaction` can select (weapons/victim-melee.ts) — the hita_N front flinches (table
 * ids 1170-1172) and the KO skid/spin staggers by direction quarter (1208-1211; evidence:
 * samp-web/docs/NATIVE_EVIDENCE.md#melee-reactions-native-2026-10-28). Other PED ids inside the 1170-1211 window
 * (HIT_*, KO_SHOT_*, IDLE_*, ...) are not reactions and stay pose-driven.
 */
const REACTION_CLIPS: ReadonlySet<string> = new Set([
  'hita_1',
  'hita_2',
  'hita_3',
  'ko_skid_back',
  'ko_skid_front',
  'ko_spin_l',
  'ko_spin_r',
]);
/** A failed library is loaded again by a fresh ApplyAnimation at most this often (ms of `performance.now()`). */
const MIN_LIBRARY_RETRY_MS = 10_000;
/** Wire strings are cut to this many characters in library-path messages and report keys. */
const MAX_REPORTED_NAME = 48;
/** Library-path diagnostics (unknown clip, not enabled, ...) stop being reported past this many keys. */
const MAX_LIBRARY_REPORTS = 256;

/** A special action's clips: `once` plays first (if it exists), then `loop` holds (if it exists). */
interface SpecialActionClips {
  loop?: string;
  once?: string;
}

/**
 * SA-MP special action ids → ped.ifp clips. Dances (5-8), drink/smoke (20-23),
 * cuffed (24), carry (25) and pissing (26) live in other libraries, so they stay
 * on the entity's marker cube ({@link RemotePedRig.supportsSpecialAction} false).
 */
const SPECIAL_ACTION_CLIPS: Readonly<Partial<Record<number, SpecialActionClips>>> = {
  1: { loop: 'weapon_crouch' }, // duck
  10: { loop: 'handsup' },
  11: { loop: 'phone_talk', once: 'phone_in' }, // using a cellphone
  12: { loop: 'seat_idle' }, // sitting
  13: { once: 'phone_out' }, // stop using the cellphone
};

/** Libraries / clips already reported through `warn` (once each, process-wide). */
const reported = new Set<string>();
/** How many keys the library path (non-PED, store present) added to {@link reported}. */
let libraryReports = 0;
/** Gates the reload of a failed library (see {@link MIN_LIBRARY_RETRY_MS}). */
const retryGate = createRetryGate(MIN_LIBRARY_RETRY_MS, () => performance.now());

/** Live (undisposed) rigs — remote players and script actors all register here on construction. */
const liveRigs = new Set<RemotePedRig>();

/**
 * Drives a remote ped's skeleton (remote players, script actors) through the
 * same IFP clips the local character uses. {@link apply} runs once per frame:
 * it derives the clip from the entity's pose through {@link rigStateOf}
 * (dead > scripted > seated > entering > animation-id clip > crouch / special
 * action > special-action library clip > aiming > locomotion),
 * crossfades the controller, scales walk/run playback to the actual speed and
 * ticks the mixer. RPC 86/173 `ApplyAnimation` goes through
 * {@link applyScripted}; only the `PED` library is available.
 */
export class RemotePedRig {
  /** The foot-sync AnimationID last handed to {@link setAnimationId} (0 = none). */
  private animationId = 0;
  private beforePose: (() => void) | null = null;
  private readonly controller: RigController;
  private disposed = false;
  private enteringSinceMs: null | number = null;
  private idAnimation: null | PoseAnimation = null;
  private idState: PoseAnimationChannelState = 'none';
  /** Reused per-frame decision input — the hot path allocates nothing (V8 escape analysis is a hope, not a plan). */
  private readonly input: RigInput = {
    aiming: false,
    animationClip: null,
    dead: false,
    enteringSinceMs: null,
    movingBackwards: false,
    nowMs: 0,
    scripted: null,
    seated: null,
    specialAction: 0,
    specialActionSinceMs: 0,
    specialLibraryClip: null,
    speed: 0,
  };
  private last: null | RigDecision = null;
  /** The rig clock of the last {@link apply} (the browser-side diagnostic reads it as proof of advance). */
  private lastNowMs = 0;
  /** Non-PED library store (undefined = PED only, the accepted behaviour). */
  private readonly libraries: AnimationLibraryStore | undefined;
  /** An RPC 86/173 whose library is still loading: resolved in {@link apply} with its ORIGINAL arrival clock. */
  private pending: null | PendingAnimation = null;
  /** Rig clock (ms) of the last relayed bullet (206); null = none landed. */
  private recoilAtMs: null | number = null;
  /** The kick written to the controller last frame (0 = rest) — a repeated 0 writes nothing. */
  private recoilKick = 0;
  /** The animated model root (diagnostics — matches this rig to its entity wrapper). */
  private readonly root: null | Object3D;
  private scripted: null | ScriptedClip = null;
  private specialAction = 0;
  private specialActionSinceMs = 0;
  private specialAnimation: null | PoseAnimation = null;
  private specialState: PoseAnimationChannelState = 'none';
  private readonly warn: (message: string) => void;

  constructor(controller: RigController, options: RemotePedRigOptions = {}) {
    this.controller = controller;
    this.libraries = options.libraries;
    this.root = options.root ?? null;
    this.warn = options.warn ?? ((): void => undefined);
    liveRigs.add(this);
  }

  /** Drive the skeleton for this frame: pick the clip for the pose, crossfade, scale, tick the mixer. */
  apply(pose: RigPose, nowMs: number, deltaSeconds: number): RigDecision {
    this.beforePose?.();
    this.lastNowMs = nowMs;
    this.track(pose, nowMs);
    if (this.pending !== null) {
      this.resolvePending(pose.dead);
    }
    if (this.libraries !== undefined) {
      this.updatePoseAnimations(pose);
    }
    if (this.scripted !== null && (pose.dead || scriptedPhase(this.scripted, nowMs, this.controller) === 'ended')) {
      this.scripted = null; // played out (or a death ended it, like the vanilla client)
    }
    const input = this.input;
    input.aiming = pose.aiming;
    input.dead = pose.dead;
    input.enteringSinceMs = this.enteringSinceMs;
    input.movingBackwards = pose.movingBackwards ?? false;
    input.nowMs = nowMs;
    input.scripted = this.scripted;
    input.seated = pose.seated;
    input.specialAction = this.specialAction;
    input.specialActionSinceMs = this.specialActionSinceMs;
    input.speed = pose.speed;
    input.animationClip = this.idAnimation?.clip ?? null;
    input.specialLibraryClip = this.specialAnimation?.clip ?? null;
    const decision = rigStateOf(input, this.controller);
    this.controller.play(decision.clip, decision.fade, decision.loop);
    this.controller.setSpeed(decision.speed);
    this.controller.update(deltaSeconds);
    this.applyRecoilKick(nowMs);
    this.last = decision;

    return decision;
  }

  /**
   * A relayed bullet (packet 206) the remote fired: a one-shot recoil kick on
   * top of whatever plays (aim hold, usually) — ped.ifp has no standing
   * fire-recoil clip, and the game itself kicks the body procedurally.
   */
  applyRecoil(nowMs: number): void {
    this.recoilAtMs = nowMs;
  }

  /**
   * RPC 86 ApplyAnimation / 173 ApplyActorAnimation: play a ped.ifp clip over
   * everything but death. Returns false (and reports once) when the library
   * is not `PED` (without a library store) or the clip is unknown — the pose
   * stays as it was. With a store, an allowlisted library that is still
   * loading is kept as pending (returns true) and starts when it is ready,
   * timed from `nowMs` (the arrival), not from the load completion.
   */
  applyScripted(anim: AnimationData, nowMs: number): boolean {
    const resolution = resolveScripted(anim, nowMs, this.controller, this.libraries, { retryFailed: true });
    if (resolution.kind === 'pending') {
      this.pending = { anim, nowMs };

      return true;
    }
    if (resolution.kind === 'unsupported') {
      this.report(anim, resolution.reason);

      return false;
    }
    this.pending = null;
    this.scripted = resolution.clip;

    return true;
  }

  /** RPC 113 SA-MP bone ID → the live animated basis in Three scene WORLD space. */
  boneWorldMatrixOf(boneId: number): Matrix4 | null {
    return this.disposed ? null : resolvePedBoneWorldMatrix(this.root, boneId);
  }

  /** RPC 87 ClearAnimations / 174 ClearActorAnimations: back to the pose-driven clips. */
  clearScripted(): void {
    this.scripted = null;
    this.pending = null;
  }

  /** The rig clock of the last {@link apply} (0 before the first; diagnostics). */
  clockMs(): number {
    return this.lastNowMs;
  }

  /** The last frame's decision (null before the first {@link apply}). */
  decisionOf(): null | RigDecision {
    return this.last;
  }

  dispose(): void {
    this.beforePose?.();
    this.beforePose = null;
    this.disposed = true;
    liveRigs.delete(this);
    this.controller.dispose?.();
    this.scripted = null;
    this.pending = null;
    this.animationId = 0;
    this.idAnimation = null;
    this.idState = 'none';
    this.specialAnimation = null;
    this.specialState = 'none';
    this.last = null;
    this.recoilAtMs = null;
    this.recoilKick = 0;
  }

  /** Whether the special action's library clip (carry, smoke, drink) is playing, so the entity can drop its marker cube. */
  libraryActionReady(): boolean {
    return this.specialAnimation?.clip != null;
  }

  /** The animation waiting for its library to load (diagnostics); null when none. */
  pendingOf(): null | { lib: string; name: string } {
    return this.pending === null ? null : { lib: this.pending.anim.lib, name: this.pending.anim.name };
  }

  /** What the state-driven channels are doing (diagnostics; counts only reach the host snapshot). */
  poseAnimationState(): PoseAnimationState {
    return { animationId: this.animationId, id: this.idState, special: this.specialState };
  }

  /** The animated model root, null when the rig was built without one (diagnostics). */
  rootOf(): null | Object3D {
    return this.root;
  }

  /**
   * Foot-sync `AnimationID` (SA-MP animation index, 0 = none) of this remote, state-driven: a non-zero id that
   * names a clip of a NON-PED library plays through the library store (policy-gated, loops until the id
   * changes: the table carries no loop/freeze flags and `AnimationFlags` are not evidenced locally). PED
   * library ids stay pose-driven (locomotion, aim, crouch ... are decided from the received pose; ApplyAnimation
   * for PED arrives by RPC 86) EXCEPT the fight attack clips (`fight*` of ped.ifp), which the pose channel never
   * produces and which are the only observable trace of a remote melee swing (whether native senders carry
   * non-zero fight ids on foot sync is unevidenced — melee-victim-native 2026-10-27), and EXCEPT the victim
   * reaction clips ({@link REACTION_CLIPS} — the hita_N flinches / KO staggers the alive selector picks), which
   * play over locomotion like the fight route. Same id again = no-op.
   * Without a library store (flag off) nothing happens. An RPC 86 script keeps priority, a vehicle seat or
   * death ends it ({@link apply}).
   */
  setAnimationId(id: number, nowMs: number): void {
    if (this.libraries === undefined || id === this.animationId) {
      return;
    }
    this.animationId = id;
    this.idAnimation = null;
    this.idState = 'none';
    const target = animationOfId(id);
    if (
      target === null ||
      (target.library === PED_LIBRARY.toLowerCase() &&
        !FIGHT_CLIP.test(target.name) &&
        !REACTION_CLIPS.has(target.name))
    ) {
      this.idState = id === 0 ? 'none' : 'ignored';

      return;
    }
    this.idAnimation = this.startPoseAnimation(target.library, target.name, nowMs);
    this.idState = poseStateOf(this.idAnimation);
  }

  setBeforePose(callback: (() => void) | null): void {
    this.beforePose = callback;
  }

  /** Whether the library has the death clip (else the entity keeps its procedural topple). */
  supportsDeath(): boolean {
    return this.controller.duration(RIG_CLIPS.dead) > 0;
  }

  /** Whether a special action id plays through the rig (else the entity keeps its marker cube). */
  supportsSpecialAction(action: number): boolean {
    const clips = SPECIAL_ACTION_CLIPS[action];
    if (clips === undefined) {
      return this.specialAnimation?.action === action && this.specialAnimation.clip !== null;
    }

    return (
      (clips.once !== undefined && this.controller.duration(clips.once) > 0) ||
      (clips.loop !== undefined && this.controller.duration(clips.loop) > 0)
    );
  }

  /** Write the frame's kick to the controller while it is active; one final 0 restores the pose. */
  private applyRecoilKick(nowMs: number): void {
    const kick = recoilKickOf(this.recoilAtMs, nowMs);
    if (kick === this.recoilKick || this.controller.setRecoilKick === undefined) {
      return;
    }
    this.controller.setRecoilKick(kick);
    this.recoilKick = kick;
  }

  private report(anim: AnimationData, reason: UnsupportedReason): void {
    reportUnsupportedAnimation(anim, this.warn, reason);
  }

  /** Start the pending animation once its library is ready; drop it when it can never play or the ped died. */
  private resolvePending(dead: boolean): void {
    const pending = this.pending;
    if (pending === null) {
      return;
    }
    if (dead) {
      this.pending = null; // a death ends it, like a running script

      return;
    }
    const resolution = resolveScripted(pending.anim, pending.nowMs, this.controller, this.libraries);
    if (resolution.kind === 'pending') {
      return;
    }
    this.pending = null;
    if (resolution.kind === 'clip') {
      this.scripted = resolution.clip;
    } else {
      this.report(pending.anim, resolution.reason);
    }
  }

  private resolvePoseAnimation(pending: PoseAnimation): null | PoseAnimation {
    const resolution = resolveScripted(pending.anim, pending.nowMs, this.controller, this.libraries);
    if (resolution.kind === 'pending') {
      return pending;
    }
    if (resolution.kind === 'unsupported') {
      this.report(pending.anim, resolution.reason);

      return null;
    }
    pending.clip = resolution.clip;

    return pending;
  }

  /** Resolve a state-driven library clip now: playing, pending (library loading) or null (unsupported, reported). */
  private startPoseAnimation(lib: string, name: string, nowMs: number, action?: number): null | PoseAnimation {
    const anim = poseAnimationOf(lib, name);
    const resolution = resolveScripted(anim, nowMs, this.controller, this.libraries, { retryFailed: true });
    if (resolution.kind === 'unsupported') {
      this.report(anim, resolution.reason);

      return null;
    }

    return { action, anim, clip: resolution.kind === 'clip' ? resolution.clip : null, nowMs };
  }

  /** Special action changed: (re)start its library clip, if the action has one (library store only). */
  private startSpecialAnimation(action: number, nowMs: number): void {
    this.specialAnimation = null;
    this.specialState = 'none';
    const target = this.libraries === undefined ? null : libraryClipOfSpecialAction(action);
    if (target === null) {
      return;
    }
    this.specialAnimation = this.startPoseAnimation(target.lib, target.clip, nowMs, action);
    this.specialState = poseStateOf(this.specialAnimation);
  }

  /** Stamp when the special action id / enter announcement changed (their one-shot intros time from there). */
  private track(pose: RigPose, nowMs: number): void {
    if (pose.specialAction !== this.specialAction) {
      this.specialAction = pose.specialAction;
      this.specialActionSinceMs = nowMs;
      this.startSpecialAnimation(pose.specialAction, nowMs);
    }
    if (!pose.enteringVehicle) {
      this.enteringSinceMs = null;
    } else {
      this.enteringSinceMs ??= nowMs;
    }
  }

  /** Per frame: a seat or death ends the AnimationID state; a pending library clip starts once its library is ready. */
  private updatePoseAnimations(pose: RigPose): void {
    if (pose.dead || pose.seated !== null) {
      this.animationId = 0;
      this.idAnimation = null;
      this.idState = 'none';
    }
    if (this.idAnimation?.clip === null) {
      this.idAnimation = this.resolvePoseAnimation(this.idAnimation);
      this.idState = poseStateOf(this.idAnimation, 'unsupported');
    }
    if (this.specialAnimation?.clip === null) {
      this.specialAnimation = this.resolvePoseAnimation(this.specialAnimation);
      this.specialState = poseStateOf(this.specialAnimation, 'unsupported');
    }
  }
}

/**
 * Every rig not yet disposed (browser-side diagnostics, the `window.__opensaRigs`
 * precedent): each carries its last decision and rig clock, and its model root
 * matches the entity wrapper it animates under.
 */
export function liveRemoteRigsOf(): readonly RemotePedRig[] {
  return [...liveRigs];
}

/**
 * The recoil kick for a shot stamped at `shotAtMs`: 1 at the shot, decaying
 * quadratically to 0 over {@link RECOIL_MS} (a snappy jolt, a soft settle).
 * Deterministic in the rig clock — no dependency on frame times.
 */
export function recoilKickOf(shotAtMs: null | number, nowMs: number): number {
  if (shotAtMs === null) {
    return 0;
  }
  const t = (nowMs - shotAtMs) / RECOIL_MS;
  if (t < 0 || t >= 1) {
    return 0;
  }

  return (1 - t) * (1 - t);
}

/**
 * Report an unplayable RPC 86/173 animation once per process — shared by the remote rigs and the
 * local scripted-animation owner so both routes deduplicate the same diagnostic. Without a `reason`
 * (or with `no-libraries`) a non-`PED` library gets the legacy "only PED is packed" message; with a
 * library store the message names the real reason, and a denied library or a preload stays silent.
 */
export function reportUnsupportedAnimation(
  anim: AnimationData,
  warn: (message: string) => void,
  reason?: UnsupportedReason,
): void {
  const library = anim.lib.toUpperCase();
  if (library !== PED_LIBRARY && reason !== undefined && reason !== 'no-libraries') {
    reportLibraryAnimation(anim, library, reason, warn);

    return;
  }
  const key = library === PED_LIBRARY ? `${PED_LIBRARY}:${anim.name.toLowerCase()}` : library;
  if (reported.has(key)) {
    return;
  }
  reported.add(key);
  warn(
    library === PED_LIBRARY
      ? `ApplyAnimation: unknown ped.ifp clip "${anim.name}"`
      : `ApplyAnimation: library "${anim.lib}" is not available (only PED is packed)`,
  );
}

/** Forget which libraries/clips were already reported (tests). */
export function resetReportedAnimations(): void {
  reported.clear();
  libraryReports = 0;
  retryGate.reset();
}

/**
 * Resolve an RPC 86/173 payload onto a clip. `PED` takes the unchanged {@link scriptedClipOf} route.
 * Any other library needs a `libs` store: without one it is unsupported exactly as before; with one
 * the library is policy-gated by the store (denied / not allowlisted never load), a preload name
 * (`null`/empty) only requests the library, a loadable or loading library is `pending`, and a ready
 * one resolves `"<lib>:<name>"` against the store's clips (the PED map is never consulted).
 */
export function resolveScripted(
  anim: AnimationData,
  nowMs: number,
  library: ClipLibrary,
  libs?: AnimationLibraryStore,
  options: ResolveScriptedOptions = {},
): ScriptedResolution {
  if (anim.lib.toUpperCase() === PED_LIBRARY) {
    // No real clip name contains ':' — library keys do, and a PED payload must not reach them.
    const clip = anim.name.includes(':') ? null : scriptedClipOf(anim, nowMs, library);

    return clip === null ? { kind: 'unsupported', reason: 'unknown-clip' } : { clip, kind: 'clip' };
  }
  if (libs === undefined) {
    return { kind: 'unsupported', reason: 'no-libraries' };
  }
  const status = libs.statusOf(anim.lib);
  if (isPreloadName(anim.name)) {
    if (status === 'idle') {
      retryGate.mark(anim.lib.toLowerCase());
      requestLibrary(libs, anim.lib); // blocked/unavailable libraries are never requested
    }

    return { kind: 'unsupported', reason: 'preload' };
  }
  if (status === 'blocked') {
    return { kind: 'unsupported', reason: blockedReasonOf(anim.lib) };
  }
  switch (status) {
    case 'failed':
      // Only a fresh ApplyAnimation retries, and not more often than MIN_LIBRARY_RETRY_MS per library.
      if (options.retryFailed !== true || !retryGate.allow(anim.lib.toLowerCase())) {
        return { kind: 'unsupported', reason: 'failed' };
      }
      requestLibrary(libs, anim.lib);

      return { kind: 'pending', lib: anim.lib };
    case 'idle':
      retryGate.mark(anim.lib.toLowerCase());
      requestLibrary(libs, anim.lib);

      return { kind: 'pending', lib: anim.lib };
    case 'loading':
      return { kind: 'pending', lib: anim.lib };
    case 'ready':
      return libraryClipOf(anim, nowMs, library, libs);
    case 'unavailable':
      return { kind: 'unsupported', reason: 'unavailable' };
  }
}

/**
 * The clip for a pose, by priority: dead > scripted > seated > entering a
 * vehicle > animation-id clip > crouch / special action > special-action library
 * clip > aiming > locomotion (idle/walk/run by speed, with
 * walk/run playback scaled to the actual speed like the local character).
 * Missing clips degrade: no `ko_shot_front` → idle (the entity topples
 * procedurally), no `car_sit*` → idle, unknown special action → locomotion
 * (the entity shows its marker cube), no `gun_stand` → locomotion.
 */
export function rigStateOf(input: RigInput, library: ClipLibrary): RigDecision {
  const has = (clip: string): boolean => library.duration(clip) > 0;
  if (input.dead) {
    return has(RIG_CLIPS.dead) ? decisionOf(RIG_CLIPS.dead, 'dead', false) : locomotionOf(0);
  }
  if (input.scripted !== null) {
    const phase = scriptedPhase(input.scripted, input.nowMs, library);
    if (phase !== 'ended') {
      return {
        clip: input.scripted.name,
        fade: input.scripted.fade,
        loop: input.scripted.loop,
        source: 'scripted',
        speed: phase === 'held' ? 0 : 1,
      };
    }
  }
  const vehicle = vehicleStateOf(input, library);
  if (vehicle !== null) {
    return vehicle;
  }
  if (input.animationClip != null) {
    return poseDecisionOf(input.animationClip, 'animation');
  }
  const crouch = crouchStateOf(input, library);
  if (crouch !== null) return crouch;
  const special = specialActionOf(input.specialAction, input.specialActionSinceMs, input.nowMs, library);
  if (special !== null) {
    return special;
  }
  if (input.specialLibraryClip != null) {
    return poseDecisionOf(input.specialLibraryClip, 'special');
  }
  if (input.aiming && has(RIG_CLIPS.aim)) {
    return decisionOf(RIG_CLIPS.aim, 'aim', true);
  }

  return locomotionOf(input.speed);
}

/**
 * Resolve an RPC 86/173 payload onto a ped.ifp clip (null when the library is
 * not `PED` or the clip is unknown). SA-MP's `delta` is the blend-in speed
 * (weight per second — 4.1 is the conventional value), so the crossfade is its
 * inverse; `lockX`/`lockY` only matter to the animated client (remotes stream
 * their position anyway).
 */
export function scriptedClipOf(anim: AnimationData, nowMs: number, library: ClipLibrary): null | ScriptedClip {
  if (anim.lib.toUpperCase() !== PED_LIBRARY) {
    return null;
  }
  const name = anim.name.toLowerCase();
  if (library.duration(name) <= 0) {
    return null;
  }
  const fade = anim.delta > 0 ? Math.min(MAX_SCRIPTED_FADE, Math.max(MIN_SCRIPTED_FADE, 1 / anim.delta)) : 0;

  return { fade, freeze: anim.freeze, loop: anim.loop, name, startedAt: nowMs, time: anim.time };
}

/**
 * Where a scripted clip is in its life: `playing` until its SA-MP timer (`time`
 * > 0) or — untimed — its natural length (a loop never ends by itself) runs
 * out; then `held` on the last frame when `freeze` is set, else `ended`.
 */
export function scriptedPhase(
  scripted: ScriptedClip,
  nowMs: number,
  library: ClipLibrary,
): 'ended' | 'held' | 'playing' {
  let endsAtMs: number;
  if (scripted.time > 0) {
    endsAtMs = scripted.startedAt + scripted.time;
  } else if (scripted.loop) {
    endsAtMs = Number.POSITIVE_INFINITY;
  } else {
    endsAtMs = scripted.startedAt + library.duration(scripted.name) * 1000;
  }
  if (nowMs < endsAtMs) {
    return 'playing';
  }

  return scripted.freeze ? 'held' : 'ended';
}

/** Why the policy refuses a library: denied/invalid stay silent (`blocked`), the rest is a normal "not enabled". */
function blockedReasonOf(lib: string): 'blocked' | 'not-allowlisted' {
  return classifyAnimationLibrary(lib).kind === 'not-allowlisted' ? 'not-allowlisted' : 'blocked';
}

/** A wire string cut for messages (a server controls its length and content). */
function clipped(text: string): string {
  return text.length > MAX_REPORTED_NAME ? `${text.slice(0, MAX_REPORTED_NAME)}...` : text;
}

function crouchStateOf(input: RigInput, library: ClipLibrary): null | RigDecision {
  if (input.specialAction !== 1) return null;
  const crouch = crouchLocomotion(input.speed, input.movingBackwards);
  const clip = library.duration(crouch.clip) > 0 ? crouch.clip : 'weapon_crouch';
  if (library.duration(clip) <= 0) return null;

  return { ...decisionOf(clip, 'crouch', true), speed: clip === crouch.clip ? crouch.playback : 1 };
}

function decisionOf(clip: string, source: RigSource, loop: boolean): RigDecision {
  return { clip, fade: FADE, loop, source, speed: 1 };
}

/** `ApplyAnimation(lib, "null")` / empty name is SA-MP's library preload, not an animation. */
function isPreloadName(name: string): boolean {
  const key = name.trim().toLowerCase();

  return key === '' || key === 'null';
}

/** A ready library's clip: the store key goes through the same fade/length rules as a PED clip. */
function libraryClipOf(
  anim: AnimationData,
  nowMs: number,
  library: ClipLibrary,
  libs: AnimationLibraryStore,
): ScriptedResolution {
  const key = libs.keyOf(anim.lib, anim.name);
  const clip = libs.clips.has(key) ? scriptedClipOf({ ...anim, lib: PED_LIBRARY, name: key }, nowMs, library) : null;

  return clip === null ? { kind: 'unsupported', reason: 'unknown-clip' } : { clip, kind: 'clip' };
}

/** idle / walk / run by planar speed, playback scaled so the feet don't slide. */
function locomotionOf(speed: number): RigDecision {
  if (speed < IDLE_MAX_SPEED) {
    return decisionOf(RIG_CLIPS.idle, 'locomotion', true);
  }
  const running = speed >= RUN_MIN_SPEED;
  const authored = running ? AUTHORED_RUN_SPEED : AUTHORED_WALK_SPEED;

  return {
    clip: running ? RIG_CLIPS.run : RIG_CLIPS.walk,
    fade: FADE,
    loop: true,
    source: 'locomotion',
    speed: Math.min(MAX_PLAYBACK, Math.max(MIN_PLAYBACK, speed / authored)),
  };
}

/** Whether a one-shot clip started at `sinceMs` is still within its length (false for an unknown clip). */
function oneShotRunning(clip: string, sinceMs: number, nowMs: number, library: ClipLibrary): boolean {
  return nowMs - sinceMs < library.duration(clip) * 1000;
}

/** A state-driven library animation as the synthetic ApplyAnimation the resolver takes: loops, blends like a rig state. */
function poseAnimationOf(lib: string, name: string): AnimationData {
  return { delta: 1 / FADE, freeze: false, lib, lockX: false, lockY: false, loop: true, name, time: 0 };
}

function poseDecisionOf(clip: ScriptedClip, source: RigSource): RigDecision {
  return { clip: clip.name, fade: clip.fade, loop: true, source, speed: 1 };
}

function poseStateOf(
  pose: null | PoseAnimation,
  none: PoseAnimationChannelState = 'unsupported',
): PoseAnimationChannelState {
  if (pose === null) {
    return none;
  }

  return pose.clip === null ? 'pending' : 'playing';
}

/** Library-path report: a message per reason (blocked/preload are silent), once per key, bounded. */
function reportLibraryAnimation(
  anim: AnimationData,
  library: string,
  reason: UnsupportedReason,
  warn: (message: string) => void,
): void {
  const libText = clipped(anim.lib);
  const nameText = clipped(anim.name);
  let message: null | string;
  switch (reason) {
    case 'failed':
      message = `ApplyAnimation: library "${libText}" failed to load`;
      break;
    case 'not-allowlisted':
      message = `ApplyAnimation: library "${libText}" is not enabled by the animation library policy`;
      break;
    case 'unavailable':
      message = `ApplyAnimation: library "${libText}" is not packed in this game build`;
      break;
    case 'unknown-clip':
      message = `ApplyAnimation: unknown clip "${nameText}" in library "${libText}"`;
      break;
    default:
      message = null; // blocked / preload / no-libraries: nothing to say
  }
  if (message === null) {
    return;
  }
  const key =
    reason === 'unknown-clip'
      ? `${library.slice(0, MAX_REPORTED_NAME)}:${anim.name.toLowerCase().slice(0, MAX_REPORTED_NAME)}`
      : `${library.slice(0, MAX_REPORTED_NAME)}#${reason}`;
  if (reported.has(key) || libraryReports >= MAX_LIBRARY_REPORTS) {
    return;
  }
  reported.add(key);
  libraryReports += 1;
  warn(message);
}

/** Fire-and-forget library request; a failure shows up as the `failed` status, never as an unhandled rejection. */
function requestLibrary(libs: AnimationLibraryStore, lib: string): void {
  libs.request(lib).catch((): void => undefined);
}

/** The special action's intro (while it runs) or hold clip; null when the id has no playable clip. */
function specialActionOf(action: number, sinceMs: number, nowMs: number, library: ClipLibrary): null | RigDecision {
  const clips = SPECIAL_ACTION_CLIPS[action];
  if (clips === undefined) {
    return null;
  }
  if (clips.once !== undefined && oneShotRunning(clips.once, sinceMs, nowMs, library)) {
    return decisionOf(clips.once, 'special', false);
  }
  if (clips.loop !== undefined && library.duration(clips.loop) > 0) {
    return decisionOf(clips.loop, 'special', true);
  }

  return null;
}

/** Seated in a vehicle, or the enter animation still running (null = on foot). */
function vehicleStateOf(input: RigInput, library: ClipLibrary): null | RigDecision {
  if (input.seated !== null) {
    const clip = input.seated === 'driver' ? RIG_CLIPS.driver : RIG_CLIPS.passenger;

    return decisionOf(library.duration(clip) > 0 ? clip : RIG_CLIPS.idle, 'seated', true);
  }
  if (input.enteringSinceMs !== null && oneShotRunning(RIG_CLIPS.enter, input.enteringSinceMs, input.nowMs, library)) {
    return decisionOf(RIG_CLIPS.enter, 'entering', false);
  }

  return null;
}
