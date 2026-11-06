import { type Color, type Material, type Mesh, Object3D } from 'three';

import type { System } from '../core/system';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { WeaponEventBus, WeaponHitTarget } from './hit-events';
import type { WeaponSystem } from './weapon-system';

/** Materials that carry a tintable `color` (mesh materials do; the base type doesn't). */
type TintableMaterial = Material & { color?: Color };

/** Ped-ish AABB half extents (a standing human, GTA Z-up). */
const DUMMY_HALF: Vec3 = [0.35, 0.35, 0.9];
const DUMMY_HEALTH = 100;
const RESPAWN_MS = 5000;
const FLASH_MS = 150;
/** Dummy target ids start here — far above any SA-MP playerId, so registrations never collide. */
const FIRST_DUMMY_ID = 1_000_000;
/** Planar offsets from the player (forward/right in the player's facing frame) for the 3 dummies. */
const OFFSETS: readonly (readonly [number, number])[] = [
  [3, 0],
  [5.5, 2],
  [5.5, -2],
];

/** Everything the dummy field needs from the host app. */
export interface TargetDummiesDeps {
  /** Root for the dummy wrappers (native GTA Z-up; `game.getEntityRoot()`). */
  readonly entityRoot: Object3D;
  /** The weapons event bus the dummies take their damage from (the hit-event seam). */
  readonly hits: WeaponEventBus;
  /** Loads one oriented ped wrapper (the adapter's `loadCharacterByModel` + `orientCharacter`). */
  readonly loadPed: () => Promise<Object3D>;
  /** Player feet position (GTA Z-up) the dummies stand around. */
  readonly origin: Vec3;
  /** The weapon system — dummies register their AABBs as hit targets. */
  readonly weapons: WeaponSystem;
}

/** One dummy: wrapper + hit target + health/flash/respawn state. */
class TargetDummy {
  readonly target: WeaponHitTarget;
  readonly wrapper = new Object3D();
  private flashUntilMs = 0;
  private health = DUMMY_HEALTH;
  private readonly materials: TintableMaterial[] = [];
  private readonly originalColors: number[] = [];
  private respawnAtMs: null | number = null;

  constructor(id: number, position: Vec3) {
    this.wrapper.name = `WeaponDummy:${id}`;
    this.wrapper.position.set(position[0], position[1], position[2]);
    this.target = {
      center: (): Vec3 => {
        const p = this.wrapper.position;

        return [p.x, p.y, p.z + DUMMY_HALF[2]];
      },
      halfExtents: DUMMY_HALF,
      id,
      kind: 'ped',
    };
  }

  /** Parent the loaded ped and take ownership of its materials (cloned, so the flash tints only us). */
  attach(ped: Object3D): void {
    ped.traverse((node) => {
      const mesh = node as Partial<Mesh>;
      if (mesh.material === undefined || mesh.material === null) {
        return;
      }
      const cloned = Array.isArray(mesh.material) ? mesh.material.map((m) => m.clone()) : mesh.material.clone();

      mesh.material = cloned;
      (Array.isArray(cloned) ? cloned : [cloned]).forEach((material: TintableMaterial) => {
        this.materials.push(material);
        this.originalColors.push(material.color?.getHex() ?? 0xffffff);
      });
    });
    this.wrapper.add(ped);
  }

  /** Take `damage` (from a weaponHit event); lethal damage topples the ped. */
  damage(amount: number): void {
    if (this.health <= 0) {
      return; // already down — bullets pass through the corpse until respawn
    }
    this.health -= amount;
    this.flash();
    if (this.health <= 0) {
      this.health = 0;
      this.wrapper.rotation.x = Math.PI / 2; // fall over (rotate about the ground-plane axis)
      this.respawnAtMs = performance.now() + RESPAWN_MS;
    }
  }

  dispose(): void {
    this.wrapper.removeFromParent();
    this.materials.forEach((material) => material.dispose());
  }

  /** Restore the tint after a flash; respawn a toppled dummy. */
  tick(now: number): void {
    if (this.flashUntilMs !== 0 && now >= this.flashUntilMs) {
      this.flashUntilMs = 0;
      this.materials.forEach((material, index) => material.color?.setHex(this.originalColors[index] ?? 0xffffff));
    }
    if (this.respawnAtMs !== null && now >= this.respawnAtMs) {
      this.respawnAtMs = null;
      this.health = DUMMY_HEALTH;
      this.wrapper.rotation.x = 0;
    }
  }

  private flash(): void {
    this.flashUntilMs = performance.now() + FLASH_MS;
    this.materials.forEach((material) => material.color?.setRGB(1, 0.25, 0.25));
  }
}

/**
 * Three static target peds for local weapon testing (debug toggle; no MP needed). Each dummy is a
 * registered {@link WeaponHitTarget}; damage arrives purely through the weapons event bus — this
 * type is the reference consumer of the seam the future netcode will share. Hits flash the ped
 * red; at ≤0 health it falls over and respawns upright (full health) after 5 s.
 */
export class TargetDummies implements System {
  readonly name = 'weapon-dummies';

  private readonly dummies: TargetDummy[] = [];
  private readonly offHit: () => void;

  constructor(deps: TargetDummiesDeps) {
    this.offHit = deps.hits.on('weaponHit', (event) => {
      const hit = event.hit;
      if (hit.type === 'ped') {
        this.dummies.find((dummy) => dummy.target.id === hit.entity.id)?.damage(hit.damage);
      }
    });
    const [x, y, z] = deps.origin;
    OFFSETS.forEach(([forward, right], index): void => {
      const dummy = new TargetDummy(FIRST_DUMMY_ID + index, [x + right, y + forward, z]);
      deps.entityRoot.add(dummy.wrapper);
      deps.weapons.addHitTarget(dummy.target);
      this.dummies.push(dummy);
      deps
        .loadPed()
        .then((ped) => dummy.attach(ped))
        .catch(() => undefined); // a failed model load leaves an invisible-but-hittable dummy
    });
  }

  dispose(): void {
    this.offHit();
    for (const dummy of this.dummies) {
      dummy.dispose();
    }
    this.dummies.length = 0;
  }

  update(): void {
    const now = performance.now();
    for (const dummy of this.dummies) {
      dummy.tick(now);
    }
  }
}
