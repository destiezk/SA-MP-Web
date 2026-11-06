import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import type { Rapier } from './rapier';

import { PhysicsWorld } from './physics-world';
import { initRapier } from './rapier';
import { resetRetiredCollisionIndex } from './retired-collision-index';

function insertBoxes(world: InstanceType<Rapier['World']>, rapier: Rapier): void {
  for (let index = 0; index < 5; index++) {
    const body = world.createRigidBody(rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(index * 2, 0, 0));
    world.createCollider(rapier.ColliderDesc.cuboid(1, 1, 1), body);
  }
}

function retiredWorld(rapier: Rapier): InstanceType<Rapier['World']> {
  const bytes = gunzipSync(readFileSync(new URL('./fixtures/retired-capsule-rapier0193.bin.gz', import.meta.url)));

  return rapier.World.restoreSnapshot(bytes);
}

describe('Rapier collision indexes after full world retirement', () => {
  describe('negative cases', () => {
    it('reproduces the captured stale BVH insertion panic without any authored map geometry', async () => {
      const rapier = await initRapier();
      const world = retiredWorld(rapier);
      expect(world.bodies.len()).toBe(1);
      expect(world.colliders.len()).toBe(1);
      world.colliders.forEach((collider) => expect(collider.shapeType()).toBe(rapier.ShapeType.Capsule));
      insertBoxes(world, rapier);
      expect(() => world.step()).toThrow('unreachable');
      // A Rust panic poisons the borrowed BVH; subsequent APIs, including free, are unsafe.
      // This isolated 88 KB diagnostic world is intentionally abandoned after the reproduction.
    });

    it('preserves live body/contact indexes when an unrelated body retires', async () => {
      const physics = new PhysicsWorld(await initRapier());
      try {
        physics.createKinematicCapsule([0, 0, 4], 0.3, 0.6);
        physics.createStaticBox([0, 0, -0.5], [10, 10, 0.5]);
        const dynamic = physics.createBox([2, 0, 3], [0.5, 0.5, 0.5]);
        const unrelated = physics.createStaticBox([50, 50, 0], [1, 1, 1]);
        const world = (physics as unknown as { world: InstanceType<Rapier['World']> }).world;
        const before = world.broadPhase.raw;
        physics.removeBodies([unrelated]);
        expect(world.broadPhase.raw).toBe(before);
        for (let frame = 0; frame < 120; frame++) physics.step(1 / 60);
        expect(physics.readBody(dynamic).position[2]).toBeCloseTo(0.5, 1);
      } finally {
        physics.dispose();
      }
    });
  });

  describe('positive cases', () => {
    it('repairs the exact captured BVH before new ordinary cuboids are inserted', async () => {
      const rapier = await initRapier();
      const world = retiredWorld(rapier);
      try {
        const originalBodies = world.bodies.len();
        const originalCapsules: { handle: number; position: { x: number; y: number; z: number } }[] = [];
        world.colliders.forEach((collider) => {
          collider.setSensor(true);
          originalCapsules.push({ handle: collider.handle, position: collider.translation() });
        });
        resetRetiredCollisionIndex(world, rapier);
        expect(world.bodies.len()).toBe(originalBodies);
        for (const original of originalCapsules) {
          const capsule = world.getCollider(original.handle);
          expect(capsule.translation()).toEqual(original.position);
          expect(capsule.shapeType()).toBe(rapier.ShapeType.Capsule);
          expect(capsule.isSensor()).toBe(true);
        }
        insertBoxes(world, rapier);
        for (let frame = 0; frame < 12; frame++) world.step();
        const hit = world.castRay(new rapier.Ray({ x: 0, y: 0, z: 5 }, { x: 0, y: 0, z: -1 }), 10, true);
        expect(hit?.timeOfImpact).toBeCloseTo(4, 4);
        expect(world.bodies.len()).toBe(6);
      } finally {
        world.free();
      }
    });

    it('keeps the persistent character and new floor colliding after the last world body retires', async () => {
      const physics = new PhysicsWorld(await initRapier());
      try {
        const capsule = physics.createKinematicCapsule([0, 0, 3], 0.3, 0.6);
        const controller = physics.createCharacterController();
        const oldFloor = physics.createStaticBox([0, 0, -0.5], [10, 10, 0.5]);
        physics.step(1 / 60);
        physics.removeBodies([oldFloor]);
        physics.createStaticBox([0, 0, -0.5], [10, 10, 0.5]);
        for (let frame = 0; frame < 120; frame++) {
          physics.moveCharacter(controller, capsule.body, capsule.collider, [0, 0, -0.05]);
          physics.step(1 / 60);
        }
        expect(physics.readBody(capsule.body).position[2]).toBeCloseTo(0.92, 2);
        expect(physics.raycast([0, 0, 3], [0, 0, -1], 10, capsule.body)?.point[2]).toBeCloseTo(0, 4);
      } finally {
        physics.dispose();
      }
    });
  });
});
