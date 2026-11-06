import { describe, expect, it } from 'vitest';

import type { ColliderShape } from '../interfaces/collider.interface';
import type { FlyingHandling, VehicleHandling } from '../interfaces/world-adapter.interface';

import { HELI_ROTOR_GATE, nativeGravityScale } from './heli-dynamics';
import { PhysicsWorld } from './physics-world';
import { initRapier } from './rapier';

const HULL: ColliderShape = {
  boxes: [{ max: [0.9, 2, 0.6], min: [-0.9, -2, -0.6] }],
  indices: new Uint32Array(),
  spheres: [],
  vertices: new Float32Array(),
};
const FLYING: FlyingHandling = {
  attackLift: 0.002,
  formLift: 0.6,
  gearDownL: 1,
  gearUpR: 0.2,
  id: 'MAVERICK',
  moveRes: 0.9985,
  pitch: 0.001,
  pitchStab: 1.5,
  roll: 0.001,
  rollStab: 1.5,
  sideSlip: 0.03,
  speedRes: [0.5, 0.5, 10],
  thrust: 0.6,
  thrustFallOff: 0.85,
  turnRes: [0.992, 0.992, 0.996],
  windMult: 0.2,
  yaw: -0.0005,
  yawStab: 0.005,
};
const HANDLING: VehicleHandling = {
  brakeDecel: 5,
  centerOfMass: [0, 0, -0.1],
  dragMultiplier: 0.2,
  engineAccel: 16,
  flying: FLYING,
  mass: 5000,
  maxVelocity: 200,
  steeringLock: 30,
  turnMass: 29270,
};
const WHEELS = [
  { connection: [0.8, 1.5, -0.7] as [number, number, number], front: true, radius: 0.15 },
  { connection: [-0.8, 1.5, -0.7] as [number, number, number], front: true, radius: 0.15 },
  { connection: [0.8, -1.4, -0.7] as [number, number, number], front: false, radius: 0.15 },
  { connection: [-0.8, -1.4, -0.7] as [number, number, number], front: false, radius: 0.15 },
];
const NEUTRAL = { collective: 0, pitch: 0, roll: 0, yaw: 0 };

async function setup(handling: VehicleHandling = HANDLING): Promise<{ body: number; physics: PhysicsWorld }> {
  const physics = new PhysicsWorld(await initRapier());
  physics.createStaticBox([0, 0, -1], [60, 60, 1]);
  const { body } = physics.createDynamicHeli([0, 0, 1.2], 0, HULL, handling.mass, WHEELS, [0.9, 2, 0.6], handling);
  for (let i = 0; i < 90; i += 1) physics.step(1 / 60); // settle on the skids
  return { body, physics };
}

const run = (physics: PhysicsWorld, body: number, seconds: number, controls = NEUTRAL, pilot = true): void => {
  for (let i = 0; i < seconds * 60; i += 1) {
    physics.setHeliControls(body, controls, pilot);
    physics.step(1 / 60);
  }
};
const heightOf = (physics: PhysicsWorld, body: number): number => physics.readBody(body).position[2];

