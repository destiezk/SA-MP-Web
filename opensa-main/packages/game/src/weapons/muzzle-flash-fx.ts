import { AdditiveBlending, type Object3D, Sprite, SpriteMaterial, type Texture } from 'three';

import type { Vec3 } from '../interfaces/world-adapter.interface';

import {
  MUZZLE_FLASH_ALPHA_START,
  MUZZLE_FLASH_COLOR_END_AT,
  MUZZLE_FLASH_DURATION_S,
  MUZZLE_FLASH_SIZE_M,
  muzzleFlashScale,
} from './gunfire-plan';
import { muzzleFlashTexture } from './gunfire-textures';

/** Same glow layer as the explosion flash / map coronas (excluded from the SSAO normal prepass). */
const GLOW_LAYER = 2;
const DEFAULT_MAX_ACTIVE = 8;
const MAX_FRAME_STEP = 0.05;

export interface MuzzleFlashFxOptions {
  maxActive?: number;
  parent: Object3D;
  /** RNG in [0, 1) for the random roll (native `DoGunFlash` rotates the flash frame by a random angle). */
  random?: () => number;
  texture?: Texture;
}

interface ActiveFlash {
  ageS: number;
  sprite: Sprite;
}

/** Pooled additive camera-facing flash sprites at the muzzle; `gunflash` size/colour keys over a 0.12 s life. */
export class MuzzleFlashFx {
  private readonly active: ActiveFlash[] = [];
  private enabled = true;
  private evicted = 0;
  private readonly free: Sprite[] = [];
  private readonly maxActive: number;
  private readonly parent: Object3D;
  private readonly random: () => number;
  private spawned = 0;
  private readonly texture: Texture;

  constructor(options: MuzzleFlashFxOptions) {
    this.parent = options.parent;
    this.maxActive = Math.max(1, options.maxActive ?? DEFAULT_MAX_ACTIVE);
    this.random = options.random ?? Math.random;
    this.texture = options.texture ?? muzzleFlashTexture();
  }

  activeCount(): number {
    return this.active.length;
  }

  dispose(): void {
    for (const flash of this.active.splice(0)) this.release(flash.sprite);
    for (const sprite of this.free.splice(0)) sprite.material.dispose();
    this.texture.dispose();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    for (const flash of this.active) flash.sprite.visible = enabled;
  }

  /** One flash at `position` (GTA Z-up). False when disabled. */
  spawn(position: Vec3): boolean {
    if (!this.enabled) return false;
    while (this.active.length >= this.maxActive) {
      const oldest = this.active.shift();
      if (oldest !== undefined) {
        this.release(oldest.sprite);
        this.evicted += 1;
      }
    }
    const sprite = this.free.pop() ?? this.create();
    sprite.position.set(position[0], position[1], position[2]);
    sprite.material.rotation = this.random() * Math.PI * 2;
    sprite.visible = true;
    this.parent.add(sprite);
    this.active.push({ ageS: 0, sprite });
    this.apply(sprite, 0);
    this.spawned += 1;

    return true;
  }

  stats(): { active: number; evicted: number; spawned: number } {
    return { active: this.active.length, evicted: this.evicted, spawned: this.spawned };
  }

  update(deltaSeconds: number): void {
    const dt = Number.isFinite(deltaSeconds) ? Math.min(Math.max(deltaSeconds, 0), MAX_FRAME_STEP) : 0;
    for (let index = this.active.length - 1; index >= 0; index -= 1) {
      const flash = this.active[index];
      flash.ageS += dt;
      if (flash.ageS >= MUZZLE_FLASH_DURATION_S) {
        this.active.splice(index, 1);
        this.release(flash.sprite);
      } else {
        this.apply(flash.sprite, flash.ageS / MUZZLE_FLASH_DURATION_S);
      }
    }
  }

  private apply(sprite: Sprite, u: number): void {
    const size = MUZZLE_FLASH_SIZE_M * muzzleFlashScale(u);
    const toEnd = Math.min(1, u / MUZZLE_FLASH_COLOR_END_AT);
    sprite.scale.set(size, size, 1);
    sprite.material.color.setRGB(1, 1 - toEnd, 0.5 * (1 - toEnd));
    sprite.material.opacity = MUZZLE_FLASH_ALPHA_START * (1 - toEnd);
  }

  private create(): Sprite {
    const sprite = new Sprite(
      new SpriteMaterial({
        blending: AdditiveBlending,
        depthWrite: false,
        fog: false,
        map: this.texture,
        transparent: true,
      }),
    );
    sprite.name = 'MuzzleFlash';
    sprite.layers.set(GLOW_LAYER);

    return sprite;
  }

  private release(sprite: Sprite): void {
    sprite.visible = false;
    sprite.removeFromParent();
    this.free.push(sprite);
  }
}
