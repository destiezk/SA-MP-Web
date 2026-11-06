import type { Quaternion, Vector3 } from 'three';

/** Reused sampling output (avoid per-frame allocations in `sample`). */
export interface PoseSample {
  position: Vector3;
  rotation: Quaternion;
}

/** One received remote pose, in protocol coordinates (native GTA Z-up). */
export interface RemotePose {
  position: Vector3;
  /** When the snapshot was received (ms; the same clock `sample` callers use). */
  receivedMs: number;
  rotation: Quaternion;
}

/**
 * Two-snapshot interpolation buffer for one remote player: holds the last two
 * received poses and interpolates between them over one sync interval, so the
 * rendered remote lags the newest packet by at most one interval but never
 * jitters. With a single snapshot (just spawned) it holds that pose; once the
 * stream stalls (no push), the interpolation clamps to the newest snapshot.
 */
export class SnapshotBuffer {
  private newest: null | RemotePose = null;
  private previous: null | RemotePose = null;

  /** Milliseconds since the newest snapshot (Infinity when nothing was pushed). */
  age(nowMs: number): number {
    return this.newest === null ? Number.POSITIVE_INFINITY : nowMs - this.newest.receivedMs;
  }

  /** Drop all snapshots (e.g. a local claim pauses remote sync; release re-seeds). */
  clear(): void {
    this.newest = null;
    this.previous = null;
  }

  push(pose: RemotePose): void {
    if (this.newest !== null && pose.receivedMs < this.newest.receivedMs) {
      return; // out of order (sequenced drops + retries): keep the newer state
    }
    this.previous = this.newest;
    this.newest = pose;
  }

  /** Interpolated pose at `nowMs`; false when no snapshot exists yet. */
  sample(nowMs: number, out: PoseSample): boolean {
    if (this.newest === null) {
      return false;
    }
    const span = this.previous === null ? 0 : this.newest.receivedMs - this.previous.receivedMs;
    const alpha = span > 0 ? Math.min(1, Math.max(0, (nowMs - this.newest.receivedMs) / span)) : 1;
    if (this.previous === null || alpha >= 1) {
      out.position.copy(this.newest.position);
      out.rotation.copy(this.newest.rotation);

      return true;
    }
    out.position.lerpVectors(this.previous.position, this.newest.position, alpha);
    out.rotation.slerpQuaternions(this.previous.rotation, this.newest.rotation, alpha);

    return true;
  }
}
