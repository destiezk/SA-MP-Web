import { describe, expect, it } from 'vitest';

import type { ColliderShape } from '../interfaces/collider.interface';
import type { VehicleHandling } from '../interfaces/world-adapter.interface';
import type { QuadRiderInput } from '../vehicle/quad-lean';

import { dampQuadPitchRoll, quadPitchDampingFactors, type QuadPitchDampingGround } from './quad-dynamics';
import { PhysicsWorld } from './physics-world';
import { initRapier } from './rapier';

const HULL: ColliderShape = {
  boxes: [{ max: [0.5, 0.9, 0.4], min: [-0.5, -0.9, -0.2] }],
  indices: new Uint32Array(),
  spheres: [],
  vertices: new Float32Array(),
};
/** The real `!QUADBIKE` row (handling.cfg): 0.14 0.04 0.14 0.08 48 43 0.88 0.60 1.0 0.1 45 -35 -0.007 1.0 0.5. */
const HANDLING: VehicleHandling = {
  bike: {
    desiredLean: 0.88,
    fullAnimationLeanDegrees: 43,
    leanBackwardCenterOfMass: 0.14,
    leanBackwardForce: 0.08,
    leanForwardCenterOfMass: 0.14,
    leanForwardForce: 0.04,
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
  brakeDecel: 8,
  centerOfMass: [0, 0.05, -0.2],
  engineAccel: 25,
  mass: 400,
  maxVelocity: 160,
  steeringLock: 35,
  turnMass: 300,
};
const WHEELS = [
  { connection: [0.415, 0.612, -0.125] as [number, number, number], front: true, radius: 0.3 },
  { connection: [-0.415, 0.612, -0.125] as [number, number, number], front: true, radius: 0.3 },
  { connection: [-0.415, -0.609, -0.125] as [number, number, number], front: false, radius: 0.3 },
  { connection: [0.415, -0.609, -0.125] as [number, number, number], front: false, radius: 0.3 },
];
const IDLE: QuadRiderInput = { accelerate: false, brakePedal: false, handbrake: false, lean: 0, steer: 0 };
const STEP = 1 / 60;

/** Body-frame pitch (rad from level, nose up positive) and pitch rate (about the body's right axis, a world X for
 * heading 0) after `steps` rider frames. */
async function pitchState(options: {
  height: number;
  input: QuadRiderInput;
  speed?: number;
  steps: number;
}): Promise<{ pitch: number; rate: number }> {
  const { body, controller, physics } = await setup(options.height);
  if (options.speed) physics.setLinvel(body, [0, options.speed, 0]);
  for (let i = 0; i < options.steps; i += 1) {
    physics.setQuadRider(controller, HANDLING, options.input, 0);
    physics.step(STEP);
  }
  const [x, y, z, w] = physics.readBody(body).quaternion;
  const forwardZ = 2 * (w * x + y * z);

  return { pitch: Math.asin(Math.max(-1, Math.min(1, forwardZ))), rate: physics.getAngvel(body)[0] };
}

async function setup(
  height: number,
  handling: VehicleHandling = HANDLING,
): Promise<{
  body: number;
  controller: ReturnType<PhysicsWorld['createDynamicVehicle']>['controller'];
  physics: PhysicsWorld;
}> {
  const physics = new PhysicsWorld(await initRapier());
  physics.createStaticBox([0, 0, -1], [200, 200, 1]);
  const { body, controller } = physics.createDynamicVehicle(
    [0, 0, height],
    0,
    HULL,
    handling.mass,
    WHEELS,
    [0.5, 0.9, 0.4],
  );
  if (height < 5) for (let i = 0; i < 90; i += 1) physics.step(STEP);

  return { body, controller, physics };
}

/** A grounded quad sample with the `!QUADBIKE` handling sines; the QUADBIKE stoppie angle (-35 deg) saturates
 * the exe's 0.1 scale at every reachable pitch, the wheelie angle (45 deg -> sin = 0.7071) does not. */
function dampingGround(overrides: Partial<QuadPitchDampingGround> = {}): QuadPitchDampingGround {
  return {
    frontContacts: [true, true],
    forwardZ: 0,
    rearContacts: [true, true],
    rearWheelCounts: [4, 4],
    stoppieAngleSine: Math.sin((-35 * Math.PI) / 180),
    wheelieAngleSine: Math.sin(Math.PI / 4),
    ...overrides,
  };
}

describe('QuadDynamics through PhysicsWorld', () => {
  describe('negative cases', () => {
    it('ignores a body without !QUADBIKE bike handling', async () => {
      const { body, controller, physics } = await setup(1.2);
      const plain: VehicleHandling = { ...HANDLING };
      delete plain.bike;
      physics.setQuadRider(controller, plain, { ...IDLE, lean: 1 }, 0);
      expect(physics.quadSnapshot(body)).toBeNull();
    });

    it('adds no torque without a rider', async () => {
      const { body, physics } = await setup(40);
      for (let i = 0; i < 30; i += 1) physics.step(STEP);
      expect(physics.getAngvel(body)[0]).toBeCloseTo(0, 6);
      expect(physics.quadSnapshot(body)).toBeNull();
    });

    it('does not pitch a coasting quad on the ground (forward lean needs the brake)', async () => {
      const coasting = await pitchState({ height: 1.2, input: { ...IDLE, lean: 1 }, speed: 3, steps: 20 });
      const neutral = await pitchState({ height: 1.2, input: IDLE, speed: 3, steps: 20 });
      expect(coasting.rate).toBeCloseTo(neutral.rate, 6);
    });

    it('releases the lean once the rider stops refreshing the input', async () => {
      const { body, controller, physics } = await setup(1.2);
      for (let i = 0; i < 30; i += 1) {
        physics.setQuadRider(controller, HANDLING, { ...IDLE, lean: 1 }, 0);
        physics.step(STEP);
      }
      expect(physics.quadSnapshot(body)?.leanForward).toBeGreaterThan(0.9);
      for (let i = 0; i < 30; i += 1) physics.step(STEP);
      expect(physics.quadSnapshot(body)).toMatchObject({ leanAngle: 0, leanForward: 0, rider: false });
    });

    it('stops simulating the lean once the chassis becomes externally driven', async () => {
      const { body, controller, physics } = await setup(1.2);
      physics.setQuadRider(controller, HANDLING, { ...IDLE, lean: 1 }, 0);
      physics.step(STEP);
      const leaned = physics.quadSnapshot(body)?.leanForward;
      physics.setVehicleExternallyDriven(body, true);
      for (let i = 0; i < 10; i += 1) physics.step(STEP);
      expect(physics.quadSnapshot(body)?.leanForward).toBe(leaned);
    });

    it('ignores a quad whose chassis is externally driven', async () => {
      const { body, controller, physics } = await setup(1.2);
      physics.setVehicleExternallyDriven(body, true);
      physics.setQuadRider(controller, HANDLING, { ...IDLE, lean: 1 }, 0);
      expect(physics.quadSnapshot(body)).toBeNull();
    });

    it('cannot pitch a grounded quad past the held-lean pitch cap, however long the rider holds it', async () => {
      const { body, controller, physics } = await setup(1.2);
      physics.setLinvel(body, [0, 5, 0]);
      for (let i = 0; i < 180; i += 1) {
        physics.setQuadRider(controller, HANDLING, { ...IDLE, accelerate: true, lean: -1 }, 0);
        physics.step(STEP);
      }
      const [x, y, z, w] = physics.readBody(body).quaternion;
      const forwardZ = 2 * (w * x + y * z);
      const pitch = Math.asin(Math.max(-1, Math.min(1, forwardZ)));
      expect(Math.abs(pitch)).toBeLessThan(0.7);
      const upZ = 1 - 2 * (x * x + y * y);
      expect(upZ).toBeGreaterThan(0.7);
    });
  });

  describe('positive cases', () => {
    it('registers on the first rider frame and smooths the lean at 0.2 per native frame', async () => {
      const { body, controller, physics } = await setup(1.2);
      physics.setQuadRider(controller, HANDLING, { ...IDLE, lean: 1 }, 0);
      physics.step(STEP);
      expect(physics.quadSnapshot(body)?.leanForward).toBeCloseTo(0.2 * 50 * STEP, 5);
      for (let i = 0; i < 29; i += 1) {
        physics.setQuadRider(controller, HANDLING, { ...IDLE, lean: 1 }, 0);
        physics.step(STEP);
      }
      expect(physics.quadSnapshot(body)?.leanForward).toBeGreaterThan(0.9);
      expect(physics.quadSnapshot(body)).toMatchObject({ kind: 'quad', rider: true });
    });

    it('pitches the nose down in the air for forward lean and up for backward lean', async () => {
      // The ProcessControl damping and, late in this window, the held-lean pitch cap lower the reachable rate
      // (measured +-0.44 rad/s at 30 steps); the direction is the native-verified part.
      const forward = await pitchState({ height: 60, input: { ...IDLE, lean: 1 }, steps: 30 });
      const back = await pitchState({ height: 60, input: { ...IDLE, lean: -1 }, steps: 30 });
      expect(forward.rate).toBeLessThan(-0.3);
      expect(back.rate).toBeGreaterThan(0.3);
    });

    it('rolls the quad in the air with steering and no throttle', async () => {
      const { body, controller, physics } = await setup(60);
      for (let i = 0; i < 30; i += 1) {
        physics.setQuadRider(controller, HANDLING, { ...IDLE, steer: 1 }, 0);
        physics.step(STEP);
      }
      // The ProcessControl roll damping (fy = 0.995/(1 + w_y^2)^dt) trims the reachable rate (measured 0.35 rad/s).
      expect(physics.getAngvel(body)[1]).toBeGreaterThan(0.3);
    });
  });
});

describe('dampQuadPitchRoll (CQuadBike::ProcessControl, exe 0x6CDCC0)', () => {
  describe('negative cases', () => {
    it('returns the rate untouched for a non-positive or non-finite step', () => {
      const rate = [1, 2, 3] as [number, number, number];
      expect(dampQuadPitchRoll(rate, [0, 0, 0, 1], 0)).toEqual(rate);
      expect(dampQuadPitchRoll(rate, [0, 0, 0, 1], Number.NaN)).toEqual(rate);
    });

    it('returns the rate untouched for a degenerate quaternion', () => {
      expect(dampQuadPitchRoll([1, 2, 3], [0, 0, 0, 0], 1)).toEqual([1, 2, 3]);
    });
  });

  describe('positive cases', () => {
    it('damps the object-space pitch rate by A/(1 + K_x*w^2)^dt and the roll rate by A/(1 + K_y*w^2)^dt, yaw untouched', () => {
      const damped = dampQuadPitchRoll([2, 0, 3], [0, 0, 0, 1], 1);
      expect(damped[0]).toBeCloseTo((2 * 0.995) / (1 + 0.5 * 2 * 2), 9);
      expect(damped[1]).toBeCloseTo(0, 9);
      expect(damped[2]).toBeCloseTo(3, 9);
    });

    it('scales with the native frame time (0.02/0.8333 frames per 60 Hz step)', () => {
      const damped = dampQuadPitchRoll([2, 0, 0], [0, 0, 0, 1], 50 / 60);
      expect(damped[0]).toBeCloseTo(2 * Math.pow(0.995 / 3, 50 / 60), 9);
    });

    it('follows the body orientation: damping acts about the quad axes, not the world', () => {
      const half = Math.SQRT1_2;
      const turned = [0, 0, half, half] as [number, number, number, number];
      const damped = dampQuadPitchRoll([0, 2, 0], turned, 1);
      expect(damped[0]).toBeCloseTo(0, 6);
      expect(damped[1]).toBeCloseTo((2 * 0.995) / 3, 6);
      expect(damped[2]).toBeCloseTo(0, 6);
    });

    it('strengthens the pitch damping on the stoppie-timer frame (K_x 0.995, nose level)', () => {
      // Identity pose -> fwd.z = 0: the stoppie branch fires on the rear timers, the nose-down base scale does not.
      const damped = dampQuadPitchRoll([2, 0, 0], [0, 0, 0, 1], 1, dampingGround({ rearWheelCounts: [1, 1] }));
      expect(damped[0]).toBeCloseTo((2 * 0.995) / (1 + 0.995 * 2 * 2), 9);
      expect(damped[0]).toBeLessThan((2 * 0.995) / (1 + 0.5 * 2 * 2)); // harder than the grounded form
    });

    it('applies the wheelie-reduced base factor about the body axis when nose up', () => {
      // 30 deg about X: fwd.z = sin(30 deg) = 0.5, the right axis is unchanged, so the world rate is object-space.
      const pitch = Math.PI / 6;
      const rotation = [Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2)] as [number, number, number, number];
      const damped = dampQuadPitchRoll([2, 0, 0], rotation, 1, dampingGround({ forwardZ: 0.5, frontContacts: [false, false], rearContacts: [true, false] }));
      const base = 0.995 - Math.min(0.07, Math.abs(Math.sin(Math.PI / 4) - 0.5) * 0.25);
      expect(damped[0]).toBeCloseTo((2 * base) / (1 + 0.995 * 2 * 2), 9);
    });
  });
});

