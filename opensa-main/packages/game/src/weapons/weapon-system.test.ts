import { PerspectiveCamera } from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { GameEvents } from '../events/events.global';
import type { Action, InputState, LookDelta, MoveVector } from '../input';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { WeaponHitEvent, WeaponHitTarget, WeaponShotEvent } from './hit-events';

import { EventBus } from '../events/event-bus';
import { type PedHitZone, raycastPedHitZones } from '../plugins/mp/ped-hit-zones';
import { loadWeaponIndex } from './weapon-info';
import { type WeaponPhysicsRay, WeaponSystem } from './weapon-system';

/** Scriptable input: tests press/release actions between updates. */
class StubInput implements InputState {
  private readonly held = new Set<Action>();

  consumeLook(): LookDelta {
    return { x: 0, y: 0 };
  }

  consumeZoom(): number {
    return 0;
  }

  isActive(action: Action): boolean {
    return this.held.has(action);
  }

  move(): MoveVector {
    return { x: 0, y: 0 };
  }

  press(action: Action): void {
    this.held.add(action);
  }

  release(action: Action): void {
    this.held.delete(action);
  }
}

/** A static ped AABB target at a GTA Z-up center. */
function pedTarget(id: number, center: Vec3): WeaponHitTarget {
  return { center: (): Vec3 => center, halfExtents: [0.5, 0.5, 1], id, kind: 'ped' };
}

function playConfig(): Readonly<Config> {
  return { gameState: 'play' } as unknown as Readonly<Config>;
}

/** A camera at the scene origin looking down −Z: the shot ray becomes GTA +Y. */
function sceneCamera(): PerspectiveCamera {
  const camera = new PerspectiveCamera();
  camera.position.set(0, 0, 0);
  camera.lookAt(0, 0, -1);

  return camera;
}

