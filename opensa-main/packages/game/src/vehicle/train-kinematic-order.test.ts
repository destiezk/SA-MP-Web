import { describe, expect, it } from 'vitest';
import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';

describe('train kinematic step order', () => {
  it('updates position and velocity on the physics step, not when the next target is set', async () => {
    const physics = new PhysicsWorld(await initRapier());
    const body = physics.createKinematicVehicleCollider({
      boxes: [{ min: [-1, -2, -0.5], max: [1, 2, 0.5] }],
      spheres: [], vertices: new Float32Array(), indices: new Uint32Array(),
    }, [0, 0, 5], [0, 0, 0, 1])!;
    try {
      physics.setBodyEnabled(body, true);
      physics.step(1 / 60);
      physics.setObjectColliderPose(body, [0.1, 0, 5], [0, 0, 0, 1], false);
      expect(physics.getLinvel(body)[0]).toBeCloseTo(0);
      expect(physics.readBody(body)!.position[0]).toBeCloseTo(0);
      physics.step(1 / 60);
      expect(physics.readBody(body)!.position[0]).toBeCloseTo(0.1);
      expect(physics.getLinvel(body)[0]).toBeCloseTo(6);
      physics.setObjectColliderPose(body, [0.1, 0, 5], [0, 0, 0, 1], false);
      physics.step(1 / 60);
      expect(physics.getLinvel(body)[0]).toBeCloseTo(0);
    } finally { physics.dispose(); }
  });

  it('keeps an externally driven passenger chassis at each received transform across physics steps', async () => {
    const physics = new PhysicsWorld(await initRapier());
    const body = physics.createKinematicVehicleCollider({
      boxes: [{ min: [-1, -2, -0.5], max: [1, 2, 0.5] }],
      spheres: [], vertices: new Float32Array(), indices: new Uint32Array(),
    }, [0, 0, 5], [0, 0, 0, 1])!;
    try {
      physics.setBodyEnabled(body, true);
      physics.setVehicleExternallyDriven(body, true);
      physics.holdBody(body, [3, 4, 5], [0, 0, 0, 1]);
      physics.step(1 / 60);
      expect(physics.readBody(body).position).toEqual([3, 4, 5]);
      physics.step(1 / 60);
      expect(physics.readBody(body).position).toEqual([3, 4, 5]);
      physics.holdBody(body, [7, 4, 5], [0, 0, 0, 1]);
      physics.step(1 / 60);
      expect(physics.readBody(body).position).toEqual([7, 4, 5]);
    } finally { physics.dispose(); }
  });

});
