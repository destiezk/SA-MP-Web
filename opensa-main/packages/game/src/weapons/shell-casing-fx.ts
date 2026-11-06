import { type Object3D, Sprite, SpriteMaterial, type Texture } from 'three';

import type { CasingBody, CasingLaunch } from './gunfire-plan';

import { SHELL_BASE_SIZE_M, SHELL_DEFAULT_DROP_M, SHELL_LIFE_S, stepCasing } from './gunfire-plan';
import { shellCasingTexture } from './gunfire-textures';

const DEFAULT_MAX_ACTIVE = 24;
const MAX_FRAME_STEP = 0.05;
/** [JUDGEMENT] the authored alpha is constant; the last part of the life fades so brass does not pop out. */
const FADE_S = 0.2;
/** Sub-step so a 20 m/s bounce cannot tunnel the floor at a long frame. */
const SUB_STEP_S = 1 / 120;

export interface ShellCasingFxOptions {
  maxActive?: number;
  parent: Object3D;
  random?: () => number;
  /** Authored `gunshell` sprite (effectsPC/particle txd); absent = a procedural disc. */
  texture?: Texture;
}

interface ActiveCasing {
  body: CasingBody;
  sprite: Sprite;
}

/** Bounded brass pool: `prt_gunshell` life/size/force/bounce, lightweight ballistics, no physics engine. */
export class ShellCasingFx {
  private readonly active: ActiveCasing[] = [];
  private enabled = true;
  private evicted = 0;
  private readonly free: Sprite[] = [];
  private readonly maxActive: number;
  private readonly parent: Object3D;
  private readonly random: () => number;
  private spawned = 0;
  private readonly texture: Texture;

  constructor(options: ShellCasingFxOptions) {
    this.parent = options.parent;
    this.maxActive = Math.max(1, options.maxActive ?? DEFAULT_MAX_ACTIVE);
    this.random = options.random ?? Math.random;
    this.texture = options.texture ?? shellCasingTexture();
  }

  activeCount(): number {
    return this.active.length;
  }

  dispose(): void {
    for (const casing of this.active.splice(0)) this.release(casing.sprite);
    for (const sprite of this.free.splice(0)) sprite.material.dispose();
    this.texture.dispose();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    for (const casing of this.active) casing.sprite.visible = enabled;
  }

  /** Eject one brass (GTA Z-up). `groundZ` = floor under the shooter. False when disabled. */
  spawn(launch: CasingLaunch, groundZ?: number): boolean {
    if (!this.enabled) return false;
    while (this.active.length >= this.maxActive) {
      const oldest = this.active.shift();
      if (oldest !== undefined) {
        this.release(oldest.sprite);
        this.evicted += 1;
      }
    }
    const sprite = this.free.pop() ?? this.create();
    const size = SHELL_BASE_SIZE_M * launch.spec.size;
    sprite.scale.set(size, size, 1);
    sprite.material.color.setRGB(launch.spec.tint[0] * 2, launch.spec.tint[1] * 2, launch.spec.tint[2] * 2);
    sprite.material.opacity = 1;
    sprite.material.rotation = this.random() * Math.PI * 2;
    sprite.position.set(...launch.position);
    sprite.visible = true;
    this.parent.add(sprite);
    this.active.push({
      body: {
        ageS: 0,
        floorZ: groundZ ?? launch.position[2] - SHELL_DEFAULT_DROP_M,
        position: [...launch.position],
        resting: false,
        velocity: [...launch.velocity],
      },
      sprite,
    });
    this.spawned += 1;

    return true;
  }

  stats(): { active: number; evicted: number; spawned: number } {
    return { active: this.active.length, evicted: this.evicted, spawned: this.spawned };
  }

  update(deltaSeconds: number): void {
    const dt = Number.isFinite(deltaSeconds) ? Math.min(Math.max(deltaSeconds, 0), MAX_FRAME_STEP) : 0;
    for (let index = this.active.length - 1; index >= 0; index -= 1) {
      const { body, sprite } = this.active[index];
      for (let left = dt; left > 1e-9; left -= SUB_STEP_S) stepCasing(body, Math.min(left, SUB_STEP_S));
      if (body.ageS >= SHELL_LIFE_S) {
        this.active.splice(index, 1);
        this.release(sprite);

        continue;
      }
      sprite.position.set(...body.position);
      sprite.material.opacity = Math.min(1, (SHELL_LIFE_S - body.ageS) / FADE_S);
    }
  }

  private create(): Sprite {
    const sprite = new Sprite(
      new SpriteMaterial({ depthWrite: false, fog: false, map: this.texture, transparent: true }),
    );
    sprite.name = 'ShellCasing';

    return sprite;
  }

  private release(sprite: Sprite): void {
    sprite.visible = false;
    sprite.removeFromParent();
    this.free.push(sprite);
  }
}
