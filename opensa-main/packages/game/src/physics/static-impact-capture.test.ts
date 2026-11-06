import { Matrix4 } from 'three';
import { describe, expect, it } from 'vitest';

import { evaluateNativeStaticImpact } from '../vehicle/native-static-impact-policy';
import { ColliderSurfaces } from './collider-surfaces';
import { PhysicsWorld } from './physics-world';
import { initRapier } from './rapier';
import { PRESS_LINGER_MS, type StaticImpactBatch, StaticImpactCapture } from './static-impact-capture';

async function fixture(
  options: {
    building?: boolean;
    obstacle?: 'dynamic' | 'fixed' | 'kinematic';
    piece?: null | number;
    wallFirst?: boolean;
  } = {},
) {
  const rapier = await initRapier();
  const world = new rapier.World({ x: 0, y: 0, z: 0 });
  world.timestep = 1 / 60;
  const surfaces = new ColliderSurfaces();
  const capture = new StaticImpactCapture(world, surfaces, rapier, () => true);
  const makeWall = () => {
    const desc =
      options.obstacle === 'dynamic'
        ? rapier.RigidBodyDesc.dynamic()
        : options.obstacle === 'kinematic'
          ? rapier.RigidBodyDesc.kinematicPositionBased()
          : rapier.RigidBodyDesc.fixed();
    const wall = world.createRigidBody(desc.setTranslation(3, 0, 0));
    world.createCollider(rapier.ColliderDesc.cuboid(0.1, 4, 4).setFriction(0), wall);

    return wall;
  };
  const first = options.wallFirst ? makeWall() : null;
  const chassis = world.createRigidBody(
    rapier.RigidBodyDesc.dynamic()
      .setTranslation(2.4, 0, 0)
      .setLinvel(8, 0, 0)
      .setCanSleep(false)
      .setLinearDamping(0.1)
      .setAngularDamping(2),
  );
  const collider = world.createCollider(rapier.ColliderDesc.ball(0.5).setMass(1400).setFriction(0), chassis);
  chassis.recomputeMassPropertiesFromColliders();
  surfaces.primitive(collider.handle, 'sphere', 0, {
    material: 0,
    piece: options.piece === undefined ? 0 : options.piece,
  });
  const wall = first ?? makeWall();
  if (options.building !== false) capture.buildings.add(wall.handle);
  const batches: StaticImpactBatch[] = [];
  let generation = 3;
  capture.callbacks = {
    apply: (batch) => batches.push(batch),
    select: () => ({ body: chassis.handle, ownershipGeneration: generation }),
  };

  return {
    batches,
    capture,
    chassis,
    collider,
    retire: () => {
      generation += 1;
    },
    wall,
    world,
  };
}

function step(f: Awaited<ReturnType<typeof fixture>>) {
  const motion = f.capture.beforeStep(f.world.timestep);
  f.world.step();
  f.capture.afterStep(motion);

  return motion;
}

