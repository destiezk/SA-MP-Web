import type { Matrix4, Object3D } from 'three';

import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Group,
  NormalBlending,
  Points,
  Quaternion,
  ShaderMaterial,
  Vector3,
} from 'three';

import type { OneShotFxLibrary } from '../adapters/gta-sa-one-shot-fx';

import { emissionWindow, isDrawableEmitter, LayerSim } from '../adapters/gta-sa-one-shot-fx-sim';

export interface WeaponAttachedFxOptions {
  /** Glow render layer index (the map coronas/particles layer; injected past the renderware boundary). */
  glowLayer: number;
  library: OneShotFxLibrary;
  /** Live instances kept at once (default 8); the oldest is evicted for a new one. */
  maxActive?: number;
  /** Per-chunk particle cap (default 64; the authored rates produce ≤ 35 per 0.5 s window). */
  maxParticlesPerChunk?: number;
  /** GTA Z-up root the instance groups parent to (the entity root). */
  parent: Object3D;
  /** RNG in [0, 1); inject a deterministic one in tests. */
  random?: () => number;
  /** Shared viewport-height uniform for perspective point sizing (the renderware particle uniform). */
  viewportUniform: { value: number };
}
/** One placement per frame: either a precomputed parent-local matrix or a GTA-space frame. */
export type WeaponAttachedPlacement =
  | { direction: readonly [number, number, number]; kind: 'frame'; position: readonly [number, number, number] }
  | { kind: 'matrix'; matrix: Matrix4 };

export interface WeaponAttachedStats {
  active: number;
  chunks: number;
  evicted: number;
  particles: number;
  spawned: number;
  stopping: number;
}
/** The renderware FX system/emitter shapes, exposed for tests through the adapters boundary only. */
export type WeaponFxEmitter = FxEmitterOfType;

/**
 * Attached looping weapon FX: play a named `effects.fxp` system continuously at a moving placement
 * (the flamethrower/spraycan/extinguisher streams and the molotov hand flame — the RPC 79 explosions
 * and the one-shot camera flash ride the existing `OneShotFx` instead). Mirrors the accepted one-shot
 * facility: one `Points` per drawable prim, CPU particle stepping by the same `LayerSim`, the glow
 * layer, additive/alpha by `DSTBLENDID`, `heathaze` skipped, bounds on instances and particles; no
 * new dependencies and no asset changes.
 *
 * Looping: PLAYMODE 2 systems emit a steady stream, so a burst-built `LayerSim` is re-created
 * back-to-back — while an instance is live each prim keeps its emission window covered by chunks:
 * when a chunk's emission window ends the next one starts, and all live chunks step by the same
 * frame delta. For the constant-rate prims of these systems the aggregate IS the native stream
 * (authored rates span ≤ 1 s; the smallest chunks at the 0.5 s default window are the flamethrower's
 * 10-particle prims); for the extinguisher's 0→20/s ramp each chunk re-ramps, averaging ~the native
 * steady rate with a soft pulse ([JUDGEMENT] — the native loop phase is not decoded; the prims'
 * colour/size tracks are keyed by particle AGE, which chunking does not disturb).
 *
 * Placement (the native matrices, see `weapon-fire-rules.ts`):
 *   frame  — `CreateMatFromVec(origin, dir)` (0x49E950): origin = ped position + weapon.dat fire
 *            offset, direction on the matrix +Y (the authored EMDIR (0,1,0) axis). These systems are
 *            world-space `CopyParentMatrix` ones, so each chunk remembers the origin it was emitted
 *            at and stays there while the instance follows a moving shooter — translation deltas are
 *            compensated exactly; the instance's roll about the direction is arbitrary and a shooter
 *            rotating on the spot rotates the already-emitted particles with them ([JUDGEMENT] — the
 *            native per-emission matrix history is not kept).
 *   matrix — the molotov's `SetLocalParticles(true)` R_HAND matrix: the caller-supplied parent-local
 *            matrix is applied verbatim (matrixAutoUpdate off — the `HeldWeaponPresentation.bind`
 *            pattern) and the particles ride the hand, exactly the native local-particle behaviour.
 *
 * Stopping (`StopWeaponEffect` when the weapon state is not firing) ends the emission; live
 * particles die out naturally instead of popping ([JUDGEMENT] — whether the native kill truncates
 * live particles is not decoded). Re-firing a stopping key revives it.
 */

