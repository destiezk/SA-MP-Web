import { addComponent, addEntity } from 'bitecs';
import { Object3D, PerspectiveCamera, Quaternion, Vector3 } from 'three';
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
import { PhysicsSystem } from '../physics/physics.system';
import { initRapier } from '../physics/rapier';
import { EnterVehicleSystem } from './enter-vehicle.system';

const STEP = 1 / 60;
const SHAPE = {
  boxes: [{ max: [1, 2, 0.5] as Vec3, min: [-1, -2, -0.5] as Vec3 }],
  indices: new Uint32Array(),
  spheres: [],
  vertices: new Float32Array(),
};

interface RemovalScene {
  advance: (count: number) => void;
  car: EnterableVehicle;
  controller: CharacterControllerSystem;
  eid: number;
  enter: EnterVehicleSystem;
  following: () => null | Object3D;
  held: Set<string>;
  permission: (value: boolean) => void;
  physics: PhysicsWorld;
  place(position: Vec3, moveBody?: boolean): void;
  placements: { moveBody: boolean; position: Vec3 }[];
  player: { body: number; collider: number };
  visible: () => Vec3;
}

async function scene(passenger = true, support = true, height = 1.2): Promise<RemovalScene> {
  const physics = new PhysicsWorld(await initRapier());
  // Explicit fixture support: actual Rapier solids, no invented terrain/floor query result.
  if (support) physics.createStaticBox([25, 10, 0], [30, 30, 0.5]);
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
  const body = physics.createKinematicVehicleCollider(SHAPE, [0, 0, height], [0, 0, 0, 1]);
  expect(body).not.toBeNull();
  physics.setBodyEnabled(body!, true);
  const car: EnterableVehicle = {
    body: body!,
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
    () => [Transform.x[eid], Transform.y[eid], Transform.z[eid]],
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
  enter.forceSeat(car, passenger, 1);
  physics.holdBody(car.body, [25, 10, height], [0, 0, 0, 1]);
  if (passenger) enter.fixedUpdate(STEP);
  physics.step(STEP);
  if (passenger) {
    expect(visible[0]).toBeCloseTo(25.4);
    expect(physics.readBody(player.body).position).toEqual([0, 0, 4]);
  }
  const physicsSystem = new PhysicsSystem(world, physics, config);
  const advance = (count: number): void => {
    for (let i = 0; i < count; i++) {
      enter.update(STEP);
      controller.fixedUpdate(STEP);
      physicsSystem.fixedUpdate(STEP);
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
    place,
    placements,
    player,
    visible: (): Vec3 => [Transform.x[eid], Transform.y[eid], Transform.z[eid]],
  };
}

describe('explicit removal from a retained vehicle', () => {
  describe('negative cases', () => {
    it('ends blocked authoritative removal without retaining a seat or colliding inside the retained chassis', async () => {
      const h = await scene();
      try {
        const rider = h.visible();
        h.physics.createStaticBox([26.35, 10, 2.4], [0.4, 1, 0.15]);
        h.physics.step(STEP);
        expect(h.physics.findVehicleExitPosition(h.player.collider, h.car.body, [26.35, 10, 1.2])).toBeNull();
        const ignore = vi.spyOn(h.physics, 'ignoreVehicles');
        h.enter.ejectToSupportedExit();
        const landed = h.physics.readBody(h.player.body).position;
        expect(landed[0]).toBeCloseTo(rider[0], 5);
        expect(landed[1]).toBeCloseTo(rider[1], 5);
        expect(landed[2]).toBeCloseTo(1.42, 2);
        expect(h.enter.isBusy()).toBe(false);
        expect(h.enter.getActive()).toBeNull();
        expect(h.enter.acceptedExitInput()).toBe(false);
        expect(ignore).toHaveBeenLastCalledWith(h.player.collider, true);
        h.held.add('KeyW');
        h.advance(60);
        expect(h.physics.readBody(h.player.body).position[1]).toBeGreaterThan(landed[1] + 1);
        expect(ignore).toHaveBeenLastCalledWith(h.player.collider, false);
      } finally {
        h.physics.dispose();
      }
    });
    it('cannot fabricate standing support when both full-height placements are blocked', async () => {
      const h = await scene();
      try {
        const rider = h.visible();
        h.physics.createStaticBox([25.7, 10, 2.4], [2, 2, 0.15]);
        h.physics.step(STEP);
        expect(h.physics.findVehicleExitPosition(h.player.collider, h.car.body, [26.35, 10, 1.2])).toBeNull();
        expect(h.physics.findVehicleExitPosition(h.player.collider, h.car.body, rider)).toBeNull();
        const ignore = vi.spyOn(h.physics, 'ignoreVehicles');
        h.enter.ejectToSupportedExit();
        h.physics.readBody(h.player.body).position.forEach((value, axis) => expect(value).toBeCloseTo(rider[axis], 5));
        expect(h.enter.isBusy()).toBe(false);
        expect(h.enter.isSeated()).toBe(false);
        expect(h.following()).toBeNull();
        expect(ignore).toHaveBeenLastCalledWith(h.player.collider, true);
      } finally {
        h.physics.dispose();
      }
    });
    it('clears a pending manual exit pulse without parking, pinning or driving the removed ride', async () => {
      const h = await scene();
      try {
        h.held.add('Enter');
        h.enter.update(STEP);
        expect(h.enter.acceptedExitInput()).toBe(true);
        const controls = vi.spyOn(h.physics, 'setVehicleControls'),
          hold = vi.spyOn(h.physics, 'holdBody'),
          park = vi.spyOn(h.physics, 'parkVehicle');
        const momentum = vi.spyOn(h.controller, 'inheritVelocity');
        h.enter.ejectToSupportedExit();
        expect(h.enter.acceptedExitInput()).toBe(false);
        expect(hold).not.toHaveBeenCalled();
        expect(park).not.toHaveBeenCalled();
        expect(controls).not.toHaveBeenCalled();
        expect(momentum).not.toHaveBeenCalled();
        h.enter.update(STEP);
        expect(h.enter.acceptedExitInput()).toBe(false);
        expect(h.enter.isBusy()).toBe(false);
      } finally {
        h.physics.dispose();
      }
    });
    it('leaves host-owned pending server placement to ordinary eject', async () => {
      const h = await scene();
      try {
        const query = vi.spyOn(h.physics, 'findVehicleExitPosition');
        // The host deliberately skips the retained-car seam while a server destination is pending.
        h.enter.eject();
        const destination: Vec3 = [40, 20, 4];
        h.place(destination, true);
        h.advance(3);
        expect(query).not.toHaveBeenCalled();
        expect(h.enter.isBusy()).toBe(false);
        expect(h.placements[h.placements.length - 1].position).toEqual(destination);
        expect(h.physics.readBody(h.player.body).position[0]).toBeCloseTo(destination[0]);
        expect(h.physics.readBody(h.player.body).position[1]).toBeCloseTo(destination[1]);
      } finally {
        h.physics.dispose();
      }
    });
    it('does not invent a floor beneath an unsupported doorway or reposition a later walker', async () => {
      const h = await scene(true, false, 8);
      try {
        h.enter.ejectToSupportedExit();
        const released = h.physics.readBody(h.player.body).position;
        expect(released[0]).toBeCloseTo(26.35);
        expect(released[1]).toBeCloseTo(10);
        expect(released[2]).toBeCloseTo(8);
        const count = h.placements.length;
        h.enter.ejectToSupportedExit();
        expect(h.placements).toHaveLength(count);
        h.advance(40);
        expect(h.physics.readBody(h.player.body).position[2]).toBeLessThan(released[2] - 1);
      } finally {
        h.physics.dispose();
      }
    });
  });
  describe('positive cases', () => {
    it.each([false, true])(
      'places a supported current doorway (passenger=%s) without stale cached position',
      async (passenger) => {
        const h = await scene(passenger);
        try {
          h.car.position = [-50, -40, 8];
          h.car.heading = Math.PI;
          const query = vi.spyOn(h.physics, 'findVehicleExitPosition');
          h.enter.ejectToSupportedExit();
          const standing = h.physics.readBody(h.player.body).position;
          expect(query.mock.calls[0][2][0]).toBeCloseTo(passenger ? 26.35 : 23.65);
          expect(standing[0]).toBeCloseTo(passenger ? 26.35 : 23.65);
          expect(standing[1]).toBeCloseTo(10);
          expect(standing[2]).toBeCloseTo(1.42, 2);
          expect(standing[2] - 0.9).toBeGreaterThan(0.5);
          expect(h.enter.isBusy()).toBe(false);
          expect(h.following()).toBeNull();
          expect(h.placements[h.placements.length - 1].moveBody).toBe(true);
          expect(h.enter.acceptedExitInput()).toBe(false);
          h.physics
            .readBody(h.car.body)
            .position.forEach((value, axis) => expect(value).toBeCloseTo([25, 10, 1.2][axis], 5));
        } finally {
          h.physics.dispose();
        }
      },
    );
    it('remains walkable after immediate twin despawn and retained remote collider replacement', async () => {
      const h = await scene();
      try {
        const ignore = vi.spyOn(h.physics, 'ignoreVehicles');
        h.enter.ejectToSupportedExit();
        const released = h.physics.readBody(h.player.body).position;
        h.enter.remove(h.car);
        h.physics.removeBodies([h.car.body]);
        const remote = h.physics.createKinematicVehicleCollider(SHAPE, [25, 10, 1.2], [0, 0, 0, 1]);
        h.physics.setBodyEnabled(remote!, true);
        h.physics.step(STEP);
        h.held.add('KeyD');
        h.advance(60);
        h.held.delete('KeyD');
        const sideways = h.physics.readBody(h.player.body).position;
        expect(sideways[0]).toBeGreaterThan(released[0] + 1);
        expect(ignore).toHaveBeenLastCalledWith(h.player.collider, false);
        h.held.add('KeyW');
        h.advance(72);
        const walked = h.physics.readBody(h.player.body).position;
        expect(walked[1]).toBeGreaterThan(sideways[1] + 1);
        expect(walked[2] - 0.9).toBeGreaterThan(0.5);
        expect(h.enter.getActive()).toBeNull();
        expect(h.enter.acceptedExitInput()).toBe(false);
      } finally {
        h.physics.dispose();
      }
    });
    it('uses the full current rotated passenger chassis before querying the ordinary doorway', async () => {
      const h = await scene();
      try {
        const rotation = new Quaternion()
          .setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2)
          .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.1));
        h.physics.holdBody(h.car.body, [25, 10, 1.2], rotation.toArray());
        h.physics.step(STEP);
        const query = vi.spyOn(h.physics, 'findVehicleExitPosition');
        h.enter.ejectToSupportedExit();
        const expected = new Vector3(1.35, 0, 0).applyQuaternion(rotation).add(new Vector3(25, 10, 1.2));
        query.mock.calls[0][2].forEach((value, axis) => expect(value).toBeCloseTo(expected.toArray()[axis], 5));
        expect(h.physics.readBody(h.player.body).position[1]).toBeCloseTo(11.35, 4);
      } finally {
        h.physics.dispose();
      }
    });
    it('preserves script freeze independently of restoring the ordinary character task', async () => {
      const h = await scene();
      try {
        h.permission(false);
        h.held.add('KeyD');
        h.enter.ejectToSupportedExit();
        const released = h.physics.readBody(h.player.body).position;
        h.advance(30);
        expect(h.physics.readBody(h.player.body).position).toEqual(released);
        h.permission(true);
        h.advance(45);
        expect(h.physics.readBody(h.player.body).position[0]).toBeGreaterThan(released[0] + 0.5);
      } finally {
        h.physics.dispose();
      }
    });
  });
});
