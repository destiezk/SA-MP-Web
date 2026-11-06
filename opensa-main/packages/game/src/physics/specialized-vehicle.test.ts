import { describe, expect, it } from 'vitest';

import type { ColliderShape } from '../interfaces/collider.interface';
import type { VehicleHandling } from '../interfaces/world-adapter.interface';

import { PhysicsWorld } from './physics-world';
import { initRapier } from './rapier';
import { createAnimatedWaterSurface } from './water-surface';

const HULL: ColliderShape = {
  boxes: [{ max: [1, 2, 0.5], min: [-1, -2, -0.5] }],
  indices: new Uint32Array(),
  spheres: [],
  vertices: new Float32Array(),
};
const HANDLING: VehicleHandling = {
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
  brakeDecel: 0.07,
  centerOfMass: [0, 0, 0],
  engineAccel: 1.2,
  mass: 800,
  maxVelocity: 190,
  percentSubmerged: 16,
  steeringLock: 30,
  turnMass: 1483.3,
};
const step = (physics: PhysicsWorld, seconds: number): void => {
  for (let i = 0; i < seconds * 60; i += 1) physics.step(1 / 60);
};

describe('specialized boat dynamics', () => {
  describe('negative cases', () => {
    it('rejects degenerate or invalid COL without leaving phantom collision or water-force bodies', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const invalidShapes: ColliderShape[] = [
        { ...HULL, boxes: [{ max: [1, 1, 0], min: [0, 0, 0] }] },
        { ...HULL, boxes: [], spheres: [{ center: [0, 0, Infinity], radius: 1 }] },
        { ...HULL, boxes: [], vertices: new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0]) },
        { ...HULL, boxes: [], vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]) },
        { ...HULL, boxes: [], vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, NaN]) },
      ];
      for (const invalid of invalidShapes) {
        expect(() => physics.createDynamicBoat([0, 0, 1], 0, invalid, HANDLING, [1, 2, 0.5], () => 0)).toThrow();
        expect(() => step(physics, 1)).not.toThrow();
        expect(physics.raycast([0, 0, 4], [0, 0, -1], 10)).toBeNull();
      }
      physics.dispose();
    });

    it('rejects missing native hull or boat settings instead of adding a placeholder', async () => {
      const physics = new PhysicsWorld(await initRapier());
      expect(() => physics.createDynamicBoat([0, 0, 1], 0, null, HANDLING, [1, 2, 0.5], () => 0)).toThrow();
      expect(() =>
        physics.createDynamicBoat([0, 0, 1], 0, HULL, { ...HANDLING, boat: undefined }, [1, 2, 0.5], () => 0),
      ).toThrow();
      expect(() =>
        physics.createDynamicBoat([0, 0, 1], 0, { ...HULL, boxes: [] }, HANDLING, [1, 2, 0.5], () => 0),
      ).toThrow();
      physics.dispose();
    });
    it('falls normally on dry land and cannot throttle without water', async () => {
      const physics = new PhysicsWorld(await initRapier());
      physics.createStaticBox([0, 0, -1], [50, 50, 0.5]);
      const boat = physics.createDynamicBoat([0, 0, 2], 0, HULL, HANDLING, [1, 2, 0.5], () => null);
      physics.setBoatControls(boat.body, 1, 0.3);
      step(physics, 3);
      expect(physics.readBody(boat.body).position[2]).toBeCloseTo(0, 1);
      expect(Math.abs(physics.getLinvel(boat.body)[1])).toBeLessThan(0.01);
      expect(physics.vehicleDynamicsOf(boat.body)).toMatchObject({ waterContacts: 0, wheelContacts: 0 });
      physics.dispose();
    });
    it('removes water forces and controller state with the body', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const boat = physics.createDynamicBoat([0, 0, 0], 0, HULL, HANDLING, [1, 2, 0.5], () => 0);
      physics.removeBodies([boat.body]);
      expect(physics.vehicleDynamicsOf(boat.body)).toBeNull();
      expect(() => step(physics, 1)).not.toThrow();
      physics.dispose();
    });
  });

  describe('positive cases', () => {
    it('heaves, pitches and rolls in the same animated waves sampled by rendering', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const surface = createAnimatedWaterSurface([
        {
          vertices: [
            [-100, -100, 0],
            [100, -100, 0],
            [-100, 100, 0],
            [100, 100, 0],
          ],
          waves: [
            [0.199, 0.241],
            [0.199, 0.241],
            [0.199, 0.241],
            [0.199, 0.241],
          ],
        },
      ]);
      const boat = physics.createDynamicBoat(
        [0, 0, 0.34],
        0,
        HULL,
        HANDLING,
        [1, 2, 0.5],
        surface.heightAt,
        surface.sampleAt,
      );
      const heights: number[] = [],
        pitches: number[] = [],
        rolls: number[] = [];
      for (let i = 0; i < 600; i += 1) {
        surface.setClock(i / 60, 1);
        physics.step(1 / 60);
        if (i < 120) continue;
        const transform = physics.readBody(boat.body);
        heights.push(transform.position[2]);
        pitches.push(transform.quaternion[0]);
        rolls.push(transform.quaternion[1]);
      }
      expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.15);
      expect(Math.max(...pitches) - Math.min(...pitches)).toBeGreaterThan(0.005);
      expect(Math.max(...rolls) - Math.min(...rolls)).toBeGreaterThan(0.005);
      expect(physics.vehicleDynamicsOf(boat.body)).toMatchObject({ kind: 'boat', wheelContacts: 0 });
      physics.dispose();
    });

    it('emits bounded moving wakes and removes all trail state with the boat', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const boat = physics.createDynamicBoat([0, 0, 0.34], 0, HULL, HANDLING, [1, 2, 0.5], () => 0);
      physics.setBoatControls(boat.body, 1, 0);
      step(physics, 3);
      const trails = physics.boatWakeTrails();
      expect(trails).toHaveLength(1);
      expect(trails[0].points.length).toBeGreaterThanOrEqual(2);
      expect(trails[0].points.length).toBeLessThanOrEqual(32);
      physics.removeBodies([boat.body]);
      expect(physics.boatWakeTrails()).toEqual([]);
      expect(() => step(physics, 1)).not.toThrow();
      physics.dispose();
    });

    it('ignores unusable COL components when a valid authored hull remains', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const mixed: ColliderShape = {
        ...HULL,
        spheres: [{ center: [Infinity, 0, 0], radius: 1 }],
        vertices: new Float32Array([NaN, NaN, NaN]),
      };
      const boat = physics.createDynamicBoat([0, 0, 0.34], 0, mixed, HANDLING, [1, 2, 0.5], () => 0);
      step(physics, 2);
      expect(physics.readBody(boat.body).position[2]).toBeCloseTo(0.34, 1);
      expect(physics.vehicleDynamicsOf(boat.body)).toMatchObject({ waterContacts: 9 });
      physics.dispose();
    });

    it('floats by displacement forces at native percent-submerged depth without wheels', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const boat = physics.createDynamicBoat([0, 0, 2], 0, HULL, HANDLING, [1, 2, 0.5], () => 0);
      expect(boat.controller).toBeNull();
      step(physics, 6);
      expect(physics.readBody(boat.body).position[2]).toBeCloseTo(0.34, 1);
      expect(Math.abs(physics.getLinvel(boat.body)[2])).toBeLessThan(0.05);
      expect(physics.vehicleDynamicsOf(boat.body)).toMatchObject({ kind: 'boat', waterContacts: 9, wheelContacts: 0 });
      physics.dispose();
    });
    it('uses settings for forward thrust, braking, reverse and rudder steering', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const boat = physics.createDynamicBoat([0, 0, 0.34], 0, HULL, HANDLING, [1, 2, 0.5], () => 0);
      physics.setBoatControls(boat.body, 1, 0);
      step(physics, 3);
      const speed = physics.getLinvel(boat.body)[1];
      expect(speed).toBeGreaterThan(2);
      physics.setBoatControls(boat.body, 0, 0, 1);
      step(physics, 1);
      expect(Math.abs(physics.getLinvel(boat.body)[1])).toBeLessThan(speed * 0.3);
      physics.setBoatControls(boat.body, -1, 0);
      step(physics, 2);
      expect(physics.getLinvel(boat.body)[1]).toBeLessThan(-1);
      physics.setBoatControls(boat.body, 1, 0.3);
      step(physics, 2);
      expect(Math.abs(physics.readBody(boat.body).quaternion[2])).toBeGreaterThan(0.02);
      physics.dispose();
    });
    it('keeps authored hull collision solid when driven into a pier', async () => {
      const physics = new PhysicsWorld(await initRapier());
      physics.createStaticBox([0, 8, 0], [10, 0.5, 5]);
      const boat = physics.createDynamicBoat([0, 0, 0.34], 0, HULL, HANDLING, [1, 2, 0.5], () => 0);
      physics.setBoatControls(boat.body, 1, 0);
      step(physics, 5);
      expect(physics.readBody(boat.body).position[1]).toBeLessThan(7.1);
      expect(physics.readBody(boat.body).position[1]).toBeGreaterThan(1);
      physics.dispose();
    });

    it('steers with a wet rudder while coasting and follows an elevated water surface', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const boat = physics.createDynamicBoat([0, 0, 5.34], 0, HULL, HANDLING, [1, 2, 0.5], () => 5);
      physics.setLinvel(boat.body, [0, 5, 0]);
      physics.setBoatControls(boat.body, 0, 0.3);
      step(physics, 2);
      expect(Math.abs(physics.readBody(boat.body).quaternion[2])).toBeGreaterThan(0.02);
      expect(physics.readBody(boat.body).position[2]).toBeGreaterThan(5);
      physics.dispose();
    });
  });
});