export type WeaponFxSystem = FxSystemOfType;

interface Chunk {
  /** Parent-space origin the chunk was emitted at; only world-fixed (frame) chunks compensate. */
  readonly base: [number, number, number];
  readonly sim: LayerSim;
  readonly worldFixed: boolean;
}

type FxEmitterOfType = Parameters<typeof LayerSim.create>[0];

/**
 * The renderware FX types, reached through the adapters boundary (the game layer may not import
 * renderware directly — eslint gameBoundaryConfig): `OneShotFxLibrary` carries the `FxSystem` map
 * and `LayerSim.create`/`emissionWindow` carry the emitter/rate-key types in their signatures.
 */
type FxSystemOfType = OneShotFxLibrary['systems'] extends ReadonlyMap<string, infer T> ? T : never;

interface Instance {
  /** Parent-space origin of the last frame placement (the emitter position when chunks spawn). */
  framePosition: [number, number, number];
  group: Group;
  key: string;
  prims: PrimStream[];
  stopping: boolean;
  system: FxSystemOfType;
  /** True while the placement is a world frame (CopyParentMatrix systems); false for matrix placement. */
  worldFixed: boolean;
}

interface PrimStream {
  chunks: Chunk[];
  readonly emitter: FxEmitterOfType;
  geometry: BufferGeometry;
  material: ShaderMaterial;
  /** Seconds until the next chunk starts (0 = immediately). */
  nextChunkIn: number;
  points: Points;
  /** Seconds of emission one chunk covers (the rate key span, or the chunk length for constant rates). */
  readonly window: number;
}

const VERTEX = `
  attribute float aSize;
  attribute vec4 aColor;
  uniform float uViewportHeight;
  uniform float uCullDistance;
  varying vec4 vColor;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    float dist = max(-mv.z, 0.001);
    float fade = 1.0 - smoothstep(uCullDistance * 0.8, uCullDistance, dist);
    gl_PointSize = clamp(aSize * projectionMatrix[1][1] * uViewportHeight / (2.0 * dist), 0.0, 512.0);
    vColor = vec4(aColor.rgb, aColor.a * fade);
    gl_Position = projectionMatrix * mv;
  }
`;

const FRAGMENT = `
  uniform sampler2D uMap;
  varying vec4 vColor;
  void main() {
    vec4 tex = texture2D(uMap, gl_PointCoord);
    float a = tex.a * vColor.a;
    if (a < 0.01) discard;
    gl_FragColor = vec4(vColor.rgb * tex.rgb, a);
  }
`;

const DEFAULT_MAX_ACTIVE = 8;
const DEFAULT_MAX_PARTICLES_PER_CHUNK = 64;
/** Emission window per chunk for constant-rate prims (s); the authored rates give 3..35 particles. */
const CHUNK_LENGTH_S = 0.5;
/** Smallest chunk window (s) — a rate key span of 0 must not spin the emitter every frame. */
const MIN_WINDOW_S = 0.05;
/** Longest frame step fed to the sims (a tab resume must not integrate seconds at once). */
const MAX_FRAME_STEP = 0.05;
/** Fallback fade-out distance when a system has no CULLDIST. */
const DEFAULT_CULL_DISTANCE = 255;
/** Scratch for the per-chunk origin compensation (never re-entrant). */
const scratchOffset = new Vector3();
const scratchQuat = new Quaternion();
const UP_Y = new Vector3(0, 1, 0);

export class WeaponAttachedFx {
  private readonly active = new Map<string, Instance>();
  private enabled = true;
  private evicted = 0;
  private readonly glowLayer: number;
  private readonly library: OneShotFxLibrary;
  private readonly maxActive: number;
  private readonly maxParticlesPerChunk: number;
  private readonly order: string[] = [];
  private readonly parent: Object3D;
  private readonly random: () => number;
  private spawned = 0;
  private readonly viewportUniform: { value: number };

