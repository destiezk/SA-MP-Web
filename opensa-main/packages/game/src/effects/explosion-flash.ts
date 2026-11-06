/**
 * Native explosion light flash — [SRC] gta-reversed `CExplosion::Update` re-adds a `CPointLights::AddLight` every
 * other frame while the explosion is alive (until `m_nExpireTime`), with two type groups:
 *
 *   GRENADE / ROCKET / WEAK_ROCKET / AIRCRAFT / MINE / OBJECT → radius 20, RGB (1, 1, 0.5) pale yellow
 *   CAR / QUICK_CAR / BOAT                                    → radius 15, RGB (1, 0.7, 0.5) orange, flicker flag
 *
 * and the light lives as long as the explosion does ([SRC] `m_nExpireTime` in `AddExplosion`): 0.75 s (grenade,
 * rocket, mine, object), 3 s (aircraft, boat; molotov too but it has no light), 4.25 s (car / quick car). Types
 * 1 MOLOTOV, 10 TANK_FIRE, 11 SMALL, 12 RC_VEHICLE and everything unknown get NO light.
 *
 * Rendered as a bounded pool of preallocated additive glow sprites (the `vehicle-lamp.system` corona approach):
 * the materials exist once, so no lit-material program is ever recompiled per explosion — unlike a real
 * three.js PointLight, whose add/remove changes the lit-material light count and recompiles programs (the hitch
 * the explosions report rules out). [JUDGEMENT] the sprite is the stand-in for the native point light: a soft
 * radial glow of world diameter 2 · radius (the texture fades to 0 at the edge, so the visible core sits inside
 * the native radius). [JUDGEMENT] the native flicker flag (car/boat group) is carried in the plan but not
 * rendered — the CPointLights flicker rendering is not decoded. Positions are GTA coordinates under the Z-up
 * parent (the OneShotFx convention).
 */
import { AdditiveBlending, CanvasTexture, type Object3D, Sprite, SpriteMaterial, type Texture } from 'three';

/** Pale-yellow flash ([SRC] the grenade/rocket/aircraft/mine/object AddLight r/g/b). */
const LIGHT_PALE_YELLOW = [1, 1, 0.5] as const;
/** Orange flash ([SRC] the car/quick-car/boat AddLight r/g/b). */
const LIGHT_ORANGE = [1, 0.7, 0.5] as const;

/** Explosion lifetimes the light rides ([SRC] m_nExpireTime offsets in CExplosion::AddExplosion), in seconds. */
export const FLASH_LIFETIME_S = {
  car: 4.25,
  long: 3,
  short: 0.75,
} as const;

/** The light plan for one explosion type: what the native adds every other frame while the explosion is alive. */
export interface ExplosionFlashPlan {
  /** Native light RGB, 0..1 ([SRC] the AddLight r/g/b arguments). */
  color: readonly [number, number, number];
  /** How long the light stays on ([SRC] the explosion's m_nExpireTime offset). */
  durationS: number;
  /** The native AddLight flicker flag — carried, not rendered ([JUDGEMENT], see header). */
  flicker: boolean;
  /** Native light radius in metres ([SRC] the AddLight radius argument). */
  radius: number;
}

/** The light plans per handled type; every other type (molotov, tank fire, small, RC vehicle, unknown) has none. */
const FLASH_BY_TYPE: ReadonlyMap<number, ExplosionFlashPlan> = new Map([
  [0, { color: LIGHT_PALE_YELLOW, durationS: FLASH_LIFETIME_S.short, flicker: false, radius: 20 }], // GRENADE
  [2, { color: LIGHT_PALE_YELLOW, durationS: FLASH_LIFETIME_S.short, flicker: false, radius: 20 }], // ROCKET
  [3, { color: LIGHT_PALE_YELLOW, durationS: FLASH_LIFETIME_S.short, flicker: false, radius: 20 }], // WEAK_ROCKET
  [4, { color: LIGHT_ORANGE, durationS: FLASH_LIFETIME_S.car, flicker: true, radius: 15 }], // CAR
  [5, { color: LIGHT_ORANGE, durationS: FLASH_LIFETIME_S.car, flicker: true, radius: 15 }], // QUICK_CAR
  [6, { color: LIGHT_ORANGE, durationS: FLASH_LIFETIME_S.long, flicker: true, radius: 15 }], // BOAT
  [7, { color: LIGHT_PALE_YELLOW, durationS: FLASH_LIFETIME_S.long, flicker: false, radius: 20 }], // AIRCRAFT
  [8, { color: LIGHT_PALE_YELLOW, durationS: FLASH_LIFETIME_S.short, flicker: false, radius: 20 }], // MINE
  [9, { color: LIGHT_PALE_YELLOW, durationS: FLASH_LIFETIME_S.short, flicker: false, radius: 20 }], // OBJECT
]);

/** The light plan for an explosion type, or null when the native client adds none. */
export function explosionFlashForType(type: number): ExplosionFlashPlan | null {
  return FLASH_BY_TYPE.get(type) ?? null;
}

