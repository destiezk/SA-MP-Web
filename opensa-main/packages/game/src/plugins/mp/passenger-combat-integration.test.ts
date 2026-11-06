// @vitest-environment jsdom
import type { RemoteUpdate, RemoteVehicle } from '@samp-web/client/samp-session.js';

import { addComponent, addEntity } from 'bitecs';
import { AnimationClip, Bone, Group, PerspectiveCamera, Quaternion, QuaternionKeyframeTrack, Vector3 } from 'three';
import { afterEach, describe, expect, it } from 'vitest';

import type { Config } from '../../interfaces/config.interface';
import type { Vec3 } from '../../interfaces/world-adapter.interface';
import type { EnterableVehicle } from '../../vehicle/enter-vehicle.system';
import type { WeaponHitEvent, WeaponShotEvent } from '../../weapons/hit-events';
import type { WeaponCombatContext } from '../../weapons/passenger-combat';
import type { MpSessionSource } from './mp-world';

import { AnimationController } from '../../character/animation-controller';
import { CharacterAnimationSystem } from '../../character/character-animation.system';
import { CharacterControllerSystem } from '../../character/character-controller.system';
import { SystemRegistry } from '../../core/system';
import { Logger } from '../../diagnostics/logger';
import { PlayerControlled, RigidBody, Velocity } from '../../ecs/components';
import { createEcsWorld } from '../../ecs/world';
import { EventBus } from '../../events/event-bus';
import { AvailabilityInput } from '../../input/availability-input';
import { Keyboard } from '../../input/keyboard/keyboard';
import { KeyboardSource } from '../../input/keyboard/keyboard-source';
import { PhysicsWorld } from '../../physics/physics-world';
import { initRapier } from '../../physics/rapier';
import { EnterVehicleSystem } from '../../vehicle/enter-vehicle.system';
import { VehicleRig } from '../../vehicle/vehicle-rig';
import { passengerCombatContext } from '../../weapons/passenger-combat';
import { loadWeaponIndex } from '../../weapons/weapon-info';
import { WeaponSystem } from '../../weapons/weapon-system';
import { passengerControls } from './local-player-sync';
import { MpWorld } from './mp-world';
import { PedWeaponVisual } from './ped-weapon-visual';

interface CombatFixture {
  capsule: { body: number; collider: number };
  car: EnterableVehicle;
  enter: EnterVehicleSystem;
  frame(): void;
  hits: WeaponHitEvent[];
  key(code: string, down?: boolean): void;
  move(x: number): void;
  physics: PhysicsWorld;
  replace(): void;
  shots: WeaponShotEvent[];
  suspend(available: boolean): void;
  visual: PedWeaponVisual;
  wall: null | number;
  weapons: WeaponSystem;
  wire(): { driveBy: boolean; keys: number; leftRight: number; upDown: number };
}

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanup.splice(0)) stop();
});

function driver(playerId = 4): RemoteUpdate {
  return {
    data: {
      AdditionalKeyWeapon: 29,
      HasTrailer: false,
      Health: 1000,
      HydraThrustAngle: 0,
      Keys: 0,
      LandingGear: 0,
      LeftRight: 0,
      PlayerHealthArmour: { x: 100, y: 0 },
      PlayerID: playerId,
      Position: { x: 0, y: 0, z: 2 },
      Rotation: { w: 1, x: 0, y: 0, z: 0 },
      Siren: 0,
      TrailerID: 0,
      UpDown: 0,
      VehicleID: 5,
      Velocity: { x: 0, y: 0, z: 0 },
    },
    playerId,
    type: 'vehicle',
  };
}

/** Synthetic native-tagged skeleton/COL fixtures, not authored GTA/browser acceptance.
 * Composes the actual animation, held model, real Rapier, vehicle task and keyboard pipelines. */