const BIKE: VehicleHandling = {
  ...HANDLING,
  bike: {
    desiredLean: 0.93,
    fullAnimationLeanDegrees: 38,
    leanBackwardCenterOfMass: 0.34,
    leanBackwardForce: 0.1,
    leanForwardCenterOfMass: 0.35,
    leanForwardForce: 0.15,
    maxLeanDegrees: 45,
    noPlayerCenterOfMassZ: 0.1,
    slipSteer: 0.5,
    speedSteer: 0.7,
    stoppieAngleDegrees: -40,
    stoppieStability: 0.6,
    wheelieAngleDegrees: 35,
    wheelieStability: 0.7,
    wheelieSteer: -0.009,
  },
  boat: undefined,
  brakeDecel: 15,
  centerOfMass: [0, 0.05, -0.09],
  engineAccel: 50,
  mass: 500,
  turnMass: 161.7,
};
const BIKE_HULL: ColliderShape = { ...HULL, boxes: [{ max: [0.2, 0.6, 0.5], min: [-0.2, -0.6, -0.2] }] };
const WHEELS = [
  { connection: [0, 0.8, -0.2] as [number, number, number], front: true, radius: 0.35 },
  { connection: [0, -0.8, -0.2] as [number, number, number], front: false, radius: 0.35 },
];

