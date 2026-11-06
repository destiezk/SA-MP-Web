import { addComponent, addEntity } from 'bitecs';
import { Object3D, PerspectiveCamera } from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { CharacterAnimationSystem } from '../character/character-animation.system';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { EnterableVehicle } from './enter-vehicle.system';
import type { VehicleRig } from './vehicle-rig';

import { CharacterControllerSystem } from '../character/character-controller.system';
import { Logger } from '../diagnostics/logger';
import { PlayerControlled, RigidBody, Transform, Velocity } from '../ecs/components';
import { createEcsWorld } from '../ecs/world';
import { KeyboardSource } from '../input';
import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { EnterVehicleSystem } from './enter-vehicle.system';

const STEP = 1 / 60;

interface RetirementScene {
  advance: (count: number) => void;
  car: EnterableVehicle;
  controller: CharacterControllerSystem;
  eid: number;
  enter: EnterVehicleSystem;
  following: () => null | Object3D;
  held: Set<string>;
  permission: (value: boolean) => void;
  physics: PhysicsWorld;
  placements: { moveBody: boolean; position: Vec3 }[];
  player: { body: number; collider: number };
  visible: () => Vec3;
}

async function scene(support = true, height = 1.2): Promise<RetirementScene> {
  const physics = new PhysicsWorld(await initRapier());
  // Explicit fixture support: actual Rapier solids, no invented terrain/floor query result.
  if (support) physics.createStaticBox([25, 10, 0], [10, 10, 0.5]);
  const player = physics.createKinematicCapsule([0, 0, 4], 0.3, 0.6);
  const world = createEcsWorld();
  const eid = addEntity(world);
  for (const component of [PlayerControlled, RigidBody, Transform, Velocity]) addComponent(world, eid, component);
  RigidBody.handle[eid] = player.body;
  RigidBody.collider[eid] = player.collider;
  Velocity.x[eid] = 0;
  Velocity.y[eid] = 0;
  Velocity.z[eid] = 0;
  Velocity.grounded[eid] = 0;
  const held = new Set<string>();
  const config = {
    controls: { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD' },
    gameState: 'play',
    movement: { accel: 20, airControl: 0.3, deceleration: 25, jumpSpeed: 6, runSpeed: 26, walkSpeed: 10 },
  } as unknown as Config;
  const input = new KeyboardSource({ isDown: (key): boolean => held.has(key) }, config.controls);
  const controller = new CharacterControllerSystem(
    world,
    physics,
    input,
    config,
    physics.createCharacterController(),
    new PerspectiveCamera(),
  );
  let permitted = true;
  controller.configureControlPermission(() => permitted);
  let visible: Vec3 = [0, 0, 4];
  let following: null | Object3D = null;
  const placements: { moveBody: boolean; position: Vec3 }[] = [];
  const place = (position: Vec3, moveBody = true): void => {
    visible = [...position];
    [Transform.x[eid], Transform.y[eid], Transform.z[eid]] = position;
    placements.push({ moveBody, position: [...position] });
    if (moveBody) physics.teleport(player.body, position);
  };
  const car: EnterableVehicle = {
    body: physics.createBox([0, 0, height], [1, 2, 0.5]),
    controller: null,
    doors: [],
    halfExtents: [1, 2, 0.5],
    handling: { brakeDecel: 9, engineAccel: 20, mass: 1500, maxVelocity: 160, steeringLock: 30 },
    heading: 0,
    kind: 'car',
    object: new Object3D(),
    position: [0, 0, height],
    rig: { setPedalCadence: () => undefined, setSteer: () => undefined } as unknown as VehicleRig,
    seatLocal: [-0.4, 0, -0.16],
    wheels: [],
  };
  physics.setVehicleExternallyDriven(car.body, true);
  const enter = new EnterVehicleSystem(
    input,
    () => visible,
    controller,
    place,
    { faceTo: () => undefined, setScripted: () => undefined } as unknown as CharacterAnimationSystem,
    () => undefined,
    (object) => {
      following = object;
    },
    config,
    physics,
    player.collider,
    new Logger({ emit: (): undefined => undefined }, { showLogs: false }),
  );
  enter.add(car);
  enter.forceSeat(car, true, 1);
  physics.holdBody(car.body, [25, 10, height], [0, 0, 0, 1]);
  enter.fixedUpdate(STEP);
  physics.step(STEP);
  expect(visible[0]).toBeCloseTo(25.4);
  expect(physics.readBody(player.body).position).toEqual([0, 0, 4]);
  const advance = (count: number): void => {
    for (let i = 0; i < count; i++) {
      controller.fixedUpdate(STEP);
      physics.step(STEP);
    }
  };

  return {
    advance,
    car,
    controller,
    eid,
    enter,
    following: (): null | Object3D => following,
    held,
    permission: (value: boolean): void => {
      permitted = value;
    },
    physics,
    placements,
    player,
    visible: (): Vec3 => [...visible],
  };
}

describe('authoritative vehicle source retirement capsule placement', () => {
  describe('negative cases', () => {
    it('retires a destroyed/replaced source at the latest rider pose instead of the stale capsule or replacement car', async () => {
      const h = await scene();
      try {
        const rider = h.visible();
        const controls = vi.spyOn(h.physics, 'setVehicleControls');
        const hold = vi.spyOn(h.physics, 'holdBody');
        const momentum = vi.spyOn(h.controller, 'inheritVelocity');
        h.physics.removeBodies([h.car.body]);
        const replacement = h.physics.createBox([60, 20, 5], [1, 2, 0.5]);
        h.enter.ejectAtCurrentPosition();
        const placed = h.physics.readBody(h.player.body).position;
        expect(placed[0]).toBeCloseTo(rider[0], 5);
        expect(placed[1]).toBeCloseTo(rider[1], 5);
        expect(placed[2]).toBeCloseTo(1.42, 3); // real floor0.5 + standing capsule0.9 + query gap0.02
        expect(h.physics.readBody(replacement).position).toEqual([60, 20, 5]);
        expect(h.enter.isBusy()).toBe(false);
        expect(h.enter.getActive()).toBeNull();
        expect(h.following()).toBeNull();
        expect(h.placements[h.placements.length - 1].moveBody).toBe(true);
        expect(controls).not.toHaveBeenCalled();
        expect(hold).not.toHaveBeenCalled();
        expect(momentum).not.toHaveBeenCalled();
        expect([Velocity.x[h.eid], Velocity.y[h.eid], Velocity.z[h.eid]]).toEqual([0, 0, 0]);
        h.advance(60);
        const settled = h.physics.readBody(h.player.body).position;
        expect(settled[0]).toBeCloseTo(rider[0], 5);
        expect(settled[1]).toBeCloseTo(rider[1], 5);
        expect(settled[2] - 0.9).toBeGreaterThan(0.515);
        expect(settled[2] - 0.9).toBeLessThan(0.53);
      } finally {
        h.physics.dispose();
      }
    });

    it('does not invent a floor or car momentum when retiring over empty space', async () => {
      const h = await scene(false, 8);
      try {
        const rider = h.visible();
        h.physics.removeBodies([h.car.body]);
        h.enter.ejectAtCurrentPosition();
        const placed = h.physics.readBody(h.player.body).position;
        placed.forEach((value, axis) => expect(value).toBeCloseTo(rider[axis], 5));
        expect([Velocity.x[h.eid], Velocity.y[h.eid], Velocity.z[h.eid]]).toEqual([0, 0, 0]);
        h.advance(40);
        const falling = h.physics.readBody(h.player.body).position;
        expect(falling[0]).toBeCloseTo(rider[0], 5);
        expect(falling[1]).toBeCloseTo(rider[1], 5);
        expect(falling[2]).toBeLessThan(rider[2] - 1);
        expect(Velocity.grounded[h.eid]).toBe(0);
      } finally {
        h.physics.dispose();
      }
    });

    it('cannot indefinitely refuse authoritative retirement when authored clearance is blocked', async () => {
      const h = await scene();
      try {
        const rider = h.visible();
        h.physics.removeBodies([h.car.body]);
        h.physics.createStaticBox([rider[0], rider[1], 2.4], [2, 2, 0.1]);
        h.physics.step(STEP);
        expect(h.physics.findVehicleExitPosition(h.player.collider, h.car.body, rider)).toBeNull();
        h.enter.ejectAtCurrentPosition();
        h.physics.readBody(h.player.body).position.forEach((value, axis) => expect(value).toBeCloseTo(rider[axis], 5));
        expect(h.enter.isBusy()).toBe(false);
        expect(h.enter.getActive()).toBeNull();
      } finally {
        h.physics.dispose();
      }
    });

    it('preserves independent script freeze after task ejection restores ordinary character enablement', async () => {
      const h = await scene();
      try {
        h.permission(false);
        h.held.add('KeyW');
        h.physics.removeBodies([h.car.body]);
        h.enter.ejectAtCurrentPosition();
        const retired = h.physics.readBody(h.player.body).position;
        h.advance(60);
        expect(h.physics.readBody(h.player.body).position).toEqual(retired);
        h.permission(true);
        h.advance(45);
        expect(h.physics.readBody(h.player.body).position[1]).toBeGreaterThan(retired[1] + 0.5);
      } finally {
        h.physics.dispose();
      }
    });
  });

  describe('positive cases', () => {
    it('uses bounded real support while the excluded old chassis still exists and keeps ordinary eject unchanged', async () => {
      const h = await scene();
      try {
        const rider = h.visible();
        h.enter.ejectAtCurrentPosition();
        const retired = h.physics.readBody(h.player.body).position;
        expect(retired[0]).toBeCloseTo(rider[0], 5);
        expect(retired[1]).toBeCloseTo(rider[1], 5);
        expect(retired[2]).toBeCloseTo(1.42, 3);
        expect(h.physics.isVehicleExternallyDriven(h.car.body)).toBe(true);
        h.physics
          .readBody(h.car.body)
          .position.forEach((value, axis) => expect(value).toBeCloseTo([25, 10, 1.2][axis], 5));
        h.physics.removeBodies([h.car.body]);
        const count = h.placements.length;
        h.enter.ejectAtCurrentPosition(); // idle retirement never repositions an ordinary walker
        expect(h.placements).toHaveLength(count);
      } finally {
        h.physics.dispose();
      }
      const original = await scene();
      try {
        original.enter.eject();
        expect(original.physics.readBody(original.player.body).position).toEqual([0, 0, 4]);
      } finally {
        original.physics.dispose();
      }
    });
  });
});