describe('HeliDynamics', () => {
  describe('negative cases', () => {
    it('refuses a helicopter without its native flying row', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const { flying: _flying, ...plain } = HANDLING;
      expect(() => physics.createDynamicHeli([0, 0, 1], 0, HULL, 5000, WHEELS, [0.9, 2, 0.6], plain)).toThrow();
      physics.dispose();
    });

    it('does not lift without a pilot, whatever the stick says', async () => {
      const { body, physics } = await setup();
      const start = heightOf(physics, body);
      run(physics, body, 8, { ...NEUTRAL, collective: 1 }, false);
      expect(heightOf(physics, body) - start).toBeLessThan(0.1);
      expect(physics.vehicleDynamicsOf(body)).toMatchObject({ kind: 'heli', pilot: false, rotorSpeed: 0 });
      physics.dispose();
    });

    it('does not fly below the 0.15 rotor gate (about 3 s of spin-up)', async () => {
      const { body, physics } = await setup();
      const start = heightOf(physics, body);
      run(physics, body, 2.5, { ...NEUTRAL, collective: 1 });
      const snapshot = physics.vehicleDynamicsOf(body);
      expect(snapshot).toMatchObject({ flying: false, kind: 'heli' });
      expect(heightOf(physics, body) - start).toBeLessThan(0.1);
      physics.dispose();
    });

    it('does not hover away on the ground with the collective down', async () => {
      const { body, physics } = await setup();
      const start = heightOf(physics, body);
      run(physics, body, 8, NEUTRAL);
      expect(heightOf(physics, body) - start).toBeLessThan(0.1);
      physics.dispose();
    });

    it('idles on its skids with the rotor at speed but the collective down (no flight model)', async () => {
      const { body, physics } = await setup();
      run(physics, body, 6, NEUTRAL);
      const snapshot = physics.vehicleDynamicsOf(body) as { flying: boolean; rotorSpeed: number };
      expect(snapshot.rotorSpeed).toBeGreaterThanOrEqual(0.22);
      expect(snapshot.flying).toBe(false);
      physics.dispose();
    });

    it('drops the cached stick when the pilot leaves', async () => {
      const { body, physics } = await setup();
      run(physics, body, 1, { collective: 1, pitch: 1, roll: 1, yaw: 1 });
      physics.setHeliControls(body, NEUTRAL, false);
      expect(physics.vehicleDynamicsOf(body)).toMatchObject({ collective: 0, pilot: false, yaw: 0 });
      physics.dispose();
    });
  });

  describe('positive cases', () => {
    it('scales Rapier gravity to the native 0.008 m/frame^2 (20 m/s^2)', () => {
      expect(nativeGravityScale(9.81)).toBeCloseTo(20 / 9.81, 9);
    });

    it('spins the rotor past the gate and climbs under full collective', async () => {
      const { body, physics } = await setup();
      const start = heightOf(physics, body);
      run(physics, body, 12, { ...NEUTRAL, collective: 1 });
      const snapshot = physics.vehicleDynamicsOf(body);
      expect(snapshot).toMatchObject({ flying: true, kind: 'heli' });
      expect((snapshot as { rotorSpeed: number }).rotorSpeed).toBeGreaterThan(HELI_ROTOR_GATE);
      expect(heightOf(physics, body) - start).toBeGreaterThan(10);
      physics.dispose();
    });

    it('climbs at the native equilibrium of about 10 m/s (thrust fall-off 0.85)', async () => {
      const { body, physics } = await setup();
      run(physics, body, 14, { ...NEUTRAL, collective: 1 });
      const vz = physics.getLinvel(body)[2];
      expect(vz).toBeGreaterThan(7);
      expect(vz).toBeLessThan(13);
      physics.dispose();
    });

    it('yaw input (look right) turns the helicopter clockwise', async () => {
      const { body, physics } = await setup();
      run(physics, body, 8, { ...NEUTRAL, collective: 1 });
      run(physics, body, 2, { collective: 0.1, pitch: 0, roll: 0, yaw: 1 });
      expect(physics.getAngvel(body)[2]).toBeLessThan(-0.01);
      physics.dispose();
    });

    it('falls at the native 20 m/s^2 once the pilot leaves a flying helicopter', async () => {
      const { body, physics } = await setup();
      run(physics, body, 9, { ...NEUTRAL, collective: 1 });
      physics.setHeliControls(body, NEUTRAL, false);
      const before = physics.getLinvel(body)[2];
      for (let i = 0; i < 30; i += 1) physics.step(1 / 60);
      const after = physics.getLinvel(body)[2];
      expect((before - after) / 0.5).toBeGreaterThan(17);
      expect((before - after) / 0.5).toBeLessThan(21);
      physics.dispose();
    });

    it('reports landed on its hull when the model ships no wheel rig, and airborne once it climbs', async () => {
      const physics = new PhysicsWorld(await initRapier());
      physics.createStaticBox([0, 0, -1], [60, 60, 1]);
      const { body } = physics.createDynamicHeli([0, 0, 1.2], 0, HULL, 5000, [], [0.9, 2, 0.6], HANDLING);
      for (let i = 0; i < 90; i += 1) physics.step(1 / 60);
      expect(physics.heliGrounded(body)).toBe(true);
      run(physics, body, 10, { ...NEUTRAL, collective: 1 });
      expect(physics.heliGrounded(body)).toBe(false);
      physics.dispose();
    });

    it('reports not grounded for a body that is no helicopter', async () => {
      const physics = new PhysicsWorld(await initRapier());
      expect(physics.heliGrounded(12345)).toBe(false);
      physics.dispose();
    });

    it('forgets the heli dynamics when its controller and body are removed', async () => {
      const physics = new PhysicsWorld(await initRapier());
      const { body, controller } = physics.createDynamicHeli([0, 0, 5], 0, HULL, 5000, WHEELS, [0.9, 2, 0.6], HANDLING);
      physics.removeVehicle(controller);
      expect(physics.vehicleDynamicsOf(body)).toBeNull();
      physics.removeBodies([body]);
      expect(physics.vehicleDynamicsOf(body)).toBeNull();
      physics.dispose();
    });
  });
});
