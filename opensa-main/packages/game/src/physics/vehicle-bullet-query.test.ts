import { describe, expect, it } from 'vitest';

import { PhysicsWorld } from './physics-world';
import { initRapier } from './rapier';

describe('authored vehicle bullet queries', () => {
  describe('negative cases', () => {
    it('rejects disabled, missing, malformed and genuinely missed chassis without changing the world', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const body = physics.createKinematicVehicleCollider(
        {
          boxes: [{ max: [1, 2, 0.5], min: [-1, -2, -0.5] }],
          indices: new Uint32Array(),
          spheres: [],
          vertices: new Float32Array(),
        },
        [10, 0, 5],
        [0, 0, 0, 1],
      )!;
      const pose = {
        position: [0, 0, 0] as [number, number, number],
        quaternion: [0, 0, 0, 1] as [number, number, number, number],
      };
      expect(physics.raycastBodyAtPose(body, pose, [-5, 0, 0], [1, 0, 0], 10)).toBeNull();
      physics.setBodyEnabled(body, true);
      physics.step(1 / 60);
      expect(physics.raycastBodyAtPose(body, pose, [-5, 3, 0], [1, 0, 0], 10)).toBeNull();
      expect(physics.raycastBodyAtPose(body, pose, [-5, 0, 0], [1, 0, 0], NaN)).toBeNull();
      expect(
        physics.raycastBodyAtPose(body, { ...pose, quaternion: [0, 0, 0, 0] }, [-5, 0, 0], [1, 0, 0], 10),
      ).toBeNull();
      physics.removeBodies([body]);
      expect(physics.raycastBodyAtPose(body, pose, [-5, 0, 0], [1, 0, 0], 10)).toBeNull();
      physics.dispose();
    });
  });

  describe('positive cases', () => {
    it('preserves physical body identity for the nearest real obstruction', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const wall = physics.createStaticBox([2, 0, 0], [0.1, 3, 3]);
      physics.createStaticBox([5, 0, 0], [1, 1, 1]);
      physics.step(1 / 60);
      const hit = physics.raycast([0, 0, 0], [1, 0, 0], 10);
      expect(hit?.body).toBe(wall);
      expect(hit?.toi).toBeCloseTo(1.9);
      physics.dispose();
    });

    it('queries captured translation and rotation against actual chassis geometry without a pose mutation', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const rotation: [number, number, number, number] = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
      const body = physics.createKinematicVehicleCollider(
        {
          boxes: [{ max: [1, 2, 0.5], min: [-1, -2, -0.5] }],
          indices: new Uint32Array(),
          spheres: [],
          vertices: new Float32Array(),
        },
        [10, 3, 5],
        rotation,
      )!;
      physics.setBodyEnabled(body, true);
      physics.step(1 / 60);
      const before = physics.readBody(body);
      const pose = {
        position: [0, 0, 0] as [number, number, number],
        quaternion: [0, 0, 0, 1] as [number, number, number, number],
      };
      expect(physics.raycastBodyAtPose(body, pose, [-5, 0, 0], [1, 0, 0], 10)).toBeCloseTo(4);
      expect(physics.raycastBodyAtPose(body, { ...pose, quaternion: rotation }, [-5, 0, 0], [1, 0, 0], 10)).toBeCloseTo(
        3,
      );
      expect(physics.readBody(body)).toEqual(before);
      expect(physics.getLinvel(body)).toEqual([0, 0, 0]);
      physics.dispose();
    });
  });
});