  constructor(options: WeaponAttachedFxOptions) {
    this.library = options.library;
    this.parent = options.parent;
    this.glowLayer = options.glowLayer;
    this.viewportUniform = options.viewportUniform;
    this.maxActive = Math.max(1, options.maxActive ?? DEFAULT_MAX_ACTIVE);
    this.maxParticlesPerChunk = Math.max(1, options.maxParticlesPerChunk ?? DEFAULT_MAX_PARTICLES_PER_CHUNK);
    this.random = options.random ?? Math.random;
  }

  /** Live instances. */
  activeCount(): number {
    return this.active.size;
  }

  /** Dispose every live instance. */
  dispose(): void {
    for (const key of [...this.order]) {
      const instance = this.active.get(key);
      if (instance !== undefined) {
        this.release(instance);
      }
    }
  }

  /** The live instance's group (diagnostics/tests), or null. */
  groupOf(key: string): null | Object3D {
    return this.active.get(key)?.group ?? null;
  }

  /** Live instance keys, oldest first (diagnostics). */
  keysOf(): string[] {
    return [...this.order];
  }

  /**
   * Keep `systemName` playing at `placement` under `key` (one instance per key); `null` stops the
   * emission (live particles die out). A different system on a live key restarts the instance.
   * Returns false when disabled or the system is unknown (nothing was built).
   */
  serve(key: string, systemName: null | string, placement: WeaponAttachedPlacement): boolean {
    if (systemName === null) {
      return this.stop(key);
    }
    const system = this.library.systems.get(systemName.toLowerCase());
    if (!this.enabled || system === undefined) {
      this.stop(key);

      return false;
    }
    let instance = this.active.get(key);
    if (instance !== undefined && instance.system.name !== system.name) {
      this.release(instance);
      instance = undefined;
    }
    if (instance === undefined) {
      const started = this.start(key, system);
      if (started === null) {
        return false;
      }
      instance = started;
    } else if (instance.stopping) {
      this.revive(instance);
    }
    this.place(instance, placement);

    return true;
  }

  /** Master switch (the graphics `effects.enabled` flag): off hides live instances and refuses new ones. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    for (const instance of this.active.values()) {
      instance.group.visible = enabled;
    }
  }

  /** Live-instance counters (the `__opensaWeaponFireFx` gate hook). */
  stats(): WeaponAttachedStats {
    let chunks = 0;
    let particles = 0;
    let stopping = 0;
    for (const instance of this.active.values()) {
      if (instance.stopping) {
        stopping += 1;
      }
      for (const prim of instance.prims) {
        chunks += prim.chunks.length;
        for (const chunk of prim.chunks) {
          particles += chunk.sim.count;
        }
      }
    }

    return { active: this.active.size, chunks, evicted: this.evicted, particles, spawned: this.spawned, stopping };
  }

  /** Advance every live instance by `deltaSeconds`; dispose the stopped ones whose particles died. */
  update(deltaSeconds: number): void {
    const dt = Math.min(Math.max(deltaSeconds, 0), MAX_FRAME_STEP);
    for (const key of [...this.order]) {
      const instance = this.active.get(key);
      if (instance !== undefined) {
        this.stepInstance(instance, dt);
      }
    }
  }

  private addChunk(prim: PrimStream, instance: Instance): void {
    const sim = LayerSim.create(prim.emitter, this.random, {
      length: CHUNK_LENGTH_S,
      maxParticles: this.maxParticlesPerChunk,
    });
    if (sim === null) {
      prim.nextChunkIn = Number.POSITIVE_INFINITY; // this prim never emits (no rate): stop retrying

      return;
    }
    prim.chunks.push({
      base: instance.worldFixed ? [...instance.framePosition] : [0, 0, 0],
      sim,
      worldFixed: instance.worldFixed,
    });
    this.ensureCapacity(
      prim,
      prim.chunks.reduce((total, chunk) => total + chunk.sim.count, 0),
    );
  }

