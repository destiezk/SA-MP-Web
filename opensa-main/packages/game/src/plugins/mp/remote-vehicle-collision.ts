import type { ColliderShape } from '../../interfaces/collider.interface';
import type { PhysicsWorld } from '../../physics/physics-world';
import type { WireQuaternion, WireVector3 } from './remote-vehicle';

/**
 * [JUDGEMENT] seam: a hold whose implied speed stays plausible for a vehicle
 * advances through the kinematic target, so the copy carries its synced
 * momentum into local dynamic bodies (a ram shoves the victim's car, whose
 * native damage then comes from its own motion). Larger implied speeds are
 * stream-ins/corrections and teleport exactly as before — a teleport never
 * launches a local body via a huge kinematic velocity.
 */
const HOLD_GAP_MS = 500;
const HOLD_SPEED_CAP_MPS = 50;

/**
 * [JUDGEMENT] seam (stage-1 kinematic copy-yield, design:
 * samp-web/docs/HISTORY.md#vehicle-copy-yield-2026-10-29): while the LOCAL player's own twin
 * presses this copy, the displayed pose yields a bounded offset along the
 * press, so the twin keeps rolling (and keeps reporting motion) instead of
 * hard-blocking against an immovable server pose. Unpressed, the offset
 * decays back onto the wire pose; a teleport (correction/stream-in) drops it.
 */
const YIELD_CAP_M = 2;
const YIELD_DECAY_MPS = 4;

/** One authored, non-owned chassis. The server pose remains authoritative even when sync pauses. */
export class RemoteVehicleCollision {
  private body: null | number;
  private disposed = false;
  private enabled = false;
  private lastHoldAtMs: null | number = null;
  /** The last WIRE hold pose: correction detection reads wire-to-wire, never the display offset. */
  private lastWire: [number, number, number] | null = null;
  /** Display-only yield offset in the GTA horizontal plane (the wire pose stays authoritative). */
  private yieldX = 0;
  private yieldY = 0;

  constructor(
    private readonly physics: PhysicsWorld,
    shape: ColliderShape | null,
    position: WireVector3,
    rotation: WireQuaternion,
  ) {
    this.body = physics.createKinematicVehicleCollider(
      shape,
      [position.x, position.y, position.z],
      [rotation.x, rotation.y, rotation.z, rotation.w],
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.lastHoldAtMs = null;
    this.lastWire = null;
    this.yieldX = 0;
    this.yieldY = 0;
    if (this.body !== null) this.physics.removeBodies([this.body]);
    this.body = null;
  }

  hold(position: WireVector3, rotation: WireQuaternion): void {
    if (this.body === null) return;
    const now = Date.now();
    const teleport =
      this.lastWire === null || now - this.lastHoldAtMs! > HOLD_GAP_MS
        ? true
        : this.wireJumpSpeedMps([position.x, position.y, position.z], now) > HOLD_SPEED_CAP_MPS;
    if (teleport) {
      this.yieldX = 0;
      this.yieldY = 0;
    } else {
      this.advanceYield(now);
    }
    const wire: [number, number, number] = [position.x, position.y, position.z];
    this.lastWire = wire;
    this.lastHoldAtMs = now;
    this.physics.setObjectColliderPose(
      this.body,
      [position.x + this.yieldX, position.y + this.yieldY, position.z],
      [rotation.x, rotation.y, rotation.z, rotation.w],
      teleport,
    );
  }

  setCollisionEnabled(enabled: boolean): void {
    if (this.body === null || this.enabled === enabled) return;
    this.enabled = enabled;
    // Claims/streams reseed the body while it is suspended: the next hold teleports.
    if (!enabled) {
      this.lastHoldAtMs = null;
      this.lastWire = null;
      this.yieldX = 0;
      this.yieldY = 0;
    }
    this.physics.setBodyEnabled(this.body, enabled);
  }

  snapshot(): { body: null | number; enabled: boolean; status: 'disposed' | 'missing' | 'ready' } {
    return {
      body: this.body,
      enabled: this.enabled,
      status: this.disposed ? 'disposed' : this.body === null ? 'missing' : 'ready',
    };
  }

  /** Integrate the fresh press into the capped offset, or decay a stale one back onto the wire pose. */
  private advanceYield(nowMs: number): void {
    const seconds = Math.min((nowMs - this.lastHoldAtMs!) / 1000, HOLD_GAP_MS / 1000);
    const press = this.physics.vehiclePressOf(this.body!);
    if (press !== null) {
      this.yieldX += press.direction[0] * press.speedMps * seconds;
      this.yieldY += press.direction[1] * press.speedMps * seconds;
      const magnitude = Math.hypot(this.yieldX, this.yieldY);
      if (magnitude > YIELD_CAP_M) {
        this.yieldX *= YIELD_CAP_M / magnitude;
        this.yieldY *= YIELD_CAP_M / magnitude;
      }

      return;
    }
    const decay = YIELD_DECAY_MPS * seconds;
    const magnitude = Math.hypot(this.yieldX, this.yieldY);
    if (magnitude <= decay) {
      this.yieldX = 0;
      this.yieldY = 0;
    } else {
      this.yieldX *= (magnitude - decay) / magnitude;
      this.yieldY *= (magnitude - decay) / magnitude;
    }
  }

  private wireJumpSpeedMps(target: readonly [number, number, number], nowMs: number): number {
    const seconds = (nowMs - this.lastHoldAtMs!) / 1000;
    if (seconds <= 0) return Number.POSITIVE_INFINITY;
    const previous = this.lastWire!;
    const jump = Math.hypot(target[0] - previous[0], target[1] - previous[1], target[2] - previous[2]);

    return jump / seconds;
  }
}
