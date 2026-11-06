import { Group } from 'three';
import { describe, expect, it } from 'vitest';

import type { ColliderShape } from '../../interfaces/collider.interface';

import { PhysicsWorld } from '../../physics/physics-world';
import { initRapier } from '../../physics/rapier';
import { RemoteVehicleEntity } from './remote-vehicle';
import { RemoteVehicleCollision } from './remote-vehicle-collision';

const IDENTITY = { w: 1, x: 0, y: 0, z: 0 };
const COL: ColliderShape = {
  boxes: [{ max: [1, 2, 0.8], min: [-1, -2, -0.8] }],
  indices: new Uint32Array(),
  spheres: [],
  vertices: new Float32Array(),
};

async function setup(shape: ColliderShape | null = COL): Promise<{
  collision: RemoteVehicleCollision;
  physics: PhysicsWorld;
  player: { body: number; collider: number };
  walk: (ticks?: number) => number;
}> {
  const physics = new PhysicsWorld(await initRapier());
  physics.createStaticBox([0, 0, -0.25], [30, 30, 0.25]);
  const collision = new RemoteVehicleCollision(physics, shape, { x: 0, y: 0, z: 0.8 }, IDENTITY);
  const player = physics.createKinematicCapsule([0, -5, 0.9], 0.3, 0.6);
  const controller = physics.createCharacterController();
  function walk(ticks = 180): number {
    for (let i = 0; i < ticks; i += 1) {
      physics.moveCharacter(controller, player.body, player.collider, [0, 0.05, -0.05]);
      physics.step(1 / 60);
    }

    return physics.readBody(player.body).position[1];
  }

  return { collision, physics, player, walk };
}

