import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DynamicDrawUsage,
  Matrix4,
  NormalBlending,
  type Object3D,
  Points,
  PointsMaterial,
  Vector3,
} from 'three';

import {
  type AircraftDamageStage,
  aircraftDamageStageOf,
  isRcAircraft,
  smokeEmission,
  smokeSpawnOf,
  stageWithBurn,
  stepBurnTimer,
} from './aircraft-damage-rules';

/** Particle caps (bounded memory: ~25 smoke/s * lifetime and ~40 fire/s * lifetime). */
const SMOKE_MAX = 96;
const FIRE_MAX = 48;
/** [JUDGEMENT] The `SmokeHuge` / `fire_large` size, life and colour tracks of effects.fxp are not decoded here. */
const SMOKE_LIFE = 3;
const SMOKE_ALPHA = 0.4;
const SMOKE_SIZE = 5;
const SMOKE_GREY = 0.12;
const FIRE_LIFE = 0.5;
const FIRE_PER_SECOND = 40;
const FIRE_SIZE = 2.5;
/** Fire particles carry the aircraft velocity like `SetVelAdd(moveSpeed * 50)`; the cap guards a teleport. */
const MAX_TRAIL_SPEED = 400;

export interface AircraftDamageSnapshot {
  burnMs: number;
  fire: number;
  smoke: number;
  stage: AircraftDamageStage;
}

interface Pool {
  age: Float32Array;
  color: Float32Array;
  count: number;
  life: Float32Array;
  max: number;
  position: Float32Array;
  velocity: Float32Array;
}

const makePool = (max: number): Pool => ({
  age: new Float32Array(max),
  color: new Float32Array(max * 4),
  count: 0,
  life: new Float32Array(max),
  max,
  position: new Float32Array(max * 3),
  velocity: new Float32Array(max * 3),
});

/**
 * Engine smoke -> fire of a damaged aircraft (rules: `aircraft-damage-rules.ts`). Particles live in the aircraft's
 * parent space (the streaming root, GTA Z-up; the `Points` are a child of the aircraft with a cancelling matrix, so
 * they are removed with it) and stay behind a moving aircraft like the native world-space `SmokeHuge`; smoke starts at the aircraft position +-2 m, fire at the model's `engine` frame (DUMMY_ENGINE; a
 * model without that frame, e.g. the Cropduster, falls back to the model origin - [JUDGEMENT]). Look is simplified
 * (uniform point size, one soft sprite) against the authored fxp systems.
 */
export class AircraftDamageFx {
  private accumulator = 0;
  private burnMs = 0;
  private readonly engine: null | Object3D;
  private fireAccumulator = 0;
  private firePoints: null | Points = null;
  private readonly firePool = makePool(FIRE_MAX);
  private hasLast = false;
  private readonly lastPosition = new Vector3();
  private readonly parentInverse = new Matrix4();
  private readonly parentWorld = new Matrix4();
  private readonly rc: boolean;
  private readonly scratch = new Vector3();
  private smokePoints: null | Points = null;
  private readonly smokePool = makePool(SMOKE_MAX);
  private stage: AircraftDamageStage = 'ok';
  private texture: DataTexture | null = null;
  private readonly trail = new Vector3();

  constructor(
    private readonly object: Object3D,
    model: string,
    private readonly random: () => number = Math.random,
  ) {
    this.rc = isRcAircraft(model);
    let engine: null | Object3D = null;
    object.traverse((node) => {
      if (engine === null && node.name.toLowerCase() === 'engine') engine = node;
    });
    this.engine = engine;
  }

  dispose(): void {
    for (const points of [this.smokePoints, this.firePoints]) {
      if (points === null) continue;
      points.parent?.remove(points);
      points.geometry.dispose();
      (points.material as PointsMaterial).dispose();
    }
    this.smokePoints = null;
    this.firePoints = null;
    this.texture?.dispose();
    this.texture = null;
    this.smokePool.count = 0;
    this.firePool.count = 0;
  }

  snapshot(): AircraftDamageSnapshot {
    return { burnMs: this.burnMs, fire: this.firePool.count, smoke: this.smokePool.count, stage: this.stage };
  }

  update(dtSeconds: number, health: number, drowning = false): void {
    const dt = Number.isFinite(dtSeconds) ? Math.min(Math.max(dtSeconds, 0), 0.1) : 0;
    const base = aircraftDamageStageOf(health, { drowning });
    this.burnMs = stepBurnTimer(this.burnMs, dt * 1000, base);
    this.stage = stageWithBurn(base, this.burnMs);

    this.object.updateWorldMatrix(true, true);
    this.parentWorld.copy(this.object.parent?.matrixWorld ?? this.parentWorld.identity());
    this.parentInverse.copy(this.parentWorld).invert();
    const origin = this.localPosition(this.object, new Vector3());
    this.updateTrail(origin, dt);

    if (this.stage === 'smoke' || this.stage === 'fire') this.emit(dt, origin);
    this.advance(this.smokePool, dt, true);
    this.advance(this.firePool, dt, false);
    this.sync();
  }

  private add(
    pool: Pool,
    position: readonly [number, number, number],
    velocity: readonly [number, number, number],
    life: number,
    color: readonly [number, number, number, number],
  ): void {
    // A full pool recycles its oldest slot (index 0 after swap-removal keeps order irrelevant).
    if (pool.count >= pool.max) this.remove(pool, 0);
    const i = pool.count;
    pool.count += 1;
    pool.age[i] = 0;
    pool.life[i] = life;
    pool.position.set(position, i * 3);
    pool.velocity.set(velocity, i * 3);
    pool.color.set(color, i * 4);
  }

