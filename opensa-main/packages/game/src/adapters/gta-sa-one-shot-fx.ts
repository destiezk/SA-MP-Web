import type { FxSystem } from '@opensa/renderware/parsers/text/fxp.parser';
import type { Object3D, Texture } from 'three';

import { GLOW_LAYER, particleViewportUniform } from '@opensa/renderware';
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Group,
  NormalBlending,
  Points,
  ShaderMaterial,
} from 'three';

import type { OneShotOptions } from './gta-sa-one-shot-fx-sim';

import { DEFAULT_MAX_PARTICLES, LayerSim } from './gta-sa-one-shot-fx-sim';

/**
 * One-shot FX facility: play a named `effects.fxp` system ONCE at a world position (explosions today, the camera flash
 * and muzzle effects later) on top of the existing FX library — the parsed systems + `effectsPC.txd` sprites that
 * `setFxLibrary` already receives (the host passes the same two maps here).
 *
 * Each spawn builds one `Points` per drawable prim (additive or alpha blended by `DSTBLENDID`), steps a CPU particle
 * sim (`one-shot-fx-sim.ts`) every frame and disposes the whole instance when its last particle has died. Bounds: at
 * most `maxActive` live instances (the oldest is evicted for a new one) and `maxParticlesPerLayer` per prim, so the
 * cost is capped regardless of how many RPC 79 a script sends. Points ride {@link GLOW_LAYER} (excluded from the SSAO
 * normal prepass, like the map emitters).
 *
 * `parent` is the GTA Z-up entity root; positions are GTA coordinates.
 */

export interface OneShotFxLibrary {
  systems: ReadonlyMap<string, FxSystem>;
  textures: ReadonlyMap<string, Texture>;
}

export interface OneShotFxOptions {
  library: OneShotFxLibrary;
  /** Live instances kept at once (default 6). */
  maxActive?: number;
  /** Per-prim particle cap (default 120). */
  maxParticlesPerLayer?: number;
  parent: Object3D;
  /** RNG in [0, 1); inject a deterministic one in tests. */
  random?: () => number;
}

export interface OneShotFxStats {
  active: number;
  evicted: number;
  particles: number;
  spawned: number;
}

interface Instance {
  group: Group;
  layers: Layer[];
}

interface Layer {
  geometry: BufferGeometry;
  material: ShaderMaterial;
  points: Points;
  sim: LayerSim;
}

const DEFAULT_MAX_ACTIVE = 6;
/** Longest frame step fed to the sim (a tab resume must not integrate seconds at once). */
const MAX_FRAME_STEP = 0.05;
/** Fallback fade-out distance when a system has no CULLDIST. */
const DEFAULT_CULL_DISTANCE = 255;
/** Point sprites larger than this are clipped by most GL implementations anyway. */
const MAX_POINT_PIXELS = 512;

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
    gl_PointSize = clamp(aSize * projectionMatrix[1][1] * uViewportHeight / (2.0 * dist), 0.0, ${MAX_POINT_PIXELS}.0);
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

export class OneShotFx {
  private readonly active: Instance[] = [];
  private enabled = true;
  private evicted = 0;
  private readonly library: OneShotFxLibrary;
  private readonly maxActive: number;
  private readonly maxParticles: number;
  private readonly parent: Object3D;
  private readonly random: () => number;
  private spawned = 0;

  constructor(options: OneShotFxOptions) {
    this.library = options.library;
    this.parent = options.parent;
    this.maxActive = Math.max(1, options.maxActive ?? DEFAULT_MAX_ACTIVE);
    this.maxParticles = Math.max(1, options.maxParticlesPerLayer ?? DEFAULT_MAX_PARTICLES);
    this.random = options.random ?? Math.random;
  }

  /** Live instances. */
  activeCount(): number {
    return this.active.length;
  }

  /** Dispose every live instance. */
  dispose(): void {
    for (const instance of this.active.splice(0)) {
      this.release(instance);
    }
  }