describe('non-owned authored vehicle collision', () => {
  describe('negative cases', () => {
    it('preserves a changed player vehicle-filter mask across repeated collider suspension', async () => {
      const h = await setup();
      h.collision.setCollisionEnabled(true);
      h.physics.setColliderEnabled(h.player.collider, false);
      h.physics.setColliderEnabled(h.player.collider, false);
      h.physics.ignoreVehicles(h.player.collider, true);
      h.physics.setColliderEnabled(h.player.collider, true);
      expect(h.walk()).toBeGreaterThan(3);
      h.physics.ignoreVehicles(h.player.collider, false);
      h.physics.teleport(h.player.body, [0, -5, 0.9]);
      expect(h.walk()).toBeCloseTo(-2.32, 1);
      h.collision.dispose();
      h.physics.dispose();
    });

    it('removes a disabled claimed or hidden chassis from weapon rays and camera sweeps, then restores it', async () => {
      const h = await setup();
      const ray = (): ReturnType<PhysicsWorld['raycast']> => h.physics.raycast([5, 0, 0.8], [-1, 0, 0], 8);
      const camera = (): null | number => h.physics.sweepCamera([5, 0, 0.8], [-1, 0, 0], 8, 0.2);
      h.physics.step(1 / 60);
      expect(ray()).toBeNull();
      expect(camera()).toBeNull();
      h.collision.setCollisionEnabled(true);
      h.physics.step(1 / 60);
      expect(ray()?.toi).toBeCloseTo(4);
      expect(camera()).not.toBeNull();
      h.collision.setCollisionEnabled(false);
      // Scripts and claims can suspend a body between fixed steps.
      expect(ray()).toBeNull();
      expect(camera()).toBeNull();
      h.physics.step(1 / 60);
      expect(ray()).toBeNull();
      expect(camera()).toBeNull();
      h.collision.setCollisionEnabled(true);
      h.physics.step(1 / 60);
      expect(ray()?.toi).toBeCloseTo(4);
      expect(camera()).not.toBeNull();
      h.collision.dispose();
      h.physics.dispose();
    });

    it('leaves no placeholder or phantom chassis when native collision is absent or malformed', async () => {
      for (const shape of [
        null,
        { ...COL, boxes: [] },
        { ...COL, boxes: [{ max: [1, 1, 1], min: [NaN, 0, 0] }] },
      ] satisfies (ColliderShape | null)[]) {
        const h = await setup(shape);
        h.collision.setCollisionEnabled(true);
        expect(h.collision.snapshot()).toMatchObject({ body: null, enabled: false, status: 'missing' });
        expect(h.walk()).toBeGreaterThan(3);
        h.collision.dispose();
        h.collision.dispose();
        h.physics.dispose();
      }
    });

    it('does not collide before the first displayed pose, during a claim, after stream-out or after disposal', async () => {
      const h = await setup();
      expect(h.collision.snapshot().enabled).toBe(false);
      expect(h.walk()).toBeGreaterThan(3);
      h.collision.setCollisionEnabled(true);
      h.collision.dispose();
      h.collision.hold({ x: 0, y: 0, z: 0.8 }, IDENTITY);
      h.collision.setCollisionEnabled(true);
      expect(h.collision.snapshot()).toEqual({ body: null, enabled: false, status: 'disposed' });
      h.physics.dispose();
    });

    it('keeps a late-loaded duplicate disabled when a claim started while its model was loading', async () => {
      const h = await setup();
      const entity = new RemoteVehicleEntity(1);
      entity.applyPosition({ x: 0, y: 0, z: 0.8 }, 1000);
      entity.claim();
      entity.attach({
        despawn: () => h.collision.dispose(),
        hold: (position, rotation) => h.collision.hold(position, rotation),
        object: new Group(),
        seatLocal: [-0.4, 0, 0],
        setCollisionEnabled: (enabled) => h.collision.setCollisionEnabled(enabled),
      });
      entity.update(2000);
      expect(h.collision.snapshot().enabled).toBe(false);
      expect(h.walk()).toBeGreaterThan(3);
      entity.dispose();
      h.physics.dispose();
    });

    it('does not yield for a press the owned driver is not making (ownership scope)', async () => {
      const h = await setup();
      h.collision.setCollisionEnabled(true);
      h.collision.hold({ x: 0, y: 0, z: 0.8 }, IDENTITY);
      // The capture's owner is a chassis nowhere near the contact; a plain box presses the copy.
      const chassis = h.physics.createDynamicVehicle(
        [0, -30, 0.8],
        0,
        {
          boxes: [],
          indices: new Uint32Array(),
          spheres: [{ center: [0, 0, 0], radius: 0.5, surface: { material: 0, piece: 0 } }],
          vertices: new Float32Array(),
        },
        1400,
        [],
        [0.5, 0.5, 0.5],
      );
      h.physics.captureStaticDriverImpacts({
        apply: () => undefined,
        select: () => ({ body: chassis.body, ownershipGeneration: 0 }),
      });
      const box = h.physics.createBox([0, 2.45, 0.8], [0.5, 0.5, 0.5]);
      h.physics.setLinvel(box, [0, 8, 0]);
      h.physics.step(1 / 60);
      h.collision.hold({ x: 0, y: 0, z: 0.8 }, IDENTITY);
      h.physics.step(1 / 60);
      expect(h.physics.readBody(h.collision.snapshot().body!).position[1]).toBe(0);
      h.physics.removeBodies([box, chassis.body]);
      h.collision.dispose();
      h.physics.dispose();
    });
  });

  describe('positive cases', () => {
    it('keeps a passenger duplicate non-solid while receiving motion, then restores the received pose on release', async () => {
      const h = await setup();
      const entity = new RemoteVehicleEntity(1);
      entity.applyPosition({ x: 0, y: 0, z: 0.8 }, 1000);
      entity.claim('passenger');
      entity.attach({
        despawn: () => h.collision.dispose(),
        hold: (position, rotation) => h.collision.hold(position, rotation),
        object: new Group(),
        seatLocal: [-0.4, 0, 0],
        setCollisionEnabled: (enabled) => h.collision.setCollisionEnabled(enabled),
      });
      entity.setTwinPose({ x: -100, y: 0, z: 0.8 }, IDENTITY);
      entity.applyPosition({ x: 10, y: 2, z: 0.8 }, 1100);
      entity.applyZAngle(90, 1100);
      entity.update(1200);
      expect(entity.wrapper.position.x).toBe(10);
      expect(entity.wrapper.visible).toBe(false);
      expect(h.collision.snapshot().enabled).toBe(false);
      expect(h.walk()).toBeGreaterThan(3);
      entity.release(1200, { position: { x: -100, y: 0, z: 0.8 } });
      expect(h.collision.snapshot().enabled).toBe(true);
      expect(h.physics.readBody(h.collision.snapshot().body!).position).toEqual([10, 2, expect.closeTo(0.8)]);
      expect(h.physics.readBody(h.collision.snapshot().body!).quaternion[2]).toBeCloseTo(Math.SQRT1_2);
      entity.dispose();
      h.physics.dispose();
    });

    it('retires existing dynamic contact manifolds when a chassis is claimed, then restores solid contact on release', async () => {
      const h = await setup();
      h.collision.setCollisionEnabled(true);
      const driver = h.physics.createBox([0, 0, 2.2], [0.6, 0.6, 0.6]);
      for (let i = 0; i < 120; i += 1) h.physics.step(1 / 60);
      expect(h.physics.readBody(driver).position[2]).toBeCloseTo(2.2, 1);
      h.collision.setCollisionEnabled(false);
      // Wake the supported body: this assertion targets stale contact forces, not sleeping policy.
      h.physics.setLinvel(driver, [0, 0, -0.01]);
      for (let i = 0; i < 120; i += 1) h.physics.step(1 / 60);
      expect(h.physics.readBody(driver).position[2]).toBeCloseTo(0.6, 1);
      h.collision.setCollisionEnabled(true);
      const nextDriver = h.physics.createBox([0, 0, 3.5], [0.6, 0.6, 0.6]);
      for (let i = 0; i < 120; i += 1) h.physics.step(1 / 60);
      expect(h.physics.readBody(nextDriver).position[2]).toBeCloseTo(2.2, 1);
      h.collision.dispose();
      h.physics.dispose();
    });

    it('publishes actual kinematic velocity from corrected displacement, settles against the chassis and clears after teleport', async () => {
      const h = await setup();
      h.collision.setCollisionEnabled(true);
      const before = h.physics.readBody(h.player.body).position;
      h.walk(1);
      const after = h.physics.readBody(h.player.body).position;
      const velocity = h.physics.getLinvel(h.player.body);
      expect(velocity[1]).toBeCloseTo((after[1] - before[1]) * 60, 4);
      expect(velocity[1]).toBeCloseTo(3, 3);
      h.walk();
      expect(h.physics.readBody(h.player.body).position[1]).toBeCloseTo(-2.32, 1);
      // Input still requests 3 m/s; the body reports the collision-corrected standstill.
      expect(Math.abs(h.physics.getLinvel(h.player.body)[1])).toBeLessThan(0.001);
      h.collision.setCollisionEnabled(false);
      h.walk(1);
      expect(h.physics.getLinvel(h.player.body)[1]).toBeCloseTo(3, 3);
      h.physics.teleport(h.player.body, [10, 10, 0.9]);
      h.physics.step(1 / 60);
      expect(h.physics.getLinvel(h.player.body)).toEqual([0, 0, 0]);
      h.collision.dispose();
      h.physics.dispose();
    });

    it('removes disabled remote chassis from local vehicle suspension queries', async () => {
      const h = await setup();
      h.collision.setCollisionEnabled(true);
      const vehicle = h.physics.createDynamicVehicle(
        [0, 0, 2.2],
        0,
        null,
        1000,
        [
          { connection: [-0.7, 1, -0.3], radius: 0.35 },
          { connection: [0.7, 1, -0.3], radius: 0.35 },
          { connection: [-0.7, -1, -0.3], radius: 0.35 },
          { connection: [0.7, -1, -0.3], radius: 0.35 },
        ],
        [0.8, 1.5, 0.1],
      );
      h.physics.step(1 / 60);
      h.physics.step(1 / 60);
      expect(vehicle.controller.wheelIsInContact(0)).toBe(true);
      h.collision.setCollisionEnabled(false);
      h.physics.step(1 / 60);
      expect(vehicle.controller.wheelIsInContact(0)).toBe(false);
      h.collision.setCollisionEnabled(true);
      h.physics.step(1 / 60);
      expect(vehicle.controller.wheelIsInContact(0)).toBe(true);
      h.physics.removeVehicle(vehicle.controller);
      h.collision.dispose();
      h.physics.dispose();
    });

    it('blocks walking at the authored chassis and releases it for the local vehicle owner', async () => {
      const h = await setup();
      h.collision.setCollisionEnabled(true);
      expect(h.walk()).toBeCloseTo(-2.32, 1);
      h.collision.setCollisionEnabled(false);
      expect(h.walk()).toBeGreaterThan(5);
      h.collision.dispose();
      h.physics.dispose();
    });

    it('shoves a local dynamic body through successive plausible holds (the victim-side push)', async () => {
      const h = await setup();
      h.collision.setCollisionEnabled(true);
      h.collision.hold({ x: 0, y: 0, z: 0.8 }, IDENTITY);
      const box = h.physics.createBox([0, 2.55, 0.8], [0.5, 0.5, 0.5]);
      h.physics.step(1 / 60);
      // Holds ~12 ms apart advancing 0.06 m each imply ~5 m/s: momentum, not a correction.
      for (let hold = 1; hold <= 8; hold += 1) {
        await new Promise((resolve) => setTimeout(resolve, 12));
        h.collision.hold({ x: 0, y: hold * 0.06, z: 0.8 }, IDENTITY);
        h.physics.step(1 / 60);
      }
      const moved = h.physics.readBody(box).position[1] - 2.55;
      expect(moved).toBeGreaterThan(0.05);
      // The copy itself stays server-owned: it sits at the newest displayed pose.
      expect(h.physics.readBody(h.collision.snapshot().body!).position[1]).toBeCloseTo(0.48, 5);
      h.collision.dispose();
      h.physics.dispose();
    });

    it('blocks local dynamic driving bodies without letting their impulses move the server-owned vehicle', async () => {
      const h = await setup();
      h.collision.setCollisionEnabled(true);
      const driver = h.physics.createBox([0, -5, 0.8], [0.8, 1, 0.6]);
      h.physics.setLinvel(driver, [0, 10, 0]);
      for (let i = 0; i < 120; i += 1) h.physics.step(1 / 60);
      expect(h.physics.readBody(driver).position[1]).toBeLessThan(-2.8);
      expect(h.physics.readBody(h.collision.snapshot().body!).position[1]).toBe(0);
      expect(h.physics.readBody(h.collision.snapshot().body!).position[2]).toBeCloseTo(0.8);
      h.collision.dispose();
      h.physics.dispose();
    });

    it('teleports the first hold after a claim/stream cycle instead of advancing across the reseed', async () => {
      const h = await setup();
      h.collision.setCollisionEnabled(true);
      h.collision.hold({ x: 0, y: 2, z: 0.8 }, IDENTITY);
      h.collision.setCollisionEnabled(false);
      h.collision.setCollisionEnabled(true);
      // Small delta, tiny gap: the cycle clears the hold history, so the body is AT the pose.
      h.collision.hold({ x: 0, y: 2.05, z: 0.8 }, IDENTITY);
      expect(h.physics.readBody(h.collision.snapshot().body!).position[1]).toBeCloseTo(2.05, 4);
      h.collision.dispose();
      h.physics.dispose();
    });

    it('teleports an implausibly fast jump immediately without launching a body in its path', async () => {
      const h = await setup();
      h.collision.setCollisionEnabled(true);
      h.collision.hold({ x: 0, y: 2, z: 0.8 }, IDENTITY);
      await new Promise((resolve) => setTimeout(resolve, 12));
      const box = h.physics.createBox([0, 6, 0.8], [0.5, 0.5, 0.5]);
      // 3.9 m in ~12 ms implies far beyond the plausible cap: correction, not momentum.
      h.collision.hold({ x: 0, y: 5.9, z: 0.8 }, IDENTITY);
      expect(h.physics.readBody(h.collision.snapshot().body!).position[1]).toBeCloseTo(5.9, 4);
      expect(h.physics.readBody(box).position[1]).toBeCloseTo(6, 4);
      h.collision.dispose();
      h.physics.dispose();
    });

    it('moves and rotates with the server pose, and respects the existing seated-player vehicle filter', async () => {
      const h = await setup();
      h.collision.hold({ x: 0, y: 2, z: 0.8 }, { w: Math.SQRT1_2, x: 0, y: 0, z: Math.SQRT1_2 });
      h.collision.setCollisionEnabled(true);
      expect(h.walk()).toBeCloseTo(0.68, 1);
      h.physics.ignoreVehicles(h.player.collider, true);
      expect(h.walk()).toBeGreaterThan(7);
      h.collision.dispose();
      h.physics.dispose();
    });

    it('keeps parked collision after stale sync, disables claims/interiors immediately and re-seeds release', async () => {
      const h = await setup();
      const entity = new RemoteVehicleEntity(1);
      entity.applyPosition({ x: 0, y: 0, z: 0.8 }, 1000);
      entity.attach({
        despawn: () => h.collision.dispose(),
        hold: (position, rotation) => h.collision.hold(position, rotation),
        object: new Group(),
        seatLocal: [-0.4, 0, 0],
        setCollisionEnabled: (enabled) => h.collision.setCollisionEnabled(enabled),
      });
      entity.update(50000);
      expect(h.collision.snapshot().enabled).toBe(true);
      expect(h.walk()).toBeCloseTo(-2.32, 1);
      entity.claim();
      expect(h.collision.snapshot().enabled).toBe(false);
      entity.release(50001, { position: { x: 10, y: 0, z: 0.8 } });
      expect(h.collision.snapshot().enabled).toBe(true);
      expect(h.physics.readBody(h.collision.snapshot().body!).position[0]).toBe(10);
      expect(h.physics.readBody(h.collision.snapshot().body!).position[2]).toBeCloseTo(0.8);
      entity.setInterior(1);
      expect(h.collision.snapshot().enabled).toBe(false);
      expect(entity.wrapper.visible).toBe(false);
      entity.update(50002, 1);
      expect(h.collision.snapshot().enabled).toBe(true);
      expect(entity.wrapper.visible).toBe(true);
      entity.dispose();
      expect(h.collision.snapshot().status).toBe('disposed');
      h.physics.dispose();
    });

    it('yields a bounded display offset under an owned press, decays back and drops it on a correction', async () => {
      const h = await setup();
      h.collision.setCollisionEnabled(true);
      h.collision.hold({ x: 0, y: 0, z: 0.8 }, IDENTITY);
      // The owned chassis drives +Y into the copy's -Y face (the COL box spans y -2..2, z 0..1.6).
      const chassis = h.physics.createDynamicVehicle(
        [0, -3, 0.8],
        0,
        {
          boxes: [],
          indices: new Uint32Array(),
          spheres: [{ center: [0, 0, 0], radius: 0.5, surface: { material: 0, piece: 0 } }],
          vertices: new Float32Array(),
        },
        1400,
        [],
        [0.5, 0.5, 0.5],
      );
      h.physics.captureStaticDriverImpacts({
        apply: () => undefined,
        select: () => ({ body: chassis.body, ownershipGeneration: 0 }),
      });
      const copyBody = h.collision.snapshot().body!;
      let press: ReturnType<PhysicsWorld['vehiclePressOf']> = null;
      for (let i = 0; i < 30 && press === null; i += 1) {
        h.physics.setLinvel(chassis.body, [0, 8, 0]);
        h.physics.step(1 / 60);
        press = h.physics.vehiclePressOf(copyBody);
      }
      expect(press).not.toBeNull();
      expect(press!.direction[0]).toBeCloseTo(0, 3);
      expect(press!.direction[1]).toBeCloseTo(1, 3); // away from the owner, along the press
      // Holds at the steady wire pose while the press persists: the copy yields along +Y, capped.
      for (let hold = 0; hold < 40; hold += 1) {
        await new Promise((resolve) => setTimeout(resolve, 12));
        h.physics.setLinvel(chassis.body, [0, 8, 0]);
        h.physics.step(1 / 60);
        h.collision.hold({ x: 0, y: 0, z: 0.8 }, IDENTITY);
        h.physics.step(1 / 60);
      }
      const yielded = h.physics.readBody(copyBody).position[1];
      expect(yielded).toBeGreaterThan(0.1);
      expect(yielded).toBeLessThanOrEqual(2.001);
      // The press stops: records age out and the offset decays back onto the wire pose.
      await new Promise((resolve) => setTimeout(resolve, 300));
      for (let hold = 0; hold < 60; hold += 1) {
        await new Promise((resolve) => setTimeout(resolve, 12));
        h.physics.step(1 / 60);
        h.collision.hold({ x: 0, y: 0, z: 0.8 }, IDENTITY);
        h.physics.step(1 / 60);
      }
      expect(h.physics.readBody(copyBody).position[1]).toBeCloseTo(0, 3);
      // A wire correction while offset teleports exactly onto the wire pose (offset dropped).
      h.collision.hold({ x: 0, y: 6, z: 0.8 }, IDENTITY);
      expect(h.physics.readBody(copyBody).position[1]).toBeCloseTo(6, 4);
      h.physics.removeBodies([chassis.body]);
      h.collision.dispose();
      h.physics.dispose();
    });
  });
});
