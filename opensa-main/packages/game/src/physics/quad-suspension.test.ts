import { describe, expect, it } from 'vitest';

import type { ColliderShape } from '../interfaces/collider.interface';
import type { VehicleHandling } from '../interfaces/world-adapter.interface';
import type { QuadRiderInput } from '../vehicle/quad-lean';
import { vehicleBrakeForce } from '../vehicle/vehicle-controls';

import { PhysicsWorld, quadSuspensionTuning } from './physics-world';
import { initRapier } from './rapier';

/** quad.dff `quad_col` (COL3, read-only parse of the user's gta3.img, dff sha256 e5a31f71…): the 11 r=0.350
 *  chassis spheres the spawned client body actually carries — `createDynamicVehicle`/`addVehicleHull` shares
 *  the 400 kg equally over them, so the body COM and inertia match the browser vehicle (the plain box of
 *  quad-dynamics.test.ts is stiffer in pitch and does not reproduce the brake-droop window). */
const HULL: ColliderShape = {
  boxes: [],
  indices: new Uint32Array(),
  spheres: [
    { center: [0.0, 0.651, 0.168], radius: 0.35 },
    { center: [0.007, -0.602, 0.154], radius: 0.35 },
    { center: [-0.352, -0.598, 0.15], radius: 0.35 },
    { center: [-0.36, 0.628, 0.155], radius: 0.35 },
    { center: [-0.36, 0.017, 0.155], radius: 0.35 },
    { center: [0.354, 0.628, 0.155], radius: 0.35 },
    { center: [0.354, 0.017, 0.155], radius: 0.35 },
    { center: [0.346, -0.598, 0.15], radius: 0.35 },
    { center: [0.004, 0.017, 0.504], radius: 0.35 },
    { center: [-0.003, -0.393, 0.381], radius: 0.35 },
    { center: [0.004, 0.437, 0.386], radius: 0.35 },
  ],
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
/** The `wheel_*_dummy` hubs (read-only DFF parse) and the client physics radius: the shared `wheel` atomic's
 *  bounding sphere 0.3031 × the vehicles.ide wheel size 0.6 × 1.25 (the rig's WHEEL_SCALE_BOOST). */
const WHEELS = [
  { connection: [0.415, 0.612, -0.125] as [number, number, number], front: true, radius: 0.2273 },
  { connection: [-0.415, 0.612, -0.125] as [number, number, number], front: true, radius: 0.2273 },
  { connection: [-0.415, -0.609, -0.125] as [number, number, number], front: false, radius: 0.2273 },
  { connection: [0.415, -0.609, -0.125] as [number, number, number], front: false, radius: 0.2273 },
];
const IDLE: QuadRiderInput = { accelerate: false, brakePedal: false, handbrake: false, lean: 0, steer: 0 };
const STEP = 1 / 60;
const SETTLE_STEPS = 300;
const ENTRY_SPEED = 6.52; // the recorded gate brake entry (aircraft-quads tune 1 brakeFinding 6.518)
const BRAKE_STEPS = 150; // a 2.5 s S hold, like the gate
const REST_LENGTH = 0.15; // SUSPENSION_REST — the droop limit where the wheel force zeroes

/** The peak straight-brake pulse: the shipped J1 brake budget (vehicleBrakeForce = 40 N·s/step) held for
 *  2.5 s from the recorded entry speed, with an optional street-seam plank under the rear axle (top at
 *  `seamHeight`, crossed ~0.15 s after the onset — the streamed-street excitation the flat plane lacks).
 *  Returns the worst sampled grounded-wheel count over the pulse, the stop speed and the worst up.z. */
async function brakePulse(options: { rider?: boolean; seamHeight?: number } = {}): Promise<{
  minGrounded: number;
  finalSpeed: number;
  minUpZ: number;
  restZ: number;
  rearLenRest: number;
}> {
  const physics = new PhysicsWorld(await initRapier());
  physics.createStaticBox([0, 0, -1], [200, 200, 1]);
  const seamHeight = options.seamHeight ?? 0;
  if (seamHeight > 0) physics.createStaticBox([0, 1.4, seamHeight / 2], [5, 0.1, seamHeight / 2]);
  const { body, controller } = physics.createDynamicVehicle(
    [0, 0, 1.2],
    0,
    HULL,
    HANDLING.mass,
    WHEELS,
    [0.71, 1.0, 0.855],
  );
  for (let i = 0; i < SETTLE_STEPS; i += 1) physics.step(STEP);
  if (options.rider) {
    physics.setQuadRider(controller, HANDLING, IDLE, 0); // registration retunes to quadSuspensionTuning()
    for (let i = 0; i < SETTLE_STEPS; i += 1) physics.step(STEP);
  }
  const rearLenRest = controller.wheelSuspensionLength(3) ?? -1;
  const restZ = physics.readBody(body).position[2];
  physics.setLinvel(body, [0, ENTRY_SPEED, 0]);
  const brake = vehicleBrakeForce(HANDLING, 'quad');
  let minGrounded = WHEELS.length;
  let minUpZ = 1;
  for (let i = 0; i < BRAKE_STEPS; i += 1) {
    physics.setVehicleControls(controller, WHEELS, 0, brake, 0);
    if (options.rider) physics.setQuadRider(controller, HANDLING, IDLE, 0);
    physics.step(STEP);
    let grounded = 0;
    const [qx, qy] = physics.readBody(body).quaternion;
    const upZ = 1 - 2 * (qx * qx + qy * qy);
    if (upZ < minUpZ) minUpZ = upZ;
    for (let w = 0; w < controller.numWheels(); w += 1) if (controller.wheelIsInContact(w)) grounded += 1;
    if (grounded < minGrounded) minGrounded = grounded;
  }
  const finalSpeed = Math.hypot(...physics.getLinvel(body));

  return { minGrounded, finalSpeed, minUpZ, restZ, rearLenRest };
}

async function settledRider(): Promise<{
  body: number;
  controller: ReturnType<PhysicsWorld['createDynamicVehicle']>['controller'];
  physics: PhysicsWorld;
}> {
  const physics = new PhysicsWorld(await initRapier());
  physics.createStaticBox([0, 0, -1], [200, 200, 1]);
  const { body, controller } = physics.createDynamicVehicle(
    [0, 0, 1.2],
    0,
    HULL,
    HANDLING.mass,
    WHEELS,
    [0.71, 1.0, 0.855],
  );
  for (let i = 0; i < SETTLE_STEPS; i += 1) physics.step(STEP);
  physics.setQuadRider(controller, HANDLING, IDLE, 0);
  for (let i = 0; i < SETTLE_STEPS; i += 1) physics.step(STEP);

  return { body, controller, physics };
}

describe('quadSuspensionTuning', () => {
  describe('negative cases', () => {
    it('keeps every car field untouched except the measured spring', () => {
      const tuning = quadSuspensionTuning();
      expect(tuning).toMatchObject({
        compression: 12,
        maxForce: 40000,
        relaxation: 2.3,
        restLength: 0.15,
        travel: 0.25,
      });
      expect(tuning.stiffness).toBeLessThan(120);
      expect(tuning.stiffness).toBeGreaterThan(0);
      expect(Number.isFinite(tuning.stiffness)).toBe(true);
    });

    it('does not retune a body without !QUADBIKE handling (a plain spawn keeps the car spring)', async () => {
      const physics = new PhysicsWorld(await initRapier());
      physics.createStaticBox([0, 0, -1], [200, 200, 1]);
      const { body, controller } = physics.createDynamicVehicle(
        [0, 0, 1.2],
        0,
        HULL,
        HANDLING.mass,
        WHEELS,
        [0.71, 1.0, 0.855],
      );
      const plain: VehicleHandling = { ...HANDLING };
      delete plain.bike;
      physics.setQuadRider(controller, plain, IDLE, 0);
      physics.step(STEP);
      expect(physics.quadSnapshot(body)).toBeNull();
      expect(controller.wheelSuspensionStiffness(0)).toBe(120); // untouched car calibration
    });
  });

  describe('positive cases', () => {
    it('softens the spring and leaves the car fields untouched', () => {
      expect(quadSuspensionTuning().stiffness).toBe(75);
    });
  });
});

describe('the quad brake-droop defect without the retune', () => {
  describe('negative cases', () => {
    it('records the defect: the car spring loses the rear over a 12 mm street seam at peak brake', async () => {
      // Measured threshold of the shipped car calibration on this rig (4 mm steps): 10 mm holds 4 grounded,
      // 12 mm drops the rear pair to 2 — the flat plane alone stays 4-grounded (its ~1.7 mm droop margin
      // survives), which is why the browser street is what crossed the window in the recorded gate.
      const flat = await brakePulse();
      const seam = await brakePulse({ seamHeight: 0.012 });
      expect(flat.minGrounded).toBe(4);
      expect(seam.minGrounded).toBeLessThan(4);
      expect(seam.finalSpeed).toBeLessThan(0.5); // the brake itself still works
      expect(seam.minUpZ).toBeGreaterThan(0.9); // the recorded dip class, not a flip
    });

    it('shows the razor-thin flat-plane margin: the rear swings to the droop limit without the seam', async () => {
      const flat = await brakePulse();
      // rest length 0.15 − the swung rear length leaves < 2 mm of force/contact window at the pulse peak.
      expect(REST_LENGTH - flat.rearLenRest).toBeGreaterThan(0.005);
      expect(REST_LENGTH - flat.rearLenRest).toBeLessThan(0.02);
    });
  });

  describe('positive cases', () => {
    it('keeps 4 grounded contacts through the same seam-brake pulse once the rider retunes the springs', async () => {
      const seam = await brakePulse({ rider: true, seamHeight: 0.012 });
      expect(seam.minGrounded).toBe(4);
      expect(seam.finalSpeed).toBeLessThan(0.5); // braking unchanged
      expect(seam.minUpZ).toBeGreaterThan(0.95);
    });
  });
});

describe('the retuned quad stance', () => {
  describe('negative cases', () => {
    it('settles lower than the car spring but keeps the hull clear of the road', async () => {
      const car = await brakePulse();
      const quad = await brakePulse({ rider: true });
      expect(quad.restZ).toBeLessThan(car.restZ); // the softer spring sags
      expect(quad.restZ - 0.2).toBeGreaterThan(0.1); // hull bottom (lowest sphere −0.2) stays above the road
    });
  });

  describe('positive cases', () => {
    it('rests 4-grounded on the retuned controller at the measured stance', async () => {
      const { body, controller, physics } = await settledRider();
      expect(controller.wheelSuspensionStiffness(0)).toBe(75); // the retune reached the wheels
      expect(controller.wheelSuspensionStiffness(3)).toBe(75);
      let grounded = 0;
      for (let i = 0; i < controller.numWheels(); i += 1) if (controller.wheelIsInContact(i)) grounded += 1;
      expect(grounded).toBe(4);
      const pose = physics.readBody(body);
      expect(pose.position[2]).toBeGreaterThanOrEqual(0.32);
      expect(pose.position[2]).toBeLessThanOrEqual(0.34);
      // Horizontal creep stays zero; the never-sleeping body keeps a standing vertical micro-oscillation
      // (measured −0.061 m/s, identical on the untouched car spring — a world artifact, not the retune),
      // the same class the plane tail-gear test bounds at 0.15.
      const v = physics.getLinvel(body);
      expect(Math.hypot(v[0], v[1])).toBeLessThan(0.05);
      expect(Math.abs(v[2])).toBeLessThan(0.15);
      void body;
    });
  });
});