describe('quadPitchDampingFactors (CQuadBike::ProcessControl pitch branch, exe 0x6CDD21..0x6CDE28)', () => {
  describe('negative cases', () => {
    it('keeps the grounded 0.995/0.5 factors while the rear decay timers miss 1.0 (the 60 Hz tick never lands on it)', () => {
      // 4 native frames decaying by 50/60 per step, as the world steps the timers.
      const factors = quadPitchDampingFactors(dampingGround({ rearWheelCounts: [4 - 50 / 60, 3 - 50 / 60] }));
      expect(factors).toEqual({ base: 0.995, denominator: 0.5 });
    });

    it('treats empty per-axle samples as grounded instead of inventing an off-ground state', () => {
      const factors = quadPitchDampingFactors(
        dampingGround({ frontContacts: [], rearContacts: [], rearWheelCounts: [] }),
      );
      expect(factors).toEqual({ base: 0.995, denominator: 0.5 });
    });

    it('does not reduce the base for a nose-down wheelie state (fwd.z <= 0)', () => {
      const factors = quadPitchDampingFactors(
        dampingGround({ forwardZ: -0.1, frontContacts: [false, false], rearContacts: [true, false] }),
      );
      expect(factors).toEqual({ base: 0.995, denominator: 0.995 });
    });

    it('does not reduce the base while both rear wheels are off with the fronts (airborne)', () => {
      const factors = quadPitchDampingFactors(
        dampingGround({ forwardZ: 0.5, frontContacts: [false, false], rearContacts: [false, false] }),
      );
      expect(factors).toEqual({ base: 0.995, denominator: 0.995 });
    });

    it('ignores a non-finite handling wheelie angle instead of poisoning the factor', () => {
      const factors = quadPitchDampingFactors(
        dampingGround({
          forwardZ: 0.5,
          frontContacts: [false, false],
          rearContacts: [true, false],
          wheelieAngleSine: Number.NaN,
        }),
      );
      expect(factors).toEqual({ base: 0.995, denominator: 0.995 });
    });

    it('ignores a non-finite stoppie angle and keeps the grounded factors', () => {
      const factors = quadPitchDampingFactors(
        dampingGround({ forwardZ: -0.05, rearWheelCounts: [1, 1], stoppieAngleSine: Number.NaN }),
      );
      expect(factors).toEqual({ base: 0.995, denominator: 0.5 });
    });

    it('does not fire the stoppie branch for a single rear timer (both must sit on 1.0)', () => {
      const factors = quadPitchDampingFactors(dampingGround({ forwardZ: -0.05, rearWheelCounts: [1, 4] }));
      expect(factors).toEqual({ base: 0.995, denominator: 0.5 });
    });
  });

  describe('positive cases', () => {
    it('reduces the base by min(0.07, |wheelieAng - fwd.z| * 0.25) for a nose-up wheelie with a rear touching', () => {
      const factors = quadPitchDampingFactors(
        dampingGround({ forwardZ: 0.5, frontContacts: [false, false], rearContacts: [true, false] }),
      );
      expect(factors.base).toBeCloseTo(0.995 - (Math.sin(Math.PI / 4) - 0.5) * 0.25, 12);
      expect(factors.denominator).toBe(0.995);
    });

    it('caps the wheelie reduction at 0.07', () => {
      const factors = quadPitchDampingFactors(
        dampingGround({ forwardZ: 0.2, frontContacts: [false, false], rearContacts: [true, true] }),
      );
      expect(factors.base).toBeCloseTo(0.925, 12);
      expect(factors.denominator).toBe(0.995);
    });

    it('switches the denominator to 0.995 with the fronts off even without the reduction', () => {
      const factors = quadPitchDampingFactors(
        dampingGround({ forwardZ: 0.05, frontContacts: [false, false], rearContacts: [false, false] }),
      );
      expect(factors).toEqual({ base: 0.995, denominator: 0.995 });
    });

    it('scales the base by 0.995 * (0.9 + min(0.1, |stoppieAng - fwd.z| * 0.3)) on the stoppie timer hit, nose down', () => {
      // The QUADBIKE stoppie sine (sin(-35 deg) = -0.5736) caps the scale at 0.1 -> base 0.995.
      const factors = quadPitchDampingFactors(dampingGround({ forwardZ: -0.05, rearWheelCounts: [1, 1] }));
      const scale = Math.min(0.1, Math.abs(Math.sin((-35 * Math.PI) / 180) + 0.05) * 0.3);
      expect(factors.base).toBeCloseTo(0.995 * (0.9 + scale), 12);
      expect(factors.base).toBeCloseTo(0.995, 12); // the QUADBIKE angle always saturates the scale
      expect(factors.denominator).toBe(0.995);
    });

    it('applies the uncapped stoppie scale for an angle close to the pitch', () => {
      const factors = quadPitchDampingFactors(
        dampingGround({ forwardZ: -0.05, rearWheelCounts: [1, 1], stoppieAngleSine: -0.1 }),
      );
      expect(factors.base).toBeCloseTo(0.995 * (0.9 + 0.05 * 0.3), 12);
      expect(factors.denominator).toBe(0.995);
    });

    it('keeps the base and switches only the denominator on a stoppie timer hit with the nose level or up', () => {
      const factors = quadPitchDampingFactors(dampingGround({ forwardZ: 0, rearWheelCounts: [1, 1] }));
      expect(factors).toEqual({ base: 0.995, denominator: 0.995 });
    });
  });
});
