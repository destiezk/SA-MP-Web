/**
 * Native explosion camera shake — [EXE] `CCamera::CamShake` (0x50A9F0) plus the per-frame application inside
 * `CCamera::Process` (0x52C7CE), decoded in samp-web/docs/NATIVE_EVIDENCE.md#explosions-sound-2026-10-30
 * (evidence/exe-explosion-evidence.txt). RPC 79's "Radius" wire field is the native camera-shake argument
 * (script command 0x0948 hands it to `CExplosion::AddExplosion` as `cameraShake`), so this is what it drives:
 *
 *   on trigger: strength = (1 − dist/100) · shake · 0.35  (dist = camera→explosion metres, clamped to [0, 100])
 *               force    = max(current force, min(strength, 2))
 *   per frame:  force   −= 0.28 · dt  (clamped to [0, 2]); the offset uses the DECAYED force, like the native
 *               offset[axis] = (n − 7) · force · 0.1   (n = an independent random nibble [0, 15] per axis)
 *
 * The camera adds the returned offset AFTER its follow update (a shake applied before the follow recompute is
 * recomputed away — the seam note in the explosions report), then removes it again before the next frame's.
 *
 * [JUDGEMENT] keep-max vs overwrite: the native compares the new strength against the decayed force and keeps the
 * larger; modeled as the max above (same observable without the exact compare operands).
 * [JUDGEMENT] wire read: the shipped samp.dll converts the 5th script parameter (format "i" fed a float) in a
 * virtualized, unverifiable way — the [REF] reconstruction reads 0.0 for round floats. Per the roadmap decision
 * this reads the wire value as the camera-shake argument directly, so `/boom 10` shakes with strength 10.
 */

/** Distance (metres) at which the falloff reaches 0 ([EXE] the native clamps dist to [0, 100] before (1 − dist/100)). */
export const SHAKE_FALLOFF_DISTANCE = 100;
/** Multiplier on the falloffed shake ([EXE] 0x858F9C). */
export const SHAKE_STRENGTH_SCALE = 0.35;
/** Force clamp: min 0 / max 2 ([EXE] 0x858B50 / 0x858CA0). */
export const SHAKE_FORCE_MAX = 2;
/** Force decay per second ([EXE] 0x863280 = 0.00028 per millisecond). */
export const SHAKE_DECAY_PER_SECOND = 0.28;
/** Per-axis offset scale: (n − 7) · force · 0.1 ([EXE] 0x858B1C). */
export const SHAKE_NIBBLE_SCALE = 0.1;

export interface CameraShakeOptions {
  /** Nibble source in [0, 1); inject a deterministic one in tests (the native draws from the game RNG). */
  random?: () => number;
}

/** Camera-position offset for one frame — added after the camera's follow update, removed again next frame. */
export type ShakeOffset = readonly [number, number, number];

export class CameraShake {
  /** Current shake force (the gate samples this to watch the decay envelope). */
  get currentForce(): number {
    return this.force;
  }
  private force = 0;

  private readonly random: () => number;

  constructor(options: CameraShakeOptions = {}) {
    this.random = options.random ?? Math.random;
  }

  /** Feed one explosion: `shake` is the wire camera-shake argument, `distanceMeters` camera→explosion. */
  trigger(shake: number, distanceMeters: number): void {
    if (!Number.isFinite(shake) || !Number.isFinite(distanceMeters) || shake <= 0) {
      return; // a non-finite or non-positive shake cannot produce positive native strength anyway
    }
    const distance = Math.min(Math.max(distanceMeters, 0), SHAKE_FALLOFF_DISTANCE);
    const strength = (1 - distance / SHAKE_FALLOFF_DISTANCE) * shake * SHAKE_STRENGTH_SCALE;
    this.force = Math.max(this.force, Math.min(strength, SHAKE_FORCE_MAX));
  }

  /** Advance the decay by `deltaSeconds` and return the offset to add to the camera position this frame. */
  update(deltaSeconds: number): ShakeOffset {
    const dt = Number.isFinite(deltaSeconds) ? Math.max(deltaSeconds, 0) : 0;
    this.force = Math.min(Math.max(this.force - dt * SHAKE_DECAY_PER_SECOND, 0), SHAKE_FORCE_MAX);
    if (this.force === 0) {
      return [0, 0, 0]; // the native clamps the force to 0, which makes every axis offset 0
    }

    return [this.nibbleOffset(), this.nibbleOffset(), this.nibbleOffset()];
  }

  /** One axis: a random nibble mapped to (n − 7) around zero, scaled by force · 0.1. */
  private nibbleOffset(): number {
    const nibble = Math.min(Math.floor(this.random() * 16), 15);

    return (nibble - 7) * this.force * SHAKE_NIBBLE_SCALE;
  }
}