async function fixture(
  options: { carryingPanel?: boolean; initiallySeated?: boolean; worldWall?: boolean } = {},
): Promise<CombatFixture> {
  const physics = new PhysicsWorld(await initRapier());
  const model = new Group(),
    native = new Group(),
    ped = new Group(),
    scene = new Group();
  native.rotation.x = -Math.PI / 2;
  scene.add(native);
  native.add(ped);
  ped.add(model);
  const bones = new Map<string, Bone>();
  const bone = (id: number, parent: Bone | Group): Bone => {
    const value = new Bone();
    value.name = `native-${id}`;
    value.userData.hanimId = id;
    parent.add(value);
    bones.set(value.name, value);

    return value;
  };
  const pelvis = bone(1, model),
    spine = bone(2, pelvis),
    torso = bone(3, spine);
  const upper = bone(22, torso),
    fore = bone(23, upper),
    hand = bone(24, fore);
  hand.position.set(0.3, 0, 1.2);
  const track = (angle: number): QuaternionKeyframeTrack => {
    const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), angle).toArray();

    return new QuaternionKeyframeTrack(`${upper.name}.quaternion`, [0, 1], [...q, ...q]);
  };
  const clips = new Map(
    ['car_sitp', 'car_sit', 'idle_stance', 'gang_drivebyrhs'].map((name) => [
      name,
      new AnimationClip(name, 1, [track(name === 'gang_drivebyrhs' ? 0 : 0.4)]),
    ]),
  );
  const flash = new Group(),
    held = new Group();
  held.userData.nativeWeapon = { forwardAxis: [1, 0, 0], modelId: 353, modelName: 'mp5lng' };
  flash.name = 'gunflash';
  flash.position.x = 0.7;
  held.add(flash);
  const visual = new PedWeaponVisual(
    ped,
    scene,
    () => Promise.resolve({ dispose: () => undefined, object: held }),
    clips,
  );
  const keyboard = new Keyboard();
  keyboard.start();
  const config = {
    controls: { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD' },
    gameState: 'play',
    movement: { runSpeed: 6, walkSpeed: 2 },
  } as Config;
  const input = new AvailabilityInput(new KeyboardSource(keyboard, config.controls));
  const world = createEcsWorld(),
    eid = addEntity(world);
  for (const component of [PlayerControlled, RigidBody, Velocity]) addComponent(world, eid, component);
  const capsule = physics.createKinematicCapsule([0, 0, 3], 0.3, 0.6);
  RigidBody.handle[eid] = capsule.body;
  RigidBody.collider[eid] = capsule.collider;
  Velocity.x[eid] = 0;
  Velocity.y[eid] = 0;
  Velocity.z[eid] = 0;
  Velocity.grounded[eid] = 1;
  const camera = new PerspectiveCamera();
  const controller = new CharacterControllerSystem(
    world,
    physics,
    input,
    config,
    physics.createCharacterController(),
    camera,
  );
  const mixer = new AnimationController(ped, clips, bones);
  const animation = new CharacterAnimationSystem(mixer, eid, ped, config);
  animation.setBeforePose(() => visual.restore());
  const carBody = physics.createDynamicVehicle(
    [0, 0, 2],
    0,
    {
      boxes: [
        { max: [1, 2, 0.5], min: [-1, -2, -0.5] },
        ...(options.carryingPanel ? [{ max: [1.8, 0.5, 1.7] as Vec3, min: [1.6, -0.5, 0.5] as Vec3 }] : []),
      ],
      indices: new Uint32Array(),
      spheres: [],
      vertices: new Float32Array(),
    },
    1000,
    [],
    [1.8, 2, 1.7],
    true,
  );
  physics.setVehicleExternallyDriven(carBody.body, true);
  const wall = options.worldWall ? physics.createStaticBox([4, 0, 3.2], [0.1, 1, 1]) : null;
  physics.step(1 / 60);
  let epoch = 0,
    generation = 1,
    now = 1000,
    permission = true;
  let playerPosition: Vec3 = [0, 0, 3];
  const car: EnterableVehicle = {
    ...carBody,
    controlsEnabled: () => permission,
    doors: [],
    halfExtents: [1.8, 2, 1.7],
    handling: { brakeDecel: 9, engineAccel: 20, mass: 1000, maxVelocity: 160, steeringLock: 30 },
    heading: 0,
    object: new Group(),
    position: [0, 0, 2],
    rig: new VehicleRig([]),
    seatLocal: [-0.4, 0, 0],
    wheels: [],
  };
  const enter = new EnterVehicleSystem(
    input,
    () => playerPosition,
    controller,
    (position, moveBody = true): void => {
      playerPosition = [...position];
      ped.position.fromArray(position);
      if (moveBody) physics.teleport(capsule.body, position);
    },
    animation,
    () => undefined,
    () => undefined,
    config,
    physics,
    capsule.collider,
    new Logger({ emit: (): undefined => undefined }, { showLogs: false }),
  );
  if (options.initiallySeated !== false) enter.forceSeat(car, true, 1);
  const weapons = new WeaponSystem({
    camera,
    config,
    events: new EventBus(),
    input,
    now: (): number => now,
    physics,
    playerBody: capsule.body,
    random: (): number => 0,
    weapons: loadWeaponIndex(null),
  });
  weapons.grant('MP5', 60);
  let context: WeaponCombatContext = { kind: 'blocked' };
  weapons.configureCombatContext(() => {
    if (!enter.isBusy()) return (context = { kind: 'on-foot' });
    const muzzle = visual.muzzlePose();
    context = passengerCombatContext({
      direction: muzzle?.direction ?? [0, 0, 0],
      enabled: permission,
      excludedTargetIds: [7],
      generation,
      origin: muzzle?.origin ?? null,
      phase: enter.seatedRole() === 'passenger' ? 'seated' : 'unavailable',
      role: 'passenger',
      seat: 1,
      side: 'right',
      vehicleId: 5,
      weaponName: weapons.weaponName,
    });

    return context;
  });
  const hits: WeaponHitEvent[] = [],
    shots: WeaponShotEvent[] = [];
  weapons.hits.on('weaponShot', (event) => {
    shots.push(event);
  });
  weapons.hits.on('weaponHit', (event) => {
    hits.push(event);
  });
  weapons.addHitTarget({ center: () => [6, 0, 3.2], halfExtents: [0.2, 0.2, 0.3], id: 7, kind: 'ped' });
  weapons.addHitTarget({ center: () => [10, 0, 3.2], halfExtents: [0.2, 0.2, 0.3], id: 8, kind: 'ped' });
  let wire = { driveBy: false, keys: 0, leftRight: 0, upDown: 0 };
  const systems = new SystemRegistry();
  systems.add(animation);
  systems.add({
    name: 'weapons',
    update: (): void => {
      if (enter.seatedRole() === 'passenger' && permission) {
        const state = weapons.presentation();
        visual.update({
          aiming: state.aiming,
          direction: new Vector3(),
          driveByIdentity: `${epoch}:5:${generation}:1`,
          driveBySide: 'right',
          driveBySinceMs: 1000,
          lastShotMs: state.lastAcceptedShotMs,
          nowMs: now,
          profile: state.info,
          seatRole: 'passenger',
          shotSequence: state.acceptedShotSequence,
          visible: true,
          weaponId: 29,
        });
      }
      weapons.setEnabled(permission);
      weapons.update();
    },
  });
  systems.add(enter);
  systems.add({
    name: 'late-passenger-wire',
    update: (): void => {
      const active = enter.seatedRole() === 'passenger' && permission;
      const intent = active ? weapons.controlIntent() : { aim: false, fire: false };
      wire = {
        ...passengerControls(intent),
        driveBy: active && context.kind === 'passenger' && (intent.aim || intent.fire),
      };
    },
  });
  cleanup.push(() => {
    keyboard.stop();
    visual.dispose();
    mixer.dispose();
    physics.dispose();
  });
  const frame = (): void => {
    now += 100;
    systems.update(1 / 60);
  };
  frame();
  for (let index = 0; index < 8; index++) await Promise.resolve();
  frame();

  return {
    capsule,
    car,
    enter,
    frame,
    hits,
    key: (code: string, down = true): void => {
      window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { bubbles: true, code }));
    },
    move: (x: number): void => {
      physics.holdBody(car.body, [x, 0, 2], [0, 0, 0, 1]);
      physics.step(1 / 60);
      enter.fixedUpdate(1 / 60);
    },
    physics,
    replace: (): void => {
      generation++;
    },
    shots,
    suspend: (available: boolean): void => {
      epoch++;
      permission = available;
      input.setAvailable(available);
      keyboard.setAvailable(available);
      weapons.setEnabled(available);
    },
    visual,
    wall,
    weapons,
    wire: () => wire,
  };
}
function passenger(playerId = 3): RemoteUpdate {
  return {
    data: {
      DriveBySeatAdditionalKeyWeapon: (29 << 8) | 65,
      HealthArmour: { x: 100, y: 0 },
      Keys: 132,
      LeftRight: 0,
      PlayerID: playerId,
      Position: { x: 0, y: 0, z: 2 },
      UpDown: 0,
      VehicleID: 5,
    },
    playerId,
    type: 'passenger',
  };
}

