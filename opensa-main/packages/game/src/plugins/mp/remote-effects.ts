import {
  AdditiveBlending,
  BoxGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  type Object3D,
  Quaternion,
  Vector3,
} from 'three';

/** How long a tracer stays visible (ms) — a short streak, not a beam. */
const TRACER_LIFETIME_MS = 160;
/** Fixed pool: remotes can fire 10+ rounds/s, so shots recycle instead of allocating. */
const TRACER_POOL_SIZE = 24;
/** Cross-section of the streak (GTA units); the length is the shot's own span. */
const TRACER_WIDTH = 0.05;
const TRACER_PEAK_OPACITY = 0.85;
/** Shots shorter than this are muzzle-touch noise, not streaks. */
const MIN_TRACER_LENGTH = 0.05;

/** The unit box's long axis — rotated onto the shot direction. */
const FORWARD = new Vector3(0, 0, 1);

/** Warm tracer tint per SA-MP weapon id (fallback: neutral warm white). */
const TRACER_COLORS: Readonly<Record<number, number>> = {
  22: 0xffe6b0, // Colt 45
  23: 0xfff2d0, // Silenced
  24: 0xffc070, // Deagle
  29: 0xffe666, // MP5
};
const TRACER_NEUTRAL = 0xfff4e0;

/** One fired round to visualize (all vectors GTA Z-up, like the packet). */
export interface TracerShot {
  /** Muzzle position (packet 206 `Origin`). */
  from: { x: number; y: number; z: number };
  /** Where the round landed (packet 206 `HitPos`). */
  to: { x: number; y: number; z: number };
  /** SA-MP weapon id (colour hint). */
  weaponId: number;
}

/** One pooled streak: its mesh + when it finishes fading. */
interface TracerSlot {
  readonly material: MeshBasicMaterial;
  readonly mesh: Mesh;
  untilMs: number;
}

/**
 * Remote weapon fire FX: a fixed pool of additive streaks under the engine's
 * entity root (native GTA Z-up — the protocol's own space, so packet
 * coordinates are used as-is; the root applies the −90°X display rotation).
 * Each relayed bullet (packet 206) draws one tracer from muzzle to hit point
 * that fades out in ~160 ms; the pool recycles instead of growing, so
 * sustained fire (10+ shots/s per remote) stays bounded.
 */
export class RemoteEffects {
  private readonly active: TracerSlot[] = [];
  private readonly dir = new Vector3();
  private readonly free: TracerSlot[] = [];
  private readonly geometry = new BoxGeometry(1, 1, 1);
  private readonly group = new Group();
  private readonly midpoint = new Vector3();
  private readonly orientation = new Quaternion();

  constructor(parent: Object3D) {
    this.group.name = 'RemoteTracers';
    parent.add(this.group);
    for (let i = 0; i < TRACER_POOL_SIZE; i++) {
      const material = new MeshBasicMaterial({
        blending: AdditiveBlending,
        color: TRACER_NEUTRAL,
        depthWrite: false,
        transparent: true,
      });
      const mesh = new Mesh(this.geometry, material);
      mesh.visible = false;
      this.group.add(mesh);
      this.free.push({ material, mesh, untilMs: 0 });
    }
  }

  /** Tracers currently flying (pool diagnostics). */
  activeCount(): number {
    return this.active.length;
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const slot of this.active) {
      slot.material.dispose();
    }
    for (const slot of this.free) {
      slot.material.dispose();
    }
    this.active.length = 0;
    this.free.length = 0;
    this.geometry.dispose();
  }

  /** Draw one shot's streak (degenerate zero-length shots are skipped). */
  tracer(shot: TracerShot, nowMs: number): void {
    const { from, to } = shot;
    this.dir.set(to.x - from.x, to.y - from.y, to.z - from.z);
    const length = this.dir.length();
    if (length < MIN_TRACER_LENGTH) {
      return;
    }
    const slot = this.acquire();
    this.active.push(slot);
    slot.material.color.setHex(TRACER_COLORS[shot.weaponId] ?? TRACER_NEUTRAL);
    slot.material.opacity = TRACER_PEAK_OPACITY;
    slot.untilMs = nowMs + TRACER_LIFETIME_MS;
    slot.mesh.visible = true;
    this.midpoint.set((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2);
    slot.mesh.position.copy(this.midpoint);
    this.orientation.setFromUnitVectors(FORWARD, this.dir.divideScalar(length));
    slot.mesh.quaternion.copy(this.orientation);
    slot.mesh.scale.set(TRACER_WIDTH, TRACER_WIDTH, length);
  }

  /** Fade the flying streaks; recycle the finished ones back into the pool. */
  update(nowMs: number): void {
    for (let i = this.active.length - 1; i >= 0; i--) {
      const slot = this.active[i];
      const remaining = slot.untilMs - nowMs;
      if (remaining <= 0) {
        slot.mesh.visible = false;
        this.active[i] = this.active[this.active.length - 1]!;
        this.active.pop();
        this.free.push(slot);

        continue;
      }
      slot.material.opacity = TRACER_PEAK_OPACITY * (remaining / TRACER_LIFETIME_MS);
    }
  }

  /** A free slot, or the closest-to-expiry active one when the pool is exhausted. */
  private acquire(): TracerSlot {
    const free = this.free.pop();
    if (free !== undefined) {
      return free;
    }
    let oldest = 0;
    for (let i = 1; i < this.active.length; i++) {
      if (this.active[i].untilMs < this.active[oldest].untilMs) {
        oldest = i;
      }
    }
    const slot = this.active[oldest];
    this.active[oldest] = this.active[this.active.length - 1]!;
    this.active.pop();

    return slot;
  }
}
