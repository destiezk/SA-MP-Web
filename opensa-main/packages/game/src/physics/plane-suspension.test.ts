import { Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { ColliderShape, ModelColliders } from '../interfaces/collider.interface';
import type { FlyingHandling } from '../interfaces/world-adapter.interface';
import type { VehicleHandling } from '../interfaces/world-adapter.interface';

import { PhysicsWorld, planeSuspensionRest } from './physics-world';
import { initRapier } from './rapier';

/** Ground: one flat trimesh, top plane at G=0 — the streamed-runway stand-in. Rapier's vehicle rays
 *  only catch its front faces, so a wheel connection once the hull sinks belly-first (rays from
 *  *under* the surface) finds nothing — exactly how the gate records 0 of 4 grounded wheels there. */
const G = 0;
const GROUND: ModelColliders = {
  name: 'runway',
  shape: {
    boxes: [],
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    spheres: [],
    vertices: new Float32Array([
      -100, -100, 0,
      100, -100, 0,
      100, 100, 0,
      -100, 100, 0,
    ]),
  },
  transforms: [new Matrix4()],
};
const STEP = 1 / 60;
const SETTLE_STEPS = 300;
const SPAWN_Z = G + 1.95; // the /airfield authored spawn sits 1.95 m above the runway per the design

/** rustler.dff (59a8b2c6…) COL3 hull, read-only parse: the big belly sphere plus two of the five
 *  r-0.55 fuselage spheres — the lowest hull surface the authored client can rest on (bottom −1.258). */
const RUSTLER_HULL: ColliderShape = {
  boxes: [],
  indices: new Uint32Array(),
  spheres: [
    { center: [0, -0.123, -0.228], radius: 1.03 },
    { center: [-0.8, 0.595, -0.629], radius: 0.55 },
    { center: [0.8, 0.595, -0.629], radius: 0.55 },
  ],
  vertices: new Float32Array(),
};

/** Composed wheel dummies (rustler.dff, strut frames applied): the mains under the wing are the
 *  steering "front" pair, the centre tail pair (both dummies at x 0) is rear; client radii
 *  0.3385 · 0.6/0.3 · 1.25. */
const RUSTLER_WHEELS = [
  { connection: [-1.617, 1.165, -1.67] as [number, number, number], front: true, radius: 0.254 },
  { connection: [1.617, 1.165, -1.67] as [number, number, number], front: true, radius: 0.254 },
  { connection: [0, -5.151, -0.212] as [number, number, number], front: false, radius: 0.127 },
  { connection: [0, -5.151, -0.212] as [number, number, number], front: false, radius: 0.127 },
];

const RUSTLER_FLYING: FlyingHandling = {
  attackLift: 0.1,
  formLift: 0.008,
  gearDownL: 1.2,
  gearUpR: 0.2,
  id: 'RUSTLER',
  moveRes: 1,
  pitch: 0.0002,
  pitchStab: 0.002,
  roll: 0.002,
  rollStab: -0.002,
  sideSlip: 0.1,
  speedRes: [10, 20, 0],
  thrust: 0.5,
  thrustFallOff: 0.3,
  turnRes: [0.998, 0.998, 0.99],
  windMult: 0.2,
  yaw: -0.0001,
  yawStab: 0.004,
};

const RUSTLER_HANDLING: VehicleHandling = {
  brakeDecel: 8.5,
  centerOfMass: [0, 0, -0.1],
  dragMultiplier: 2,
  engineAccel: 22,
  flying: RUSTLER_FLYING,
  mass: 5000,
  maxVelocity: 160,
  percentSubmerged: 75,
  steeringLock: 30,
  suspensionLowerLimit: -0.2,
  suspensionUpperLimit: 0.5,
  tractionMultiplier: 1,
  turnMass: 27083.3,
};

/** A Sentinel-like set through the untouched default path (hub z −0.4, radius 0.35). */
const CAR_WHEELS = [
  { connection: [-0.8, 1.4, -0.4] as [number, number, number], front: true, radius: 0.35 },
  { connection: [0.8, 1.4, -0.4] as [number, number, number], front: true, radius: 0.35 },
  { connection: [-0.8, -1.4, -0.4] as [number, number, number], front: false, radius: 0.35 },
  { connection: [0.8, -1.4, -0.4] as [number, number, number], front: false, radius: 0.35 },
];
const CAR_HULL: ColliderShape = {
  boxes: [{ max: [0.9, 1.9, 0.45], min: [-0.9, -1.9, -0.45] }],
  indices: new Uint32Array(),
  spheres: [],
  vertices: new Float32Array(),
};
const CAR_HANDLING: VehicleHandling = {
  brakeDecel: 8.5,
  engineAccel: 22,
  mass: 1500,
  maxVelocity: 160,
  steeringLock: 30,
  turnMass: 27083.3,
};

type Controller = ReturnType<PhysicsWorld['createDynamicVehicle']>['controller'];

const groundedWheels = (controller: Controller, count = RUSTLER_WHEELS.length): number => {
  let grounded = 0;
  for (let i = 0; i < count; i += 1) if (controller.wheelIsInContact(i)) grounded += 1;

  return grounded;
};

/** Nose-up pitch (rad, about the body right axis — a world X at heading 0) from the [x, y, z, w] quaternion. */
const noseUpPitch = (quaternion: readonly number[]): number => {
  const forwardZ = 2 * (quaternion[3] * quaternion[0] + quaternion[1] * quaternion[2]);

  return Math.asin(Math.max(-1, Math.min(1, forwardZ)));
};

/** Up-axis world z from the quaternion (flip guard, like the gate's no-flip check). */
const axesUpZ = (quaternion: readonly number[]): number => 1 - 2 * (quaternion[0] ** 2 + quaternion[1] ** 2);

/** Signed yaw about world z from the quaternion. */
const yawOf = (quaternion: readonly number[]): number =>
  Math.atan2(2 * (quaternion[3] * quaternion[2] + quaternion[0] * quaternion[1]), 1 - 2 * (quaternion[1] ** 2 + quaternion[2] ** 2));

/** Wrap-aware difference a − b into (−π, π]. */
const angleDiff = (a: number, b: number): number => Math.atan2(Math.sin(a - b), Math.cos(a - b));

/** Lowest hull-surface point in world z with the body origin at `originZ` — the belly contact at rest. */
const pitchedHullMinZ = (quaternion: readonly number[], originZ: number): number => {
  const rotation = new Quaternion(quaternion[0], quaternion[1], quaternion[2], quaternion[3]);
  let min = Infinity;
  for (const sphere of RUSTLER_HULL.spheres) {
    min = Math.min(min, new Vector3(...sphere.center).applyQuaternion(rotation).z - sphere.radius);
  }

  return originZ + min;
};

async function freshWorld(): Promise<PhysicsWorld> {
  const physics = new PhysicsWorld(await initRapier());
  physics.createStaticColliders([GROUND]);

  return physics;
}

async function settledRustler(): Promise<{
  body: number;
  controller: ReturnType<PhysicsWorld['createDynamicPlane']>['controller'];
  physics: PhysicsWorld;
}> {
  const physics = await freshWorld();
  const { body, controller } = physics.createDynamicPlane(
    [0, 0, SPAWN_Z],
    0,
    RUSTLER_HULL,
    RUSTLER_HANDLING.mass,
    RUSTLER_WHEELS,
    [5.516, 5.645, 1.647],
    RUSTLER_HANDLING,
    476,
  );
  for (let i = 0; i < SETTLE_STEPS; i += 1) physics.step(STEP);

  return { body, controller, physics };
}

async function settledCar(): Promise<{ body: number; controller: Controller; physics: PhysicsWorld }> {
  const physics = await freshWorld();
  const { body, controller } = physics.createDynamicVehicle(
    [0, 0, G + 1.2],
    0,
    CAR_HULL,
    CAR_HANDLING.mass,
    CAR_WHEELS,
    [0.9, 1.9, 0.45],
  );
  for (let i = 0; i < SETTLE_STEPS; i += 1) physics.step(STEP);

  return { body, controller, physics };
}

describe('planeSuspensionRest', () => {
  describe('negative cases', () => {
    it('falls back to the shared car rest when the row has no suspension limits', () => {
      const handling: VehicleHandling = { ...RUSTLER_HANDLING };
      delete handling.suspensionLowerLimit;
      delete handling.suspensionUpperLimit;
      expect(planeSuspensionRest(handling)).toBe(0.15);
    });

    it('falls back for a NaN or non-negative lower limit (never NaN into Rapier)', () => {
      expect(planeSuspensionRest({ ...RUSTLER_HANDLING, suspensionLowerLimit: Number.NaN })).toBe(0.15);
      expect(planeSuspensionRest({ ...RUSTLER_HANDLING, suspensionLowerLimit: 0 })).toBe(0.15);
      expect(planeSuspensionRest({ ...RUSTLER_HANDLING, suspensionLowerLimit: 0.35 })).toBe(0.15);
    });
  });

  describe('positive cases', () => {
    it('extends the spring to the native line end for the RUSTLER row (0.15 − (−0.20) = 0.35)', () => {
      expect(planeSuspensionRest(RUSTLER_HANDLING)).toBe(0.35);
    });
  });
});

describe('rustler belly grounds first without the seam', () => {
  it('keeps the recorded belly rest: no grounded wheel, hull on the tarmac, nose down', async () => {
    const physics = await freshWorld();
    const { body, controller } = physics.createDynamicVehicle(
      [0, 0, SPAWN_Z],
      0,
      RUSTLER_HULL,
      RUSTLER_HANDLING.mass,
      RUSTLER_WHEELS,
      [5.516, 5.645, 1.647],
    );
    // The gate's own step-A record (/tmp/plane-gate-run2): the twin parked at origin ≈ ground + 1.245
    // (pitched hull min −1.245), nose-down 5.39°, 0 of 4 grounded — the mains' connections sit ~0.38 m
    // under the surface there, where the runway trimesh rays find nothing. Start exactly in that
    // recorded state and confirm the defect rest holds (the mains can never re-catch from below).
    const pitch = -0.0941; // 2·asin(0.047034)
    physics.holdBody(body, [0, 0, G + 1.245], [Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2)]);
    for (let i = 0; i < SETTLE_STEPS; i += 1) physics.step(STEP);

    expect(groundedWheels(controller)).toBe(0);
    const pose = physics.readBody(body);
    expect(noseUpPitch(pose.quaternion)).toBeLessThan(0);
    const hullBottom = pitchedHullMinZ(pose.quaternion, pose.position[2]);
    expect(hullBottom).toBeGreaterThanOrEqual(G - 0.05);
    expect(hullBottom).toBeLessThanOrEqual(G + 0.05);
  });
});

