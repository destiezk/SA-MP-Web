import { Matrix4 } from 'three';
import { describe, expect, it } from 'vitest';

import type { Vec3 } from '../interfaces/world-adapter.interface';

import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';

const FLOOR_Z = 12.3046875;
const DOORWAY: Vec3 = [2446.07666, -1657.25232, 12.8656];
const STEP = 1 / 60;

async function scene(floor = true): Promise<{
  car: number;
  physics: PhysicsWorld;
  player: { body: number; collider: number };
}> {
  const physics = new PhysicsWorld(await initRapier());
  if (floor) {
    physics.createStaticColliders([
      {
        name: 'test-road-triangles',
        shape: {
          boxes: [],
          indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
          spheres: [],
          vertices: new Float32Array([-10, -10, 0, 10, -10, 0, 10, 10, 0, -10, 10, 0]),
        },
        transforms: [new Matrix4().makeTranslation(DOORWAY[0], DOORWAY[1], FLOOR_Z)],
      },
    ]);
  }
  // The actual standing capsule is upright, sensor-only and ignoring vehicles during the leave task.
  const player = physics.createKinematicCapsule([DOORWAY[0] - 5, DOORWAY[1], 15], 0.3, 0.6);
  physics.setColliderSensor(player.collider, true);
  physics.ignoreVehicles(player.collider, true);
  const car = physics.createBox([DOORWAY[0] - 3, DOORWAY[1], 13], [1, 2, 0.5]);
  physics.step(STEP);

  return { car, physics, player };
}

describe('standing capsule placement after vehicle exit', () => {
  describe('negative cases', () => {
    it('avoids the reproduced initial-overlap grounding trap instead of accepting grounded alone', async () => {
      const { car, physics, player } = await scene();
      try {
        physics.teleport(player.body, DOORWAY);
        physics.setColliderSensor(player.collider, false);
        const controller = physics.createCharacterController();
        let grounded = false;
        for (let i = 0; i < 60; i += 1) {
          grounded = physics.moveCharacter(controller, player.body, player.collider, [0, 0, -0.05]).grounded;
          physics.step(STEP);
        }
        expect(grounded).toBe(true);
        expect(physics.readBody(player.body).position[2] - 0.9).toBeLessThan(FLOOR_Z - 0.01);
        const exit = physics.findVehicleExitPosition(player.collider, car, DOORWAY)!;
        expect(exit[0]).toBe(DOORWAY[0]);
        expect(exit[1]).toBe(DOORWAY[1]);
        expect(exit[2]).toBeCloseTo(FLOOR_Z + 0.92, 3);
        physics.teleport(player.body, exit);
        for (let i = 0; i < 60; i += 1) {
          physics.moveCharacter(controller, player.body, player.collider, [0, 0, -0.05]);
          physics.step(STEP);
        }
        expect(physics.readBody(player.body).position[2] - 0.9).toBeGreaterThan(FLOOR_Z + 0.015);
      } finally {
        physics.dispose();
      }
    });

    it('rejects an overhead obstruction or a side wall instead of placing an intersecting capsule', async () => {
      for (const overhead of [false, true]) {
        const { car, physics, player } = await scene();
        try {
          physics.createStaticBox(
            [DOORWAY[0] + (overhead ? 0 : 0.25), DOORWAY[1], FLOOR_Z + (overhead ? 1.8 : 1.2)],
            overhead ? [2, 2, 0.1] : [0.1, 2, 2],
          );
          physics.step(STEP);
          expect(physics.findVehicleExitPosition(player.collider, car, DOORWAY)).toBeNull();
        } finally {
          physics.dispose();
        }
      }
    });

    it('does not invent support when the doorway is over empty space', async () => {
      const { car, physics, player } = await scene(false);
      try {
        const exit = physics.findVehicleExitPosition(player.collider, car, DOORWAY);
        expect(exit).toEqual(DOORWAY);
        physics.teleport(player.body, exit!);
        physics.setColliderSensor(player.collider, false);
        const controller = physics.createCharacterController();
        for (let i = 0; i < 20; i += 1) {
          physics.moveCharacter(controller, player.body, player.collider, [0, 0, -0.05]);
          physics.step(STEP);
        }
        expect(physics.readBody(player.body).position[2]).toBeLessThan(DOORWAY[2] - 0.9);
      } finally {
        physics.dispose();
      }
    });
  });

  describe('positive cases', () => {
    it('uses actual elevated support and excludes the player, own chassis and sensors', async () => {
      const { car, physics, player } = await scene(false);
      try {
        const doorway: Vec3 = [DOORWAY[0], DOORWAY[1], 30.5];
        physics.createStaticBox([doorway[0], doorway[1], 29.5], [10, 10, 0.5]);
        physics.teleport(car, [doorway[0], doorway[1], 31]);
        const sensor = physics.createKinematicCapsule([doorway[0], doorway[1], 31], 0.5, 1);
        physics.setColliderSensor(sensor.collider, true);
        physics.teleport(player.body, [doorway[0], doorway[1], 31]);
        physics.step(STEP);
        const exit = physics.findVehicleExitPosition(player.collider, car, doorway)!;
        expect(exit[0]).toBe(doorway[0]);
        expect(exit[1]).toBe(doorway[1]);
        expect(exit[2]).toBeCloseTo(30.92, 3);
      } finally {
        physics.dispose();
      }
    });
  });
});
