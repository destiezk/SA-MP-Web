import type { AnimationData } from '@samp-web/netcode/index.js';

import type { AnimationLibraryStore } from './animation-library-store.js';

import {
  type ClipLibrary,
  reportUnsupportedAnimation,
  resolveScripted,
  type ScriptedClip,
  scriptedPhase,
} from './remote-ped-rig.js';

export interface LocalScriptedAnimationOptions {
  /** Non-PED animation libraries (default-off). Omitted = PED only, exactly as before. */
  libraries?: AnimationLibraryStore;
  /**
   * Clip lookup (`duration` 0 = unknown clip) — the local character's controller. With `libraries`
   * it must also answer `"<lib>:<name>"` keys of loaded libraries (the host adds them to the controller).
   */
  library: ClipLibrary;
  /** Diagnostic sink for unsupported animation libraries / clips (reported once each, process-wide). */
  warn?: (message: string) => void;
}

/** What the local character should present this frame while an owner-directed script plays. */
export interface LocalScriptedPresentation {
  /** Lowercased ped.ifp clip name. */
  clip: string;
  /** Crossfade seconds (from SA-MP's blend delta). */
  fade: number;
  /** Freeze-hold on the last frame (SA-MP `freeze` past the clip/timer end). */
  held: boolean;
  loop: boolean;
}

/** Diagnostics snapshot (the `window.__opensaMp` precedent). */
export interface LocalScriptedSnapshot {
  /** Lowercased ped.ifp clip name, null when no script is retained. */
  clip: null | string;
  freeze: boolean;
  lockX: boolean;
  lockY: boolean;
  loop: boolean;
  /** Phase in the rig clock; `ended` snapshots self-clear before reporting. */
  phase: 'ended' | 'held' | 'playing';
  /** Rig clock (ms) when the retained script started. */
  startedAt: number;
  /** SA-MP `time` (ms); 0 = natural length. */
  time: number;
}

/**
 * Owner-directed RPC 86/87 for the LOCAL player: the server scripted OUR ped
 * (`open.mp` `player_impl.hpp` routes NoSync animations to the owner; SYNC_ALL
 * includes us too). Reuses the remote rigs' accepted interpretation verbatim —
 * {@link scriptedClipOf} resolution (only the `PED` library, `delta` blend) and
 * {@link scriptedPhase} lifetime (`time` ms, untimed natural length, loop
 * forever, `freeze` hold-last-frame) — so local and remote peds read one
 * animation rule set.
 *
 * The owner holds no rendering or physics of its own: the host presents the
 * clip through `CharacterAnimationSystem.setScripted` (only while the
 * vehicle-seat owner is idle) and suspends locomotion while the script plays
 * or holds — the native client's anim task replaces the walk task
 * (`CTaskSimpleRunNamedAnim` runs as the movement task; movement keys do not
 * walk a scripted ped). `lockX`/`lockY` are recorded but have no effect: the
 * local presentation has no root-motion displacement, so the documented
 * "return to the old coordinate" rule has nothing to act on. Movement-key
 * interruption of unlocked one-shot animations, jump/fire interruption and
 * packet 207 animation sync have no local native evidence and stay
 * unimplemented.
 */
export class LocalScriptedAnimation {
  private clip: null | ScriptedClip = null;
  private readonly libraries: AnimationLibraryStore | undefined;
  private readonly library: ClipLibrary;
  private locks = { x: false, y: false };
  /** An animation whose library is still loading: resolved in {@link presentation} with its ORIGINAL arrival clock. */
  private pending: null | { anim: AnimationData; nowMs: number } = null;
  private readonly warn: (message: string) => void;

  constructor(options: LocalScriptedAnimationOptions) {
    this.libraries = options.libraries;
    this.library = options.library;
    this.warn = options.warn ?? ((): void => undefined);
  }

  /**
   * RPC 86 ApplyAnimation for our own PlayerID: resolve and retain it (a later
   * request replaces the running one, like the remote rigs). Returns false —
   * reporting once — when the library is not `PED` (without a library store)
   * or the clip is unknown. With a store, an allowlisted library that is
   * still loading is kept pending (true) and starts once ready, timed from
   * `nowMs` (the arrival), not from the load completion.
   */
  apply(anim: AnimationData, nowMs: number): boolean {
    const resolution = resolveScripted(anim, nowMs, this.library, this.libraries, { retryFailed: true });
    if (resolution.kind === 'pending') {
      this.pending = { anim, nowMs };

      return true;
    }
    if (resolution.kind === 'unsupported') {
      reportUnsupportedAnimation(anim, this.warn, resolution.reason);

      return false;
    }
    this.pending = null;
    this.clip = resolution.clip;
    this.locks = { x: anim.lockX, y: anim.lockY };

    return true;
  }

  /** RPC 87 ClearAnimations (or a lifecycle clear: death, seat entry, disconnect): drop the retained and the pending script. */
  clear(): void {
    this.clip = null;
    this.pending = null;
  }

  /** Whether planar locomotion stays suspended this frame (a playing or held script). */
  holdsLocomotion(nowMs: number): boolean {
    return this.presentation(nowMs) !== null;
  }

  /** The animation waiting for its library to load (diagnostics); null when none. */
  pendingOf(): null | { lib: string; name: string } {
    return this.pending === null ? null : { lib: this.pending.anim.lib, name: this.pending.anim.name };
  }

  /** The frame's presentation; null when nothing plays (an ended script self-clears). */
  presentation(nowMs: number): LocalScriptedPresentation | null {
    this.resolvePending();
    if (this.clip === null) {
      return null;
    }
    const phase = scriptedPhase(this.clip, nowMs, this.library);
    if (phase === 'ended') {
      this.clip = null;

      return null;
    }

    return {
      clip: this.clip.name,
      fade: this.clip.fade,
      held: phase === 'held',
      loop: this.clip.loop,
    };
  }

  snapshot(nowMs: number): LocalScriptedSnapshot {
    const clip = this.clip;
    if (clip === null) {
      return {
        clip: null,
        freeze: false,
        lockX: this.locks.x,
        lockY: this.locks.y,
        loop: false,
        phase: 'ended',
        startedAt: 0,
        time: 0,
      };
    }

    return {
      clip: clip.name,
      freeze: clip.freeze,
      lockX: this.locks.x,
      lockY: this.locks.y,
      loop: clip.loop,
      phase: scriptedPhase(clip, nowMs, this.library),
      startedAt: clip.startedAt,
      time: clip.time,
    };
  }

  /** Start the pending animation once its library is ready; drop it (reporting) when it can never play. */
  private resolvePending(): void {
    const pending = this.pending;
    if (pending === null) {
      return;
    }
    const resolution = resolveScripted(pending.anim, pending.nowMs, this.library, this.libraries);
    if (resolution.kind === 'pending') {
      return;
    }
    this.pending = null;
    if (resolution.kind === 'unsupported') {
      reportUnsupportedAnimation(pending.anim, this.warn, resolution.reason);

      return;
    }
    this.clip = resolution.clip;
    this.locks = { x: pending.anim.lockX, y: pending.anim.lockY };
  }
}