describe('specialized bike dynamics', () => {
  describe('negative cases', () => {
    it('does not launch a short-wheelbase bike from its seated rider sensor capsule', async () => {
      const physics = new PhysicsWorld(await initRapier());
      physics.createStaticBox([0, 0, -0.5], [100, 100, 0.5]);
      const bike = physics.createDynamicBike([0, 0, 1], 0, BIKE_HULL, 100, WHEELS, [0.2, 1, 0.5], {
        ...BIKE,
        mass: 100,
        turnMass: 39,
      });
      const rider = physics.createKinematicCapsule([0, -0.55, 1.4], 0.35, 0.6);
      physics.setColliderSensor(rider.collider, true);
      physics.ignoreVehicles(rider.collider, true);
      let lowestUp = 1;
      for (let i = 0; i < 240; i += 1) {
        physics.step(1 / 60);
        const q = physics.readBody(bike.body).quaternion;
        lowestUp = Math.min(lowestUp, 1 - 2 * (q[0] ** 2 + q[1] ** 2));
      }
      expect(lowestUp).toBeGreaterThan(0.95);
      expect(Math.abs(physics.readBody(bike.body).position[1])).toBeLessThan(0.1);
      expect(physics.vehicleDynamicsOf(bike.body)).toMatchObject({ wheelContacts: 2 });
      physics.dispose();
    });

    it('rejects empty and degenerate COL instead of inventing a box and cleans up failed bodies', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const invalidShapes: ColliderShape[] = [
        { ...HULL, boxes: [] },
        { ...HULL, boxes: [{ max: [0, 1, 1], min: [0, 0, 0] }] },
        { ...HULL, boxes: [], spheres: [{ center: [0, 0, 0], radius: NaN }] },
        { ...HULL, boxes: [], vertices: new Float32Array([0, 0, 0, 1, 0, 0, 2, 0, 0, 3, 0, 0]) },
        { ...HULL, boxes: [], vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]) },
        { ...HULL, boxes: [], vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, NaN]) },
      ];
      for (const invalid of invalidShapes) {
        expect(() => physics.createDynamicBike([0, 0, 1], 0, invalid, 500, WHEELS, [0.2, 1, 0.5], BIKE)).toThrow();
        expect(() => physics.step(1 / 60)).not.toThrow();
        expect(physics.raycast([0, 0, 4], [0, 0, -1], 10)).toBeNull();
      }
      physics.dispose();
    });

    it('rejects fabricated four-wheel and missing-profile bike setups', async () => {
      const physics = new PhysicsWorld(await initRapier());
      expect(() =>
        physics.createDynamicBike([0, 0, 1], 0, BIKE_HULL, 500, [...WHEELS, ...WHEELS], [0.2, 1, 0.5], BIKE),
      ).toThrow();
      expect(() => physics.createDynamicBike([0, 0, 1], 0, BIKE_HULL, 500, WHEELS, [0.2, 1, 0.5], HANDLING)).toThrow();
      physics.dispose();
    });
    it('does not lock rotations or generate balance support in the air', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const bike = physics.createDynamicBike([0, 0, 20], 0, BIKE_HULL, 500, WHEELS, [0.2, 1, 0.5], BIKE);
      step(physics, 0.5);
      expect(physics.readBody(bike.body).position[2]).toBeLessThan(19);
      expect(physics.vehicleDynamicsOf(bike.body)).toMatchObject({ kind: 'bike', wheelContacts: 0 });
      physics.removeVehicle(bike.controller);
      physics.removeBodies([bike.body]);
      expect(() => physics.step(1 / 60)).not.toThrow();
      physics.dispose();
    });
  });

  describe('positive cases', () => {
    it('applies grounded rider weight transfer and clears assist when the rider falls off', async () => {
      const physics = new PhysicsWorld(await initRapier());
      physics.createStaticBox([0, 0, -0.5], [100, 100, 0.5]);
      const bike = physics.createDynamicBike([0, 0, 1], 0, BIKE_HULL, 500, WHEELS, [0.2, 1, 0.5], BIKE);
      step(physics, 2);
      physics.setVehicleControls(bike.controller, WHEELS, 0, 0, 0);
      physics.setLinvel(bike.body, [0, 5, 0]);
      physics.setBikeRiderLean(bike.body, -1);
      physics.step(1 / 60);
      expect(physics.vehicleDynamicsOf(bike.body)).toMatchObject({ riderActive: true, riderLean: -1 });
      expect(physics.getAngvel(bike.body)[0]).toBeGreaterThan(0);
      physics.setBikeRiderActive(bike.body, false);
      physics.step(1 / 60);
      expect(physics.vehicleDynamicsOf(bike.body)).toMatchObject({ riderActive: false, riderLean: 0, targetPitch: 0 });
      physics.dispose();
    });

    it('accepts genuine spheres-only and vertices-only COL without requiring triangle faces', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const nativeShapes: ColliderShape[] = [
        { ...HULL, boxes: [], spheres: [{ center: [0, 0, 0], radius: 0.3 }] },
        { ...HULL, boxes: [], vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]) },
      ];
      for (const native of nativeShapes) {
        const bike = physics.createDynamicBike([0, 0, 2], 0, native, 500, WHEELS, [0.2, 1, 0.5], BIKE);
        expect(bike.controller.numWheels()).toBe(2);
        physics.removeVehicle(bike.controller);
        physics.removeBodies([bike.body]);
      }
      physics.dispose();
    });

    it('balances on exactly two real suspension contacts and powers only its rear wheel', async () => {
      const physics = new PhysicsWorld(await initRapier());
      physics.createStaticBox([0, 0, -0.5], [100, 100, 0.5]);
      const bike = physics.createDynamicBike([0, 0, 1], 0, BIKE_HULL, 500, WHEELS, [0.2, 1, 0.5], BIKE);
      step(physics, 2);
      expect(bike.controller.numWheels()).toBe(2);
      expect(physics.vehicleDynamicsOf(bike.body)).toMatchObject({ wheelContacts: 2 });
      physics.setVehicleControls(bike.controller, WHEELS, 2000, 0, 0);
      expect(bike.controller.wheelEngineForce(0)).toBe(0);
      expect(bike.controller.wheelEngineForce(1)).toBe(2000);
      step(physics, 2);
      expect(physics.getLinvel(bike.body)[1]).toBeGreaterThan(1);
      expect(Math.abs(physics.readBody(bike.body).quaternion[1])).toBeLessThan(0.2);
      physics.setVehicleControls(bike.controller, WHEELS, 0, 50, 0);
      expect(bike.controller.wheelBrake(0)).toBe(25);
      expect(bike.controller.wheelBrake(1)).toBe(25);
      physics.dispose();
    });
  });
});
