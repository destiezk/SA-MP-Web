import { describe, expect, it } from 'vitest';

import type { ColliderShape } from '../interfaces/collider.interface';
import type { VehicleHandling } from '../interfaces/world-adapter.interface';

import { vehicleBrakeForce } from '../vehicle/vehicle-controls';
import { PhysicsWorld, type VehicleController } from './physics-world';
import { initRapier } from './rapier';

const STEP = 1 / 60;
const HANDLING: VehicleHandling = {
  bike: {
    desiredLean: 0.92,
    fullAnimationLeanDegrees: 43,
    leanBackwardCenterOfMass: 0.3,
    leanBackwardForce: 0.09,
    leanForwardCenterOfMass: 0.35,
    leanForwardForce: 0.5,
    maxLeanDegrees: 48,
    noPlayerCenterOfMassZ: 0.1,
    slipSteer: 1,
    speedSteer: 0.6,
    stoppieAngleDegrees: -35,
    stoppieStability: 0.5,
    wheelieAngleDegrees: 45,
    wheelieStability: 1,
    wheelieSteer: -0.007,
  },
  brakeDecel: 19,
  centerOfMass: [0, 0.05, -0.09],
  engineAccel: 18,
  mass: 100,
  maxVelocity: 120,
  steeringLock: 35,
  tractionMultiplier: 1.6,
  turnMass: 39,
};
const WHEELS = [
  { connection: [0, 0.547, -0.2388] as [number, number, number], front: true, radius: 0.262 },
  { connection: [0, -0.586, -0.2388] as [number, number, number], front: false, radius: 0.262 },
];
/** A narrow authored test hull above the native BMX wheel profile; native asset acceptance is a separate probe. */
const HULL: ColliderShape = {
  boxes: [{ max: [0.15, 0.4, 0.3], min: [-0.15, -0.4, -0.15] }],
  indices: new Uint32Array(),
  spheres: [],
  vertices: new Float32Array(),
};

async function acceleratedBike(): Promise<{ body: number; controller: VehicleController; physics: PhysicsWorld }> {
  const physics = new PhysicsWorld(await initRapier());
  physics.createStaticBox([0, 0, -0.5], [1000, 1000, 0.5]);
  const vehicle = physics.createDynamicBike([0, 0, 1], 0, HULL, HANDLING.mass, WHEELS, [0.15, 0.6, 0.4], HANDLING);
  const rider = physics.createKinematicCapsule([0, -0.34, 1.43], 0.35, 0.6);
  physics.setColliderSensor(rider.collider, true);
  physics.ignoreVehicles(rider.collider, true);
  for (let i = 0; i < 120; i += 1) physics.step(STEP);
  for (let i = 0; i < 240; i += 1) {
    physics.setVehicleControls(vehicle.controller, WHEELS, HANDLING.mass * HANDLING.engineAccel * 0.28, 0, 0);
    physics.step(STEP);
  }

  return { physics, ...vehicle };
}

function upright(q: readonly number[]): number {
  return 1 - 2 * (q[0] ** 2 + q[1] ** 2);
}

describe('mass-calibrated BMX braking', () => {
  describe('negative cases', () => {
    it('does not pitch an accelerated 100kg bicycle over its front wheel when coasting', async () => {
      const bike = await acceleratedBike();
      const before = bike.physics.getLinvel(bike.body)[1];
      expect(before).toBeGreaterThan(12);
      let lowestUp = 1;
      for (let i = 0; i < 60; i += 1) {
        bike.physics.setVehicleControls(bike.controller, WHEELS, 0, vehicleBrakeForce(HANDLING, 'bicycle') * 0.08, 0);
        bike.physics.step(STEP);
        lowestUp = Math.min(lowestUp, upright(bike.physics.readBody(bike.body).quaternion));
      }
      expect(lowestUp).toBeGreaterThan(0.95);
      expect(bike.physics.getLinvel(bike.body)[1]).toBeGreaterThan(before * 0.5);
      expect(bike.physics.getLinvel(bike.body)[1]).toBeLessThan(before - 0.5);
      bike.physics.dispose();
    });
  });

  describe('positive cases', () => {
    it('uses the rear-only handbrake from sprint speed without a pose lock or end-over-end flip', async () => {
      const bike = await acceleratedBike();
      const before = bike.physics.getLinvel(bike.body)[1];
      let lowestUp = 1;
      for (let i = 0; i < 90; i += 1) {
        bike.physics.setVehicleControls(bike.controller, WHEELS, 0, vehicleBrakeForce(HANDLING, 'bicycle'), 0, true);
        bike.physics.step(STEP);
        lowestUp = Math.min(lowestUp, upright(bike.physics.readBody(bike.body).quaternion));
      }
      expect(lowestUp).toBeGreaterThan(0.95);
      expect(Math.abs(bike.physics.getLinvel(bike.body)[1])).toBeLessThan(before * 0.2);
      expect(bike.physics.readBody(bike.body).position[2]).toBeLessThan(0.7);
      bike.physics.dispose();
    });
  });
});