/** A soft round glow (the `vehicle-lamp.system` corona: bright core, faint halo, zero at the edge). */
function coronaTexture(): CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, 'rgba(255,255,255,0.95)');
  gradient.addColorStop(0.18, 'rgba(255,255,255,0.45)');
  gradient.addColorStop(0.5, 'rgba(255,255,255,0.12)');
  gradient.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, size, size);

  return new CanvasTexture(canvas);
}

/** The glow layer the map coronas/particles ride (packages/renderware GLOW_LAYER — not importable past the
 *  game-layer boundary, so pinned here with the source). */
const GLOW_LAYER = 2;

export interface ExplosionFlashFxOptions {
  /** Live flashes kept at once; the oldest is evicted for a new one (the OneShotFx bound). Default 4. */
  maxActive?: number;
  /** GTA Z-up root (the entity root) — positions are GTA coordinates. */
  parent: Object3D;
  /** Glow texture override (tests inject a DOM-free one; the default draws the corona gradient). */
  texture?: Texture;
}

export interface ExplosionFlashStats {
  active: number;
  evicted: number;
  spawned: number;
}

interface ActiveFlash {
  remainingS: number;
  sprite: Sprite;
}

const DEFAULT_MAX_ACTIVE = 4;
/** Longest frame step fed to the expiries (a tab resume must not keep a flash alive for seconds of debt). */
const MAX_FRAME_STEP = 0.05;

export class ExplosionFlashFx {
  private active: ActiveFlash[] = [];
  private enabled = true;
  private evicted = 0;
  private readonly free: Sprite[] = [];
  private readonly maxActive: number;
  private readonly parent: Object3D;
  private spawned = 0;
  private readonly texture: Texture;

  constructor(options: ExplosionFlashFxOptions) {
    this.parent = options.parent;
    this.maxActive = Math.max(1, options.maxActive ?? DEFAULT_MAX_ACTIVE);
    this.texture = options.texture ?? coronaTexture();
  }

  /** Live flashes. */
  activeCount(): number {
    return this.active.length;
  }

  /** Dispose every live flash. */
  dispose(): void {
    for (const flash of this.active.splice(0)) {
      this.release(flash.sprite);
    }
  }

  /** Master switch (the graphics `effects.enabled` flag): off hides live flashes and refuses new ones. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    for (const flash of this.active) {
      flash.sprite.visible = enabled;
    }
  }

  /** Start one flash for `plan` at `position` (GTA coordinates). False when disabled. */
  spawn(plan: ExplosionFlashPlan, position: readonly [number, number, number]): boolean {
    if (!this.enabled) {
      return false;
    }
    while (this.active.length >= this.maxActive) {
      const oldest = this.active.shift();
      if (oldest !== undefined) {
        this.release(oldest.sprite);
        this.evicted += 1;
      }
    }
    const sprite = this.spriteFor(plan);
    sprite.position.set(position[0], position[1], position[2]);
    sprite.visible = true;
    this.parent.add(sprite);
    this.active.push({ remainingS: plan.durationS, sprite });
    this.spawned += 1;

    return true;
  }

  /** Live-flash counters (the `__opensaExplosionFx` gate hook). */
  stats(): ExplosionFlashStats {
    return { active: this.active.length, evicted: this.evicted, spawned: this.spawned };
  }

  /** Advance the expiries by `deltaSeconds` and retire the finished flashes. */
  update(deltaSeconds: number): void {
    const dt = Number.isFinite(deltaSeconds) ? Math.min(Math.max(deltaSeconds, 0), MAX_FRAME_STEP) : 0;
    for (let index = this.active.length - 1; index >= 0; index -= 1) {
      const flash = this.active[index];
      flash.remainingS -= dt;
      if (flash.remainingS <= 0) {
        this.active.splice(index, 1);
        this.release(flash.sprite);
      }
    }
  }

  private createSprite(): Sprite {
    const sprite = new Sprite(
      new SpriteMaterial({ blending: AdditiveBlending, depthWrite: false, fog: false, map: this.texture }),
    );
    sprite.name = 'ExplosionFlash';
    sprite.layers.set(GLOW_LAYER); // excluded from the SSAO normal prepass, like every other glow

    return sprite;
  }

  private release(sprite: Sprite): void {
    sprite.visible = false;
    sprite.removeFromParent();
    this.free.push(sprite);
  }

  /** Take a pooled sprite and set it up for one plan (materials exist once — no per-explosion program churn). */
  private spriteFor(plan: ExplosionFlashPlan): Sprite {
    const sprite = this.free.pop() ?? this.createSprite();
    const material = sprite.material;
    material.color.setRGB(plan.color[0], plan.color[1], plan.color[2]);
    // World diameter 2 · radius [JUDGEMENT, see header]; Sprite scale is view-space, the parent's rotation is
    // irrelevant to its screen size.
    sprite.scale.set(plan.radius * 2, plan.radius * 2, 1);

    return sprite;
  }
}