function remote(generation: number): RemoteVehicle {
  return {
    Angle: 0,
    BodyColour1: 0,
    BodyColour2: 0,
    Colour1: 0,
    Colour2: 0,
    DoorDamage: 0,
    Health: 1000,
    Interior: 0,
    LightDamage: 0,
    ModelID: 424,
    Mods: new Array<number>(14).fill(0),
    Paintjob: 0,
    PanelDamage: 0,
    Position: { x: 0, y: 0, z: 2 },
    Siren: 0,
    StreamGeneration: generation,
    TyreDamage: 0,
    VehicleID: 5,
  };
}

/** Actual pool and received211 route; only the external session/asset-loading boundary is stubbed. */
function remoteWorld(): {
  pool: Map<number, RemoteVehicle>;
  receive(update: RemoteUpdate): void;
  world: MpWorld;
} {
  const pool = new Map<number, RemoteVehicle>([[5, remote(1)]]);
  let receive: ((update: RemoteUpdate) => void) | null = null;
  const connection: MpSessionSource = {
    localSeatingOf: () => null,
    onRemoteUpdate: (cb) => {
      receive = cb;

      return () => {
        receive = null;
      };
    },
    setLocalState: () => undefined,
    setVehicleState: () => undefined,
    vehiclesOf: () => pool,
  };
  const world = new MpWorld({
    connection,
    createNametag: (): null => null,
    entityRoot: new Group(),
    loadPed: (): Promise<{ object: Group; rig: null }> => Promise.resolve({ object: new Group(), rig: null }),
    loadVehicle: (): Promise<{ despawn(): undefined; hold(): undefined; object: Group; seatLocal: Vec3 }> =>
      Promise.resolve({
        despawn: () => undefined,
        hold: () => undefined,
        object: new Group(),
        seatLocal: [-0.4, 0, 0],
      }),
    localState: (): null => null,
    localVehicle: (): null => null,
    playerInfoOf: (): { color: null; name: string; skin: number } => ({ color: null, name: 'remote', skin: 0 }),
    seatLocalPlayer: (): undefined => undefined,
  });
  cleanup.push(() => world.dispose());

  return {
    pool,
    receive: (update: RemoteUpdate): void => {
      receive?.(update);
    },
    world,
  };
}

