import { Quaternion, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { ColliderShape } from '../interfaces/collider.interface';
import type { Vec3, VehicleHandling } from '../interfaces/world-adapter.interface';

import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';

const STEP = 1 / 60;
const HALF: Vec3 = [1, 2, 0.5];
/** Explicit authored test hull; production still uses the loaded native COL. */
const HULL: ColliderShape = {
  boxes: [{ max: HALF, min: [-1, -2, -0.5] }],
  indices: new Uint32Array(),
  spheres: [],
  vertices: new Float32Array(),
};
const WHEELS = [
  { connection: [0.7, 1, -0.3] as Vec3, front: true, radius: 0.3 },
  { connection: [-0.7, -1, -0.3] as Vec3, front: false, radius: 0.3 },
];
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
  boat: {
    aquaplaneForce: 5,
    aquaplaneLimit: 0.3,
    aquaplaneOffset: -0.8,
    lookBehindCameraHeight: 3,
    moveResistance: [0.94, 0.993, 0.997],
    thrustAppZ: 0.4,
    thrustY: 0.7,
    thrustZ: 0.6,
    turnResistance: [0.85, 0.94, 0.94],
    waveAudioMultiplier: 3,
  },
  brakeDecel: 8,
  engineAccel: 20,
  mass: 800,
  maxVelocity: 160,
  steeringLock: 30,
};

function step(physics: PhysicsWorld, count = 120): void {
  for (let i = 0; i < count; i += 1) physics.step(STEP);
}

describe('externally driven vehicle physics', () => {
  describe('negative cases', () => {
    it('does not run another raycast controller or integrate old velocity and controls', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const vehicle = physics.createDynamicVehicle([0, 0, 8], 0, HULL, 800, WHEELS, HALF);
      physics.setVehicleControls(vehicle.controller, WHEELS, 9000, 70, 0.3);
      physics.setLinvel(vehicle.body, [3, 12, -8]);
      const advance = vi.spyOn(vehicle.controller, 'updateVehicle');
      physics.setVehicleExternallyDriven(vehicle.body, true);
      const q = new Quaternion()
        .setFromAxisAngle(new Vector3(0, 0, 1), 1.1)
        .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.4))
        .toArray();
      physics.holdBody(vehicle.body, [25, 10, 9], q);
      physics.setVehicleControls(vehicle.controller, WHEELS, 20000, 150, -0.5);
      physics.parkVehicle(vehicle.controller);
      step(physics);
      expect(advance).not.toHaveBeenCalled();
      expect(physics.readBody(vehicle.body).position).toEqual([25, 10, 9]);
      physics.readBody(vehicle.body).quaternion.forEach((value, i) => expect(value).toBeCloseTo(q[i], 6));
      physics.getLinvel(vehicle.body).forEach((value) => expect(Math.abs(value)).toBeLessThan(0.001));
      physics.getAngvel(vehicle.body).forEach((value) => expect(Math.abs(value)).toBeLessThan(0.001));
      for (let i = 0; i < WHEELS.length; i += 1) {
        expect(vehicle.controller.wheelEngineForce(i)).toBe(0);
        expect(vehicle.controller.wheelBrake(i)).toBe(0);
        expect(vehicle.controller.wheelSteering(i)).toBe(0);
      }
      physics.removeVehicle(vehicle.controller);
      physics.removeBodies([vehicle.body]);
      expect(physics.isVehicleExternallyDriven(vehicle.body)).toBe(false);
      expect(() => step(physics, 1)).not.toThrow();
      physics.dispose();
    });

    it('does not balance a passenger bike or sample water/apply thrust for a passenger boat', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const bike = physics.createDynamicBike([0, 0, 6], 0, HULL, 800, WHEELS, HALF, HANDLING);
      const sampleWater = vi.fn(() => 0);
      const boat = physics.createDynamicBoat([20, 0, 6], 0, HULL, HANDLING, HALF, sampleWater);
      physics.setBoatControls(boat.body, 1, 0.3);
      physics.setBikeRiderLean(bike.body, 1);
      physics.setVehicleExternallyDriven(bike.body, true);
      physics.setVehicleExternallyDriven(boat.body, true);
      physics.setBoatControls(boat.body, 1, 0.4);
      step(physics);
      expect(sampleWater).not.toHaveBeenCalled();
      expect(physics.readBody(bike.body).position).toEqual([0, 0, 6]);
      expect(physics.readBody(boat.body).position).toEqual([20, 0, 6]);
      expect(physics.vehicleDynamicsOf(bike.body)).toMatchObject({ riderActive: false, riderLean: 0, targetLean: 0 });
      expect(physics.vehicleDynamicsOf(boat.body)).toMatchObject({ steer: 0, throttle: 0, wakePoints: 0 });
      physics.removeBodies([bike.body, boat.body]);
      expect(() => step(physics, 1)).not.toThrow();
      physics.dispose();
    });
  });

  describe('positive cases', () => {
    it('accepts successive full received poses and restores normal dynamic stepping with no stale controls', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const vehicle = physics.createDynamicVehicle([0, 0, 12], 0, HULL, 800, WHEELS, HALF);
      const advance = vi.spyOn(vehicle.controller, 'updateVehicle');
      physics.setVehicleExternallyDriven(vehicle.body, true);
      physics.holdBody(vehicle.body, [3, 4, 12], [0, 0, 0, 1]);
      step(physics, 2);
      physics.holdBody(vehicle.body, [8, 9, 14], [0, 0, 1, 0]);
      step(physics, 2);
      expect(physics.readBody(vehicle.body)).toEqual({ position: [8, 9, 14], quaternion: [0, 0, 1, 0] });
      expect(advance).not.toHaveBeenCalled();
      physics.setVehicleExternallyDriven(vehicle.body, false);
      expect(physics.isVehicleExternallyDriven(vehicle.body)).toBe(false);
      step(physics, 60);
      expect(advance).toHaveBeenCalledTimes(60);
      expect(physics.readBody(vehicle.body).position[2]).toBeLessThan(13);
      expect(physics.readBody(vehicle.body).position[0]).toBeCloseTo(8);
      expect(physics.readBody(vehicle.body).position[1]).toBeCloseTo(9);
      physics.removeVehicle(vehicle.controller);
      physics.removeBodies([vehicle.body]);
      const next = physics.createDynamicVehicle([0, 0, 7], 0, HULL, 800, WHEELS, HALF);
      expect(physics.isVehicleExternallyDriven(next.body)).toBe(false);
      step(physics, 10);
      expect(physics.readBody(next.body).position[2]).toBeLessThan(7);
      physics.dispose();
    });
  });
});
