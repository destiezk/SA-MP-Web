import type { SetPlayerCameraPosition } from '@samp-web/netcode/index.js';

/**
 * The script camera (RPC 157 SetPlayerCameraPos / 158 SetPlayerCameraLookAt /
 * 82 InterpolateCamera / 81 AttachCameraToObject / 162 SetCameraBehindPlayer)
 * as a pure model in GTA Z-up coordinates — the host converts the pose into
 * scene space and drives the three.js camera from it each frame.
 *
 * Cut semantics (SA-MP `CAMERA_CUT` = 2, `CAMERA_MOVE` = 1): they only decide
 * how the FIRST frame after a change reaches the new value. `CAMERA_CUT`
 * (also every SetPlayerCameraPos, which has no cut byte) jumps; `CAMERA_MOVE`
 * lets the host ease its current camera into the new value. The pose carries
 * {@link CameraPose.cut} = true on exactly the first {@link poseAt} after a
 * cut-type change, false afterwards — the host snaps on true, smooths on
 * false, and the model itself never remembers the host's camera.
 *
 * Interpolation (RPC 82, one RPC per axis: `PosSet` true = position, false =
 * look-at) is linear from `From` to `To` over `Time` ms starting at the
 * wall-clock ms the RPC lands; after `Time` the value stays at `To`.
 *
 * Attach-to-object is TRACKED only ({@link attachedObjectOf}): the host knows
 * object positions, so it substitutes the object's pose while attached.
 */

/** GTA Z-up vector as the camera RPCs carry it (`Vector3` of the frozen codecs). */
export type CameraVec = SetPlayerCameraPosition['Pos'];

/** SA-MP InterpolateCamera / SetPlayerCameraLookAt cut types. */
export const CAMERA_CUT = {
  /** Jump straight to the new value. */
  CUT: 2,
  /** Ease from the host's current camera into the new value. */
  MOVE: 1,
} as const;

/**
 * The script camera this frame. A null component means the script never set
 * it — the host keeps its own value for that axis (vanilla: SetPlayerCameraPos
 * without a look-at keeps the previous facing, and a look-at without a
 * position aims the camera from wherever it is).
 */
export interface CameraPose {
  /** True on the first frame after a `CAMERA_CUT`-type change — snap, do not smooth. */
  cut: boolean;
  lookAt: CameraVec | null;
  position: CameraVec | null;
}

/** One camera axis: either a fixed vector or a timed interpolation. */
type Axis = { interpolation: Interpolation; kind: 'interpolate' } | { kind: 'fixed'; value: CameraVec };

/** A linear `From`→`To` interpolation in progress (or completed — it then rests at `To`). */
interface Interpolation {
  from: CameraVec;
  startMs: number;
  timeMs: number;
  to: CameraVec;
}

/** Pure script-camera state. `release()` (RPC 162) returns the camera to the player. */
export class CameraScript {
  private attachedObject: null | number = null;
  private lookAt: Axis | null = null;
  /** Armed by a cut-type change; consumed by the next {@link poseAt}. */
  private pendingCut = false;
  private position: Axis | null = null;

  /** The object the camera is attached to (RPC 81); null when not attached. */
  attachedObjectOf(): null | number {
    return this.attachedObject;
  }

  /** RPC 81 AttachCameraToObject: tracked only (the host follows the object). */
  attachToObject(objectId: number): void {
    this.attachedObject = objectId;
  }

  /**
   * RPC 82 with `PosSet` false: the look-at glides from `from` to `to` over
   * `timeMs` starting now. `cut` decides only the first frame (see above).
   */
  interpolateLookAt(from: CameraVec, to: CameraVec, timeMs: number, cut: number, nowMs: number): void {
    this.lookAt = { interpolation: { from, startMs: nowMs, timeMs, to }, kind: 'interpolate' };
    this.armCut(cut);
  }

  /** RPC 82 with `PosSet` true: the position glides from `from` to `to` over `timeMs` starting now. */
  interpolatePosition(from: CameraVec, to: CameraVec, timeMs: number, cut: number, nowMs: number): void {
    this.position = { interpolation: { from, startMs: nowMs, timeMs, to }, kind: 'interpolate' };
    this.armCut(cut);
  }

  /** Whether the script currently overrides the camera (position, look-at or attachment). */
  isActive(): boolean {
    return this.position !== null || this.lookAt !== null || this.attachedObject !== null;
  }

  /**
   * The script camera at `nowMs`, or null while the camera is behind the
   * player (nothing set, or released). An axis the script never set is null
   * (see {@link CameraPose}: the host keeps its own value for it).
   */
  poseAt(nowMs: number): CameraPose | null {
    if (this.position === null && this.lookAt === null) {
      return null;
    }
    const cut = this.pendingCut;
    this.pendingCut = false;

    return {
      cut,
      lookAt: this.lookAt === null ? null : evaluate(this.lookAt, nowMs),
      position: this.position === null ? null : evaluate(this.position, nowMs),
    };
  }

  /** RPC 162 SetCameraBehindPlayer: every override (and the attachment) is dropped. */
  release(): void {
    this.position = null;
    this.lookAt = null;
    this.attachedObject = null;
    this.pendingCut = false;
  }

  /**
   * The local spawn was applied: it overrides every script camera set before it
   * (the class-select camera, and the re-send that follows our 128 re-assert and
   * precedes the 129 reply). Camera RPCs that arrive later are scripted after the
   * spawn and persist until RPC 162 or the next spawn.
   */
  releaseOnSpawn(): void {
    this.release();
  }

  /** RPC 158 SetPlayerCameraLookAt: `cutType` decides the first frame (CUT jumps, MOVE eases). */
  setLookAt(target: CameraVec, cutType: number): void {
    this.lookAt = { kind: 'fixed', value: target };
    this.armCut(cutType);
  }

  /** RPC 157 SetPlayerCameraPos: no cut byte on the wire — vanilla jumps. */
  setPosition(position: CameraVec): void {
    this.position = { kind: 'fixed', value: position };
    this.armCut(CAMERA_CUT.CUT);
  }

  private armCut(cutType: number): void {
    // Unknown cut bytes behave like CAMERA_CUT (the SA-MP default); MOVE is the only easing value.
    if (cutType !== CAMERA_CUT.MOVE) {
      this.pendingCut = true;
    }
  }
}

function evaluate(axis: Axis, nowMs: number): CameraVec {
  if (axis.kind === 'fixed') {
    return axis.value;
  }
  const { from, startMs, timeMs, to } = axis.interpolation;
  const t = timeMs <= 0 ? 1 : Math.min(1, Math.max(0, (nowMs - startMs) / timeMs));

  return { x: lerp(from.x, to.x, t), y: lerp(from.y, to.y, t), z: lerp(from.z, to.z, t) };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