describe('static driver impact capture', () => {
  describe('negative cases', () => {
    it.each(['dynamic', 'kinematic'] as const)(
      'refuses a motionless %s obstacle without deriving authority from speed',
      async (obstacle) => {
        const f = await fixture({ obstacle });
        try {
          step(f);
          expect(f.batches).toEqual([]);
        } finally {
          f.world.free();
        }
      },
    );

    it.each([null, 13, 14, 15, 16])('refuses unknown or wheel chassis piece %s', async (piece) => {
      const f = await fixture({ piece });
      try {
        step(f);
        expect(f.batches).toEqual([]);
      } finally {
        f.world.free();
      }
    });

    it('does not assign native building identity to unknown fixed geometry', async () => {
      const f = await fixture({ building: false });
      try {
        step(f);
        expect(f.batches).toEqual([]);
      } finally {
        f.world.free();
      }
    });

    it('rejects a whole batch when known and unknown fixed contacts coexist', async () => {
      const f = await fixture();
      try {
        const rapier = await initRapier();
        const unknown = f.world.createRigidBody(rapier.RigidBodyDesc.fixed().setTranslation(3, 0, 0));
        f.world.createCollider(rapier.ColliderDesc.cuboid(0.1, 4, 4), unknown);
        step(f);
        expect(f.batches).toEqual([]);
      } finally {
        f.world.free();
      }
    });

    it.each(['dynamic', 'kinematic'] as const)(
      'refuses the batch when an unregistered %s body touches alongside a registered vehicle copy',
      async (unregisteredKind) => {
        const f = await fixture({ obstacle: 'kinematic' });
        try {
          f.capture.vehicles.add(f.wall.handle);
          const rapier = await initRapier();
          const desc =
            unregisteredKind === 'dynamic'
              ? rapier.RigidBodyDesc.dynamic()
              : rapier.RigidBodyDesc.kinematicPositionBased();
          const stranger = f.world.createRigidBody(desc.setTranslation(3, 0, 0));
          f.world.createCollider(rapier.ColliderDesc.cuboid(0.1, 4, 4), stranger);
          step(f);
          expect(f.batches).toEqual([]);
        } finally {
          f.world.free();
        }
      },
    );

    it('rejects queued user force and torque instead of mistaking an outer velocity for solver motion', async () => {
      const f = await fixture();
      try {
        f.chassis.addForce({ x: 840000, y: 0, z: 0 }, true);
        expect(f.capture.beforeStep(1 / 60)).toBeNull();
        f.chassis.resetForces(true);
        f.chassis.addTorque({ x: 0, y: 0, z: 100 }, true);
        expect(f.capture.beforeStep(1 / 60)).toBeNull();
      } finally {
        f.world.free();
      }
    });

    it('records no press when the owner merely rests against a registered vehicle copy', async () => {
      const physics = new PhysicsWorld(await initRapier());
      try {
        const shape = {
          boxes: [{ max: [2, 4, 4] as [number, number, number], min: [-2, -4, -4] as [number, number, number] }],
          indices: new Uint32Array(),
          spheres: [],
          vertices: new Float32Array(),
        };
        const copy = physics.createKinematicVehicleCollider(shape, [4.9, 0, 0], [0, 0, 0, 1]);
        physics.setBodyEnabled(copy!, true);
        // The sphere's leading edge overlaps the copy's face: real contact, zero inward velocity.
        const chassis = physics.createDynamicVehicle(
          [2.5, 0, 0],
          0,
          {
            boxes: [],
            indices: new Uint32Array(),
            spheres: [{ center: [0, 0, 0], radius: 0.5, surface: { material: 0, piece: 0 } }],
            vertices: new Float32Array(),
          },
          1400,
          [],
          [0.5, 0.5, 0.5],
        );
        physics.captureStaticDriverImpacts({
          apply: () => undefined,
          select: () => ({ body: chassis.body, ownershipGeneration: 0 }),
        });
        physics.step(1 / 60);
        expect(physics.vehiclePressOf(copy!)).toBeNull();
      } finally {
        physics.dispose();
      }
    });

    it('drops a batch whose owner changed between capture and application', async () => {
      const f = await fixture();
      try {
        const motion = f.capture.beforeStep(1 / 60);
        f.world.step();
        f.retire();
        f.capture.afterStep(motion);
        expect(f.batches).toEqual([]);
      } finally {
        f.world.free();
      }
    });

    it('refuses additional CCD subdivision and joints', async () => {
      const f = await fixture();
      try {
        f.world.maxCcdSubsteps = 2;
        expect(f.capture.beforeStep(1 / 60)).toBeNull();
        f.world.maxCcdSubsteps = 1;
        const rapier = await initRapier();
        f.world.createImpulseJoint(
          rapier.JointData.fixed(
            { x: 0, y: 0, z: 0 },
            { w: 1, x: 0, y: 0, z: 0 },
            { x: 0, y: 0, z: 0 },
            { w: 1, x: 0, y: 0, z: 0 },
          ),
          f.chassis,
          f.wall,
          true,
        );
        expect(f.capture.beforeStep(1 / 60)).toBeNull();
      } finally {
        f.world.free();
      }
    });
  });

  describe('positive cases', () => {
    it.each([false, true])(
      'copies matched world contacts and correct incoming normal with wallFirst=%s',
      async (wallFirst) => {
        const f = await fixture({ wallFirst });
        try {
          const motion = step(f)!;
          expect(f.batches).toHaveLength(1);
          const batch = f.batches[0];
          expect(batch.motionPhase).toBe('first-substep-before-warmstart');
          expect(batch.contacts[0].normalIntoBody[0]).toBeCloseTo(-1, 5);
          expect(batch.contacts[0].point[0]).toBeCloseTo(2.9, 3);
          expect(motion.linearVelocity[0]).toBe(8);
          expect(Math.abs(f.chassis.linvel().x)).toBeLessThan(1);
          const result = evaluateNativeStaticImpact(
            {
              authoredChassis: true,
              body: f.chassis.handle,
              canBeDamaged: true,
              collisionProof: false,
              externallyDriven: false,
              handling: { centerOfMass: [0, 0, 0], collisionDamageMultiplier: 0.6, mass: 1400, turnMass: 3400 },
              nativeBranch: 'ordinary-player-automobile',
              ownershipGeneration: 3,
              role: 'driver',
              wrecked: false,
            },
            motion,
            batch.contacts,
            1000,
          )!;
          expect(result.intensity).toBeCloseTo(235.2, 4);
          expect(result.healthAfter).toBeCloseTo(945.52, 4);
          // Numbers survive the next borrowed-manifold callback and world step.
          const saved = structuredClone(batch);
          f.world.step();
          expect(batch).toEqual(saved);
        } finally {
          f.world.free();
        }
      },
    );

    it('derives gravity for the first substep without pre-applying post-solve damping', async () => {
      const f = await fixture();
      try {
        f.world.gravity = { x: 0, y: 0, z: -9.81 };
        const motion = f.capture.beforeStep(1 / 60)!;
        expect(motion.linearVelocity[0]).toBe(8);
        expect(motion.linearVelocity[2]).toBeCloseTo(-9.81 / 60 / f.world.numSolverIterations, 8);
        expect(motion.angularVelocity).toEqual([0, 0, 0]);
        f.chassis.setAdditionalSolverIterations(2);
        expect(f.capture.beforeStep(1 / 60)!.linearVelocity[2]).toBeCloseTo(
          -9.81 / 60 / (f.world.numSolverIterations + 2),
          8,
        );
      } finally {
        f.world.free();
      }
    });

    it('does not depend on the visual contact-force event threshold', async () => {
      const f = await fixture();
      try {
        // No contact-force events are enabled on these real colliders.
        step(f);
        expect(f.batches[0].contacts.length).toBeGreaterThan(0);
      } finally {
        f.world.free();
      }
    });

    it.each(['dynamic', 'kinematic'] as const)(
      'admits a registered %s vehicle chassis as a movable obstacle with native intensity',
      async (obstacle) => {
        const f = await fixture({ obstacle });
        try {
          f.capture.vehicles.add(f.wall.handle);
          const motion = step(f)!;
          expect(f.batches).toHaveLength(1);
          const contact = f.batches[0].contacts[0];
          expect(contact.obstacle).toMatchObject({
            authored: true,
            body: f.wall.handle,
            bodyType: obstacle,
            kind: 'vehicle',
            response: 'hard',
            sensor: false,
          });
          expect(contact.normalIntoBody[0]).toBeCloseTo(-1, 5);
          const result = evaluateNativeStaticImpact(
            {
              authoredChassis: true,
              body: f.chassis.handle,
              canBeDamaged: true,
              collisionProof: false,
              externallyDriven: false,
              handling: { centerOfMass: [0, 0, 0], collisionDamageMultiplier: 0.6, mass: 1400, turnMass: 3400 },
              nativeBranch: 'ordinary-player-automobile',
              ownershipGeneration: 3,
              role: 'driver',
              wrecked: false,
            },
            motion,
            f.batches[0].contacts,
            1000,
          )!;
          expect(result.intensity).toBeCloseTo(235.2, 4);
          expect(result.healthAfter).toBeCloseTo(945.52, 4);
        } finally {
          f.world.free();
        }
      },
    );

    it('retires native building provenance when streamed collision is removed and replaced', async () => {
      const physics = new PhysicsWorld(await initRapier());
      try {
        const shape = {
          boxes: [{ max: [0.1, 4, 4] as [number, number, number], min: [-0.1, -4, -4] as [number, number, number] }],
          indices: new Uint32Array(),
          spheres: [],
          vertices: new Float32Array(),
        };
        const [wall] = physics.createStaticColliders([
          {
            name: 'explicit-test-building',
            nativeCollisionKind: 'building',
            shape,
            transforms: [new Matrix4().makeTranslation(3, 0, 0)],
          },
        ]);
        const chassis = physics.createDynamicVehicle(
          [2.4, 0, 0],
          0,
          {
            boxes: [],
            indices: new Uint32Array(),
            spheres: [{ center: [0, 0, 0], radius: 0.5, surface: { material: 0, piece: 0 } }],
            vertices: new Float32Array(),
          },
          1400,
          [],
          [0.5, 0.5, 0.5],
        );
        const batches: StaticImpactBatch[] = [];
        physics.captureStaticDriverImpacts({
          apply: (batch) => batches.push(batch),
          select: () => ({ body: chassis.body, ownershipGeneration: 0 }),
        });
        physics.setLinvel(chassis.body, [8, 0, 0]);
        physics.step(1 / 60);
        expect(batches).toHaveLength(1);
        physics.removeBodies([wall]);
        physics.createStaticColliders([
          { name: 'unknown-replacement', shape, transforms: [new Matrix4().makeTranslation(3, 0, 0)] },
        ]);
        physics.teleport(chassis.body, [2.4, 0, 0]);
        physics.setLinvel(chassis.body, [8, 0, 0]);
        physics.step(1 / 60);
        expect(batches).toHaveLength(1);
      } finally {
        physics.dispose();
      }
    });

    it('registers kinematic vehicle copies for the movable seam and forgets them on removal', async () => {
      const physics = new PhysicsWorld(await initRapier());
      try {
        const shape = {
          boxes: [{ max: [2, 4, 4] as [number, number, number], min: [-2, -4, -4] as [number, number, number] }],
          indices: new Uint32Array(),
          spheres: [],
          vertices: new Float32Array(),
        };
        // The box face at 2.9 exactly meets the chassis sphere's leading edge (the wall-fixture geometry).
        const twin = physics.createKinematicVehicleCollider(shape, [4.9, 0, 0], [0, 0, 0, 1]);
        expect(twin).not.toBeNull();
        physics.setBodyEnabled(twin!, true);
        const chassis = physics.createDynamicVehicle(
          [2.4, 0, 0],
          0,
          {
            boxes: [],
            indices: new Uint32Array(),
            spheres: [{ center: [0, 0, 0], radius: 0.5, surface: { material: 0, piece: 0 } }],
            vertices: new Float32Array(),
          },
          1400,
          [],
          [0.5, 0.5, 0.5],
        );
        const batches: StaticImpactBatch[] = [];
        physics.captureStaticDriverImpacts({
          apply: (batch) => batches.push(batch),
          select: () => ({ body: chassis.body, ownershipGeneration: 0 }),
        });
        physics.setLinvel(chassis.body, [8, 0, 0]);
        physics.step(1 / 60);
        expect(batches).toHaveLength(1);
        expect(batches[0].contacts[0].obstacle).toMatchObject({ body: twin, bodyType: 'kinematic', kind: 'vehicle' });
        physics.removeBodies([twin!]);
        physics.teleport(chassis.body, [2.4, 0, 0]);
        physics.setLinvel(chassis.body, [8, 0, 0]);
        physics.step(1 / 60);
        expect(batches).toHaveLength(1); // the removed copy no longer contributes
      } finally {
        physics.dispose();
      }
    });

    it('records an owner press against a registered copy only while the owner drives into it', async () => {
      const physics = new PhysicsWorld(await initRapier());
      try {
        const shape = {
          boxes: [{ max: [2, 4, 4] as [number, number, number], min: [-2, -4, -4] as [number, number, number] }],
          indices: new Uint32Array(),
          spheres: [],
          vertices: new Float32Array(),
        };
        // The box face at 2.9 exactly meets the chassis sphere's leading edge (the wall-fixture geometry).
        const copy = physics.createKinematicVehicleCollider(shape, [4.9, 0, 0], [0, 0, 0, 1]);
        physics.setBodyEnabled(copy!, true);
        const chassis = physics.createDynamicVehicle(
          [2.4, 0, 0],
          0,
          {
            boxes: [],
            indices: new Uint32Array(),
            spheres: [{ center: [0, 0, 0], radius: 0.5, surface: { material: 0, piece: 0 } }],
            vertices: new Float32Array(),
          },
          1400,
          [],
          [0.5, 0.5, 0.5],
        );
        physics.captureStaticDriverImpacts({
          apply: () => undefined,
          select: () => ({ body: chassis.body, ownershipGeneration: 0 }),
        });
        physics.setLinvel(chassis.body, [8, 0, 0]);
        physics.step(1 / 60);
        const press = physics.vehiclePressOf(copy!);
        expect(press).not.toBeNull();
        expect(press!.direction[0]).toBeCloseTo(1, 3); // away from the owner (+X)
        expect(press!.direction[1]).toBeCloseTo(0, 3);
        expect(press!.speedMps).toBeGreaterThan(0.05);
        // The kinematic copy blocks the twin: this step records no fresh press.
        physics.step(1 / 60);
        await new Promise((resolve) => setTimeout(resolve, PRESS_LINGER_MS + 50));
        expect(physics.vehiclePressOf(copy!)).toBeNull();
        // Re-driving into the copy re-arms the press (the solver's pushout first opens a small gap).
        let rearmed = false;
        for (let step = 0; step < 5 && !rearmed; step += 1) {
          physics.setLinvel(chassis.body, [8, 0, 0]);
          physics.step(1 / 60);
          rearmed = physics.vehiclePressOf(copy!) !== null;
        }
        expect(rearmed).toBe(true);
      } finally {
        physics.dispose();
      }
    });
  });
});
