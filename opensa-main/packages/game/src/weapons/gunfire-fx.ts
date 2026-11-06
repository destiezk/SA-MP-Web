import type { Object3D, Texture } from 'three';

import { ExplosionFlashFx } from '../effects/explosion-flash';
import {
  type GunfirePlan,
  GunfirePlanner,
  type GunfireShot,
  MUZZLE_LIGHT_COLOR,
  MUZZLE_LIGHT_DURATION_S,
  MUZZLE_LIGHT_RADIUS_M,
} from './gunfire-plan';
import { MuzzleFlashFx } from './muzzle-flash-fx';
import { ShellCasingFx } from './shell-casing-fx';

const LIGHT_PLAN = {
  color: MUZZLE_LIGHT_COLOR,
  durationS: MUZZLE_LIGHT_DURATION_S,
  flicker: false,
  radius: MUZZLE_LIGHT_RADIUS_M,
} as const;

export interface GunfireFxOptions {
  /** GTA Z-up entity root. */
  parent: Object3D;
  random?: () => number;
  /** Test/host overrides; defaults are DOM-free procedural sprites. */
  textures?: { casing?: Texture; flash?: Texture; light?: Texture };
}

export interface GunfireFxStats {
  casings: { active: number; evicted: number; spawned: number };
  flashes: { active: number; evicted: number; spawned: number };
  lights: { active: number; evicted: number; spawned: number };
  shots: { drawn: number; refused: number };
}

/**
 * Local + remote firearm muzzle flash, short light stand-in and brass. `fire` returns the plan so the host can play
 * the existing `gunsmoke` OneShotFx from the SAME decision (`plan.smoke` at `plan.position`).
 * The light is the sprite stand-in of `explosion-flash.ts` (a real PointLight add/remove recompiles lit programs).
 */
export class GunfireFx {
  private readonly casings: ShellCasingFx;
  private drawn = 0;
  private readonly flashes: MuzzleFlashFx;
  private readonly light: ExplosionFlashFx;
  private readonly planner: GunfirePlanner;
  private refused = 0;

  constructor(options: GunfireFxOptions) {
    const random = options.random ?? Math.random;
    this.planner = new GunfirePlanner(random);
    this.flashes = new MuzzleFlashFx({ parent: options.parent, random, texture: options.textures?.flash });
    this.casings = new ShellCasingFx({ parent: options.parent, random, texture: options.textures?.casing });
    this.light = new ExplosionFlashFx({ maxActive: 6, parent: options.parent, texture: options.textures?.light });
  }

  dispose(): void {
    this.flashes.dispose();
    this.casings.dispose();
    this.light.dispose();
  }

  /** Draw the effects for one shot and return what was decided. */
  fire(shot: GunfireShot, nowMs: number): GunfirePlan {
    const plan = this.planner.plan(shot, nowMs);
    if (plan.position === null) {
      this.refused += 1;

      return plan;
    }
    this.drawn += 1;
    if (plan.flash) this.flashes.spawn(plan.position);
    if (plan.light) this.light.spawn(LIGHT_PLAN, plan.position);
    if (plan.casing !== null) this.casings.spawn(plan.casing, shot.groundZ);

    return plan;
  }

  forget(shooterKey: number | string): void {
    this.planner.forget(shooterKey);
  }

  setEnabled(enabled: boolean): void {
    this.flashes.setEnabled(enabled);
    this.casings.setEnabled(enabled);
    this.light.setEnabled(enabled);
  }

  stats(): GunfireFxStats {
    return {
      casings: this.casings.stats(),
      flashes: this.flashes.stats(),
      lights: this.light.stats(),
      shots: { drawn: this.drawn, refused: this.refused },
    };
  }

  update(deltaSeconds: number): void {
    this.flashes.update(deltaSeconds);
    this.casings.update(deltaSeconds);
    this.light.update(deltaSeconds);
  }
}
