import { Matrix4 } from 'three';
import { describe, expect, it } from 'vitest';

import { PhysicsWorld } from './physics-world';
import { initRapier } from './rapier';

async function world(): Promise<PhysicsWorld> {
  return new PhysicsWorld(await initRapier());
}

// Source-authored native model3055 wall dimensions; the camera query uses the same physical body.
const WALL = {
  boxes: [
    {
      max: [3.939479351, 0.009841919, 2.220950603] as [number, number, number],
      min: [-3.893405437, -0.101043701, -2.19811964] as [number, number, number],
    },
  ],
  indices: new Uint32Array(),
  spheres: [],
  vertices: new Float32Array(),
};

describe('PhysicsWorld camera sweeps', () => {
  describe('negative cases', () => {
    it('ignores the local capsule, explicitly excluded vehicle and sensor colliders', async () => {
      const physics = await world();
      try {
        const player = physics.createKinematicCapsule([0, 0, 0], 0.3, 0.6);
        const vehicle = physics.createBox([0, 2, 0], [0.8, 0.8, 0.8]);
        physics.setColliderSensor(player.collider, true);
        physics.step(1 / 60);
        expect(physics.sweepCamera([0, 0, 0], [0, 1, 0], 10, 0.2, [vehicle])).toBeNull();
        physics.setColliderSensor(player.collider, false);
        expect(physics.sweepCamera([0, 0, 0], [0, 1, 0], 10, 0.2, [player.body, vehicle])).toBeNull();
        expect(physics.sweepCamera([0, 0, 0], [0, 1, 0], 10, 0.2, [player.body])).toBeLessThan(2);
      } finally {
        physics.dispose();
      }
    });

    it('keeps camera-disabled authored objects physically solid and clears policy on removal', async () => {
      const physics = await world();
      try {
        const body = physics.createKinematicObjectCollider(WALL, [0, 3, 0], [0, 0, 0, 1])!;
        physics.setCameraCollision(body, false);
        physics.step(1 / 60);
        expect(physics.sweepCamera([0, 0, 0], [0, 1, 0], 10, 0.2)).toBeNull();
        expect(physics.raycast([0, 0, 0], [0, 1, 0], 10)).not.toBeNull();
        physics.setCameraCollision(body, true);
        expect(physics.sweepCamera([0, 0, 0], [0, 1, 0], 10, 0.2)).toBeCloseTo(2.6989563, 3);
        physics.setCameraCollision(body, false);
        physics.removeBodies([body]);
        physics.createKinematicObjectCollider(WALL, [0, 3, 0], [0, 0, 0, 1]);
        physics.step(1 / 60);
        expect(physics.sweepCamera([0, 0, 0], [0, 1, 0], 10, 0.2)).not.toBeNull();
      } finally {
        physics.dispose();
      }
    });

    it('does not manufacture camera collision for empty authored geometry', async () => {
      const physics = await world();
      try {
        expect(physics.createKinematicObjectCollider({ ...WALL, boxes: [] }, [0, 3, 0], [0, 0, 0, 1])).toBeNull();
        physics.step(1 / 60);
        expect(physics.sweepCamera([0, 0, 0], [0, 1, 0], 10, 0.2)).toBeNull();
      } finally {
        physics.dispose();
      }
    });
  });

  describe('positive cases', () => {
    it('uses sphere volume to catch a thin authored wall edge that a center ray misses', async () => {
      const physics = await world();
      try {
        physics.createKinematicObjectCollider(WALL, [0, 3, 0], [0, 0, 0, 1]);
        physics.step(1 / 60);
        expect(physics.raycast([4.05, 0, 0], [0, 1, 0], 10)).toBeNull();
        const distance = physics.sweepCamera([4.05, 0, 0], [0, 1, 0], 10, 0.3);
        expect(distance).not.toBeNull();
        expect(distance!).toBeGreaterThan(2.5);
        expect(distance!).toBeLessThan(3);
      } finally {
        physics.dispose();
      }
    });

    it('catches native fixed triangle surfaces and newly moved authored objects', async () => {
      const physics = await world();
      try {
        physics.createStaticColliders([
          {
            name: 'wall',
            shape: {
              boxes: [],
              indices: new Uint32Array([0, 1, 2]),
              spheres: [],
              vertices: new Float32Array([-5, 5, -5, 5, 5, -5, 0, 5, 5]),
            },
            transforms: [new Matrix4()],
          },
        ]);
        const moving = physics.createKinematicObjectCollider(WALL, [0, 8, 0], [0, 0, 0, 1])!;
        physics.step(1 / 60);
        expect(physics.sweepCamera([0, 0, 0], [0, 1, 0], 10, 0.2)).toBeCloseTo(4.8, 3);
        physics.setObjectColliderPose(moving, [0, 2, 0], [0, 0, 0, 1], true);
        physics.step(1 / 60);
        expect(physics.sweepCamera([0, 0, 0], [0, 1, 0], 10, 0.2)).toBeLessThan(2);
      } finally {
        physics.dispose();
      }
    });
  });
});
