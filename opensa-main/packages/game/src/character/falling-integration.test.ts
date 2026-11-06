import { addComponent, addEntity } from 'bitecs';
import { PerspectiveCamera } from 'three';
import { describe, expect, it } from 'vitest';

import type { ColliderShape } from '../interfaces/collider.interface';
import type { Config } from '../interfaces/config.interface';
import type { FallingLanding } from './falling';

import { PlayerControlled, RigidBody, Velocity } from '../ecs/components';
import { createEcsWorld } from '../ecs/world';
import { AvailabilityInput, KeyboardSource } from '../input';
import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { CharacterControllerSystem } from './character-controller.system';
import { SwimmingController } from './swimming';

const STEP = 1 / 60;

interface FallingPlayer {
  config: Config;
  controller: CharacterControllerSystem;
  eid: number;
  held: Set<string>;
  input: AvailabilityInput;
  landings: FallingLanding[];
  physics: PhysicsWorld;
  tick(frames: number): void;
}

async function player(height: number, floor = true): Promise<FallingPlayer> {
  const physics = new PhysicsWorld(await initRapier());
  if (floor) physics.createStaticBox([0, 0, -0.5], [100, 100, 0.5]);
  const capsule = physics.createKinematicCapsule([0, 0, height + 0.92], 0.3, 0.6);
  const world = createEcsWorld();
  const eid = addEntity(world);
  for (const component of [PlayerControlled, RigidBody, Velocity]) addComponent(world, eid, component);
  RigidBody.handle[eid] = capsule.body;
  RigidBody.collider[eid] = capsule.collider;
  Velocity.x[eid] = 0;
  Velocity.y[eid] = 0;
  Velocity.z[eid] = 0;
  Velocity.grounded[eid] = 0;
  const held = new Set<string>();
  const config = {
    controls: { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD' },
    gameState: 'play',
    movement: { accel: 20, airControl: 0.3, deceleration: 25, jumpSpeed: 6, runSpeed: 6, walkSpeed: 2 },
  } as Config;
  const input = new AvailabilityInput(new KeyboardSource({ isDown: (key): boolean => held.has(key) }, config.controls));
  const controller = new CharacterControllerSystem(
    world,
    physics,
    input,
    config,
    physics.createCharacterController(),
    new PerspectiveCamera(),
  );
  const landings: FallingLanding[] = [];
  controller.configureFalling((landing) => landings.push(landing));
  physics.step(STEP);

  return {
    config,
    controller,
    eid,
    held,
    input,
    landings,
    physics,
    tick(frames: number): void {
      for (let frame = 0; frame < frames; frame++) {
        controller.fixedUpdate(STEP);
        physics.step(STEP);
      }
    },
  };
}

describe('falling injury through the real Rapier character controller', () => {
  describe('negative cases', () => {
    it('never damages a fall with no actual supporting collision', async () => {
      const p = await player(50, false);
      try {
        p.tick(300);
        expect(p.landings).toEqual([]);
        expect(p.controller.fallingSnapshot().active).toBe(true);
      } finally {
        p.physics.dispose();
      }
    });

    it('keeps short drops and ordinary keyboard jumps harmless', async () => {
      const p = await player(5);
      try {
        p.tick(150);
        p.held.add('Space');
        p.tick(1);
        p.held.clear();
        p.tick(150);
        expect(p.landings.length).toBeGreaterThanOrEqual(2);
        expect(p.landings.every((landing) => landing.damage === 0)).toBe(true);
      } finally {
        p.physics.dispose();
      }
    });

    it('cancels a long flight when swimming catches the capsule and when disabled', async () => {
      const p = await player(35);
      try {
        p.controller.configureSwimming(
          new SwimmingController({ waterHeightAt: (): number => 10 }),
          () => 0,
          () => undefined,
        );
        p.tick(300);
        expect(p.controller.swimmingSnapshot()?.active).toBe(true);
        expect(p.controller.fallingSnapshot().active).toBe(false);
        expect(p.landings).toEqual([]);
        p.controller.setEnabled(false);
        expect(p.controller.fallingSnapshot().active).toBe(false);
      } finally {
        p.physics.dispose();
      }
    });

    it('clears pending flight during freeze and non-play states', async () => {
      const p = await player(40);
      try {
        p.tick(60);
        expect(p.controller.fallingSnapshot().active).toBe(true);
        p.controller.setEnabled(false);
        expect(p.controller.fallingSnapshot().active).toBe(false);
        p.controller.setEnabled(true);
        p.tick(1);
        p.config.gameState = 'pause';
        p.tick(1);
        expect(p.controller.fallingSnapshot().active).toBe(false);
      } finally {
        p.physics.dispose();
      }
    });

    it('suppresses injury on actual moving kinematic support', async () => {
      const p = await player(15, false);
      const platform = p.physics.createKinematicObjectCollider(
        {
          boxes: [{ max: [100, 100, 0], min: [-100, -100, -1] }],
          indices: new Uint32Array(),
          spheres: [],
          vertices: new Float32Array(),
        },
        [0, 0, 0],
        [0, 0, 0, 1],
      )!;
      try {
        for (let frame = 0; frame < 180; frame++) {
          p.physics.setObjectColliderPose(platform, [frame * 0.01, 0, 0], [0, 0, 0, 1], false);
          p.tick(1);
        }
        expect(p.landings).toHaveLength(1);
        expect(p.landings[0].impactSpeed).toBeGreaterThan(16);
        expect(p.landings[0].damage).toBe(0);
      } finally {
        p.physics.dispose();
      }
    });
  });

  describe('positive cases', () => {
    it('keeps native1365 and rotated19379 support queries valid across destruction and handle reuse', async () => {
      const p = await player(0, false);
      try {
        for (let cycle = 0; cycle < 4; cycle++) {
          for (const addon of [false, true]) {
            // Actual packed COL boxes from the server-world /ercol native/addon fixture.
            const shape: ColliderShape = {
              boxes: [
                addon
                  ? { max: [0.0859375, 4.8203125, 5.25], min: [-0.0859375, -4.8125, -5.25] }
                  : {
                      max: [2.752232551574707, 1.5101284980773926, 1.1528592109680176],
                      min: [-2.716379165649414, -1.4761085510253906, -1.1429123878479004],
                    },
              ],
              indices: new Uint32Array(),
              spheres: [],
              vertices: new Float32Array(),
            };
            const x = addon ? 2510 : 2495;
            const floor = p.physics.createKinematicObjectCollider(
              shape,
              [x, -1675, 35],
              addon ? [0, Math.SQRT1_2, 0, Math.SQRT1_2] : [0, 0, 0, 1],
            )!;
            p.physics.teleport(RigidBody.handle[p.eid], [x, -1675, addon ? 36.3 : 37.3]);
            p.controller.inheritVelocity([0, 0, 0]);
            p.tick(90);
            expect(Velocity.grounded[p.eid]).toBe(1);
            expect(p.physics.readBody(RigidBody.handle[p.eid]).position[2]).toBeCloseTo(addon ? 36.006 : 37.073, 2);
            expect(p.physics.raycast([x, -1675, 40], [0, 0, -1], 10, RigidBody.handle[p.eid])).not.toBeNull();
            p.physics.removeBodies([floor]);
            p.tick(3);
            expect(Velocity.grounded[p.eid]).toBe(0);
          }
        }
        expect(p.landings).toHaveLength(8);
        expect(p.landings.every((landing) => landing.damage === 0)).toBe(true);
      } finally {
        p.physics.dispose();
      }
    });

    it('applies the native vertical curve once on a real damaging landing', async () => {
      const p = await player(15);
      try {
        p.tick(240);
        expect(p.landings).toHaveLength(1);
        expect(p.landings[0].impactSpeed).toBeGreaterThan(16);
        expect(p.landings[0].damage).toBeGreaterThan(8);
        expect(p.landings[0].damage).toBeLessThan(15);
        expect(p.landings[0].position[2]).toBeCloseTo(0.92, 1);
        expect(Velocity.z[p.eid]).toBe(0);
      } finally {
        p.physics.dispose();
      }
    });

    it('preserves inherited rider descent and catastrophic native impacts', async () => {
      const p = await player(10);
      try {
        p.controller.inheritVelocity([0, 0, -35]);
        p.tick(100);
        expect(p.landings).toHaveLength(1);
        expect(p.landings[0].damage).toBe(165);
      } finally {
        p.physics.dispose();
      }
    });
  });
});

describe('input suspension is independent of physical falling', () => {
  describe('negative cases', () => {
    it('cannot replay held movement or jump on resume and does not bypass independent script freeze', async () => {
      const p = await player(0);
      try {
        p.tick(90);
        p.held.add('KeyW');
        p.held.add('Space');
        p.input.setAvailable(false);
        p.tick(30);
        expect(p.input.move()).toEqual({ x: 0, y: 0 });
        expect(p.input.isActive('jump')).toBe(false);
        p.input.setAvailable(true);
        const before = p.physics.readBody(RigidBody.handle[p.eid]).position;
        p.tick(60);
        expect(p.physics.readBody(RigidBody.handle[p.eid]).position).toEqual(before);
        expect(Velocity.grounded[p.eid]).toBe(1);
        p.held.clear();
        p.input.observeReleases();
        p.controller.configureControlPermission(() => false);
        p.held.add('Space');
        p.tick(10);
        expect(p.physics.readBody(RigidBody.handle[p.eid]).position).toEqual(before);
      } finally {
        p.physics.dispose();
      }
    });
  });
  describe('positive cases', () => {
    it('continues real gravity, one contiguous flight and actual landing injury while foreground input is unavailable', async () => {
      const p = await player(35);
      try {
        p.tick(30);
        const before = p.physics.readBody(RigidBody.handle[p.eid]).position;
        const previousPeak = p.controller.fallingSnapshot().peakDownwardSpeed;
        expect(p.controller.fallingSnapshot().active).toBe(true);
        p.held.add('KeyW');
        p.held.add('Space');
        p.input.setAvailable(false);
        p.tick(45); // renderer/physics continue during visible-window blur
        const after = p.physics.readBody(RigidBody.handle[p.eid]).position;
        expect(after[2]).toBeLessThan(before[2] - 2);
        expect(after[0]).toBeCloseTo(before[0], 5);
        expect(after[1]).toBeCloseTo(before[1], 5);
        expect(p.controller.fallingSnapshot().active).toBe(true);
        expect(p.controller.fallingSnapshot().peakDownwardSpeed).toBeGreaterThan(previousPeak);
        p.tick(240);
        expect(p.landings).toHaveLength(1);
        expect(p.landings[0].damage).toBeGreaterThan(0);
        expect(Velocity.grounded[p.eid]).toBe(1);
        p.input.setAvailable(true);
        p.tick(60);
        expect(p.landings).toHaveLength(1);
        expect(Velocity.grounded[p.eid]).toBe(1); // no held jump at landing/resume
        p.held.clear();
        p.input.observeReleases();
        p.held.add('Space');
        p.tick(1);
        expect(Velocity.z[p.eid]).toBeGreaterThan(0);
      } finally {
        p.physics.dispose();
      }
    });
  });
});