  private advance(pool: Pool, dt: number, smoke: boolean): void {
    for (let i = pool.count - 1; i >= 0; i -= 1) {
      pool.age[i] += dt;
      if (pool.age[i] >= pool.life[i]) {
        this.remove(pool, i);
        continue;
      }
      for (let k = 0; k < 3; k += 1) pool.position[i * 3 + k] += pool.velocity[i * 3 + k] * dt;
      const t = pool.age[i] / pool.life[i];
      const o = i * 4;
      if (smoke) {
        pool.color[o + 3] = SMOKE_ALPHA * (1 - t);
      } else {
        pool.color[o] = 1;
        pool.color[o + 1] = 0.75 * (1 - t) + 0.1;
        pool.color[o + 2] = 0.1 * (1 - t);
        pool.color[o + 3] = 1 - t;
      }
    }
  }

  private emit(dt: number, origin: Vector3): void {
    const smoke = smokeEmission(this.accumulator, dt);
    this.accumulator = smoke.remainder;
    for (let n = 0; n < smoke.count; n += 1) {
      const spawn = smokeSpawnOf(this.rc, this.random);
      this.add(
        this.smokePool,
        [origin.x + spawn.offset[0], origin.y + spawn.offset[1], origin.z + spawn.offset[2]],
        spawn.velocity,
        SMOKE_LIFE,
        [SMOKE_GREY, SMOKE_GREY, SMOKE_GREY, SMOKE_ALPHA],
      );
    }
    if (this.stage !== 'fire') {
      this.fireAccumulator = 0;

      return;
    }
    const anchor = this.engine === null ? origin : this.localPosition(this.engine, this.scratch);
    this.fireAccumulator += dt * FIRE_PER_SECOND;
    const fires = Math.floor(this.fireAccumulator);
    this.fireAccumulator -= fires;
    for (let n = 0; n < fires; n += 1) {
      this.add(
        this.firePool,
        [anchor.x, anchor.y, anchor.z],
        [this.trail.x + (this.random() - 0.5), this.trail.y + (this.random() - 0.5), this.trail.z + this.random() * 2],
        FIRE_LIFE,
        [1, 0.85, 0.1, 1],
      );
    }
  }

  private localPosition(node: Object3D, out: Vector3): Vector3 {
    return node.getWorldPosition(out).applyMatrix4(this.parentInverse);
  }

  private pointsFor(pool: Pool, additive: boolean, size: number): Points {
    this.texture ??= glowTexture();
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(pool.position, 3).setUsage(DynamicDrawUsage));
    geometry.setAttribute('color', new BufferAttribute(pool.color, 4).setUsage(DynamicDrawUsage));
    geometry.setDrawRange(0, 0);
    const material = new PointsMaterial({
      blending: additive ? AdditiveBlending : NormalBlending,
      depthWrite: false,
      map: this.texture,
      size,
      sizeAttenuation: true,
      transparent: true,
      vertexColors: true,
    });
    const points = new Points(geometry, material);
    points.frustumCulled = false;
    // A child of the aircraft (it is removed and disposed with it) whose matrix cancels the aircraft's own
    // transform each frame (see `upload`): the particles live in the aircraft's parent space.
    points.matrixAutoUpdate = false;
    this.object.add(points);

    return points;
  }

  private remove(pool: Pool, index: number): void {
    const last = pool.count - 1;
    if (index !== last) {
      pool.age[index] = pool.age[last];
      pool.life[index] = pool.life[last];
      pool.position.copyWithin(index * 3, last * 3, last * 3 + 3);
      pool.velocity.copyWithin(index * 3, last * 3, last * 3 + 3);
      pool.color.copyWithin(index * 4, last * 4, last * 4 + 4);
    }
    pool.count = last;
  }

  private sync(): void {
    if (this.smokePool.count > 0 && this.smokePoints === null) {
      this.smokePoints = this.pointsFor(this.smokePool, false, SMOKE_SIZE);
    }
    if (this.firePool.count > 0 && this.firePoints === null) {
      this.firePoints = this.pointsFor(this.firePool, true, FIRE_SIZE);
    }
    this.upload(this.smokePoints, this.smokePool);
    this.upload(this.firePoints, this.firePool);
  }

  private updateTrail(origin: Vector3, dt: number): void {
    if (this.hasLast && dt > 0) {
      this.trail.copy(origin).sub(this.lastPosition).divideScalar(dt);
      if (this.trail.length() > MAX_TRAIL_SPEED) this.trail.set(0, 0, 0);
    } else {
      this.trail.set(0, 0, 0);
    }
    this.lastPosition.copy(origin);
    this.hasLast = true;
  }

  private upload(points: null | Points, pool: Pool): void {
    if (points === null) return;
    // world = object.matrixWorld * matrix = the aircraft's parent space.
    points.matrix.copy(this.object.matrixWorld).invert().multiply(this.parentWorld);
    points.matrixWorldNeedsUpdate = true;
    points.geometry.setDrawRange(0, pool.count);
    points.geometry.attributes.position.needsUpdate = true;
    points.geometry.attributes.color.needsUpdate = true;
  }
}

function glowTexture(): DataTexture {
  const size = 16;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const d = Math.hypot((x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5) * 2;
      const o = (y * size + x) * 4;
      data.fill(255, o, o + 3);
      data[o + 3] = Math.round(255 * Math.max(0, 1 - d) ** 2);
    }
  }
  const texture = new DataTexture(data, size, size);
  texture.needsUpdate = true;

  return texture;
}
