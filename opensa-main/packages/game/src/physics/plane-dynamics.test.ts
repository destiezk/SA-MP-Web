import { Matrix4 } from 'three';
import { describe, expect, it } from 'vitest';

import type { ColliderShape, ModelColliders } from '../interfaces/collider.interface';
import type { FlyingHandling, VehicleHandling } from '../interfaces/world-adapter.interface';

import { FRAMES_PER_SECOND } from '../vehicle/aircraft-visual-rules';
import { nativeGravityScale } from './heli-dynamics';
import { PlaneDynamics, type PlaneDynamicsOptions } from './plane-dynamics';
import { PhysicsWorld } from './physics-world';
import { initRapier } from './rapier';

const RUSTLER: FlyingHandling = {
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
const HUNTER: FlyingHandling = {
  ...RUSTLER,
  id: 'HUNTER',
  moveRes: 0.9985,
  thrust: 0.6,
  thrustFallOff: 0.85,
  turnRes: [0.992, 0.992, 0.996],
};
const STEP = 1 / 60;

async function setup(
  options: Partial<PlaneDynamicsOptions> = {},
  speed = 25,
): Promise<{ body: ReturnType<InstanceType<Awaited<ReturnType<typeof initRapier>>['World']>['createRigidBody']>; plane: PlaneDynamics; world: InstanceType<Awaited<ReturnType<typeof initRapier>>['World']> }> {
  const rapier = await initRapier();
  const world = new rapier.World({ x: 0, y: 0, z: -9.81 });
  const body = world.createRigidBody(
    rapier.RigidBodyDesc.dynamic().setTranslation(0, 0, 500).setLinvel(0, speed, 0).setLinearDamping(0).setAngularDamping(0),
  );
  world.createCollider(rapier.ColliderDesc.cuboid(5, 5, 1).setMass(5000), body);
  body.setGravityScale(nativeGravityScale(9.81), true);
  const plane = new PlaneDynamics(body, RUSTLER, {
    centreOfMass: [0, 0, 0],
    contactWheels: () => 0,
    dragMultiplier: 0.2,
    hunter: null,
    localPlayer: true,
    model: 476,
    steeringLock: 30,
    tailY: -5,
    ...options,
  });

  return { body, plane, world };
}

const run = (world: { step: () => void }, plane: PlaneDynamics, seconds: number): void => {
  for (let i = 0; i < seconds * 60; i += 1) {
    plane.step(STEP);
    world.step();
  }
};

/** right.z of a Rapier quaternion (the D gate's bank reading: + = banked left, - = banked right). */
const rightZOf = (q: { x: number; y: number; z: number; w: number }): number => 2 * (q.x * q.z - q.w * q.y);
/** Spawn the airborne plane banked to right.z = +0.4 (23.5° left) flying +Y at 33 m/s. */
const banked = async (): Promise<ReturnType<typeof setup>> => {
  const h = await setup();
  const a = -Math.asin(0.4);
  h.body.setRotation({ x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) }, true);
  h.body.setLinvel({ x: 0, y: 33, z: 0 }, true);
  h.plane.setPilot(true);

  return h;
};