describe('WeaponSystem', () => {
  let camera: PerspectiveCamera;
  let events: EventBus<GameEvents>;
  let input: StubInput;
  let now: number;
  let physicsRay: ReturnType<typeof vi.fn<WeaponPhysicsRay['raycast']>>;
  let shots: WeaponShotEvent[];
  let hits: WeaponHitEvent[];
  let hud: GameEvents['weapon-state'][];

  beforeEach(() => {
    camera = sceneCamera();
    events = new EventBus<GameEvents>();
    input = new StubInput();
    now = 0;
    physicsRay = vi.fn((): null | { point: Vec3; toi: number } => null);
    shots = [];
    hits = [];
    hud = [];
  });

  function buildSystem(config: Readonly<Config> = playConfig()): WeaponSystem {
    const system = new WeaponSystem({
      camera,
      config,
      events,
      input,
      now: (): number => now,
      physics: { raycast: physicsRay },
      random: (): number => 0, // no spread deviation — deterministic rays
      weapons: loadWeaponIndex(null), // hardcoded SA 1.0 fallback (pistol: clip 17, dmg 25, range 35)
    });
    system.hits.on('weaponShot', (event) => shots.push(event));
    system.hits.on('weaponHit', (event) => hits.push(event));
    events.on('weapon-state', (state) => hud.push(state));

    return system;
  }

  describe('negative cases', () => {
    it('does nothing while the game is paused', () => {
      const system = buildSystem({ gameState: 'pause' } as unknown as Readonly<Config>);
      system.grant('PISTOL', 100);
      input.press('fire');
      system.update();

      expect(shots).toEqual([]);
      expect(hud).toEqual([]);
    });

    it('refuses to grant an unknown weapon', () => {
      const system = buildSystem();

      expect(system.grant('MINIGUN', 100)).toBe(false);
      expect(system.weaponName).toBeNull();
    });

    it('does not fire without ammo', () => {
      const system = buildSystem();
      system.grant('PISTOL', 0);
      input.press('fire');
      system.update();

      expect(shots).toEqual([]);
    });

    it('rate-limits shots to the weapon fire delay', () => {
      const system = buildSystem();
      system.grant('PISTOL', 100);
      input.press('fire');
      system.update(); // t=0 — fires
      now = 100;
      system.update(); // within the 264 ms delay — refused

      expect(shots).toHaveLength(1);
    });

    it('blocks held fire and aim until release after controls are disabled and re-enabled', () => {
      const system = buildSystem();
      system.grant('PISTOL', 20);
      input.press('fire');
      input.press('aim');
      system.update();
      expect(shots).toHaveLength(1);
      expect(system.isAiming).toBe(true);

      system.setEnabled(false);
      expect(system.isAiming).toBe(false);
      expect(hud[hud.length - 1]?.aiming).toBe(false);
      now = 1000;
      system.update();
      system.setEnabled(true);
      system.update();
      expect(shots).toHaveLength(1);
      expect(system.isAiming).toBe(false);

      input.release('fire');
      input.release('aim');
      system.update();
      input.press('fire');
      input.press('aim');
      system.update();
      expect(shots).toHaveLength(2);
      expect(system.isAiming).toBe(true);
    });

    it('does not reload or cycle while disabled or replay held action edges after enabling', () => {
      const system = buildSystem();
      system.grant('PISTOL', 20);
      system.grant('MP5', 50);
      input.press('fire');
      system.update();
      input.release('fire');
      system.setEnabled(false);
      input.press('reload');
      input.press('nextWeapon');
      now = 1000;
      system.update();
      system.setEnabled(true);
      system.update();
      expect(system.hudState()).toMatchObject({ clip: 16, name: 'PISTOL', reloading: false });

      input.release('reload');
      input.release('nextWeapon');
      system.update();
      input.press('reload');
      system.update();
      expect(system.hudState().reloading).toBe(true);
    });

    it('does not replay a press made between disabled render frames', () => {
      const system = buildSystem();
      system.grant('PISTOL', 20);
      system.setEnabled(false);
      input.press('fire');
      system.setEnabled(true);
      system.update();
      expect(shots).toHaveLength(0);
    });

    it('never catches up missed frame time with a burst of network shots', () => {
      const system = buildSystem();
      system.grant('MP5', 100);
      input.press('fire');
      system.update();
      now = 30_000;
      system.update();
      expect(shots).toHaveLength(2);
      expect(system.hudState().clip).toBe(28);
      now = 30_001;
      system.update();
      expect(shots).toHaveLength(2);
    });

    it('preserves a weapon fire lock when switching or holstering while the trigger is held', () => {
      const system = buildSystem();
      system.grant('PISTOL', 20);
      system.grant('MP5', 50);
      input.press('fire');
      system.update();
      now = 1;
      system.equip('MP5');
      system.update();
      now = 2;
      system.equip('PISTOL');
      system.update();
      system.unequip();
      system.update();
      system.equip('PISTOL');
      system.update();
      expect(shots.map((shot) => shot.weapon)).toEqual(['PISTOL', 'MP5']);
    });

    it('keeps a nearer real-world obstruction ahead of a detailed animated head hit', () => {
      const system = buildSystem();
      system.grant('PISTOL', 100);
      system.addHitTarget({
        ...pedTarget(42, [0, 10, 0]),
        raycast: () => ({ bodypart: 9, point: [0, 9.85, 0], toi: 9.85 }),
      });
      physicsRay.mockReturnValueOnce({ point: [0, 2, 0], toi: 2 });
      input.press('fire');
      system.update();
      expect(hits[0].hit).toEqual({ point: [0, 2, 0], type: 'world' });
    });

    it('stops hitting a target once it is removed', () => {
      const system = buildSystem();
      system.grant('PISTOL', 100);
      const target = pedTarget(1, [0, 10, 0]);
      system.addHitTarget(target);
      input.press('fire');
      system.update();
      system.removeHitTarget(1);
      now = 1000;
      system.update();

      expect(hits.filter((event) => event.hit.type === 'ped')).toHaveLength(1);
    });
  });

  describe('positive cases', () => {
    it('allows the next held-trigger shot exactly at the native integer-millisecond fire deadline', () => {
      const system = buildSystem();
      system.grant('PISTOL', 20);
      input.press('fire');
      system.update();
      now = 263;
      system.update();
      expect(shots).toHaveLength(1);
      now = 264;
      system.update();
      expect(shots).toHaveLength(2);
    });

    it('fires from the camera through the crosshair (GTA Z-up ray) and spends a clip round', () => {
      const system = buildSystem();
      system.grant('PISTOL', 100);
      input.press('fire');
      system.update();

      expect(shots).toHaveLength(1);
      expect(shots[0]).toMatchObject({ weapon: 'PISTOL' });
      expect(shots[0].origin[0]).toBeCloseTo(0, 6);
      expect(shots[0].origin[1]).toBeCloseTo(0, 6);
      expect(shots[0].origin[2]).toBeCloseTo(0, 6);
      expect(shots[0].dir[0]).toBeCloseTo(0, 6);
      expect(shots[0].dir[1]).toBeCloseTo(1, 6);
      expect(shots[0].dir[2]).toBeCloseTo(0, 6);
      expect(hud[hud.length - 1]).toMatchObject({ clip: 16, name: 'PISTOL', reserve: 83 });
    });

    it('emits a ped hit with damage when the ray meets a registered target', () => {
      const system = buildSystem();
      system.grant('PISTOL', 100);
      system.addHitTarget(pedTarget(42, [0, 10, 0]));
      input.press('fire');
      system.update();

      expect(hits).toHaveLength(1);
      expect(hits[0].hit).toMatchObject({ damage: 25, type: 'ped' });
      expect((hits[0].hit as { entity: WeaponHitTarget }).entity.id).toBe(42);
      expect(hits[0].hit.type === 'ped' && hits[0].hit.point).toEqual([0, 9.5, 0]);
    });

    it('propagates a detailed ped bodypart and contact point without inventing a damage multiplier', () => {
      const system = buildSystem();
      system.grant('PISTOL', 100);
      system.addHitTarget({
        ...pedTarget(42, [50, 50, 50]),
        raycast: () => ({ bodypart: 9, point: [0, 9.85, 0], toi: 9.85 }),
      });
      input.press('fire');
      system.update();
      expect(hits[0].hit).toMatchObject({ bodypart: 9, damage: 25, point: [0, 9.85, 0], type: 'ped' });
    });

    it('emits a world hit when the physics ray wins', () => {
      const system = buildSystem();
      system.grant('PISTOL', 100);
      input.press('fire');
      physicsRay.mockReturnValueOnce({ point: [0, 2, 0], toi: 2 });
      system.update();

      expect(hits).toHaveLength(1);
      expect(hits[0].hit).toMatchObject({ type: 'world' });
      expect(physicsRay).toHaveBeenCalledTimes(1);
    });

    it('forwards the native chassis body from physics without classifying it as a guessed vehicle box', () => {
      const system = buildSystem();
      system.grant('PISTOL', 100);
      input.press('fire');
      physicsRay.mockReturnValueOnce({ body: 47, point: [0, 2, 0], toi: 2 });
      system.update();

      expect(hits[0].hit).toEqual({ body: 47, point: [0, 2, 0], type: 'world' });
    });

    it('a nearer target wins over a farther world hit', () => {
      const system = buildSystem();
      system.grant('PISTOL', 100);
      system.addHitTarget(pedTarget(1, [0, 10, 0])); // AABB face at 9.5
      input.press('fire');
      physicsRay.mockReturnValueOnce({ point: [0, 20, 0], toi: 20 });
      system.update();

      expect(hits[0].hit.type).toBe('ped');
    });

    it('reloads on the reload action and refills the clip after the duration', () => {
      const system = buildSystem();
      system.grant('PISTOL', 18); // clip 17, reserve 1
      input.press('reload');
      system.update(); // full clip — refused
      expect(hud[hud.length - 1]?.reloading).toBe(false);

      input.release('reload');
      input.press('fire');
      system.update(); // clip 16
      input.release('fire');
      input.press('reload');
      system.update(); // edge → reload starts
      expect(hud[hud.length - 1]).toMatchObject({ reloading: true });

      now = 2000; // past the native pistol reload
      system.update();

      expect(hud[hud.length - 1]).toMatchObject({ clip: 17, reloading: false, reserve: 0 });
    });

    it('keeps an in-progress reload while disabled and finishes it without replaying a shot', () => {
      const system = buildSystem();
      system.grant('PISTOL', 20);
      input.press('fire');
      system.update();
      input.release('fire');
      input.press('reload');
      system.update();
      system.setEnabled(false);
      now = 2000;
      system.update();
      expect(system.hudState()).toMatchObject({ aiming: false, clip: 17, reloading: false, reserve: 2 });
      expect(shots).toHaveLength(1);
      system.setEnabled(true);
      system.update();
      expect(system.hudState().reloading).toBe(false);
    });

    it('cycles the granted set on the next-weapon action edge', () => {
      const system = buildSystem();
      system.grant('PISTOL', 100);
      system.grant('MP5', 100);
      system.update();
      expect(hud[hud.length - 1]?.name).toBe('PISTOL');

      input.press('nextWeapon');
      system.update(); // rising edge — cycle
      input.release('nextWeapon');
      system.update();

      expect(hud[hud.length - 1]?.name).toBe('MP5');
      expect(system.weaponName).toBe('MP5');
    });
  });

  describe('shotgun pellet aggregation', () => {
    /** Synthetic SA 1.0 std rows: the pistol fallback plus a real SHOTGUN row
     * (accuracy 1.2, clip 1, per-pellet damage 10, flags 0x2011). */
    const SHOTGUN_WEAPON_DAT = [
      '$ PISTOL\t\t\tINSTANT_HIT\t30.0 35.0\t346\t-1\t\t2\tcolt45\t\t17\t 25\t\t0.25  0.05  0.09\t1  40\t1.0  1.0 \t 6 15  6     6 15  6  99\t3033',
      '$ SHOTGUN\t\tINSTANT_HIT\t40.0 40.0\t251\t-1\t\t1\tshotgun\t\t1\t 10\t\t0.46 -0.03  0.11\t1  0\t1.2\t1.0 \t 6 15  6     6 15  6  99\t2011',
    ].join('\n');
    /** Torso/head spheres ON the camera ray (GTA +Y), like a remote player target. */
    const zones: readonly PedHitZone[] = [
      { bodypart: 3, boneId: 3, center: [0, 5, 0], radius: 0.2 },
      { bodypart: 9, boneId: 5, center: [0, 5, 0.6], radius: 0.15 },
    ];
    const zoneTarget = (): WeaponHitTarget => ({
      center: (): Vec3 => [0, 5, 0],
      halfExtents: [0.35, 0.35, 0.9],
      id: 7,
      kind: 'ped',
      raycast: (from, direction, reach) => raycastPedHitZones(from, direction, reach, zones),
    });
    const buildShotgunSystem = (): WeaponSystem => {
      const system = new WeaponSystem({
        camera,
        config: playConfig(),
        events,
        input,
        now: (): number => now,
        physics: { raycast: physicsRay },
        random: (): number => 0,
        weapons: loadWeaponIndex(SHOTGUN_WEAPON_DAT),
      });
      system.hits.on('weaponShot', (event) => shots.push(event));
      system.hits.on('weaponHit', (event) => hits.push(event));
      events.on('weapon-state', (state) => hud.push(state));

      return system;
    };

    it('keeps the single-hit contract for an AABB-only shotgun target', () => {
      const system = buildShotgunSystem();
      system.grant('SHOTGUN', 10);
      system.addHitTarget(pedTarget(42, [0, 5, 0]));
      input.press('fire');
      system.update();

      expect(shots).toHaveLength(1);
      expect(hits).toHaveLength(1);
      expect(hits[0].hit).toMatchObject({ damage: 10, type: 'ped' });
      expect(hits[0].hit.type === 'ped' && hits[0].hit.pellets).toBeUndefined();
    });

    it('aggregates native pellets through the target narrow phase in one shot event', () => {
      const system = buildShotgunSystem();
      system.grant('SHOTGUN', 10);
      system.addHitTarget(zoneTarget());
      input.press('fire');
      system.update();

      expect(shots).toHaveLength(1);
      expect(hits).toHaveLength(1);
      expect(hits[0].hit).toMatchObject({
        bodypart: 3,
        damage: 150,
        pellets: { bodypart: 3, count: 15, total: 15 },
        type: 'ped',
      });
    });

    it('does not aggregate pellets for non-shotgun weapons', () => {
      const system = buildShotgunSystem();
      system.grant('PISTOL', 100);
      system.addHitTarget(zoneTarget());
      input.press('fire');
      system.update();

      expect(hits).toHaveLength(1);
      expect(hits[0].hit).toMatchObject({ bodypart: 3, damage: 25, type: 'ped' });
      expect(hits[0].hit.type === 'ped' && hits[0].hit.pellets).toBeUndefined();
    });

    it('reports zero-pellet aggregates without dropping the coarse ped hit', () => {
      const system = buildShotgunSystem();
      system.grant('SHOTGUN', 10);
      // The coarse pass hits the sphere geometry, but every pellet segment then
      // misses because the narrow phase is replaced behind the coarse query.
      const target = zoneTarget();
      let queried = 0;
      system.addHitTarget({
        ...target,
        raycast: (from, direction, reach) => {
          queried += 1;

          return queried === 1 ? raycastPedHitZones(from, direction, reach, zones) : null;
        },
      });
      input.press('fire');
      system.update();

      expect(hits).toHaveLength(1);
      expect(hits[0].hit).toMatchObject({ damage: 0, pellets: { count: 0, total: 15 }, type: 'ped' });
    });
  });
});