  /** Master switch (the graphics `effects.enabled` flag): off hides live instances and refuses new ones. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    for (const instance of this.active) {
      instance.group.visible = enabled;
    }
  }

  /**
   * Play `systemName` once at `position` (GTA Z-up). Returns false when disabled, the system is unknown, or no prim
   * has both a sprite and an emission (nothing is added to the scene in that case).
   */
  spawn(systemName: string, position: readonly [number, number, number], options: OneShotOptions = {}): boolean {
    const system = this.library.systems.get(systemName.toLowerCase());
    if (!this.enabled || system === undefined) {
      return false;
    }
    const layers = this.buildLayers(system, { ...options, maxParticles: options.maxParticles ?? this.maxParticles });
    if (layers.length === 0) {
      return false;
    }
    while (this.active.length >= this.maxActive) {
      const oldest = this.active.shift();
      if (oldest !== undefined) {
        this.release(oldest);
        this.evicted += 1;
      }
    }
    const group = new Group();
    group.name = `oneshot:${system.name}`;
    group.position.set(position[0], position[1], position[2]);
    for (const layer of layers) {
      group.add(layer.points);
    }
    this.parent.add(group);
    this.active.push({ group, layers });
    this.spawned += 1;

    return true;
  }

  stats(): OneShotFxStats {
    let particles = 0;
    for (const instance of this.active) {
      for (const layer of instance.layers) {
        particles += layer.sim.count;
      }
    }

    return { active: this.active.length, evicted: this.evicted, particles, spawned: this.spawned };
  }

  /** Advance every live instance by `deltaSeconds` and dispose the finished ones. */
  update(deltaSeconds: number): void {
    const dt = Math.min(Math.max(deltaSeconds, 0), MAX_FRAME_STEP);
    for (let i = this.active.length - 1; i >= 0; i -= 1) {
      const instance = this.active[i];
      if (instance === undefined) {
        continue;
      }
      let finished = true;
      for (const layer of instance.layers) {
        layer.sim.step(dt);
        layer.geometry.getAttribute('position').needsUpdate = true;
        layer.geometry.getAttribute('aSize').needsUpdate = true;
        layer.geometry.getAttribute('aColor').needsUpdate = true;
        finished &&= layer.sim.finished;
      }
      if (finished) {
        this.active.splice(i, 1);
        this.release(instance);
      }
    }
  }

  private buildLayers(system: FxSystem, options: OneShotOptions): Layer[] {
    const layers: Layer[] = [];
    for (const emitter of system.emitters) {
      const texture = this.library.textures.get(emitter.texture);
      if (texture === undefined) {
        continue;
      }
      const sim = LayerSim.create(emitter, this.random, options);
      if (sim === null) {
        continue;
      }
      const geometry = new BufferGeometry();
      geometry.setAttribute('position', new BufferAttribute(sim.positions, 3));
      geometry.setAttribute('aSize', new BufferAttribute(sim.sizes, 1));
      geometry.setAttribute('aColor', new BufferAttribute(sim.colors, 4));
      const material = new ShaderMaterial({
        blending: emitter.dstBlendId === 1 ? AdditiveBlending : NormalBlending,
        depthWrite: false,
        fragmentShader: FRAGMENT,
        transparent: true,
        uniforms: {
          uCullDistance: { value: system.cullDist > 0 ? system.cullDist : DEFAULT_CULL_DISTANCE },
          uMap: { value: texture },
          uViewportHeight: particleViewportUniform,
        },
        vertexShader: VERTEX,
      });
      const points = new Points(geometry, material);
      points.name = `oneshot:${system.name}:${emitter.name}`;
      points.layers.set(GLOW_LAYER);
      points.frustumCulled = false; // the cloud moves every frame; the cap keeps the draw trivial
      layers.push({ geometry, material, points, sim });
    }

    return layers;
  }

  private release(instance: Instance): void {
    this.parent.remove(instance.group);
    for (const layer of instance.layers) {
      layer.geometry.dispose();
      layer.material.dispose();
    }
  }
}