  private build(key: string, system: FxSystemOfType): Instance {
    const group = new Group();
    group.name = `attached:${system.name}`;
    group.visible = this.enabled;
    const prims: PrimStream[] = [];
    for (const emitter of system.emitters) {
      const texture = this.library.textures.get(emitter.texture);
      if (texture === undefined || !isDrawableEmitter(emitter)) {
        continue; // missing sprite, or a screen-distortion prim (heathaze) that cannot draw
      }
      const rate = emitter.tracks.get('emrate.rate');
      const material = new ShaderMaterial({
        blending: emitter.dstBlendId === 1 ? AdditiveBlending : NormalBlending,
        depthWrite: false,
        fragmentShader: FRAGMENT,
        transparent: true,
        uniforms: {
          uCullDistance: { value: system.cullDist > 0 ? system.cullDist : DEFAULT_CULL_DISTANCE },
          uMap: { value: texture },
          uViewportHeight: this.viewportUniform,
        },
        vertexShader: VERTEX,
      });
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(new Float32Array(0), 3));
      geometry.setAttribute('aSize', new BufferAttribute(new Float32Array(0), 1));
      geometry.setAttribute('aColor', new BufferAttribute(new Float32Array(0), 4));
      geometry.setDrawRange(0, 0);
      const points = new Points(geometry, material);
      points.name = `attached:${system.name}:${emitter.name}`;
      points.layers.set(this.glowLayer); // excluded from the SSAO normal prepass, like every other glow
      points.frustumCulled = false; // the cloud follows a moving matrix; the caps keep the draw trivial
      group.add(points);
      prims.push({
        chunks: [],
        emitter,
        geometry,
        material,
        nextChunkIn: 0,
        points,
        window: rate === undefined ? MIN_WINDOW_S : Math.max(emissionWindow(rate, CHUNK_LENGTH_S), MIN_WINDOW_S),
      });
    }
    this.parent.add(group);