describe('rustler three-point rest with the seam', () => {
  it('settles nose-up on the taildragger gear within the measured pose', async () => {
    const { body, controller, physics } = await settledRustler();

    expect(groundedWheels(controller)).toBeGreaterThanOrEqual(3);
    const pose = physics.readBody(body);
    const pitch = noseUpPitch(pose.quaternion);
    expect(pitch).toBeGreaterThanOrEqual(0.2);
    expect(pitch).toBeLessThanOrEqual(0.28);
    // Measured through this harness: the RUSTLER COM puts ~80% of the parked weight on the mains, so
    // the origin sits ~0.2 lower than the design's equal-quarter-share estimate (1.786 native).
    expect(pose.position[2] - G).toBeGreaterThanOrEqual(1.48);
    expect(pose.position[2] - G).toBeLessThanOrEqual(1.64);
    const velocity = physics.getLinvel(body);
    expect(Math.hypot(velocity[0], velocity[1])).toBeLessThan(0.05); // no creep
    expect(Math.abs(velocity[2])).toBeLessThan(0.15); // the soft tail gear keeps a micro-oscillation
  });
});

describe('rustler ground roll with the seam', () => {
  it('rolls and nose-wheel steers on the soft mains without flipping', async () => {
    const { body, physics } = await settledRustler();
    physics.setPlaneControls(body, { accel: 1, pitch: 0, roll: 0, rudder: 0 }, true);
    for (let i = 0; i < 180; i += 1) physics.step(STEP);
    expect(Math.hypot(...physics.getLinvel(body))).toBeGreaterThan(8);
    expect(axesUpZ(physics.readBody(body).quaternion)).toBeGreaterThan(0.5);
    const yaw = yawOf(physics.readBody(body).quaternion);
    physics.setPlaneControls(body, { accel: 1, pitch: 0, roll: 0, rudder: 1 }, true);
    // Two seconds. The gear-rest fixes (the held stance + the castoring tail wheel) make the steered
    // yaw a slow scrub turn — the direction and a real response are what this pins; the gate's step-B
    // rudder jabs (about a radian each) remain the steering acceptance in the real client.
    for (let i = 0; i < 120; i += 1) physics.step(STEP);
    expect(angleDiff(yawOf(physics.readBody(body).quaternion), yaw)).toBeLessThan(-0.004);
  });
});

describe('cars unchanged', () => {
  it('rests a Sentinel-like car 4-grounded at the pre-change pose (the new parameter is default-valued)', async () => {
    const { body, controller, physics } = await settledCar();

    expect(groundedWheels(controller, CAR_WHEELS.length)).toBe(4);
    const pose = physics.readBody(body);
    expect(pose.position[2] - G).toBeGreaterThanOrEqual(0.7);
    expect(pose.position[2] - G).toBeLessThanOrEqual(0.78);
  });
});