describe('passenger combat composed frame and lifetime boundary', () => {
  describe('negative cases', () => {
    it.each(['carrying', 'world'] as const)(
      'actual Rapier %s solid blocks an external ped after the real pose and weapon pipeline',
      async (kind) => {
        const f = await fixture({ carryingPanel: kind === 'carrying', worldWall: kind === 'world' });
        f.key('KeyZ');
        f.key('ControlLeft');
        f.frame();
        expect(f.shots).toHaveLength(1);
        expect(f.hits[0].hit).toMatchObject({ body: kind === 'carrying' ? f.car.body : f.wall, type: 'world' });
        expect(f.physics.isVehicleExternallyDriven(f.car.body)).toBe(true);
        expect(f.physics.getLinvel(f.car.body)).toEqual([0, 0, 0]);
      },
    );

    it('neutralizes late211 after actual Enter accepts a leave edge, though the earlier shot occurred while seated', async () => {
      const f = await fixture();
      f.key('KeyZ');
      f.key('ControlLeft');
      f.key('Enter');
      f.frame();
      expect(f.shots).toHaveLength(1);
      expect(f.enter.acceptedExitInput()).toBe(true);
      expect(f.enter.isBusy()).toBe(true);
      expect(f.enter.seatedRole()).toBeNull();
      expect(f.wire()).toEqual({ driveBy: false, keys: 0, leftRight: 0, upDown: 0 });
      f.frame();
      expect(f.shots).toHaveLength(1);
    });

    it('requires actual key release across generation and availability boundaries before using the current moving muzzle', async () => {
      const f = await fixture();
      f.key('KeyZ');
      f.key('ControlLeft');
      f.frame();
      f.replace();
      f.move(20);
      f.frame();
      expect(f.shots).toHaveLength(1);
      f.suspend(false);
      f.frame();
      f.suspend(true);
      f.frame();
      expect(f.shots).toHaveLength(1);
      f.key('KeyZ', false);
      f.key('ControlLeft', false);
      f.frame();
      f.key('KeyZ');
      f.key('ControlLeft');
      f.frame();
      expect(f.shots).toHaveLength(2);
      expect(f.shots[1].origin[0] - f.shots[0].origin[0]).toBeCloseTo(20, 7);
    });

    it.each(['holster', 'reset'] as const)(
      'captures actual DOM aim/fire/reload across a between-frame %s then same-gun grant',
      async (change) => {
        const f = await fixture();
        f.key('KeyZ');
        f.key('ControlLeft');
        f.key('KeyR');
        if (change === 'holster') {
          f.weapons.unequip();
          f.weapons.equip('MP5');
        } else {
          f.weapons.clearWeapons();
          f.weapons.grant('MP5', 60);
        }
        f.frame();
        expect(f.shots).toHaveLength(0);
        expect(f.weapons.presentation().reloading).toBe(false);
        expect(f.wire()).toEqual({ driveBy: false, keys: 0, leftRight: 0, upDown: 0 });
        for (const code of ['KeyZ', 'ControlLeft', 'KeyR']) f.key(code, false);
        f.frame();
        f.key('ControlLeft');
        f.frame();
        expect(f.shots).toHaveLength(1);
        expect(f.wire()).toEqual({ driveBy: true, keys: 4, leftRight: 0, upDown: 0 });
      },
    );

    it('captures live authoritative seating and a coalesced gun event before the next rendered frame', async () => {
      const f = await fixture({ initiallySeated: false });
      expect(f.enter.seatedRole()).toBeNull();
      f.key('KeyZ');
      f.key('ControlLeft');
      expect(f.weapons.controlIntent()).toEqual({ aim: true, fire: true }); // last rendered context is on foot
      f.enter.forceSeat(f.car, true, 1);
      expect(f.enter.seatedRole()).toBe('passenger');
      f.weapons.unequip();
      f.weapons.equip('MP5');
      expect(f.weapons.controlIntent()).toEqual({ aim: false, fire: false });
      f.frame();
      expect(f.shots).toHaveLength(0);
      expect(f.wire()).toEqual({ driveBy: false, keys: 0, leftRight: 0, upDown: 0 });
    });

    it('does not exclude an old same-id vehicle occupant after actual MpWorld lifetime replacement without fresh211', () => {
      const h = remoteWorld();
      h.world.tick(1000);
      h.receive(passenger());
      h.receive(driver());
      h.world.tick(1100);
      const previous = h.world.vehicleEntityOf(5)!;
      const rider = h.world.playerEntityOf(3)!;
      expect(rider.isSeatedIn(previous)).toBe(true);
      const oldDriver = h.world.playerEntityOf(4)!;
      expect(oldDriver.isSeatedIn(previous)).toBe(true);
      h.pool.set(5, remote(2));
      h.world.tick(1200);
      const current = h.world.vehicleEntityOf(5)!;
      expect(current).not.toBe(previous);
      expect(rider.isSeatedIn(current)).toBe(false);
      expect(oldDriver.isSeatedIn(current)).toBe(false);
      h.receive(passenger());
      h.world.tick(1300);
      expect(rider.isSeatedIn(current)).toBe(true);
      expect(oldDriver.isSeatedIn(current)).toBe(false); // fresh passenger211 cannot reseat the old driver
    });
  });

  describe('positive cases', () => {
    it('continues actual DOM held fire through same-gun server echoes and ammunition refills', async () => {
      const f = await fixture();
      f.key('KeyZ');
      f.key('ControlLeft');
      f.frame();
      f.weapons.equip('MP5');
      f.weapons.grant('MP5', 30);
      f.frame();
      expect(f.shots).toHaveLength(2);
      expect(f.wire()).toEqual({ driveBy: true, keys: 132, leftRight: 0, upDown: 0 });
    });

    it('refreshes the actual held muzzle before the weapon ray; an old-frame getter would use the old hand pose', async () => {
      const f = await fixture();
      const old = f.visual.muzzlePose()!;
      f.move(20);
      const stale = f.visual.muzzlePose()!; // hand-bound group has not been rebound by visual.update.
      expect(stale.origin[0]).toBeCloseTo(old.origin[0], 7);
      f.key('KeyZ');
      f.key('ControlLeft');
      f.frame();
      expect(f.shots).toHaveLength(1);
      expect(f.shots[0].origin[0] - old.origin[0]).toBeCloseTo(20, 7);
      expect(f.shots[0].origin).toEqual(f.visual.muzzlePose()!.origin);
      expect(f.shots[0].dir).toEqual(f.visual.muzzlePose()!.direction);
      expect(f.wire()).toEqual({ driveBy: true, keys: 132, leftRight: 0, upDown: 0 });
    });

    it('uses the same real muzzle for fire-only211 and hits external geometry while ignoring the cooccupant entity', async () => {
      const f = await fixture();
      f.key('ControlLeft');
      f.frame();
      expect(f.weapons.isAiming).toBe(false);
      expect(f.wire().driveBy).toBe(true);
      expect(f.wire().keys).toBe(4);
      expect(f.hits[0].hit).toMatchObject({ entity: { id: 8 }, type: 'ped' });
    });
  });
});
