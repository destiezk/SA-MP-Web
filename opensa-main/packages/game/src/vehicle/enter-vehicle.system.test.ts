import { Object3D, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import type { CharacterAnimationSystem } from '../character/character-animation.system';
import type { CharacterControllerSystem } from '../character/character-controller.system';
import type { Config } from '../interfaces/config.interface';
import type { Vec3 } from '../interfaces/world-adapter.interface';
import type { VehicleController } from '../physics/physics-world';
import type { EnterableVehicle } from './enter-vehicle.system';
import type { QuadRiderInput } from './quad-lean';
import type { VehicleRig } from './vehicle-rig';

import { Logger } from '../diagnostics/logger';
import { KeyboardSource } from '../input';
import { PhysicsWorld } from '../physics/physics-world';
import { initRapier } from '../physics/rapier';
import { driverControls } from '../plugins/mp/local-player-sync';
import { EnterVehicleSystem } from './enter-vehicle.system';

const CONTROLS = { back: 'KeyS', forward: 'KeyW', jump: 'Space', left: 'KeyA', right: 'KeyD', run: 'ShiftLeft' };

/** Silent logger (showLogs off → never emits) for systems under test. */
const SILENT_LOGGER = new Logger({ emit: (): undefined => undefined }, { showLogs: false });

interface Harness {
  anim: { cameraAzimuth: number; clip: null | string; facing: number; loop: boolean; speed: number };
  config: { gameState: Config['gameState'] };
  ctrl: { arrived: boolean; enabled: boolean; inherited: null | Vec3; path: null | Vec3[] };
  hold: (code: string, down: boolean) => void;
  phys: {
    angular: Vec3;
    bikeActive: boolean;
    bikeLean: number;
    boat: { brake: number; steer: number; throttle: number };
    brake: number;
    controls: number;
    engine: number;
    exitPosition: null | undefined | Vec3;
    following: null | Object3D;
    heliGrounded: () => boolean;
    heli: { calls: number; controls: { collective: number; pitch: number; roll: number; yaw: number }; pilot: boolean | null };
    holds: number;
    ignored: boolean;
    moveBodies: boolean[];
    parked: number;
    position: Vec3;
    quad: { calls: number; input: null | QuadRiderInput; steer: number };
    rotation: [number, number, number, number];
    sensor: boolean;
    speed: number;
    steer: number;
    teleports: Vec3[];
  };
  press: (down: boolean) => void;
  system: EnterVehicleSystem;
}

/** How far the driver door has swung from closed. */
function doorAngle(vehicle: EnterableVehicle): number {
  return vehicle.doors[0].pivot.quaternion.angleTo(new Quaternion());
}

/** Run the full enter sequence so the system ends seated (Enter released, ready to drive). */
function seatPlayer(h: Harness, car: EnterableVehicle): void {
  h.system.add(car);
  h.press(true);
  h.system.update(0.016); // approaching
  h.ctrl.arrived = true;
  h.system.update(1); // arrived → open → step into the doorway
  h.system.update(0.016); // doorway → climb in (phase 'getin')
  h.system.fixedUpdate(2); // getin slide elapses (fixed step) → seated
  h.press(false);
  h.system.update(0.016); // release Enter so driving runs (no exit edge)
}

function setup(player: Vec3 = [0, 0, 0], real?: { collider: number; physics: PhysicsWorld }): Harness {
  const held = new Set<string>();
  const keyboard = { isDown: (code: string): boolean => held.has(code) };
  const input = new KeyboardSource(keyboard, CONTROLS);

  const ctrl = { arrived: false, enabled: true, inherited: null as null | Vec3, path: null as null | Vec3[] };
  const controller = {
    get arrived(): boolean {
      return ctrl.arrived;
    },
    inheritVelocity(velocity: Vec3): void {
      ctrl.inherited = [...velocity];
    },
    runPath(points: Vec3[]): void {
      ctrl.path = points;
    },
    setEnabled(enabled: boolean): void {
      ctrl.enabled = enabled;
    },
  } as unknown as CharacterControllerSystem;

  const phys = {
    angular: [0, 0, 0] as Vec3,
    bikeActive: true,
    bikeLean: 0,
    boat: { brake: 0, steer: 0, throttle: 0 },
    brake: 0,
    controls: 0,
    engine: 0,
    exitPosition: undefined as null | undefined | Vec3,
    following: null as null | Object3D,
    heli: { calls: 0, controls: { collective: 0, pitch: 0, roll: 0, yaw: 0 }, pilot: null as boolean | null },
    heliGrounded: (): boolean => true,
    holds: 0,
    ignored: false,
    moveBodies: [] as boolean[],
    parked: 0,
    position: [0, 0, 0] as Vec3,
    quad: { calls: 0, input: null as null | QuadRiderInput, steer: 0 },
    rotation: [0, 0, 0, 1] as [number, number, number, number],
    sensor: false,
    speed: 0,
    steer: 0,
    teleports: [] as Vec3[],
  };
  const placePlayer = (position: Vec3, moveBody = true): void => {
    phys.teleports.push(position);
    phys.moveBodies.push(moveBody);
  };
  const physics = {
    findVehicleExitPosition: (_collider: number, _body: number, doorway: Vec3): null | Vec3 =>
      phys.exitPosition === undefined ? doorway : phys.exitPosition,
    getAngvel: (): Vec3 => phys.angular,
    heliGrounded: (): boolean => phys.heliGrounded(),
    getLinvel: (): Vec3 => [0, phys.speed, 0], // heading 0 → forward speed = vy
    holdBody: (): void => {
      phys.holds += 1;
    },
    ignoreVehicles: (_collider: number, ignore: boolean): void => {
      phys.ignored = ignore;
    },
    isVehicleExternallyDriven: (): boolean => false,
    parkVehicle: (): void => {
      phys.parked += 1;
    },
    readBody: (): { position: Vec3; quaternion: [number, number, number, number] } => ({
      position: phys.position,
      quaternion: phys.rotation,
    }),
    seedReverse: (): undefined => undefined,
    setBikeRiderActive: (_body: number, active: boolean): void => {
      phys.bikeActive = active;
    },
    setBikeRiderLean: (_body: number, lean: number): void => {
      phys.bikeLean = lean;
    },
    setHeliControls: (
      _body: number,
      controls: { collective: number; pitch: number; roll: number; yaw: number },
      pilot = true,
    ): void => {
      phys.heli = { calls: phys.heli.calls + 1, controls, pilot };
    },
    setBoatControls: (_body: number, throttle: number, steer: number, brake: number): void => {
      phys.boat = { brake, steer, throttle };
    },
    setColliderSensor: (_collider: number, sensor: boolean): void => {
      phys.sensor = sensor;
    },
    setQuadRider: (_c: VehicleController, _h: unknown, input: QuadRiderInput, steer: number): void => {
      phys.quad = { calls: phys.quad.calls + 1, input, steer };
    },
    setVehicleControls: (_c: VehicleController, _w: unknown, engine: number, brake: number, steer: number): void => {
      phys.controls += 1;
      phys.engine = engine;
      phys.brake = brake;
      phys.steer = steer;
    },
    vehicleSpeed: (): number => phys.speed,
  } as unknown as PhysicsWorld;

  const anim = { cameraAzimuth: 0, clip: null as null | string, facing: 0, loop: true, speed: 1 };
  const animation = {
    clipDuration: (): number => 0.5,
    faceTo(yaw: number): void {
      anim.facing = yaw;
    },
    setScripted(clip: null | string, options: { loop?: boolean; speed?: number } = {}): void {
      anim.clip = clip;
      anim.speed = options.speed ?? 1;
      anim.loop = options.loop ?? true;
    },
  } as unknown as CharacterAnimationSystem;

  const aimCamera = (yaw: number): void => {
    anim.cameraAzimuth = yaw;
  };
  const config = { controls: CONTROLS, gameState: 'play' as Config['gameState'] };
  const system = new EnterVehicleSystem(
    input,
    () => player,
    controller,
    placePlayer,
    animation,
    aimCamera,
    (object): void => {
      phys.following = object;
    },
    config as unknown as Readonly<Config>,
    real?.physics ?? physics,
    real?.collider ?? 9,
    SILENT_LOGGER,
  );

  const hold = (code: string, down: boolean): void => {
    if (down) {
      held.add(code);
    } else {
      held.delete(code);
    }
  };

  return { anim, config, ctrl, hold, phys, press: (down): void => hold('Enter', down), system };
}

/** Car with hinge at the body origin, half-extents [1, 2], driver seat at [-0.4, 0, -0.16]. */
function vehicleAt(position: Vec3): EnterableVehicle {
  const rig = {
    setPedalCadence: (): undefined => undefined,
    setSpeed: (): undefined => undefined,
    setSteer: (): undefined => undefined,
  } as unknown as VehicleRig;

  return {
    body: 0,
    controller: { wheelIsInContact: (): boolean => true } as unknown as VehicleController,
    doors: [{ closed: new Quaternion(), pivot: new Object3D(), side: 'lf' }],
    halfExtents: [1, 2, 0.7],
    handling: { brakeDecel: 9, engineAccel: 20, mass: 1500, maxVelocity: 160, steeringLock: 30 },
    heading: 0,
    object: new Object3D(),
    position,
    rig,
    seatLocal: [-0.4, 0, -0.16],
    wheels: [
      { connection: [0.8, 1.5, -0.4], front: true, radius: 0.4 },
      { connection: [-0.8, 1.5, -0.4], front: true, radius: 0.4 },
      { connection: [-0.8, -1.5, -0.4], front: false, radius: 0.4 },
      { connection: [0.8, -1.5, -0.4], front: false, radius: 0.4 },
    ],
  };
}

describe('EnterVehicleSystem', () => {
  describe('negative cases', () => {
    it('does nothing without an Enter press', () => {
      const h = setup();
      h.system.add(vehicleAt([2, 0, 0]));
      h.system.update(1);
      expect(h.ctrl.path).toBeNull();
    });

    it('ignores Enter when no car is in range', () => {
      const h = setup();
      h.system.add(vehicleAt([10, 0, 0])); // beyond ENTER_RANGE
      h.press(true);
      h.system.update(1);
      expect(h.ctrl.path).toBeNull();
    });

    it('keeps the door shut until the player has reached it', () => {
      const h = setup();
      const car = vehicleAt([2, 0, 0]);
      h.system.add(car);
      h.press(true);
      h.system.update(1); // approaching, not arrived
      expect(doorAngle(car)).toBeCloseTo(0);
    });

    it('does not cancel once climbing in (movement input ignored mid-getin)', () => {
      const h = setup();
      const car = vehicleAt([2, 0, 0]);
      h.system.add(car);
      h.press(true);
      h.system.update(0.016); // approaching
      h.ctrl.arrived = true;
      h.system.update(1); // arrived → open → step into the doorway
      h.system.update(0.016); // doorway → climb in (phase 'getin', scripted)
      expect(h.ctrl.enabled).toBe(false);

      h.press(false);
      h.hold('KeyW', true); // try to bail out mid-getin
      h.system.update(0.5);
      h.system.fixedUpdate(2); // getin completes regardless of input
      expect(h.anim.clip).toBe('car_sit'); // committed to seating, not cancelled
    });

    it('does not drive while not seated', () => {
      const h = setup();
      h.system.add(vehicleAt([2, 0, 0]));
      h.hold('KeyW', true);
      h.system.fixedUpdate(0.1); // idle, not in the car
      expect(h.phys.engine).toBe(0);
    });

    it('cuts existing engine and steering immediately when live driving eligibility becomes false', () => {
      const h = setup();
      let allowed = true;
      const car = { ...vehicleAt([2, 0, 0]), canDrive: (): boolean => allowed };
      seatPlayer(h, car);
      h.hold('KeyW', true);
      h.hold('KeyD', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBeGreaterThan(0);
      expect(Math.abs(h.phys.steer)).toBeGreaterThan(0);
      allowed = false;
      h.system.fixedUpdate(0.016);
      expect(h.phys.engine).toBe(0);
      expect(h.phys.steer).toBe(0);
      expect(h.phys.brake).toBeGreaterThan(0);
      expect(h.system.isSeated()).toBe(true);
      expect(h.system.getActive()).toBe(car);
    });

    it('applies no engine force when seated off-throttle (coast brake only)', () => {
      const h = setup();
      seatPlayer(h, vehicleAt([2, 0, 0]));
      h.system.fixedUpdate(0.1); // seated, no keys
      expect(h.phys.engine).toBe(0);
      expect(h.phys.brake).toBeGreaterThan(0); // light idle brake
    });

    it('does not report braking on foot or while merely coasting off-throttle', () => {
      const h = setup();
      expect(h.system.isBraking()).toBe(false); // on foot
      seatPlayer(h, vehicleAt([2, 0, 0]));
      h.phys.speed = 5; // rolling forward, no keys → idle coast brake, not real braking
      h.system.fixedUpdate(0.1);
      expect(h.system.isBraking()).toBe(false);
    });

    it('canEnterExit is false when idle with no car in range', () => {
      const h = setup();
      expect(h.system.canEnterExit()).toBe(false); // no cars
      h.system.add(vehicleAt([10, 0, 0])); // beyond ENTER_RANGE
      expect(h.system.canEnterExit()).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('canEnterExit reports a car in range while idle', () => {
      const h = setup();
      h.system.add(vehicleAt([2, 0, 0]));
      expect(h.system.canEnterExit()).toBe(true);
    });

    it('canEnterExit stays true while seated (can exit)', () => {
      const h = setup();
      seatPlayer(h, vehicleAt([2, 0, 0]));
      expect(h.system.canEnterExit()).toBe(true);
    });

    it('approaches the driver door directly from the driver side', () => {
      const h = setup();
      h.system.add(vehicleAt([2, 0, 0])); // player local x = -2 (driver side) → straight
      h.press(true);
      h.system.update(1);
      expect(h.ctrl.path).toHaveLength(1);
      expect(h.ctrl.path?.[0][0]).toBeCloseTo(0.8); // entry = 2 + (0 - 1.2)
    });

    it('routes around the nearer bumper from the passenger side', () => {
      const h = setup();
      h.system.add(vehicleAt([-3, 0, 0])); // player on the +X (passenger) side in vehicle space
      h.press(true);
      h.system.update(1);
      expect(h.ctrl.path).toHaveLength(3);
    });

    it('hands control back when the player feeds movement during the run-up (after a short hold)', () => {
      const h = setup();
      h.system.add(vehicleAt([2, 0, 0]));
      h.press(true);
      h.system.update(0.016); // begin approach
      expect(h.ctrl.path).toHaveLength(1); // running to the door
      h.press(false); // release Enter
      h.hold('KeyW', true); // player takes over

      h.system.update(0.1); // held 0.1 s < threshold → still auto-running
      expect(h.ctrl.path).toHaveLength(1);
      h.system.update(0.1); // held 0.2 s ≥ threshold → control returns
      expect(h.ctrl.path).toEqual([]); // empty path = manual control restored
    });

    it('auto-cancels the run-up when the path is blocked (no progress), so Tommy stops running in place', () => {
      const h = setup(); // player position is fixed → never progresses toward the door
      h.system.add(vehicleAt([2, 0, 0]));
      h.press(true);
      h.system.update(0.016); // approaching
      h.press(false);
      expect(h.ctrl.path).toHaveLength(1);

      h.system.update(1); // ~1 s stalled, under the timeout → still running
      expect(h.ctrl.path).toHaveLength(1);
      h.system.update(1); // ~2 s stalled, over the timeout → cancelled
      expect(h.ctrl.path).toEqual([]);
    });

    it('opens the driver door once the player arrives', () => {
      const h = setup();
      const car = vehicleAt([2, 0, 0]);
      h.system.add(car);
      h.press(true);
      h.system.update(0.016); // approaching
      h.ctrl.arrived = true;
      h.system.update(1); // arrived → door swings open
      expect(doorAngle(car)).toBeCloseTo(Math.PI / 3);
    });

    it('steps into the doorway, climbs in (gates + getin clip), then sits and shuts the door', () => {
      const h = setup();
      const car = vehicleAt([2, 0, 0]);
      h.system.add(car);
      h.press(true);
      h.system.update(0.016); // approaching
      h.ctrl.arrived = true;
      h.system.update(1); // arrived → open door → step into the doorway
      h.system.update(0.016); // at the doorway → climb in
      expect(h.ctrl.enabled).toBe(false);
      expect(h.anim.clip).toBe('car_getin_lhs');

      h.system.fixedUpdate(2); // getin slide elapses (fixed step) → seated
      expect(h.anim.clip).toBe('car_sit');
      expect(h.phys.teleports.length).toBeGreaterThan(0);
      expect(h.anim.cameraAzimuth).toBeCloseTo(0); // heading 0 → camera behind the car's rear

      h.system.update(1); // door pulled shut
      expect(doorAngle(car)).toBeCloseTo(0);
    });

    it('seats the player facing the car forward (drive-ready)', () => {
      const h = setup();
      const car = vehicleAt([2, 0, 0]);
      h.system.add(car);
      h.press(true);
      h.system.update(0.016);
      h.ctrl.arrived = true;
      h.system.update(1);
      h.system.update(0.016);
      h.system.fixedUpdate(2); // seated
      expect(h.anim.facing).toBeCloseTo(0); // faces car forward (+Y at heading 0)

      h.system.update(1); // door pulled shut
      expect(doorAngle(car)).toBeCloseTo(0);
    });

    it('exits the car on Enter: reopens, climbs out, restores control, shuts the door', () => {
      const h = setup();
      const car = vehicleAt([2, 0, 0]);
      h.system.add(car);
      // Enter and sit.
      h.press(true);
      h.system.update(0.016); // approaching
      h.ctrl.arrived = true;
      h.system.update(1); // open → stepin
      h.system.update(0.016); // doorway → getin
      h.system.fixedUpdate(2); // getin slide (fixed step) → seated
      expect(h.anim.clip).toBe('car_sit');

      // Now exit (stationary → coast-to-stop completes immediately on the fixed step).
      h.press(false);
      h.system.update(0.016); // release Enter
      h.press(true);
      h.system.update(0.016); // seated + Enter → 'stopping'
      h.system.fixedUpdate(0.016); // already stopped → begin exit (open the door)
      h.system.update(1); // door open → climb out (phase 'exiting')
      expect(h.anim.clip).toBe('car_getout_lhs');
      expect(h.ctrl.enabled).toBe(false); // still gated mid-exit

      h.system.fixedUpdate(2); // climb-out slide (fixed step) → control restored
      expect(h.ctrl.enabled).toBe(true);
      expect(h.anim.clip).toBeNull();
      expect(h.anim.facing).toBeCloseTo(Math.PI / 2); // heading 0 → faces −X, away from the car body
      expect(h.anim.cameraAzimuth).toBeCloseTo(Math.PI / 2); // camera swings behind, looking away from the car

      h.system.update(1); // door shut behind
      expect(doorAngle(car)).toBeCloseTo(0);
    });

    it('aims the exit camera along a train hull instead of back over it', () => {
      const h = setup();
      const train: EnterableVehicle = { ...vehicleAt([2, 0, 0]), heading: 0.4, kind: 'train' };
      h.phys.rotation = [0, 0, Math.sin(0.2), Math.cos(0.2)]; // body yaw 0.4 rad
      seatPlayer(h, train);
      h.press(true);
      h.system.update(0.016); // seated + Enter → 'stopping'
      h.system.fixedUpdate(0.016); // already stopped → begin exit
      h.system.update(1); // door open → climb out
      h.system.fixedUpdate(2); // climb-out slide → exited
      expect(h.ctrl.enabled).toBe(true);
      expect(h.anim.cameraAzimuth).toBeCloseTo(0.4); // the hull's heading, not the outward facing
      expect(h.anim.facing).not.toBeCloseTo(0.4); // the ped still faces away from the car
    });

    it('drives forward on throttle', () => {
      const h = setup();
      seatPlayer(h, vehicleAt([2, 0, 0]));
      h.hold('KeyW', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBeGreaterThan(0);
      expect(h.phys.brake).toBe(0);
    });

    it('brakes when reversing key is held while moving forward', () => {
      const h = setup();
      seatPlayer(h, vehicleAt([2, 0, 0]));
      h.phys.speed = 5; // already rolling forward
      h.hold('KeyS', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.brake).toBeGreaterThan(0);
      expect(h.phys.engine).toBe(0);
    });

    it('reverses when back is held at rest', () => {
      const h = setup();
      seatPlayer(h, vehicleAt([2, 0, 0]));
      h.phys.speed = 0;
      h.hold('KeyS', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBeLessThan(0);
    });

    it('steers the front wheels toward the input', () => {
      const h = setup();
      seatPlayer(h, vehicleAt([2, 0, 0]));
      h.hold('KeyD', true);
      h.system.fixedUpdate(0.2);
      h.system.fixedUpdate(0.2);
      expect(h.phys.steer).not.toBe(0);
    });

    it('parks the car (brakes to a stop) when the player begins exiting', () => {
      const h = setup();
      seatPlayer(h, vehicleAt([2, 0, 0]));
      h.press(true);
      h.system.update(0.016); // seated + Enter → 'stopping'
      h.system.fixedUpdate(0.016); // stationary → startExit parks the car
      expect(h.phys.parked).toBeGreaterThan(0);
    });

    it('coasts to a stop before exiting when moving (does not exit a moving car)', () => {
      const h = setup();
      seatPlayer(h, vehicleAt([2, 0, 0]));
      h.phys.speed = 10; // moving forward
      h.press(true);
      h.system.update(0.016); // → 'stopping'
      h.system.fixedUpdate(0.016); // still moving → brakes, stays in the car
      expect(h.phys.brake).toBeGreaterThan(0);
      expect(h.phys.parked).toBe(0); // not exited yet
      h.phys.speed = 0; // now stopped
      h.system.fixedUpdate(0.016); // → startExit
      expect(h.phys.parked).toBeGreaterThan(0);
    });

    it('reports braking when pressing back while rolling forward (brake lights on)', () => {
      const h = setup();
      seatPlayer(h, vehicleAt([2, 0, 0]));
      h.phys.speed = 5; // rolling forward
      h.hold(CONTROLS.back, true); // S while moving forward → full brake
      h.system.fixedUpdate(0.1);
      expect(h.system.isBraking()).toBe(true);
    });
  });

  describe('multiplayer gating (enter filter / forced seat)', () => {
    describe('negative cases', () => {
      it('Enter skips cars the enter filter rejects (non-server vehicles while online)', () => {
        const h = setup();
        const car = vehicleAt([2, 0, 0]);
        h.system.add(car);
        h.system.setEnterFilter(() => false);
        h.press(true);
        h.system.update(1);
        expect(h.ctrl.path).toBeNull();
        expect(h.system.canEnterExit()).toBe(false);
        h.system.setEnterFilter(null);
        expect(h.system.canEnterExit()).toBe(true);
      });

      it('a forced passenger has no driving authority (RPC 70 seat != 0)', () => {
        const h = setup();
        const car = vehicleAt([2, 0, 0]);
        h.system.add(car);
        h.system.forceSeat(car, true);
        expect(h.system.isSeated()).toBe(true);
        h.hold('KeyW', true);
        h.hold('KeyD', true);
        h.system.fixedUpdate(0.1);
        expect(h.phys.engine).toBe(0); // throttle dead-ends
        expect(h.phys.brake).toBe(0);
        expect(h.phys.steer).toBe(0);
        expect(h.phys.controls).toBe(0);
      });
    });

    describe('positive cases', () => {
      it('forceSeat seats the player instantly and driving works (RPC 70 path)', () => {
        const h = setup();
        const car = vehicleAt([2, 0, 0]);
        h.system.add(car);
        h.system.forceSeat(car);
        expect(h.system.isSeated()).toBe(true);
        expect(h.system.getActive()).toBe(car);
        expect(h.anim.clip).toBe('car_sit');
        expect(h.ctrl.enabled).toBe(false);
        expect(h.phys.teleports[h.phys.teleports.length - 1]).toEqual([2 - 0.4, 0, -0.16]); // snapped onto the seat
        h.hold('KeyW', true);
        h.system.fixedUpdate(0.1);
        expect(h.phys.engine).toBeGreaterThan(0); // driving immediately, no sequence
      });

      it('allows ordinary Enter exit while driving eligibility is false', () => {
        const h = setup();
        const car = { ...vehicleAt([2, 0, 0]), canDrive: (): boolean => false };
        seatPlayer(h, car);
        h.press(true);
        h.system.update(0.016);
        h.system.fixedUpdate(0.016);
        h.system.update(1);
        h.system.fixedUpdate(2);
        expect(h.ctrl.enabled).toBe(true);
        expect(h.system.isSeated()).toBe(false);
        expect(h.system.isBusy()).toBe(false);
      });

      it('resumes ordinary driver controls after eligibility returns without granting passenger authority', () => {
        const h = setup();
        let allowed = false;
        const car = { ...vehicleAt([2, 0, 0]), canDrive: (): boolean => allowed };
        h.system.add(car);
        h.system.forceSeat(car);
        h.hold('KeyW', true);
        h.system.fixedUpdate(0.1);
        expect(h.phys.engine).toBe(0);
        allowed = true;
        h.system.fixedUpdate(0.1);
        expect(h.phys.engine).toBeGreaterThan(0);
        h.system.eject();
        const previousControls = h.phys.controls;
        h.system.forceSeat(car, true);
        h.system.fixedUpdate(0.1);
        expect(h.phys.controls).toBe(previousControls);
      });

      it('a forced passenger exits on Enter like a driver', () => {
        const h = setup();
        const car = vehicleAt([2, 0, 0]);
        h.system.add(car);
        h.system.forceSeat(car, true);
        h.press(true);
        h.system.update(0.016); // seated + Enter → 'stopping'
        h.system.fixedUpdate(0.016); // already stopped → begin exit (open the door)
        h.system.update(1); // door open → climb out (phase 'exiting')
        h.system.fixedUpdate(2); // climb-out slide → control restored
        expect(h.ctrl.enabled).toBe(true);
        expect(h.system.isSeated()).toBe(false);
        expect(h.system.isBusy()).toBe(false);

        // The next forced seat regains driving authority (a driver seat).
        const again = vehicleAt([2, 0, 0]);
        h.system.add(again);
        h.system.forceSeat(again);
        h.hold('KeyW', true);
        h.system.fixedUpdate(0.1);
        expect(h.phys.engine).toBeGreaterThan(0);
      });

      it('forceSeat is a no-op unless idle (an own enter always finishes first)', () => {
        const h = setup();
        const own = vehicleAt([2, 0, 0]);
        h.system.add(own);
        seatPlayer(h, own);
        const other = vehicleAt([-3, 0, 0]);
        h.system.add(other);
        h.system.forceSeat(other);
        expect(h.system.getActive()).toBe(own);
      });
    });
  });

  describe('eject (the debug-teleport seam, 2026-10-17 finding 6)', () => {
    it('instantly ends a forced seat: on foot, manual control, no active car', () => {
      const h = setup();
      h.system.forceSeat(vehicleAt([5, 0, 0]), false);
      expect(h.system.isBusy()).toBe(true);
      h.system.eject();
      expect(h.system.isBusy()).toBe(false);
      expect(h.system.isSeated()).toBe(false);
      expect(h.system.getActive()).toBeNull();
      expect(h.ctrl.enabled).toBe(true); // manual control back
      expect(h.anim.clip).toBeNull(); // no scripted car-sit pose
      expect(h.ctrl.path).toEqual([]); // any auto-path cancelled
    });

    it('ejects mid-sequence too (approach), not only once seated', () => {
      const h = setup();
      const car = vehicleAt([2, 0, 0]);
      h.system.add(car);
      h.press(true);
      h.system.update(0.016); // approaching (auto-path to the doorway)
      expect(h.system.isBusy()).toBe(true);
      h.system.eject();
      expect(h.system.isBusy()).toBe(false);
      expect(h.ctrl.path).toEqual([]);
    });

    it('is a no-op from idle', () => {
      const h = setup();
      h.system.eject();
      expect(h.system.isBusy()).toBe(false);
    });

    it('leaves the system idle so a later forced seat still works (derby re-seats leavers)', () => {
      const h = setup();
      h.system.forceSeat(vehicleAt([5, 0, 0]), true);
      h.system.eject();
      h.system.forceSeat(vehicleAt([6, 0, 0]), false); // must not be rejected
      expect(h.system.isSeated()).toBe(true);
    });
  });
});

describe('specialized vehicle seating and input', () => {
  describe('negative cases', () => {
    it('does not give a boat passenger throttle or rudder authority', () => {
      const h = setup();
      const boat = { ...vehicleAt([0, 0, 0]), controller: null, kind: 'boat' as const, ridingClip: 'drive_boat' };
      h.system.forceSeat(boat, true);
      h.hold('KeyW', true);
      h.hold('KeyD', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.boat).toEqual({ brake: 0, steer: 0, throttle: 0 });
      expect(h.phys.engine).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('routes boat input to water forces without requiring a raycast wheel controller', () => {
      const h = setup();
      const boat = { ...vehicleAt([0, 0, 0]), controller: null, kind: 'boat' as const, ridingClip: 'drive_boat' };
      h.system.forceSeat(boat);
      h.hold('KeyW', true);
      h.hold('KeyD', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.boat.throttle).toBe(1);
      expect(h.phys.boat.steer).toBeLessThan(0);
      expect(h.phys.boat.brake).toBe(0);
      expect(h.anim.clip).toBe('drive_boat');
      h.hold('KeyW', false);
      h.hold('KeyD', false);
      h.press(true);
      h.system.update(0.016);
      h.system.fixedUpdate(0.016);
      expect(h.phys.boat.brake).toBe(1);
      expect(h.phys.parked).toBe(0);
    });

    it('keeps the native bike riding pose through forced seating and physics placement', () => {
      const h = setup();
      const bike = { ...vehicleAt([0, 0, 0]), kind: 'bike' as const, ridingClip: 'bikes_ride' };
      h.system.forceSeat(bike);
      expect(h.anim.clip).toBe('bikes_ride');
      h.system.fixedUpdate(0.1);
      expect(h.anim.clip).toBe('bikes_ride');
    });
  });
});

describe('shared driver control permission', () => {
  describe('negative cases', () => {
    it('lets a permission-disabled boat coast without thrust, rudder or a forced brake', () => {
      const h = setup();
      let enabled = true;
      h.system.forceSeat({
        ...vehicleAt([0, 0, 0]),
        controller: null,
        controlsEnabled: (): boolean => enabled,
        kind: 'boat',
      });
      h.hold('KeyW', true);
      h.hold('KeyD', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.boat.throttle).toBe(1);
      expect(h.phys.boat.steer).not.toBe(0);
      enabled = false;
      h.hold('Space', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.boat).toEqual({ brake: 0, steer: -0, throttle: 0 });
      expect(h.phys.holds).toBe(0);
      expect(h.phys.parked).toBe(0);
      expect(h.system.isSeated()).toBe(true);
    });

    it('immediately cuts disabled propulsion and steering without pinning or applying a false held handbrake', () => {
      const h = setup();
      let enabled = true;
      const car = { ...vehicleAt([0, 0, 0]), controlsEnabled: (): boolean => enabled };
      h.system.forceSeat(car);
      h.hold('KeyW', true);
      h.hold('KeyD', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBeGreaterThan(0);
      expect(h.phys.steer).not.toBe(0);
      h.phys.speed = 12;
      enabled = false;
      h.hold('Space', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBe(0);
      expect(h.phys.steer).toBe(0);
      expect(h.phys.brake).toBeLessThan(50); // existing passive coast brake, not a held parking brake
      expect(h.phys.holds).toBe(0);
      expect(h.system.driverInput()).toEqual({
        enabled: false,
        exit: false,
        handbrake: false,
        horn: false,
        lean: 0,
        steerInput: 0,
        throttle: 0,
      });
      expect(h.system.isBusy()).toBe(true);
      expect(h.system.getActive()).toBe(car);
      enabled = true;
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBe(0);
      expect(h.phys.steer).toBe(0);
      expect(h.phys.brake).toBeLessThan(50);
      for (const key of ['KeyW', 'KeyD', 'Space']) h.hold(key, false);
      h.system.fixedUpdate(0.1);
      h.hold('KeyW', true);
      h.hold('KeyD', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBeGreaterThan(0);
      expect(h.phys.steer).not.toBe(0);
    });

    it('clears paused controls before resume and requires held throttle to be released', () => {
      const h = setup();
      h.system.forceSeat(vehicleAt([0, 0, 0]));
      h.hold('KeyW', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBeGreaterThan(0);
      h.config.gameState = 'pause';
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBe(0);
      expect(h.system.driverInput().enabled).toBe(false);
      expect(h.system.canEnterExit()).toBe(false);
      h.config.gameState = 'play';
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBe(0);
      h.hold('KeyW', false);
      h.system.fixedUpdate(0.1);
      h.hold('KeyW', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBeGreaterThan(0);
    });

    it('blocks frozen manual driver and passenger exits without a false accepted-exit pulse', () => {
      for (const passenger of [false, true]) {
        const h = setup();
        let enabled = false;
        h.system.forceSeat({ ...vehicleAt([0, 0, 0]), controlsEnabled: (): boolean => enabled }, passenger);
        h.press(true);
        h.system.update(0.016);
        expect(h.system.acceptedExitInput()).toBe(false);
        expect(h.system.isSeated()).toBe(true);
        expect(h.system.canEnterExit()).toBe(false);
        enabled = true;
        h.system.update(0.016);
        expect(h.system.acceptedExitInput()).toBe(false);
        expect(h.system.isSeated()).toBe(true);
        h.press(false);
        h.system.update(0.016);
        h.press(true);
        h.system.update(0.016);
        expect(h.system.acceptedExitInput()).toBe(true);
        h.system.update(0.016);
        expect(h.system.acceptedExitInput()).toBe(false);
      }
    });

    it('does not advertise an internal stop task as a held player handbrake', () => {
      const h = setup();
      h.system.forceSeat(vehicleAt([0, 0, 0]));
      h.phys.speed = 10;
      h.system.requestExit();
      h.system.fixedUpdate(0.1);
      expect(h.phys.brake).toBeGreaterThan(100);
      expect(h.system.driverInput()).toMatchObject({ handbrake: false, steerInput: 0, throttle: 0 });
      expect(h.system.isBusy()).toBe(true);
    });
  });

  describe('positive cases', () => {
    it('completes authoritative driver and passenger removal even when player input is disabled', () => {
      for (const passenger of [false, true]) {
        const h = setup();
        h.system.add(vehicleAt([0, 0, 0]));
        h.system.forceSeat({ ...vehicleAt([0, 0, 0]), controlsEnabled: (): boolean => false }, passenger);
        h.hold('KeyW', true);
        h.hold('Space', true);
        h.system.requestExit(); // RPC71/programmatic removal bypasses manual input permission
        h.system.fixedUpdate(0.1);
        h.system.update(1);
        h.system.fixedUpdate(2);
        expect(h.system.isBusy()).toBe(false);
        expect(h.system.acceptedExitInput()).toBe(false);
        expect(h.phys.sensor).toBe(false);
        expect(h.phys.following).toBeNull();
      }
    });

    it('uses the same permission and release policy for actual bike lean torque input', () => {
      const h = setup();
      let enabled = false;
      h.system.forceSeat({ ...vehicleAt([0, 0, 0]), controlsEnabled: (): boolean => enabled, kind: 'bike' });
      h.hold('ArrowUp', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.bikeLean).toBe(0);
      enabled = true;
      h.system.fixedUpdate(0.1);
      expect(h.phys.bikeLean).toBe(0);
      h.hold('ArrowUp', false);
      h.system.fixedUpdate(0.1);
      h.hold('ArrowUp', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.bikeLean).toBe(1);
      expect(h.system.driverInput().lean).toBe(1);
    });
  });
});

describe('live engine and manual door permissions', () => {
  describe('negative cases', () => {
    it('rejects a locked nearby car and does not start an approach', () => {
      const h = setup();
      h.system.add({ ...vehicleAt([2, 0, 0]), canEnter: (): boolean => false });
      expect(h.system.canEnterExit()).toBe(false);
      h.press(true);
      h.system.update(0.016);
      expect(h.system.isBusy()).toBe(false);
      expect(h.ctrl.path).toBeNull();
      expect(h.phys.ignored).toBe(false);
    });

    it('cancels when a lock arrives during approach, opening, step-in or the final climb-in fixed step', () => {
      for (const phase of ['approaching', 'opening', 'stepin', 'getin']) {
        const h = setup([1, 0, 0]);
        let unlocked = true;
        const car = { ...vehicleAt([2, 0, 0]), canEnter: (): boolean => unlocked };
        h.system.add(car);
        h.press(true);
        h.system.update(0.016);
        if (phase !== 'approaching') {
          h.ctrl.arrived = true;
          h.system.update(phase === 'opening' ? 0.016 : 1);
        }
        if (phase === 'getin') {
          h.system.update(0.016);
          expect(h.ctrl.enabled).toBe(false);
          expect(h.phys.sensor).toBe(true);
          h.system.fixedUpdate(0.5);
        }
        unlocked = false;
        // A network lock can arrive between ordinary updates, immediately before commit.
        if (phase === 'getin') h.system.fixedUpdate(2);
        else h.system.update(0.016);
        expect(h.system.isBusy()).toBe(false);
        expect(h.system.isSeated()).toBe(false);
        expect(h.ctrl.path).toEqual([]);
        expect(h.ctrl.enabled).toBe(true);
        expect(h.phys.sensor).toBe(false);
        expect(h.anim.clip).toBeNull();
        expect(h.phys.following).toBeNull();
        expect(h.phys.ignored).toBe(true); // restore collision only after the player walks clear
      }
    });

    it('cuts a real moving chassis motor immediately without pinning, clearing momentum, steering or native intent', async () => {
      const physics = new PhysicsWorld(await initRapier());
      try {
        const player = physics.createKinematicCapsule([5, 0, 8], 0.3, 0.6);
        const h = setup([5, 0, 8], { collider: player.collider, physics });
        const car = vehicleAt([0, 0, 8]);
        const vehicle = physics.createDynamicVehicle(
          car.position,
          0,
          null,
          car.handling.mass,
          car.wheels,
          car.halfExtents,
        );
        Object.assign(car, vehicle);
        let engineOn = true;
        car.canPropel = (): boolean => engineOn;
        h.system.forceSeat(car);
        h.hold('KeyW', true);
        h.hold('KeyD', true);
        h.system.fixedUpdate(0.1);
        expect(vehicle.controller.wheelEngineForce(0)).toBeGreaterThan(0);
        physics.setLinvel(car.body, [0, 12, 0]);
        const before = physics.readBody(car.body).position;
        engineOn = false;
        h.system.fixedUpdate(0.1);
        for (let wheel = 0; wheel < car.wheels.length; wheel += 1) {
          expect(vehicle.controller.wheelEngineForce(wheel)).toBe(0);
          expect(vehicle.controller.wheelBrake(wheel)).toBe(0);
        }
        expect(vehicle.controller.wheelSteering(0)).not.toBe(0);
        expect(physics.getLinvel(car.body)).toEqual([0, 12, 0]);
        expect(h.system.driverInput()).toMatchObject({ enabled: true, steerInput: 1, throttle: 1 });
        expect(h.system.getActive()).toBe(car);
        expect(h.system.isSeated()).toBe(true);
        physics.step(0.1);
        expect(physics.readBody(car.body).position[1]).toBeGreaterThan(before[1] + 1);
        expect(physics.readBody(car.body).position[2]).toBeLessThan(before[2]);
        h.hold('KeyW', false);
        h.hold('KeyS', true);
        physics.setLinvel(car.body, [0, 5, 0]);
        h.system.fixedUpdate(0.1);
        expect(vehicle.controller.wheelBrake(0)).toBeGreaterThan(0);
        expect(vehicle.controller.wheelEngineForce(0)).toBe(0);
        physics.setLinvel(car.body, [0, 0, 0]);
        h.system.fixedUpdate(0.1);
        expect(physics.getLinvel(car.body)).toEqual([0, 0, 0]); // no reverse seed from an off engine
        expect(vehicle.controller.wheelEngineForce(0)).toBe(0);
        h.hold('Space', true);
        h.system.fixedUpdate(0.1);
        expect(vehicle.controller.wheelBrake(0)).toBeGreaterThan(0);
      } finally {
        physics.dispose();
      }
    });

    it('cuts a boat motor while preserving its rudder, handbrake and rider task', () => {
      const h = setup();
      const boat = {
        ...vehicleAt([0, 0, 0]),
        canPropel: (): boolean => false,
        controller: null,
        kind: 'boat' as const,
      };
      h.system.forceSeat(boat);
      h.hold('KeyW', true);
      h.hold('KeyD', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.boat.throttle).toBe(0);
      expect(h.phys.boat.steer).not.toBe(0);
      expect(h.phys.boat.brake).toBe(0);
      h.hold('Space', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.boat.brake).toBe(1);
      expect(h.system.isSeated()).toBe(true);
      expect(h.phys.holds).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('takes a live unlock on the next manual entry without replacing the vehicle', () => {
      const h = setup();
      let unlocked = false;
      const car = { ...vehicleAt([2, 0, 0]), canEnter: (): boolean => unlocked };
      h.system.add(car);
      expect(h.system.canEnterExit()).toBe(false);
      unlocked = true;
      expect(h.system.canEnterExit()).toBe(true);
      h.press(true);
      h.system.update(0.016);
      h.ctrl.arrived = true;
      h.system.update(1);
      h.system.update(0.016);
      h.system.fixedUpdate(2);
      expect(h.system.isSeated()).toBe(true);
      expect(h.system.getActive()).toBe(car);
    });

    it('allows authoritative driver/passenger force-seat and normal exit despite locked doors and an off engine', () => {
      for (const passenger of [false, true]) {
        const h = setup();
        const car = { ...vehicleAt([0, 0, 0]), canEnter: (): boolean => false, canPropel: (): boolean => false };
        h.system.add(car);
        h.system.forceSeat(car, passenger);
        h.system.fixedUpdate(0.1);
        expect(h.system.isSeated()).toBe(true);
        expect(h.system.canEnterExit()).toBe(true);
        h.press(true);
        h.system.update(0.016);
        expect(h.system.acceptedExitInput()).toBe(true);
        h.system.fixedUpdate(0.1);
        h.system.update(1);
        h.system.fixedUpdate(2);
        expect(h.system.isBusy()).toBe(false);
        expect(h.ctrl.enabled).toBe(true);
        expect(h.phys.engine).toBe(0);
        if (passenger) {
          expect(h.phys.controls).toBe(0);
          expect(h.phys.parked).toBe(0);
        }
      }
    });

    it('resumes motor force from the currently held intent after engine-on without changing the rider permission', () => {
      const h = setup();
      let engineOn = false;
      const car = { ...vehicleAt([0, 0, 0]), canPropel: (): boolean => engineOn };
      h.system.forceSeat(car);
      h.hold('KeyW', true);
      h.hold('KeyD', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBe(0);
      expect(h.system.driverInput().throttle).toBe(1);
      engineOn = true;
      h.system.fixedUpdate(0.1);
      expect(h.phys.engine).toBeGreaterThan(0);
      h.hold('KeyW', false);
      h.system.fixedUpdate(0.1);
      expect(h.phys.brake).toBeGreaterThan(0); // ordinary passive coast brake remains
      expect(h.phys.brake).toBeLessThan(50);
    });
  });
});

describe('received passenger pose and exit', () => {
  describe('negative cases', () => {
    it('keeps the rider seated when actual exit capsule clearance is obstructed', () => {
      const h = setup();
      const car = vehicleAt([0, 0, 0]);
      h.system.add(car);
      h.system.forceSeat(car, true);
      h.phys.exitPosition = null;
      h.system.requestExit();
      h.system.fixedUpdate(0.1);
      h.system.update(1);
      h.system.fixedUpdate(2);
      expect(h.system.isSeated()).toBe(true);
      expect(h.ctrl.enabled).toBe(false);
      expect(h.phys.sensor).toBe(true);
      expect(h.phys.following).toBe(car.object);
      expect(h.phys.moveBodies.every((moveBody) => !moveBody)).toBe(true);
      expect(h.phys.controls).toBe(0);
      expect(h.anim.clip).toBe('car_sit');
    });

    it('never drives, brakes, parks or pins a moving passenger vehicle through exit', () => {
      const h = setup();
      const car = vehicleAt([0, 0, 0]);
      h.system.add(car);
      h.system.forceSeat(car, true);
      h.phys.speed = 25;
      for (const key of ['KeyW', 'KeyD', 'Space', 'ArrowUp']) h.hold(key, true);
      h.system.fixedUpdate(0.1);
      h.system.requestExit();
      h.system.fixedUpdate(0.1);
      h.system.update(1);
      h.system.fixedUpdate(2);
      expect(h.phys.controls).toBe(0);
      expect(h.phys.parked).toBe(0);
      expect(h.phys.holds).toBe(0);
      expect(h.system.isBraking()).toBe(false);
      expect(h.system.isBusy()).toBe(false);
    });

    it('does not infer passenger bike fall-off from remote pose or abrupt speed changes', () => {
      const h = setup();
      const bike = { ...vehicleAt([0, 0, 0]), kind: 'bike' as const, ridingClip: 'bikes_ride' };
      h.system.forceSeat(bike, true);
      h.phys.speed = 30;
      h.system.fixedUpdate(0.1);
      h.phys.speed = 0;
      h.phys.rotation = [1, 0, 0, 0];
      h.system.fixedUpdate(2);
      expect(h.system.isSeated()).toBe(true);
      expect(h.system.riderSnapshot().lastFall).toBeNull();
      expect(h.ctrl.inherited).toBeNull();
      expect(h.phys.controls).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('applies the collision-supported standing center only when the leave clip completes', () => {
      const h = setup();
      const car = vehicleAt([0, 0, 0]);
      h.system.add(car);
      h.system.forceSeat(car, true);
      h.phys.exitPosition = [1.35, 0, 0.92];
      h.system.requestExit();
      h.system.fixedUpdate(0.1);
      h.system.update(1);
      h.system.fixedUpdate(0.6);
      expect(h.phys.teleports[h.phys.teleports.length - 1][2]).toBeCloseTo(-0.08);
      expect(h.phys.moveBodies.every((moveBody) => !moveBody)).toBe(true);
      h.system.fixedUpdate(0.6);
      expect(h.phys.teleports[h.phys.teleports.length - 1]).toEqual([1.35, 0, 0.92]);
      expect(h.ctrl.enabled).toBe(true);
      expect(h.phys.sensor).toBe(false);
    });

    it('places every passenger row through the current full chassis transform without changing the driver anchor', () => {
      const h = setup();
      const car = { ...vehicleAt([0, 0, 0]), rearSeatLocal: [-0.6, -1.4, 0.2] as Vec3 };
      const anchors: Vec3[] = [
        [0.4, 0, -0.16],
        [-0.6, -1.4, 0.2],
        [0.6, -1.4, 0.2],
        [-0.6, -2.3, 0.2],
      ];
      const rotation = new Quaternion()
        .setFromAxisAngle(new Vector3(0, 0, 1), 1.2)
        .multiply(new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.3));
      h.phys.rotation = rotation.toArray();
      for (let seat = 1; seat <= anchors.length; seat += 1) {
        h.phys.position = [seat * 10, 20, 4];
        h.system.forceSeat(car, true, seat);
        h.system.fixedUpdate(1 / 60);
        const expected = new Vector3(...anchors[seat - 1])
          .applyQuaternion(rotation)
          .add(new Vector3(...h.phys.position));
        h.phys.teleports[h.phys.teleports.length - 1].forEach((value, axis) =>
          expect(value).toBeCloseTo(expected.toArray()[axis], 8),
        );
        expect(h.phys.following).toBe(car.object);
        expect(h.phys.moveBodies.every((moveBody) => !moveBody)).toBe(true);
        expect(car.seatLocal).toEqual([-0.4, 0, -0.16]);
        h.system.eject();
      }
    });

    it('keeps the rider in the received seat while the door opens and follows the moving exit doorway', () => {
      const h = setup();
      const car = vehicleAt([0, 0, 0]);
      h.system.add(car);
      h.system.forceSeat(car, true, 1);
      h.phys.speed = 20;
      h.system.requestExit();
      h.system.fixedUpdate(0.1);
      h.phys.position = [8, 4, 2];
      h.phys.rotation = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2).toArray();
      h.system.fixedUpdate(0.1); // door has not opened yet
      expect(h.phys.teleports[h.phys.teleports.length - 1]).toEqual([8, 4.4, 1.84]);
      h.system.update(1); // open door, start leave clip
      h.phys.position = [15, 9, 3];
      h.system.fixedUpdate(0.6);
      const halfway = h.phys.teleports[h.phys.teleports.length - 1];
      expect(halfway[0]).toBeCloseTo(15);
      expect(halfway[1]).toBeCloseTo(9 + (0.4 + 1.35) / 2);
      expect(halfway[2]).toBeCloseTo(3 - 0.08);
      expect(h.phys.following).toBe(car.object);
      expect(h.phys.moveBodies.every((moveBody) => !moveBody)).toBe(true);
      h.phys.position = [20, 12, 3];
      h.system.fixedUpdate(0.6);
      expect(h.phys.teleports[h.phys.teleports.length - 1][0]).toBeCloseTo(20);
      expect(h.phys.teleports[h.phys.teleports.length - 1][1]).toBeCloseTo(13.35);
      expect(h.phys.teleports[h.phys.teleports.length - 1][2]).toBeCloseTo(3);
      expect(h.ctrl.enabled).toBe(true);
      expect(h.phys.sensor).toBe(false);
      expect(h.phys.following).toBeNull();
      expect(h.phys.moveBodies[h.phys.moveBodies.length - 1]).toBe(true);
      expect(h.phys.holds).toBe(0);
    });
  });
});

describe('bike rider gameplay lifecycle', () => {
  describe('negative cases', () => {
    it('uses the source bicycle mass in both full and idle brake budgets', () => {
      const h = setup();
      const bike = { ...vehicleAt([0, 0, 0]), kind: 'bicycle' as const, ridingClip: 'bmx_ride' };
      bike.handling.mass = 100;
      bike.handling.brakeDecel = 19;
      h.system.forceSeat(bike);
      h.phys.speed = 12;
      h.system.fixedUpdate(1 / 60);
      expect(h.phys.brake).toBeCloseTo(2.53333, 3);
      h.hold('Space', true);
      h.system.fixedUpdate(1 / 60);
      expect(h.phys.brake).toBeCloseTo(31.6667, 3);
    });

    it('does not throw a rider during ordinary braking and lets bicycle coast in the ride pose', () => {
      const h = setup();
      const bike = { ...vehicleAt([0, 0, 0]), kind: 'bicycle' as const, ridingClip: 'mtb_ride' };
      h.system.forceSeat(bike);
      h.phys.speed = 12;
      h.system.fixedUpdate(1 / 60);
      h.phys.speed = 11.8;
      h.system.fixedUpdate(1 / 60);
      expect(h.system.isSeated()).toBe(true);
      expect(h.anim.clip).toBe('mtb_ride');
      expect(h.ctrl.inherited).toBeNull();
    });

    it('does not grant a passenger lean or pedalling authority', () => {
      const h = setup();
      h.system.forceSeat({ ...vehicleAt([0, 0, 0]), kind: 'bicycle', ridingClip: 'bmx_ride' }, true);
      h.hold('KeyW', true);
      h.hold('ArrowUp', true);
      h.system.fixedUpdate(1 / 60);
      expect(h.phys.bikeLean).toBe(0);
      expect(h.anim.clip).toBe('bmx_ride');
    });
  });

  describe('positive cases', () => {
    it('throws the rider with pre-impact momentum, clears driving, and recovers to normal on-foot/remount lifecycle', () => {
      const h = setup();
      const bike = { ...vehicleAt([0, 0, 0]), kind: 'bike' as const, ridingClip: 'bikes_ride' };
      h.system.add(bike);
      h.system.forceSeat(bike);
      h.phys.speed = 12;
      h.system.fixedUpdate(1 / 60);
      h.phys.speed = 2;
      h.system.fixedUpdate(1 / 60);
      expect(h.system.isSeated()).toBe(false);
      expect(h.system.getActive()).toBeNull();
      expect(h.ctrl.enabled).toBe(true);
      expect(h.ctrl.inherited).toEqual([0, 12, 0]);
      expect(h.phys.sensor).toBe(false);
      expect(h.phys.bikeActive).toBe(false);
      expect(h.phys.engine).toBe(0);
      expect(h.anim.clip).toBe('bike_fall_off');
      expect(h.system.riderSnapshot().lastFall?.reason).toBe('impact');
      expect(h.system.canEnterExit()).toBe(false);
      for (let i = 0; i < 60; i++) h.system.fixedUpdate(1 / 60);
      expect(h.anim.clip).toBeNull();
      expect(h.system.canEnterExit()).toBe(true);
      h.system.forceSeat(bike);
      expect(h.system.isSeated()).toBe(true);
      expect(h.phys.bikeActive).toBe(true);
    });

    it('ejects after a sustained overturn while retaining real angular seat momentum', () => {
      const h = setup();
      h.system.forceSeat({ ...vehicleAt([0, 0, 0]), kind: 'bike', ridingClip: 'bikes_ride' });
      h.phys.rotation = [1, 0, 0, 0];
      h.phys.angular = [1, 0, 0];
      for (let i = 0; i < 17; i++) h.system.fixedUpdate(1 / 60);
      expect(h.system.riderSnapshot().lastFall?.reason).toBe('tilt');
      expect(h.ctrl.inherited).not.toEqual([0, 0, 0]);
      expect(h.ctrl.enabled).toBe(true);
    });

    it('plays demanded native pedal/sprint clips with motion cadence and obeys lean keys', () => {
      const h = setup();
      const bike = { ...vehicleAt([0, 0, 0]), kind: 'bicycle' as const, ridingClip: 'choppa_ride' };
      let crankCadence = 0;
      bike.rig.setPedalCadence = (cadence: number): void => {
        crankCadence = cadence;
      };
      h.system.forceSeat(bike);
      h.phys.speed = 4;
      h.hold('KeyW', true);
      h.hold('ArrowUp', true);
      h.system.fixedUpdate(1 / 60);
      expect(h.anim.clip).toBe('choppa_pedal');
      expect(h.anim.speed).toBe(1);
      expect(crankCadence).toBe(2); // animation speed / source clip duration
      expect(h.phys.bikeLean).toBe(1);
      h.hold('ShiftLeft', true);
      h.system.fixedUpdate(1 / 60);
      expect(h.anim.clip).toBe('choppa_sprint');
      h.hold('KeyW', false);
      h.system.fixedUpdate(1 / 60);
      expect(h.anim.clip).toBe('choppa_ride');
      expect(crankCadence).toBe(0);
      h.hold('KeyW', true);
      h.system.fixedUpdate(1 / 60);
      expect(crankCadence).toBeGreaterThan(0);
      h.system.eject();
      expect(crankCadence).toBe(0);
    });
  });
});

describe('immediate vehicle input suspension', () => {
  describe('negative cases', () => {
    it('never writes controls, parks or pins the received passenger car and keeps the rider task', () => {
      const h = setup();
      const car = vehicleAt([0, 0, 0]);
      h.system.forceSeat(car, true);
      h.phys.speed = 20;
      const before = { controls: h.phys.controls, holds: h.phys.holds, parked: h.phys.parked };
      h.system.suspendControls();
      expect({ controls: h.phys.controls, holds: h.phys.holds, parked: h.phys.parked }).toEqual(before);
      expect(h.phys.speed).toBe(20);
      expect(h.system.getActive()).toBe(car);
      expect(h.system.isSeated()).toBe(true);
      expect(h.ctrl.enabled).toBe(false);
    });
    it('removes boat throttle and rudder immediately without inventing a handbrake or clearing velocity', () => {
      const h = setup();
      const car = { ...vehicleAt([0, 0, 0]), controller: null, kind: 'boat' as const };
      h.system.forceSeat(car);
      h.hold('KeyW', true);
      h.hold('KeyA', true);
      h.system.fixedUpdate(0.1);
      h.phys.speed = 8;
      expect(h.phys.boat.throttle).toBe(1);
      h.system.suspendControls();
      expect(h.phys.boat).toEqual({ brake: 0, steer: 0, throttle: 0 });
      expect(h.phys.speed).toBe(8);
      expect(h.system.getActive()).toBe(car);
    });
  });
  describe('positive cases', () => {
    it('clears a real chassis cached engine/steering before a physics step while preserving coast and ownership', async () => {
      const physics = new PhysicsWorld(await initRapier());
      try {
        const player = physics.createKinematicCapsule([5, 0, 8], 0.3, 0.6);
        const h = setup([5, 0, 8], { collider: player.collider, physics });
        const car = vehicleAt([0, 0, 8]);
        const vehicle = physics.createDynamicVehicle(
          car.position,
          0,
          null,
          car.handling.mass,
          car.wheels,
          car.halfExtents,
        );
        Object.assign(car, vehicle);
        h.system.forceSeat(car);
        h.hold('KeyW', true);
        h.hold('KeyD', true);
        h.hold('Space', true);
        h.system.fixedUpdate(0.1);
        h.hold('Space', false);
        h.system.fixedUpdate(0.1);
        expect(vehicle.controller.wheelEngineForce(0)).toBeGreaterThan(0);
        expect(vehicle.controller.wheelSteering(0)).not.toBe(0);
        physics.setLinvel(car.body, [0, 12, 0]);
        const before = physics.readBody(car.body).position;
        h.config.gameState = 'pause';
        h.system.suspendControls(); // no intervening fixedUpdate or render frame
        for (let wheel = 0; wheel < car.wheels.length; wheel += 1) {
          expect(vehicle.controller.wheelEngineForce(wheel)).toBe(0);
          expect(vehicle.controller.wheelSteering(wheel)).toBe(0);
          expect(vehicle.controller.wheelBrake(wheel)).toBeGreaterThan(0);
          expect(vehicle.controller.wheelBrake(wheel)).toBeLessThan(50);
        }
        expect(physics.getLinvel(car.body)).toEqual([0, 12, 0]);
        expect(h.system.getActive()).toBe(car);
        expect(h.system.isSeated()).toBe(true);
        expect(h.ctrl.enabled).toBe(false);
        expect(h.system.driverInput()).toMatchObject({ enabled: false, handbrake: false, steerInput: 0, throttle: 0 });
        physics.step(0.1);
        expect(physics.readBody(car.body).position[1]).toBeGreaterThan(before[1] + 1);
        h.config.gameState = 'play';
        h.system.fixedUpdate(0.1);
        expect(vehicle.controller.wheelEngineForce(0)).toBe(0); // held W remains blocked
        h.hold('KeyW', false);
        h.system.fixedUpdate(0.1);
        h.hold('KeyW', true);
        h.system.fixedUpdate(0.1);
        expect(vehicle.controller.wheelEngineForce(0)).toBeGreaterThan(0);
      } finally {
        physics.dispose();
      }
    });
    it('retains task stopping/wreck brake while neutralizing held input', () => {
      for (const wreck of [false, true]) {
        const h = setup();
        const car = { ...vehicleAt([0, 0, 0]), canDrive: (): boolean => !wreck };
        h.system.forceSeat(car);
        h.phys.speed = 10;
        if (!wreck) h.system.requestExit();
        h.system.suspendControls();
        expect(h.phys.engine).toBe(0);
        expect(h.phys.steer).toBe(0);
        expect(h.phys.brake).toBeGreaterThan(50);
        expect(h.system.getActive()).toBe(car);
      }
    });
  });
});

describe('exact seated task role for combat', () => {
  describe('negative cases', () => {
    it('does not expose idle, approach, stopping or leave as a combat seat', () => {
      const h = setup();
      const car = vehicleAt([2, 0, 0]);
      expect(h.system.seatedRole()).toBeNull();
      h.system.add(car);
      h.press(true);
      h.system.update(0.016);
      expect(h.system.isBusy()).toBe(true);
      expect(h.system.seatedRole()).toBeNull();
      h.system.eject();
      h.system.forceSeat(car, true);
      h.system.requestExit();
      expect(h.system.isSeated()).toBe(true);
      expect(h.system.seatedRole()).toBeNull();
      h.system.update(1);
      expect(h.system.seatedRole()).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('reports exact driver/passenger ownership independently of script control permission', () => {
      for (const passenger of [false, true]) {
        const h = setup();
        h.system.forceSeat({ ...vehicleAt([2, 0, 0]), controlsEnabled: () => false }, passenger);
        expect(h.system.seatedRole()).toBe(passenger ? 'passenger' : 'driver');
        h.system.eject();
        expect(h.system.seatedRole()).toBeNull();
      }
    });
  });
});

describe('driver horn ownership and engine-off controls', () => {
  describe('negative cases', () => {
    it('never gives passenger/enter/leave tasks horn intent and requires release after the role boundary', () => {
      const h = setup();
      const car = vehicleAt([2, 0, 0]);
      h.hold('KeyH', true);
      h.system.update(0.016); // idle owns no driver controls
      h.system.forceSeat(car);
      expect(h.system.driverInput().horn).toBe(false);
      h.hold('KeyH', false);
      h.system.driverInput();
      h.hold('KeyH', true);
      expect(h.system.driverInput().horn).toBe(true);
      h.system.requestExit(); // stopping remains a200 owner but does not own manual horn
      expect(h.system.isSeated()).toBe(true);
      expect(h.system.driverInput().horn).toBe(false);
      h.system.eject();
      h.system.forceSeat(car, true);
      expect(driverControls(h.system.driverInput()).keys).toBe(0);
      h.system.fixedUpdate(0.1);
      expect(h.phys.controls).toBe(0); // no duplicate passenger simulation
    });
  });

  describe('positive cases', () => {
    it('publishes horn2 with server engine off without changing coast, steering or braking', () => {
      const h = setup();
      const car = { ...vehicleAt([0, 0, 0]), canPropel: (): boolean => false };
      h.system.forceSeat(car);
      h.phys.speed = 6;
      h.system.fixedUpdate(0.1);
      const coastBrake = h.phys.brake;
      const holds = h.phys.holds;
      h.hold('KeyH', true);
      h.system.fixedUpdate(0.1);
      expect(driverControls(h.system.driverInput())).toEqual({ keys: 2, leftRight: 0, upDown: 0 });
      expect(h.phys.engine).toBe(0);
      expect(h.phys.steer).toBe(0);
      expect(h.phys.brake).toBe(coastBrake);
      expect(h.phys.holds).toBe(holds);
      expect(h.phys.speed).toBe(6);
      h.hold('KeyH', false);
      h.system.fixedUpdate(0.1);
      expect(driverControls(h.system.driverInput()).keys).toBe(0);
    });
  });
});


describe('EnterVehicleSystem helicopter', () => {
  const heliAt = (): EnterableVehicle => ({ ...vehicleAt([2, 0, 0]), kind: 'heli' });

  describe('negative cases', () => {
    it('never sends helicopter controls for a car', () => {
      const h = setup();
      seatPlayer(h, vehicleAt([2, 0, 0]));
      h.hold('KeyW', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.heli.calls).toBe(0);
    });

    it('reports a neutral helicopter stick for a seated car whatever is pressed', () => {
      const h = setup();
      seatPlayer(h, vehicleAt([2, 0, 0]));
      h.hold('KeyW', true);
      h.hold('KeyE', true);
      expect(h.system.heliInput()).toEqual({ collective: 0, pitch: 0, roll: 0, yaw: 0 });
    });

    it('ignores Q/E on foot (no helicopter call, the weapon cycle keeps those keys)', () => {
      const h = setup();
      h.system.add(heliAt());
      h.hold('KeyE', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.heli.calls).toBe(0);
    });

    it('sends neutral sticks when the driver may not drive (wrecked/disabled)', () => {
      const h = setup();
      const car = { ...heliAt(), canDrive: (): boolean => false };
      seatPlayer(h, car);
      h.hold('KeyW', true);
      h.hold('KeyE', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.heli.controls).toEqual({ collective: 0, pitch: 0, roll: 0, yaw: 0 });
    });

    it('refuses to climb out while the skids are off the ground and keeps the pilot controls live', () => {
      const h = setup();
      seatPlayer(h, heliAt());
      h.phys.heliGrounded = (): boolean => false;
      h.press(true);
      h.system.update(0.016); // Enter edge -> stopping
      h.press(false);
      h.hold('KeyW', true);
      for (let i = 0; i < 20; i += 1) h.system.fixedUpdate(0.1);
      expect(h.system.isSeated()).toBe(true);
      expect(h.phys.heli.pilot).toBe(true);
      expect(h.phys.heli.controls.collective).toBe(1);
    });
  });

  describe('positive cases', () => {
    it('maps W/S to the collective and A/D to roll (stick right = native -1)', () => {
      const h = setup();
      seatPlayer(h, heliAt());
      h.hold('KeyW', true);
      h.hold('KeyD', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.heli.controls).toMatchObject({ collective: 1, roll: -1 });
      h.hold('KeyW', false);
      h.hold('KeyD', false);
      h.hold('KeyS', true);
      h.hold('KeyA', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.heli.controls).toMatchObject({ collective: -1, roll: 1 });
    });

    it('maps the forward arrow to stick forward (native pitch field -1) and back to +1', () => {
      const h = setup();
      seatPlayer(h, heliAt());
      h.hold('ArrowUp', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.heli.controls.pitch).toBe(-1);
      h.hold('ArrowUp', false);
      h.hold('ArrowDown', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.heli.controls.pitch).toBe(1);
    });

    it('maps E to rudder right, Q to rudder left, and left wins when both are held (native lookLeft)', () => {
      const h = setup();
      seatPlayer(h, heliAt());
      h.hold('KeyE', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.heli.controls.yaw).toBe(1);
      h.hold('KeyQ', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.heli.controls.yaw).toBe(-1);
    });

    it('exposes the live stick for the outgoing sync', () => {
      const h = setup();
      seatPlayer(h, heliAt());
      h.hold('KeyE', true);
      expect(h.system.heliInput().yaw).toBe(1);
    });

    it('climbs out once landed, releasing the pilot', () => {
      const h = setup();
      seatPlayer(h, heliAt());
      h.press(true);
      h.system.update(0.016);
      h.press(false);
      h.system.fixedUpdate(0.1);
      expect(h.system.isSeated()).toBe(false);
      expect(h.phys.heli.pilot).toBe(false);
    });
  });
});

describe('quad rider input and tandem passenger', () => {
  const quadAt = (position: Vec3): EnterableVehicle => ({
    ...vehicleAt(position),
    kind: 'quad',
    passengerClip: 'quad_passenger',
    rearSeatLocal: [0, -0.667, 0.391],
    ridingClip: 'quad_ride',
    seatLocal: [0, -0.353, 0.393],
  });

  describe('negative cases', () => {
    it('sends no quad rider frames for a car driver', () => {
      const h = setup();
      const car = vehicleAt([2, 0, 0]);
      h.system.add(car);
      h.system.forceSeat(car);
      h.hold('KeyW', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.quad.calls).toBe(0);
    });

    it('sends no quad rider frames for a quad passenger and seats no driver lean', () => {
      const h = setup();
      const quad = quadAt([2, 0, 0]);
      h.system.add(quad);
      h.system.forceSeat(quad, true);
      h.hold('ArrowUp', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.quad.calls).toBe(0);
    });

    it('keeps the side-by-side mirrored seat and car_sit for a car passenger', () => {
      const h = setup();
      const car = { ...vehicleAt([2, 0, 0]), rearSeatLocal: [-0.4, -1, 0] as Vec3 };
      h.system.add(car);
      h.system.forceSeat(car, true);
      expect(h.anim.clip).toBe('car_sit');
      expect(h.phys.teleports[h.phys.teleports.length - 1]).toEqual([0.4, 0, -0.16]);
    });

    it('does not use the passenger clip for the quad driver', () => {
      const h = setup();
      const quad = quadAt([2, 0, 0]);
      h.system.add(quad);
      h.system.forceSeat(quad);
      expect(h.anim.clip).toBe('quad_ride');
    });

    it('reports the reverse request and the handbrake as no brake pedal', () => {
      const h = setup();
      const quad = quadAt([2, 0, 0]);
      h.system.add(quad);
      h.system.forceSeat(quad);
      h.hold('KeyS', true);
      h.system.fixedUpdate(0.1); // standing: S is reverse
      expect(h.phys.quad.input?.brakePedal).toBe(false);
      h.phys.speed = 6;
      h.hold('Space', true);
      h.system.fixedUpdate(0.1); // handbrake is its own flag
      expect(h.phys.quad.input).toMatchObject({ brakePedal: false, handbrake: true });
    });
  });

  describe('positive cases', () => {
    it('seats the quad passenger on the ped_backseat dummy with the quad_passenger clip', () => {
      const h = setup();
      const quad = quadAt([2, 0, 0]);
      h.system.add(quad);
      h.system.forceSeat(quad, true, 1);
      expect(h.anim.clip).toBe('quad_passenger');
      expect(h.phys.teleports[h.phys.teleports.length - 1]).toEqual([0, -0.667, 0.391]);
    });

    it('keeps the quad_passenger clip while the passenger rides', () => {
      const h = setup();
      const quad = quadAt([2, 0, 0]);
      h.system.add(quad);
      h.system.forceSeat(quad, true, 1);
      h.system.fixedUpdate(0.1);
      expect(h.anim.clip).toBe('quad_passenger');
    });

    it('has only one passenger seat: higher seat ids collapse onto it', () => {
      const h = setup();
      const quad = quadAt([2, 0, 0]);
      h.system.add(quad);
      h.system.forceSeat(quad, true, 3);
      expect(h.phys.teleports[h.phys.teleports.length - 1]).toEqual([0, -0.667, 0.391]);
    });

    it('feeds the quad rider frame: forward lean, forward-motion brake, steering', () => {
      const h = setup();
      const quad = quadAt([2, 0, 0]);
      h.system.add(quad);
      h.system.forceSeat(quad);
      h.phys.speed = 6;
      h.hold('ArrowUp', true);
      h.hold('KeyS', true);
      h.hold('KeyD', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.quad.calls).toBeGreaterThan(0);
      expect(h.phys.quad.input).toEqual({ accelerate: false, brakePedal: true, handbrake: false, lean: 1, steer: 1 });
      h.hold('ArrowUp', false);
      h.hold('ArrowDown', true);
      h.system.fixedUpdate(0.1);
      expect(h.phys.quad.input?.lean).toBe(-1);
    });
  });
});