    return { framePosition: [0, 0, 0], group, key, prims, stopping: false, system, worldFixed: false };
  }

  private ensureCapacity(prim: PrimStream, needed: number): void {
    const current = prim.geometry.getAttribute('position').count;
    if (needed <= current) {
      return;
    }
    const capacity = Math.max(needed, current * 2);
    prim.geometry.setAttribute('position', new BufferAttribute(new Float32Array(capacity * 3), 3));
    prim.geometry.setAttribute('aSize', new BufferAttribute(new Float32Array(capacity), 1));
    prim.geometry.setAttribute('aColor', new BufferAttribute(new Float32Array(capacity * 4), 4));
  }

  /** Evict the oldest instance while at the cap (the OneShotFx bound). */
  private evictOldest(): void {
    while (this.order.length >= this.maxActive) {
      const oldest = this.order.shift();
      if (oldest !== undefined) {
        const evicted = this.active.get(oldest);
        if (evicted !== undefined) {
          this.release(evicted);
          this.evicted += 1;
        }
      }
    }
  }

  private place(instance: Instance, placement: WeaponAttachedPlacement): void {
    if (placement.kind === 'matrix') {
      // Native SetLocalParticles: apply the (animation-driven) parent-local matrix verbatim.
      instance.worldFixed = false;
      instance.group.matrixAutoUpdate = false;
      instance.group.matrix.copy(placement.matrix);
      instance.group.matrixWorldNeedsUpdate = true;

      return;
    }
    instance.worldFixed = true;
    instance.framePosition = [placement.position[0], placement.position[1], placement.position[2]];
    instance.group.matrixAutoUpdate = true;
    const [x, y, z] = placement.direction;
    const length = Math.hypot(x, y, z);
    instance.group.position.set(placement.position[0], placement.position[1], placement.position[2]);
    if (length > 1e-6) {
      instance.group.quaternion.setFromUnitVectors(UP_Y, scratchOffset.set(x / length, y / length, z / length));
    }
  }

  private release(instance: Instance): void {
    this.active.delete(instance.key);
    const orderIndex = this.order.indexOf(instance.key);
    if (orderIndex >= 0) {
      this.order.splice(orderIndex, 1);
    }
    this.parent.remove(instance.group);
    for (const prim of instance.prims) {
      prim.geometry.dispose();
      prim.material.dispose();
    }
  }

  /** Re-fire a stopping instance before its particles died: keep it alive, resume emission at once. */
  private revive(instance: Instance): void {
    instance.stopping = false;
    for (const prim of instance.prims) {
      prim.nextChunkIn = 0;
    }
  }

  /** Build and register one instance; null when nothing is drawable (like OneShotFx's empty spawn). */
  private start(key: string, system: FxSystemOfType): Instance | null {
    this.evictOldest();
    const instance = this.build(key, system);
    if (instance.prims.length === 0) {
      // Every prim lacks its sprite or is not drawable (heathaze): nothing to play, like OneShotFx.
      this.release(instance);

      return null;
    }
    this.active.set(key, instance);
    this.order.push(key);
    this.spawned += 1;

    return instance;
  }

  /** Step one instance's prims, rewrite its buffers and retire it when stopped and spent. */
  private stepInstance(instance: Instance, dt: number): void {
    let alive = false;
    for (const prim of instance.prims) {
      this.stepPrim(prim, instance, dt);
      alive ||= prim.chunks.length > 0;
      this.write(prim, instance);
    }
    if (instance.stopping && !alive) {
      this.release(instance);
    }
  }

  /** Cover the emission window with chunks, then age and prune them. */
  private stepPrim(prim: PrimStream, instance: Instance, dt: number): void {
    if (!instance.stopping) {
      prim.nextChunkIn -= dt;
      while (prim.nextChunkIn <= 0) {
        this.addChunk(prim, instance);
        prim.nextChunkIn += prim.window;
      }
    }
    for (let i = prim.chunks.length - 1; i >= 0; i -= 1) {
      const chunk = prim.chunks[i];
      chunk.sim.step(dt);
      if (chunk.sim.finished) {
        prim.chunks.splice(i, 1);
      }
    }
  }

  /** Stop one key's emission without disposing it; false when nothing was live. */
  private stop(key: string): boolean {
    const live = this.active.get(key);
    if (live !== undefined) {
      live.stopping = true;
    }

    return live !== undefined;
  }

  /** Copy the live chunk particles into the prim's buffers, compensating each chunk's origin. */
  private write(prim: PrimStream, instance: Instance): void {
    const position = prim.geometry.getAttribute('position') as BufferAttribute;
    const size = prim.geometry.getAttribute('aSize') as BufferAttribute;
    const color = prim.geometry.getAttribute('aColor') as BufferAttribute;
    const positions = position.array as Float32Array;
    const sizes = size.array as Float32Array;
    const colors = color.array as Float32Array;
    let slot = 0;
    for (const chunk of prim.chunks) {
      // World-fixed particles: undo the group's translation AND rotation since the chunk was emitted
      // (the parent-space delta from the chunk's captured origin, turned into instance-local space).
      if (chunk.worldFixed) {
        scratchOffset
          .set(
            chunk.base[0] - instance.group.position.x,
            chunk.base[1] - instance.group.position.y,
            chunk.base[2] - instance.group.position.z,
          )
          .applyQuaternion(scratchQuat.copy(instance.group.quaternion).invert());
      } else {
        scratchOffset.set(0, 0, 0);
      }
      const sim = chunk.sim;
      for (let i = 0; i < sim.count; i += 1) {
        const source = i * 3;
        const target = (slot + i) * 3;
        positions[target] = sim.positions[source] + scratchOffset.x;
        positions[target + 1] = sim.positions[source + 1] + scratchOffset.y;
        positions[target + 2] = sim.positions[source + 2] + scratchOffset.z;
      }
      sizes.set(sim.sizes.subarray(0, sim.count), slot);
      colors.set(sim.colors.subarray(0, sim.count * 4), slot * 4);
      slot += sim.count;
    }
    prim.geometry.setDrawRange(0, slot);
    if (slot > 0) {
      position.needsUpdate = true;
      size.needsUpdate = true;
      color.needsUpdate = true;
    }
  }
}