describe('PlaneDynamics', () => {
  describe('negative cases', () => {
    it('never leaves a banked plane frozen — the bank moves even with neutral input', async () => {
      // The D-gate freeze regression (run20): the gate sampled a post-stall plane and read a
      // bit-frozen 0.3988 bank. In a flying state the rollStab alone self-levels (the browser
      // probe, run21: the live bank answered 0.0003 -> -0.163 under one 500 ms jab).
      const { body, plane, world } = await banked();
      plane.setControls({ accel: 1, pitch: 0, roll: 0, rudder: 0 });
      const start = rightZOf(body.rotation());
      expect(start).toBeGreaterThan(0.35);
      run(world, plane, 1);
      expect(Math.abs(rightZOf(body.rotation()) - start)).toBeGreaterThan(0.02);
    });

    it('banks deeper when the stick holds away from level (the roll sign)', async () => {
      // KeyA banks LEFT: from a banked-left plane (right.z > 0) it must deepen the bank, never
      // level it — a flipped roll input sign would sweep right.z toward 0 instead.
      const { body, plane, world } = await banked();
      plane.setControls({ accel: 1, pitch: 0, roll: -1, rudder: 0 });
      expect(rightZOf(body.rotation())).toBeGreaterThan(0.35);
      run(world, plane, 1);
      expect(rightZOf(body.rotation())).toBeGreaterThan(0.55);
    });
    it('leaves an unpiloted plane to Rapier alone', async () => {
      const { body, plane, world } = await setup();
      run(world, plane, 0.5);
      expect(plane.snapshot().flightModel).toBe('off');
      expect(body.linvel().y).toBeCloseTo(25, 3);
    });

    it('rejects the gear toggle on the ground and for a plane without a retractable gear', async () => {
      const grounded = await setup({ contactWheels: () => 2 });
      grounded.plane.setPilot(true);
      expect(grounded.plane.pressGear()).toBe(false);
      const fixed = await setup();
      const noGear = new PlaneDynamics(fixed.body, { ...RUSTLER, gearUpR: 1 }, {
        centreOfMass: [0, 0, 0],
        contactWheels: () => 0,
        dragMultiplier: 0.2,
        hunter: null,
        localPlayer: true,
        model: 460,
        steeringLock: 30,
        tailY: -5,
      });
      expect(noGear.pressGear()).toBe(false);
    });

    it('keeps a non-local Hydra on the plane model even with the nozzle down', async () => {
      const { plane, world } = await setup({ hunter: HUNTER, localPlayer: false, model: 520 });
      plane.setPilot(true);
      plane.setNozzleAxis(1, 130);
      run(world, plane, 0.1);
      expect(plane.nozzle()).toBeGreaterThanOrEqual(3000);
      expect(plane.snapshot().flightModel).toBe(3);
    });

    it('drops the stick on pilot exit and ignores the nozzle axis without a Hunter row', async () => {
      const { plane } = await setup();
      plane.setPilot(true);
      plane.setControls({ accel: 1, pitch: 1, roll: 1, rudder: 1 });
      plane.setNozzleAxis(1, 10);
      expect(plane.nozzle()).toBe(0);
      plane.setPilot(false);
      plane.step(STEP);
      expect(plane.snapshot().pilot).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('levels a 0.4 bank within 2 s of held roll toward level (the D re-level)', async () => {
      // KeyD banks RIGHT: held from a banked-left plane it crosses the level band inside 120 steps
      // at 33 m/s (the gate's 8x300 ms re-level loop + 500 ms jab budget).
      const { body, plane, world } = await banked();
      plane.setControls({ accel: 1, pitch: 0, roll: 1, rudder: 0 });
      expect(rightZOf(body.rotation())).toBeGreaterThan(0.35);
      let steps = 0;
      for (; steps < 120; steps += 1) {
        plane.step(STEP);
        world.step();
        if (Math.abs(rightZOf(body.rotation())) < 0.05) break;
      }
      expect(steps).toBeLessThan(120);
      expect(Math.abs(rightZOf(body.rotation()))).toBeLessThan(0.05);
    });

    it('speeds up under full throttle', async () => {
      const { body, plane, world } = await setup({}, 15);
      plane.setPilot(true);
      plane.setControls({ accel: 1, pitch: 0, roll: 0, rudder: 0 });
      run(world, plane, 1);
      expect(plane.snapshot().flightModel).toBe(3);
      expect(body.linvel().y).toBeGreaterThan(17);
    });

    it('raises the nose with the stick back', async () => {
      const { body, plane, world } = await setup();
      plane.setPilot(true);
      plane.setControls({ accel: 0, pitch: 1, roll: 0, rudder: 0 });
      run(world, plane, 1);
      const q = body.rotation();
      // forward (model +Y) z component from the quaternion
      const forwardZ = 2 * (q.y * q.z + q.w * q.x);
      expect(forwardZ).toBeGreaterThan(0.05);
    });

    it('banks right with roll and yaws right with the rudder', async () => {
      const roll = await setup();
      roll.plane.setPilot(true);
      roll.plane.setControls({ accel: 0, pitch: 0, roll: 1, rudder: 0 });
      run(roll.world, roll.plane, 1);
      expect(roll.body.angvel().y).toBeGreaterThan(0);
      const yaw = await setup();
      yaw.plane.setPilot(true);
      yaw.plane.setControls({ accel: 0, pitch: 0, roll: 0, rudder: 1 });
      run(yaw.world, yaw.plane, 1);
      expect(yaw.body.angvel().z).toBeLessThan(0);
    });

    it('raises and lowers the gear over 50 frames each way and reports it in the snapshot', async () => {
      const { plane, world } = await setup();
      plane.setPilot(true);
      expect(plane.pressGear()).toBe(true);
      run(world, plane, 1.2);
      expect(plane.gearAngle()).toBe(1);
      expect(plane.pressGear()).toBe(true);
      expect(plane.gearAngle()).toBeLessThan(0);
      run(world, plane, 1.2);
      expect(plane.gearAngle()).toBe(0);
      expect(FRAMES_PER_SECOND).toBe(50);
    });

    it('switches a local Hydra to the helicopter model once the nozzle word reaches 3000', async () => {
      const { plane, world } = await setup({ hunter: HUNTER, model: 520 });
      plane.setPilot(true);
      run(world, plane, 0.1);
      expect(plane.snapshot().flightModel).toBe(3);
      plane.setNozzleAxis(1, 130); // 130 frames * 25 = 3250
      run(world, plane, 0.1);
      expect(plane.snapshot().flightModel).toBe(6);
    });

    it('steers the nose wheel against the rudder', async () => {
      const { plane, world } = await setup({}, 0);
      plane.setPilot(true);
      plane.setControls({ accel: 0, pitch: 0, roll: 0, rudder: 1 });
      run(world, plane, 0.1);
      expect(plane.snapshot().steer).toBeLessThan(0);
    });
  });
});

/** Flat-ground wheel harness (the plane-suspension.test.ts stance): the settled three-point Rustler
 *  coasting at 25 m/s must hold its heading with zero input — the take-off gate's divergent-yaw
 *  regression (proof.json step C: yaw doubling ~every 0.65 s, carving into the terminals). */
const GROUND: ModelColliders = {
  name: 'runway',
  shape: {
    boxes: [],
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    spheres: [],
    vertices: new Float32Array([-100, -100, 0, 100, -100, 0, 100, 100, 0, -100, 100, 0]),
  },
  transforms: [new Matrix4()],
};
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
const RUSTLER_WHEELS = [
  { connection: [-1.617, 1.165, -1.67] as [number, number, number], front: true, radius: 0.254 },
  { connection: [1.617, 1.165, -1.67] as [number, number, number], front: true, radius: 0.254 },
  { connection: [0, -5.151, -0.212] as [number, number, number], front: false, radius: 0.127 },
  { connection: [0, -5.151, -0.212] as [number, number, number], front: false, radius: 0.127 },
];
/** The 38 m/s case's strip: take-off covers > 190 m in 5 s, so ±100 m of trimesh runs out. */
const GROUND_LONG: ModelColliders = {
  name: 'runway-long',
  shape: {
    boxes: [],
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    spheres: [],
    vertices: new Float32Array([-1000, -1000, 0, 1000, -1000, 0, 1000, 1000, 0, -1000, 1000, 0]),
  },
  transforms: [new Matrix4()],
};
const RUSTLER_ROW: VehicleHandling = {
  brakeDecel: 8.5,
  centerOfMass: [0, 0, -0.1],
  dragMultiplier: 2,
  engineAccel: 22,
  flying: RUSTLER,
  mass: 5000,
  maxVelocity: 160,
  percentSubmerged: 75,
  steeringLock: 30,
  suspensionLowerLimit: -0.2,
  suspensionUpperLimit: 0.5,
  tractionMultiplier: 1,
  turnMass: 27083.3,
};
const ROLL_STEP = 1 / 60;

/** Signed yaw about world z from the [x, y, z, w] quaternion. */
const yawOf = (q: readonly number[]): number =>
  Math.atan2(2 * (q[3] * q[2] + q[0] * q[1]), 1 - 2 * (q[1] ** 2 + q[2] ** 2));

describe('PlaneDynamics ground roll', () => {
  it('keeps |yaw| < 0.05 rad rolling straight at 25 m/s with zero input over 5 s', async () => {
    const physics = new PhysicsWorld(await initRapier());
    physics.createStaticColliders([GROUND]);
    const { body, controller } = physics.createDynamicPlane(
      [0, 0, 1.95],
      0,
      RUSTLER_HULL,
      RUSTLER_ROW.mass,
      RUSTLER_WHEELS,
      [5.516, 5.645, 1.647],
      RUSTLER_ROW,
      476,
    );
    for (let i = 0; i < 300; i += 1) physics.step(ROLL_STEP);
    let grounded = 0;
    for (let i = 0; i < controller.numWheels(); i += 1) if (controller.wheelIsInContact(i)) grounded += 1;
    expect(grounded).toBeGreaterThanOrEqual(3);
    // The driver path holds throttle and releases the parking brake (drivePlane's setVehicleControls);
    // the coast mirrors that — the gate's step C scenario.
    physics.setPlaneControls(body, { accel: 1, pitch: 0, roll: 0, rudder: 0 }, true);
    physics.setVehicleControls(controller, RUSTLER_WHEELS, 0, 0, 0);
    physics.setLinvel(body, [0, 25, 0]);
    for (let i = 0; i < 300; i += 1) physics.step(ROLL_STEP);
    const pose = physics.readBody(body);
    expect(Math.hypot(...physics.getLinvel(body))).toBeGreaterThan(25); // still rolling, not spun out
    expect(Math.abs(yawOf(pose.quaternion))).toBeLessThan(0.05);
  });

  /** The 25 m/s case's harness with a longer strip and a higher pin: the gate's step C rolls past the
   *  lift≈weight skim band (the 2026-10-31 lift-engagement seam keeps the plane gear-borne to 28.5 m/s
   *  and departs above it), so the straight-roll invariant must hold through 38 m/s / 190 m of runway. */
  it('keeps |yaw| < 0.1 rad rolling straight through the 38 m/s take-off transition over 5 s', async () => {
    const physics = new PhysicsWorld(await initRapier());
    physics.createStaticColliders([GROUND_LONG]);
    const { body, controller } = physics.createDynamicPlane(
      [0, 0, 1.95],
      0,
      RUSTLER_HULL,
      RUSTLER_ROW.mass,
      RUSTLER_WHEELS,
      [5.516, 5.645, 1.647],
      RUSTLER_ROW,
      476,
    );
    for (let i = 0; i < 300; i += 1) physics.step(ROLL_STEP);
    let grounded = 0;
    for (let i = 0; i < controller.numWheels(); i += 1) if (controller.wheelIsInContact(i)) grounded += 1;
    expect(grounded).toBeGreaterThanOrEqual(3);
    physics.setPlaneControls(body, { accel: 1, pitch: 0, roll: 0, rudder: 0 }, true);
    physics.setVehicleControls(controller, RUSTLER_WHEELS, 0, 0, 0);
    physics.setLinvel(body, [0, 38, 0]);
    for (let i = 0; i < 300; i += 1) physics.step(ROLL_STEP);
    const pose = physics.readBody(body);
    expect(Math.hypot(...physics.getLinvel(body))).toBeGreaterThan(30); // still flying/rolling, not spun out
    expect(Math.abs(yawOf(pose.quaternion))).toBeLessThan(0.1);
  });
});
