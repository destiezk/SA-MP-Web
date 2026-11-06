import type { Object3D } from 'three';

import { Quaternion, Vector3 } from 'three';

import type { CharacterAnimationSystem } from '../character/character-animation.system';
import type { CharacterControllerSystem } from '../character/character-controller.system';
import type { System } from '../core/system';
import type { Logger } from '../diagnostics/logger';
import type { InputState } from '../input';
import type { Config } from '../interfaces/config.interface';
import type { Vec3, VehicleHandling, VehicleKind, VehicleWheelPlacement } from '../interfaces/world-adapter.interface';
import type { PhysicsWorld, VehicleController } from '../physics/physics-world';
import type { DriverInput } from './driver-input-policy';
import type { HeliControls } from './heli-flight-model';
import type { PlaneControls } from './plane-flight-model';
import type { VehicleDoor } from './vehicle-door';
import type { VehicleRig } from './vehicle-rig';

import { FRAMES_PER_SECOND } from './aircraft-visual-rules';
import {
  bicycleRidingPose,
  type BikeFallReason,
  bikeRiderReleaseVelocity,
  evaluateBikeFallOff,
} from './bike-rider-state';
import { DriverInputPolicy } from './driver-input-policy';
import { NEUTRAL_STICK, type PlaneRawInput, type PlaneStick, planeControlsOf, stepPlaneStick } from './plane-control';
import { trainExitCameraAzimuth } from './train-camera';
import { vehicleBrakeForce } from './vehicle-controls';
import { setDoorAngle } from './vehicle-door';
import { isTandemSeatKind, resolveSeatLocal } from './vehicle-seats';

/** A car the player can interact with + sit in (driver side). It is a dynamic
 * physics body; `position`/`heading` are kept live by the vehicle-physics system. */
export interface EnterableVehicle {
  /** Chassis rigid-body handle (dynamic). */
  body: number;
  /** Live driving eligibility; false holds the ordinary brake without ejecting the rider. */
  canDrive?: () => boolean;
  /** Live manual-entry permission; authoritative forceSeat deliberately bypasses it. */
  canEnter?: () => boolean;
  /** Motor eligibility; false cuts propulsion without disabling steering, brakes or rider authority. */
  canPropel?: () => boolean;
  /** Raycast vehicle controller (drive/brake/steer). */
  controller: null | VehicleController;
  /** Rider input permission; independent of vehicle health and driver authority. */
  controlsEnabled?: () => boolean;
  doors: VehicleDoor[];
  enterClip?: string;
  exitClip?: string;
  /** Half-extents in vehicle space `[hx, hy, hz]` (routing uses x/y). */
  halfExtents: [number, number, number];
  /** Driving feel from handling.cfg. */
  handling: VehicleHandling;
  /** Heading about Z (native) — kept live from the body by the physics system. */
  heading: number;
  kind?: VehicleKind;
  /** The model (DFF base) name — per-model SFX (engine class) + diagnostics; optional. */
  model?: string;
  /** The renderable car (under the streaming root); its transform follows the body. */
  object: Object3D;
  /** Clip for a seated passenger when it differs from the rider's (quad: QUAD_passenger). */
  passengerClip?: string;
  /** World position (native Z-up) — kept live from the body by the physics system. */
  position: Vec3;
  /** Authored rear-row anchor when the vehicle supplies a back-seat dummy. */
  rearSeatLocal?: Vec3;
  ridingClip?: string;
  /** Wheel rig (spin/steer). */
  rig: VehicleRig;
  /** Driver seat position in vehicle space `[x, y, z]` (mirrored to the −X driver side). */
  seatLocal: [number, number, number];
  /** Raycast wheel placements (front flags for steering/drive). */
  wheels: VehicleWheelPlacement[];
}

/** Planar distance (m) from the car within which Enter starts the sequence. */
const ENTER_RANGE = 4;
/** How far out from the hinge (m, driver −X side) the player stands to open the door. */
const DOOR_STANDOFF = 1.2;
/** Extra clearance (m) past a bumper when routing around the car. */
const END_MARGIN = 1.2;
/** Clearance (m) outside the body where the player stands in the open doorway before climbing in. */
const DOORWAY_CLEAR = 0.35;
/** Driver-door open angle about the hinge (sign tuned in-browser). */
const DOOR_OPEN_ANGLE = -Math.PI / 3;
/** Door swing speed (rad/s). */
const DOOR_SPEED = Math.PI;
/** Seconds the climb-in/out clip plays while the body slides between door and seat. */
const GETIN_DURATION = 1.2;
const GETOUT_DURATION = 1.2;
/** Capsule-centre height above the seat dummy (tuned in-browser). */
const SEAT_RAISE = 0;

const NEUTRAL_HELI: HeliControls = { collective: 0, pitch: 0, roll: 0, yaw: 0 };
const NEUTRAL_PLANE: PlaneControls = { accel: 0, pitch: 0, roll: 0, rudder: 0 };
/** Neutral raw plane pad targets (`PlaneRawInput`). */
const NEUTRAL_PLANE_RAW: PlaneRawInput = { accelerate: 0, brake: 0, lr: 0, rudder: 0, ud: 0 };
/** `CPlane` handling id that steers its rudder from the pad left/right (plane-control's Vortex model). */
const MODEL_VORTEX = 539;

const CAR_GETIN = 'car_getin_lhs';
const CAR_GETOUT = 'car_getout_lhs';
const CAR_SIT = 'car_sit';

// handling.cfg → driving forces (tuned in-browser). Engine/brake are forces (N) scaled from the
// car's mass + handling accel/decel; the controller (raycast wheels) integrates them.
const ENGINE_ACCEL_SCALE = 0.28; // engineAccel → target accel (m/s²) the engine force aims for
// Rapier's wheel brake is a small-scale value (NOT a Newton force like the engine): ~120/wheel
// already gives ~12 m/s² of braking, while ≳400/wheel over-constrains and pitches the body hard.
const REVERSE_FRACTION = 0.4; // reverse force/top-speed as a fraction of forward
const IDLE_BRAKE_FRACTION = 0.08; // light brake when off throttle, so the car coasts to a stop
const ENGINE_RAMP_TIME = 0.2; // seconds for the engine force to reach full (snappy but no force spike)
const MAXVEL_SCALE = 0.25; // handling.maxVelocity → top speed (m/s)
const MIN_TOP_SPEED = 8; // floor for top speed (m/s)
const REVERSE_SPEED_EPS = 0.6; // below this forward speed, S means reverse (else brake)
const REVERSE_SEED_SPEED = 1; // m/s backward to kick reverse off a dead stop
const STEER_RATE = 1.2; // steering slew (rad/s) — eased so the car doesn't snap into turns
const STEER_RECENTER_RATE = 2.4; // faster return to centre when the wheel is released
const STEER_SPEED_FALLOFF = 0.6; // fraction the steering lock shrinks toward top speed
const STEER_LOCK_SCALE = 0.6; // use only this fraction of the handling lock (gentler turn radius)
const UPRIGHT_MIN = 0.6; // car-up·world-up above this = upright enough for the normal door entry
const STOP_THRESHOLD = 0.8; // forward speed (m/s) below which the car counts as stopped (for exit)
const VEHICLE_CLEARANCE = 0.6; // how far outside the car footprint the player must be to re-collide
const APPROACH_CANCEL_HOLD = 0.18; // s of movement input during the run-to-door before control returns (GTA-like lag)
const APPROACH_STALL_TIMEOUT = 1.5; // s of no progress toward the door (blocked path) before auto-cancelling
const APPROACH_STALL_EPSILON = 0.02; // planar distance (m) under which the player counts as not progressing per frame

type Phase = 'approaching' | 'exiting' | 'exitopen' | 'getin' | 'idle' | 'opening' | 'seated' | 'stepin' | 'stopping';

/**
 * Drives the full "enter the car" sequence (driver side): from within
 * {@link ENTER_RANGE}, Enter runs the player around to the driver door, opens it,
 * plays the climb-in clip while sliding into the seat, then holds the seated pose
 * and shuts the door. While seated the player rides the (dynamic) car. The
 * character controller + locomotion animation are gated while scripted.
 */
export class EnterVehicleSystem implements System {
  readonly name = 'enter-vehicle';

  private active: EnterableVehicle | null = null;
  private readonly aimCamera: (azimuth: number) => void;
  private readonly animation: CharacterAnimationSystem;
  private approachHeld = 0; // s of movement input held during 'approaching' → hand control back (GTA-like lag)
  private approachLast: Vec3 = [0, 0, 0]; // player position last 'approaching' frame (stall detection)
  private approachStalled = 0; // s without progress toward the door → auto-cancel a blocked approach
  private bikeRecoveryRemaining = 0;
  /** Whether the driver is actively braking (handbrake or braking forward motion) — for the brake lights. */
  private braking = false;
  private readonly config: Readonly<Config>;
  private readonly controller: CharacterControllerSystem;
  private readonly doors = new Map<EnterableVehicle, number>(); // current door angle
  private readonly driverInputPolicy = new DriverInputPolicy();
  private doorTarget = 0;
  private engine = 0; // current engine force (N), ramped toward the throttle target
  private enterFilter: ((vehicle: EnterableVehicle) => boolean | null) | null = null;
  private enterHeld = false;
  /** The car the player just exited (or whose approach was cancelled) — watched until he steps clear of it. */
  private exitedVehicle: EnterableVehicle | null = null;
  private exitElapsed = 0;
  private exitFrom: Vec3 = [0, 0, 0];
  private exitTo: Vec3 = [0, 0, 0];
  /** Point the follow camera at the car while seated (null restores the player). */
  private readonly followTarget: (object: null | Object3D) => void;
  private getinElapsed = 0;
  private getinFrom: Vec3 = [0, 0, 0];
  private holdPos: Vec3 = [0, 0, 0]; // parked car pose, held still while the player slides in/out
  private holdQuat: [number, number, number, number] = [0, 0, 0, 1];
  private readonly input: InputState;
  private lastBikeFall: null | { reason: BikeFallReason; velocity: Vec3 } = null;
  private manualExitAccepted = false;
  private readonly logger: Logger;
  /** True while the seated rider is a PASSENGER (server-forced seat ≠ 0) — no driving authority. */
  private passenger = false;
  private phase: Phase = 'idle';
  private readonly physics: PhysicsWorld;
  private readonly placePlayer: (position: Vec3, moveBody?: boolean) => void;
  private readonly playerCollider: number;
  private readonly playerPosition: () => Vec3;
  /** Smoothed plane stick (`CPlane` P3 ease); reset whenever the pilot leaves the seat. */
  private planeStick: PlaneStick = { ...NEUTRAL_STICK };
  private previousBikeVelocity: null | Vec3 = null;
  private restoreWhenClear = false; // after exit: re-enable car collision once the player is clear
  private riderCadence = 1;
  private riderClip: null | string = null;
  private readonly seatOffset = new Vector3(); // scratch: seat-local → world offset (rotated by the car)
  private readonly seatQuat = new Quaternion(); // scratch: car body orientation
  private seatWorld: Vec3 = [0, 0, 0];
  private seatedSeatLocal: null | Vec3 = null;
  private severeBikeTilt = 0;
  private steerAngle = 0; // current front-wheel steering (rad), slewed toward the input
  private readonly vehicles: EnterableVehicle[] = [];

  constructor(
    input: InputState,
    playerPosition: () => Vec3,
    controller: CharacterControllerSystem,
    placePlayer: (position: Vec3, moveBody?: boolean) => void,
    animation: CharacterAnimationSystem,
    aimCamera: (azimuth: number) => void,
    followTarget: (object: null | Object3D) => void,
    config: Readonly<Config>,
    physics: PhysicsWorld,
    playerCollider: number,
    logger: Logger,
  ) {
    this.input = input;
    this.playerPosition = playerPosition;
    this.controller = controller;
    this.placePlayer = placePlayer;
    this.animation = animation;
    this.aimCamera = aimCamera;
    this.followTarget = followTarget;
    this.config = config;
    this.physics = physics;
    this.playerCollider = playerCollider;
    this.logger = logger;
  }

  add(vehicle: EnterableVehicle): void {
    this.vehicles.push(vehicle);
    this.doors.set(vehicle, 0);
  }

  /** One ordinary-update pulse: the rider actually accepted a manual exit edge. */
  acceptedExitInput(): boolean {
    return this.manualExitAccepted;
  }

  /** Whether pressing enter/exit now would do something: seated → can exit, idle with a car in range → can
   *  enter (mid-sequence the edge is a no-op). Drives the mobile Enter button's visibility (plan 055). */
  canEnterExit(): boolean {
    if (this.phase === 'seated') {
      return this.driverInput().enabled;
    }

    return this.config.gameState === 'play' && this.phase === 'idle' && this.nearestEnterable() !== null;
  }

  /** Current permission-filtered intent shared by actual vehicle controls and normal200. */
  driverInput(): DriverInput {
    const car = this.active;

    return this.driverInputPolicy.read(this.input, {
      canDrive: car !== null && !this.passenger && car.canDrive?.() !== false,
      canLean: car !== null && (isBike(car) || car.kind === 'heli' || car.kind === 'plane' || car.kind === 'quad'),
      driver: car !== null && !this.passenger,
      enabled: car !== null && this.isBusy() && car.controlsEnabled?.() !== false && this.config.gameState === 'play',
      // A helicopter/plane pilot keeps the stick while waiting to land before the climb-out.
      seated: this.phase === 'seated' || (this.phase === 'stopping' && (car?.kind === 'heli' || car?.kind === 'plane')),
    });
  }

  /**
   * Native helicopter stick from the permission-filtered rider intent (CHeli::ProcessControlInputs 0x6C4830):
   * collective = accelerate - brake (W/S), roll field = -pad left/right (A/D), pitch field = pad up/down (stick
   * forward = -1, arrows), rudder = look left/right (Q/E; left wins). Neutral unless a driver may fly.
   */
  heliInput(): HeliControls {
    const car = this.active;
    const driver = this.driverInput();
    if (car?.kind !== 'heli' || this.passenger || car.canDrive?.() === false || !driver.enabled) return NEUTRAL_HELI;
    const left = this.input.isActive('prevWeapon');
    const right = this.input.isActive('nextWeapon');

    return {
      collective: driver.throttle,
      pitch: 0 - driver.lean,
      roll: 0 - driver.steerInput,
      yaw: left ? -1 : right ? 1 : 0,
    };
  }

  /**
   * Native plane pad targets from the permission-filtered rider intent (`CPlane::ProcessControlInputs`
   * 0x6CADD0 keyboard path): accelerate/brake split the throttle (instant, never smoothed), roll = pad
   * left/right (A/D), pitch = pad up/down (stick forward = -1, arrows), rudder = look left/right (Q/E;
   * left wins). Raw targets — the smoothing lives in `stepPlaneStick`. Neutral unless a driver may fly.
   */
  planeInput(): PlaneRawInput {
    const car = this.active;
    const driver = this.driverInput();
    if (car?.kind !== 'plane' || this.passenger || car.canDrive?.() === false || !driver.enabled) {
      return { ...NEUTRAL_PLANE_RAW };
    }
    const left = this.input.isActive('prevWeapon');
    const right = this.input.isActive('nextWeapon');

    return {
      accelerate: Math.max(driver.throttle, 0),
      brake: Math.max(-driver.throttle, 0),
      lr: driver.steerInput,
      rudder: left ? -1 : right ? 1 : 0,
      ud: 0 - driver.lean,
    };
  }

  /** Clear cached motor forces immediately, before the next physics step, without changing task/authority. */
  suspendControls(): void {
    this.driverInput();
    this.enterHeld = false;
    this.manualExitAccepted = false;
    this.engine = 0;
    this.steerAngle = 0;
    const car = this.active;
    if (!car || this.passenger || (this.phase !== 'seated' && this.phase !== 'stopping')) return;
    if (this.physics.isVehicleExternallyDriven(car.body)) return;
    const braking = this.phase === 'stopping' || car.canDrive?.() === false;
    this.braking = braking;
    if (car.kind === 'heli') {
      this.physics.setHeliControls(car.body, NEUTRAL_HELI, true);
    } else if (car.kind === 'plane') {
      this.planeStick = { ...NEUTRAL_STICK };
      this.physics.setPlaneControls(car.body, NEUTRAL_PLANE, true);
    } else if (car.kind === 'boat') {
      this.physics.setBoatControls(car.body, 0, 0, braking ? 1 : 0);
    } else if (car.controller !== null) {
      const brake = vehicleBrakeForce(car.handling, car.kind);
      this.physics.setVehicleControls(
        car.controller,
        car.wheels,
        0,
        brake * (braking ? 1 : IDLE_BRAKE_FRACTION),
        0,
        isBike(car) && braking,
      );
    }
    if (isBike(car)) this.physics.setBikeRiderLean(car.body, 0);
    car.rig.setSteer(0);
  }

  /**
   * Instantly end ANY enter/exit sequence — on foot, no braking, no climb-out
   * (the debug-teleport seam, 2026-10-17 finding 6): a relocation while SEATED is
   * undone within one fixed step by the seat placement (and the camera trails the
   * car object), so the host must eject first and place the player afterwards.
   * Collisions and manual control are restored directly — there is no car to step
   * clear of once the caller has relocated the player.
   */
  eject(): void {
    if (this.phase === 'idle') {
      if (this.bikeRecoveryRemaining > 0) this.animation.setScripted(null);
      this.bikeRecoveryRemaining = 0;

      return;
    }
    if (this.active && isBike(this.active)) {
      this.physics.setBikeRiderLean(this.active.body, 0);
      this.physics.setBikeRiderActive(this.active.body, false);
    }
    this.active?.rig.setPedalCadence(0);
    if (this.active?.kind === 'heli') this.physics.setHeliControls(this.active.body, NEUTRAL_HELI, false);
    if (this.active?.kind === 'plane') {
      this.planeStick = { ...NEUTRAL_STICK };
      this.physics.setPlaneControls(this.active.body, NEUTRAL_PLANE, false);
    }
    this.active = null;
    this.exitedVehicle = null;
    this.bikeRecoveryRemaining = 0;
    this.previousBikeVelocity = null;
    this.restoreWhenClear = false; // ignoreVehicles is restored directly below
    this.physics.ignoreVehicles(this.playerCollider, false);
    this.physics.setColliderSensor(this.playerCollider, false); // solid again — walking
    this.animation.setScripted(null);
    this.followTarget(null); // back to following the player on foot
    this.controller.setEnabled(true);
    this.controller.runPath([]); // cancel an approach/stepin auto-path
    this.doorTarget = 0;
    this.passenger = false;
    this.seatedSeatLocal = null;
    this.phase = 'idle';
    this.logger.log('enter-vehicle', 'ejected');
  }

  /** Retire an invalid vehicle source where the rider is currently rendered.
   * Passenger placement leaves the physical capsule behind while seated; synchronize it
   * before walking resumes. Authored support may adjust Z, but cannot veto retirement.
   */
  ejectAtCurrentPosition(): void {
    if (this.phase === 'idle') {
      this.eject();

      return;
    }
    const current: Vec3 = [...this.playerPosition()];
    const standing = this.active
      ? (this.physics.findVehicleExitPosition(this.playerCollider, this.active.body, current) ?? current)
      : current;
    this.eject();
    this.placePlayer(standing, true);
  }

  /** Immediately honor a server removal while the same vehicle still exists.
   * Use the ordinary full-height doorway query; blocked removal still ends seating
   * at the supported current rider pose. Ignore the retired footprint until clear,
   * as with a normal exit, so a retained remote chassis cannot trap the capsule.
   */
  ejectToSupportedExit(): void {
    this.manualExitAccepted = false;
    const vehicle = this.active;
    if (vehicle === null || this.phase === 'idle') return;
    this.refreshPassengerBody(vehicle); // use the current full body pose, including a received passenger move
    const current: Vec3 = [...this.playerPosition()];
    const doorway = this.physics.findVehicleExitPosition(this.playerCollider, vehicle.body, this.doorwayWorld(vehicle));
    const standing =
      doorway ?? this.physics.findVehicleExitPosition(this.playerCollider, vehicle.body, current) ?? current;
    this.eject();
    this.physics.ignoreVehicles(this.playerCollider, true);
    // The host may despawn the twin immediately. The watch only reads this cached
    // footprint; it does not dereference the old physics body after retirement.
    this.exitedVehicle = vehicle;
    this.restoreWhenClear = true;
    this.placePlayer(standing, true);
  }

  /**
   * Driving + the seated rider run on the fixed step (lockstep with physics, after
   * the physics step and before render-sync) so the rider doesn't lag/jitter behind
   * the car: WSAD → engine/brake/steer, then snap the player onto the seat.
   */
  fixedUpdate(step: number): void {
    if (this.bikeRecoveryRemaining > 0) {
      this.bikeRecoveryRemaining = Math.max(0, this.bikeRecoveryRemaining - step);
      if (this.bikeRecoveryRemaining === 0 && this.phase === 'idle') this.animation.setScripted(null);
    }
    // All rider placement runs here (after the physics step, before render-sync) so render-sync
    // sees it the same frame AND the kinematic body is never teleported into the car (moveBody:
    // false) — a body inside the car shoves it (the entry/exit "pop").
    if (this.phase === 'getin') {
      this.advanceGetin(step);
    } else if (this.phase === 'exiting') {
      this.advanceGetout(step);
    } else if ((this.phase === 'seated' || this.phase === 'stopping') && this.active) {
      this.driveSeated(this.active, step);
    } else if (this.passenger && this.phase === 'exitopen' && this.active) {
      this.refreshPassengerBody(this.active);
      this.placePlayer(this.seatWorldOf(this.active), false);
    }
  }

  /**
   * Seat the player in the vehicle instantly — no walk-in, door or climb
   * animation. Used when the SERVER puts the local player into a vehicle
   * (SA-MP RPC 70 PutPlayerInVehicle); local physics then drives the car as
   * usual. No-op unless idle (a car we chose ourselves always finishes first).
   * `passenger` (RPC 70 seat ≠ 0) seats WITHOUT driving authority. The host
   * supplies received chassis poses and sends ordinary passenger sync.
   */
  forceSeat(vehicle: EnterableVehicle, passenger = false, seat = 1): void {
    if (this.phase !== 'idle') {
      return;
    }
    this.active = vehicle;
    vehicle.rig.setPedalCadence(0);
    if (isBike(vehicle) && !passenger) this.physics.setBikeRiderActive(vehicle.body, true);
    this.previousBikeVelocity = null;
    this.severeBikeTilt = 0;
    this.bikeRecoveryRemaining = 0;
    this.passenger = passenger;
    this.seatedSeatLocal = passenger
      ? [
          ...resolveSeatLocal(
            Math.max(1, seat),
            vehicle.seatLocal,
            vehicle.rearSeatLocal,
            isTandemSeatKind(vehicle.kind),
          ),
        ]
      : null;
    this.braking = false;
    if (passenger) this.refreshPassengerBody(vehicle);
    this.physics.ignoreVehicles(this.playerCollider, true); // rider can't shove the car
    this.restoreWhenClear = false;
    this.phase = 'seated';
    this.engine = 0;
    this.steerAngle = 0;
    this.seatWorld = this.seatWorldOf(vehicle);
    this.placePlayer(this.seatWorld, !passenger);
    this.controller.setEnabled(false);
    this.physics.setColliderSensor(this.playerCollider, true); // rider = sensor
    this.animation.setScripted((passenger ? vehicle.passengerClip : undefined) ?? vehicle.ridingClip ?? CAR_SIT, {
      facing: vehicle.heading,
      loop: true,
    });
    this.followTarget(vehicle.object);
    this.aimCamera(vehicle.heading);
    this.doorTarget = 0;
    this.logger.log('enter-vehicle', 'forced seat');
  }

  /** The car the player is currently in/entering (for debug actions like flip), or null on foot. */
  getActive(): EnterableVehicle | null {
    return this.active;
  }

  /** Whether the seated driver is braking right now (for the brake lights). False unless actively driving. */
  isBraking(): boolean {
    return this.isSeated() && this.braking;
  }

  /**
   * Whether any enter/exit sequence is running (approach…seated…climb-out) —
   * the active car is mid-use and must not be despawned by the host (the mp
   * physics twin defers its teardown until this clears).
   */
  isBusy(): boolean {
    return this.phase !== 'idle';
  }

  /** Whether the player is seated in (driving) the active car — distinct from merely approaching/exiting. */
  isSeated(): boolean {
    return this.phase === 'seated' || this.phase === 'stopping';
  }

  /** Exact seated task ownership; stopping/leave tasks retain sync authority but cannot fire. */
  seatedRole(): 'driver' | 'passenger' | null {
    return this.phase === 'seated' ? (this.passenger ? 'passenger' : 'driver') : null;
  }

  /**
   * Drop a (parked, unoccupied) car when it is unloaded. The mid-sequence
   * active car is untouchable; once the sequence ended (idle) it may be
   * unloaded too (the mp physics twin despawns right after the climb-out) —
   * the collision-restore watch moves to {@link exitedVehicle} so the player
   * still re-collides with cars once he steps clear.
   */
  remove(vehicle: EnterableVehicle): void {
    if (this.active === vehicle && this.phase !== 'idle') {
      return;
    }
    vehicle.rig.setPedalCadence(0);
    if (this.active === vehicle) {
      this.active = null;
      if (this.restoreWhenClear) {
        this.exitedVehicle = vehicle;
      }
    }
    const index = this.vehicles.indexOf(vehicle);
    if (index >= 0) {
      this.vehicles.splice(index, 1);
    }
    this.doors.delete(vehicle);
  }

  /**
   * Begin the exit sequence from the driver's seat (the Enter key's effect),
   * callable by the host — e.g. when a driven server vehicle is claimed away
   * or the connection drops. No-op unless seated.
   */
  requestExit(): void {
    if (this.phase === 'seated') {
      this.phase = 'stopping'; // brake to a halt first, then climb out
    }
  }

  /** Read-only proof/diagnostic state for real rider transitions. */
  riderSnapshot(): {
    cadence: number;
    clip: null | string;
    lastFall: null | { reason: BikeFallReason; velocity: Vec3 };
    recoveryRemaining: number;
  } {
    return {
      cadence: this.riderCadence,
      clip: this.riderClip,
      lastFall: this.lastBikeFall
        ? { reason: this.lastBikeFall.reason, velocity: [...this.lastBikeFall.velocity] }
        : null,
      recoveryRemaining: this.bikeRecoveryRemaining,
    };
  }

  /**
   * Restrict which cars Enter can target from idle (multiplayer: only
   * server-streamed vehicles are enterable while online — client-config parked
   * cars have no server identity to sync). Null clears the restriction.
   * Forced seating ({@link forceSeat}) and the active car are unaffected.
   */
  setEnterFilter(filter: ((vehicle: EnterableVehicle) => boolean | null) | null): void {
    this.enterFilter = filter;
  }

  update(delta: number): void {
    this.manualExitAccepted = false;
    const controls = this.driverInput();
    const pressed = this.input.isActive('enterExit');
    const edge = pressed && !this.enterHeld;
    this.enterHeld = pressed;
    if (
      this.active?.canEnter?.() === false &&
      (this.phase === 'approaching' || this.phase === 'opening' || this.phase === 'stepin' || this.phase === 'getin')
    ) {
      this.cancelApproach();
    }
    if (edge && this.phase === 'idle' && this.config.gameState === 'play') {
      this.beginApproach();
    } else if (edge && this.phase === 'seated' && controls.exit) {
      this.manualExitAccepted = true;
      this.phase = 'stopping'; // brake to a halt first, then climb out (no exiting a moving car)
    }

    if (this.phase === 'approaching') {
      this.updateApproachCancel(delta); // movement input / a blocked path hands control back
    }
    if (this.phase === 'approaching' && this.controller.arrived) {
      this.phase = 'opening';
      this.doorTarget = DOOR_OPEN_ANGLE;
    }
    // The getin/exiting slides + seated ride run on the fixed step (see fixedUpdate).
    this.animateDoor(delta);
    if (this.phase === 'opening' && this.doorAngleOf(this.active) === DOOR_OPEN_ANGLE) {
      this.startStepin();
    }
    if (this.phase === 'stepin' && this.controller.arrived) {
      this.startGetin();
    }
    if (this.phase === 'exitopen' && this.doorAngleOf(this.active) === DOOR_OPEN_ANGLE) {
      this.startGetout();
    }
    // After exiting, only let the player collide with cars again once he's stepped clear —
    // restoring it while he still overlaps the body would shove the (dynamic) car. The watch
    // follows the active car, or the just-removed exited car (mp twin despawn on exit).
    const exitedWatch = this.active ?? this.exitedVehicle;
    if (this.restoreWhenClear && this.phase === 'idle' && exitedWatch && this.playerClearOf(exitedWatch)) {
      this.physics.ignoreVehicles(this.playerCollider, false);
      this.restoreWhenClear = false;
      this.exitedVehicle = null;
    }
  }

  /** Slide the player from the door to the seat over the climb-in clip; then sit. */
  private advanceGetin(delta: number): void {
    if (this.active?.canEnter?.() === false) {
      this.cancelApproach();

      return;
    }
    if (this.active) {
      this.physics.holdBody(this.active.body, this.holdPos, this.holdQuat); // pin the parked car
    }
    this.getinElapsed += delta;
    const t = Math.min(this.getinElapsed / GETIN_DURATION, 1);
    this.placePlayer([
      this.getinFrom[0] + (this.seatWorld[0] - this.getinFrom[0]) * t,
      this.getinFrom[1] + (this.seatWorld[1] - this.getinFrom[1]) * t,
      this.getinFrom[2] + (this.seatWorld[2] - this.getinFrom[2]) * t,
    ]);
    if (t >= 1) {
      this.startSeated();
    }
  }

  /** Slide the player from the seat back to the doorway over the climb-out clip; then finish. */
  private advanceGetout(delta: number): void {
    if (this.active && !this.passenger) {
      this.physics.holdBody(this.active.body, this.holdPos, this.holdQuat); // pin the parked car
    }
    if (this.active && this.passenger) {
      this.refreshPassengerBody(this.active);
      this.exitFrom = this.seatWorldOf(this.active);
      this.exitTo = this.doorwayWorld(this.active);
    }
    this.exitElapsed += delta;
    const t = Math.min(this.exitElapsed / GETOUT_DURATION, 1);
    this.placePlayer(
      [
        this.exitFrom[0] + (this.exitTo[0] - this.exitFrom[0]) * t,
        this.exitFrom[1] + (this.exitTo[1] - this.exitFrom[1]) * t,
        this.exitFrom[2] + (this.exitTo[2] - this.exitFrom[2]) * t,
      ],
      !this.passenger,
    );
    if (t >= 1) {
      this.finishExit();
    }
  }

  /** Move the active car's driver door toward {@link doorTarget}. */
  private animateDoor(delta: number): void {
    if (!this.active) {
      return;
    }
    const angle = this.doorAngleOf(this.active);
    if (angle === this.doorTarget) {
      return;
    }
    const remaining = this.doorTarget - angle;
    const next = angle + Math.sign(remaining) * Math.min(Math.abs(remaining), DOOR_SPEED * delta);
    this.doors.set(this.active, next);
    const driver = this.active.doors.find((door) => door.side === 'lf');
    if (driver) {
      setDoorAngle(driver, next);
    }
  }

  /** Lock onto the nearest in-range car and send the player to its driver door. */
  private beginApproach(): void {
    const nearest = this.nearestEnterable();
    if (!nearest) {
      return;
    }

    this.active = nearest;
    this.phase = 'approaching';
    this.approachHeld = 0;
    this.approachStalled = 0;
    this.approachLast = this.playerPosition();
    // Stop the player shoving the dynamic car while walking to the door / climbing in.
    this.physics.ignoreVehicles(this.playerCollider, true);
    this.restoreWhenClear = false; // entering again — keep ignoring cars
    this.controller.runPath(this.driverDoorPath(nearest));
    this.logger.debug('enter-vehicle', 'approach');
  }

  /** Abort an in-progress run-to-door: restore manual control and go idle. The player keeps ignoring the
   *  car until he steps clear (reuses the post-exit cleanup), so he doesn't shove it while standing next to it. */
  private cancelApproach(): void {
    if (this.phase === 'getin') {
      this.placePlayer(this.getinFrom);
      this.controller.setEnabled(true);
      this.physics.setColliderSensor(this.playerCollider, false);
      this.animation.setScripted(null);
    }
    this.controller.runPath([]); // empty path → manual control resumes next step
    this.doorTarget = 0;
    this.phase = 'idle';
    this.restoreWhenClear = true; // re-collide with the car once the player walks clear (see update)
    this.approachHeld = 0;
    this.approachStalled = 0;
    this.logger.debug('enter-vehicle', 'approach cancelled');
  }

  private doorAngleOf(vehicle: EnterableVehicle | null): number {
    return vehicle ? (this.doors.get(vehicle) ?? 0) : 0;
  }

  /** Standing spot in the open doorway, aligned with the seat (just outside the body). */
  private doorwayWorld(vehicle: EnterableVehicle): Vec3 {
    const [hx] = vehicle.halfExtents;
    if (this.passenger) {
      const seat = this.seatedSeatLocal ?? vehicle.seatLocal;

      return this.passengerPointWorld(vehicle, [Math.sign(seat[0]) * (hx + DOORWAY_CLEAR), seat[1], 0]);
    }

    return this.toWorld(vehicle, [-(hx + DOORWAY_CLEAR), vehicle.seatLocal[1]]);
  }

  /**
   * Drive the seated car from WSAD via the raycast controller: engine force toward
   * a handling-scaled top speed, braking / reverse on back, and slewed front-wheel
   * steering (lock shrinks with speed). Forces are integrated by the physics step.
   */
  private drive(car: EnterableVehicle, step: number, canDrive: boolean): void {
    if (this.passenger) {
      this.braking = false;
      if (this.phase === 'stopping') this.startExit();

      return;
    }
    const { handbrake, steerInput, stopping, throttle } = this.drivingInput(canDrive);
    const hnd = car.handling;
    // Real forward speed from the body's *horizontal* velocity (the controller's
    // currentVehicleSpeed carries a phantom ~0.95 at rest → would misread reverse).
    const [vx, vy] = this.physics.getLinvel(car.body);
    const speed = -vx * Math.sin(car.heading) + vy * Math.cos(car.heading);
    if (car.kind === 'heli') {
      this.driveHeli(car, canDrive, stopping, speed);

      return;
    }
    if (car.kind === 'plane') {
      this.drivePlane(car, step, canDrive, stopping, speed);

      return;
    }
    if (stopping && Math.abs(speed) <= STOP_THRESHOLD) {
      this.startExit(); // stopped → begin the climb-out

      return;
    }
    if (car.kind === 'boat') {
      this.braking = handbrake;
      const lock = (hnd.steeringLock * Math.PI) / 180;
      this.physics.setBoatControls(
        car.body,
        car.canPropel?.() === false ? 0 : throttle,
        -steerInput * lock,
        handbrake ? 1 : 0,
      );

      return;
    }
    if (car.controller === null) return;
    this.driveWheels(car, car.controller, step, speed, throttle, steerInput, handbrake);
  }

  /** Fly the helicopter; a climb-out waits for the skids to touch down. [JUDGEMENT: native allows no mid-air exit either] */
  private driveHeli(car: EnterableVehicle, canDrive: boolean, stopping: boolean, speed: number): void {
    this.braking = false;
    this.engine = 0;
    this.steerAngle = 0;
    if (stopping && this.physics.heliGrounded(car.body) && Math.abs(speed) <= STOP_THRESHOLD) {
      this.startExit();

      return;
    }
    this.physics.setHeliControls(car.body, canDrive ? this.heliInput() : NEUTRAL_HELI, true);
  }

  /**
   * Fly the plane: the smoothed stick feeds the flight model (`PlaneDynamics`), while the raycast wheel
   * controller stays for the ground roll — engine force 0, nose-wheel steering from the dynamics' ground
   * steer, brake only on the driver's brake key or the climb-out stop. A climb-out waits for the plane to
   * stop on the ground like the helicopter's. [JUDGEMENT: native allows no mid-air exit either]
   */
  private drivePlane(car: EnterableVehicle, step: number, canDrive: boolean, stopping: boolean, speed: number): void {
    this.braking = false;
    this.engine = 0;
    this.steerAngle = 0;
    if (stopping && Math.abs(speed) <= STOP_THRESHOLD && this.physics.isGrounded(car.body, car.halfExtents[2])) {
      this.startExit();

      return;
    }
    const raw = canDrive ? this.planeInput() : NEUTRAL_PLANE_RAW;
    const frames = step * FRAMES_PER_SECOND;
    this.planeStick = stepPlaneStick(
      this.planeStick,
      raw,
      frames,
      car.model?.toLowerCase() === 'vortex' ? MODEL_VORTEX : 0,
    );
    this.physics.setPlaneControls(car.body, planeControlsOf(this.planeStick, raw), true);
    const dynamics = this.physics.vehicleDynamicsOf(car.body);
    const steer = dynamics?.kind === 'plane' ? dynamics.steer : 0;
    if (car.controller !== null) {
      this.physics.setVehicleControls(
        car.controller,
        car.wheels,
        0,
        raw.brake > 0 || stopping ? vehicleBrakeForce(car.handling, car.kind) : 0,
        steer,
      );
    }
    car.rig.setSteer(steer);
  }

  /**
   * A world-space path (Z-up) to the driver-door standing spot. From the
   * passenger (+X) side it routes around the nearer bumper so the player doesn't
   * walk into the car; otherwise a straight approach.
   */
  private driverDoorPath(vehicle: EnterableVehicle): Vec3[] {
    const [hx, hy] = vehicle.halfExtents;
    const hinge = vehicle.doors.find((door) => door.side === 'lf')?.pivot.position;
    const entry: [number, number] = [(hinge?.x ?? -hx) - DOOR_STANDOFF, hinge?.y ?? 0]; // driver (−X) side
    const player = this.playerLocal(vehicle);

    const path: [number, number][] = [];
    if (player[0] > 0) {
      // Passenger side: go along the player's side to the nearer end, then cross over.
      const endY = (player[1] >= 0 ? 1 : -1) * (hy + END_MARGIN);
      path.push([player[0], endY], [entry[0], endY]);
    }
    path.push(entry);

    return path.map((local) => this.toWorld(vehicle, local));
  }

  /** Drive the seated car and snap the rider onto its (full-transform) seat. */
  private driveSeated(car: EnterableVehicle, step: number): void {
    const canDrive = car.canDrive?.() !== false;
    const controls = this.driverInput();
    if (!canDrive || !controls.enabled) {
      this.engine = 0;
      this.steerAngle = 0;
    }
    const { position, quaternion } = this.physics.readBody(car.body);
    car.position[0] = position[0];
    car.position[1] = position[1];
    car.position[2] = position[2];
    car.heading = headingFromQuat(quaternion);
    const velocity = this.physics.getLinvel(car.body);
    if (isBike(car) && !this.passenger) {
      const fall = evaluateBikeFallOff({
        grounded: car.controller !== null && car.wheels.some((_, i) => car.controller!.wheelIsInContact(i)),
        previousVelocity: this.previousBikeVelocity,
        rotation: quaternion,
        severeTiltSeconds: this.severeBikeTilt,
        step,
        velocity,
      });
      this.severeBikeTilt = fall.severeTiltSeconds;
      if (fall.reason) {
        this.fallOffBike(
          car,
          fall.reason,
          fall.reason === 'impact' ? (this.previousBikeVelocity ?? velocity) : velocity,
        );

        return;
      }
      this.previousBikeVelocity = [...velocity];
      this.physics.setBikeRiderLean(car.body, controls.lean);
    }
    this.drive(car, step, canDrive);

    // Seat the rider via the car's FULL transform so he tilts/flips with it (not just yaw).
    this.seatQuat.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3]);
    const seat = this.seatedSeatLocal ?? car.seatLocal;
    this.seatOffset.set(seat[0], seat[1], seat[2] + SEAT_RAISE).applyQuaternion(this.seatQuat);
    this.placePlayer(
      [position[0] + this.seatOffset.x, position[1] + this.seatOffset.y, position[2] + this.seatOffset.z],
      !this.passenger,
    );
    const ride =
      (this.passenger ? car.passengerClip : undefined) ??
      car.ridingClip ??
      (car.kind === 'bicycle' ? 'bmx_ride' : CAR_SIT);
    const input = this.drivingInput(canDrive);
    const pose =
      car.kind === 'bicycle' && !this.passenger
        ? bicycleRidingPose(
            ride,
            Math.hypot(velocity[0], velocity[1]),
            input.throttle,
            input.handbrake || this.braking,
            this.input.isActive('run'),
          )
        : { clip: ride, speed: 1 };
    this.riderClip = pose.clip;
    this.riderCadence = pose.speed;
    const pedalling = car.kind === 'bicycle' && /_(?:pedal|sprint)$/i.test(pose.clip);
    const duration = pedalling ? this.animation.clipDuration(pose.clip) : 0;
    car.rig.setPedalCadence(pedalling && Number.isFinite(duration) && duration > 0 ? pose.speed / duration : 0);
    this.animation.setScripted(pose.clip, { loop: true, orientation: quaternion, speed: pose.speed });
  }

  private driveWheels(
    car: EnterableVehicle,
    controller: VehicleController,
    step: number,
    speed: number,
    throttle: number,
    steerInput: number,
    handbrake: boolean,
  ): void {
    const hnd = car.handling;
    const canPropel = car.canPropel?.() !== false;
    if (!canPropel) this.engine = 0; // RPC24 engine-off cuts even a previously ramped motor force immediately.
    const topSpeed = Math.max(MIN_TOP_SPEED, hnd.maxVelocity * MAXVEL_SCALE);
    const engineForce =
      hnd.mass *
      hnd.engineAccel *
      ENGINE_ACCEL_SCALE *
      (car.kind === 'bicycle' && this.input.isActive('run') ? 1.35 : 1);
    const brakeForce = vehicleBrakeForce(hnd, car.kind);

    const { brake, targetEngine } = this.wheelForces(car, speed, throttle, handbrake, {
      brakeForce,
      canPropel,
      engineForce,
      topSpeed,
    });
    // Brake lights: full braking only (handbrake / braking forward motion sets brake = brakeForce), not the
    // light idle-coast brake or reverse (which drives the engine, leaving brake at 0).
    this.braking = brake === brakeForce;

    // Ramp the engine force toward its target so sudden throttle doesn't jolt the
    // suspension (a visible launch hop); braking stays instant.
    const rampStep = (engineForce / ENGINE_RAMP_TIME) * step;
    this.engine += clamp(targetEngine - this.engine, -rampStep, rampStep);

    // Ease the steering toward the input (gentle turn-in, quicker return to centre);
    // the usable lock shrinks toward top speed so it doesn't twitch at speed.
    const speedFactor = Math.min(Math.abs(speed) / topSpeed, 1);
    const lock = ((hnd.steeringLock * Math.PI) / 180) * STEER_LOCK_SCALE * (1 - speedFactor * STEER_SPEED_FALLOFF);
    const target = -steerInput * lock; // D (right) turns the car right
    const rate = steerInput === 0 ? STEER_RECENTER_RATE : STEER_RATE;
    this.steerAngle += clamp(target - this.steerAngle, -rate * step, rate * step);

    this.physics.setVehicleControls(
      controller,
      car.wheels,
      this.engine,
      brake,
      this.steerAngle,
      isBike(car) && handbrake,
    );
    if (car.kind === 'quad') {
      // CQuadBike::ProcessAI: BrakePedal is only the forward-motion brake (reverse/handbrake are not the pedal).
      this.physics.setQuadRider(
        controller,
        hnd,
        {
          accelerate: throttle > 0,
          brakePedal: !handbrake && throttle < 0 && speed > REVERSE_SPEED_EPS,
          handbrake,
          lean: this.driverInput().lean,
          steer: steerInput,
        },
        this.steerAngle,
      );
    }
    car.rig.setSteer(this.steerAngle); // front wheels turn with the physics steer
  }

  private wheelForces(
    car: EnterableVehicle,
    speed: number,
    throttle: number,
    handbrake: boolean,
    forces: { brakeForce: number; canPropel: boolean; engineForce: number; topSpeed: number },
  ): { brake: number; targetEngine: number } {
    const { brakeForce, canPropel, engineForce, topSpeed } = forces;
    if (handbrake) return { brake: brakeForce, targetEngine: 0 };
    if (throttle > 0) {
      if (!canPropel && speed < -REVERSE_SPEED_EPS) return { brake: brakeForce, targetEngine: 0 };

      return { brake: 0, targetEngine: canPropel && speed < topSpeed ? engineForce : 0 };
    }
    if (throttle < 0) {
      if (speed > REVERSE_SPEED_EPS) return { brake: brakeForce, targetEngine: 0 };
      if (!canPropel) return { brake: 0, targetEngine: 0 };
      // The raycast controller needs a small rolling seed before reverse motor force can act.
      if (speed > -REVERSE_SEED_SPEED) this.physics.seedReverse(car.body, car.heading, REVERSE_SEED_SPEED);

      return {
        brake: 0,
        targetEngine: speed > -topSpeed * REVERSE_FRACTION ? -engineForce * REVERSE_FRACTION : 0,
      };
    }

    return { brake: brakeForce * IDLE_BRAKE_FRACTION, targetEngine: 0 };
  }

  private drivingInput(canDrive: boolean): {
    handbrake: boolean;
    steerInput: number;
    stopping: boolean;
    throttle: number;
  } {
    const stopping = this.phase === 'stopping'; // braking to a halt before the player climbs out
    const controls = this.driverInput();
    const throttle = controls.throttle;
    const steerInput = controls.steerInput;
    // Stopping/wreck braking is a physical task, not a fabricated held player key.
    const handbrake = stopping || !canDrive || controls.handbrake;

    return { handbrake, steerInput, stopping, throttle };
  }

  private fallOffBike(car: EnterableVehicle, reason: BikeFallReason, momentum: Vec3): void {
    car.rig.setPedalCadence(0);
    const pose = this.physics.readBody(car.body);
    const offset = new Vector3(...car.seatLocal).applyQuaternion(new Quaternion(...pose.quaternion));
    const inherited = bikeRiderReleaseVelocity(momentum, this.physics.getAngvel(car.body), [
      offset.x,
      offset.y,
      offset.z,
    ]);
    if (car.controller) this.physics.setVehicleControls(car.controller, car.wheels, 0, 0, 0);
    this.physics.setBikeRiderLean(car.body, 0);
    this.physics.setBikeRiderActive(car.body, false);
    this.engine = 0;
    this.steerAngle = 0;
    this.braking = false;
    this.placePlayer([pose.position[0] + offset.x, pose.position[1] + offset.y, pose.position[2] + offset.z + 0.45]);
    this.physics.setColliderSensor(this.playerCollider, false);
    this.controller.runPath([]);
    this.controller.setEnabled(true);
    this.controller.inheritVelocity(inherited);
    this.followTarget(null);
    this.animation.faceTo(car.heading);
    this.animation.setScripted('bike_fall_off', { facing: car.heading, loop: false });
    this.riderClip = 'bike_fall_off';
    this.riderCadence = 1;
    this.bikeRecoveryRemaining = 0.9;
    this.lastBikeFall = { reason, velocity: [...inherited] };
    this.exitedVehicle = car;
    this.active = null;
    this.restoreWhenClear = true;
    this.passenger = false;
    this.phase = 'idle';
    this.previousBikeVelocity = null;
    this.severeBikeTilt = 0;
    this.logger.log('enter-vehicle', `bike fall-off (${reason})`);
  }

  /** Out of the car: restore manual control + locomotion, face away from the car, shut the door. */
  private finishExit(): void {
    if (this.active) {
      const exit = this.physics.findVehicleExitPosition(this.playerCollider, this.active.body, this.exitTo);
      if (exit === null) {
        this.phase = 'seated';
        this.doorTarget = 0;
        this.placePlayer(this.seatWorldOf(this.active), false);
        this.animation.setScripted(this.active.ridingClip ?? CAR_SIT, {
          loop: true,
          orientation: this.physics.readBody(this.active.body).quaternion,
        });

        return;
      }
      this.exitTo = exit;
    }
    this.active?.rig.setPedalCadence(0);
    const heading = this.active?.heading ?? 0;
    if (this.active && isBike(this.active)) {
      this.physics.setBikeRiderLean(this.active.body, 0);
      this.physics.setBikeRiderActive(this.active.body, false);
    }
    // Yaw facing out of the doorway (vehicle −X side), away from the car body.
    const side = this.passenger ? Math.sign((this.seatedSeatLocal ?? this.active?.seatLocal ?? [-1])[0]) : -1;
    const outward = Math.atan2(-side * Math.cos(heading), side * Math.sin(heading));
    this.placePlayer(this.exitTo);
    this.followTarget(null); // back to following the player on foot
    this.animation.setScripted(null);
    this.animation.faceTo(outward);
    // Swing the camera behind the player so forward goes away from the car; along the hull for a train, whose
    // wall would otherwise swallow the camera sweep (the invisible exited ped).
    this.aimCamera(trainExitCameraAzimuth({ heading, kind: this.active?.kind ?? 'car', outward }));
    this.physics.setColliderSensor(this.playerCollider, false); // solid again — walking
    this.restoreWhenClear = true; // re-enable car collision once the player has stepped clear (update)
    this.controller.setEnabled(true);
    this.doorTarget = 0;
    this.passenger = false;
    this.seatedSeatLocal = null;
    this.phase = 'idle';
    this.logger.log('enter-vehicle', 'exited');
  }

  /** True if the car is roughly the right way up (its local +Z still points mostly up). */
  private isUpright(vehicle: EnterableVehicle): boolean {
    const [x, y] = this.physics.readBody(vehicle.body).quaternion;

    return 1 - 2 * (x * x + y * y) > UPRIGHT_MIN; // world-Z component of the body's local up
  }

  /** The nearest upright car within enter range, or null — the car Enter would target from idle. */
  private nearestEnterable(): EnterableVehicle | null {
    if (this.bikeRecoveryRemaining > 0) return null;
    const [px, py] = this.playerPosition();
    let nearest: EnterableVehicle | null = null;
    let nearestDistance = ENTER_RANGE * ENTER_RANGE;
    for (const vehicle of this.vehicles) {
      if (vehicle.canEnter?.() === false) continue;
      // Filtered out (e.g. not a server vehicle in multiplayer) — Enter skips it.
      if (this.enterFilter !== null && this.enterFilter(vehicle) === false) {
        continue;
      }
      // Can't get into an overturned / on-its-side car (must be roughly on its wheels).
      if (!this.isUpright(vehicle)) {
        continue;
      }
      const dx = vehicle.position[0] - px;
      const dy = vehicle.position[1] - py;
      const distance = dx * dx + dy * dy;
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = vehicle;
      }
    }

    return nearest;
  }

  /** True once the player is outside the car's footprint (+ clearance) — safe to re-collide. */
  private playerClearOf(vehicle: EnterableVehicle): boolean {
    const [hx, hy] = vehicle.halfExtents;
    const [lx, ly] = this.playerLocal(vehicle);

    return Math.abs(lx) > hx + VEHICLE_CLEARANCE || Math.abs(ly) > hy + VEHICLE_CLEARANCE;
  }

  /** Player position in the vehicle's local frame (planar). */
  private playerLocal(vehicle: EnterableVehicle): [number, number] {
    const [px, py] = this.playerPosition();
    const dx = px - vehicle.position[0];
    const dy = py - vehicle.position[1];
    const cos = Math.cos(vehicle.heading);
    const sin = Math.sin(vehicle.heading);

    return [dx * cos + dy * sin, -dx * sin + dy * cos];
  }

  /** World seat position (Z-up): seat dummy in vehicle space → world, raised onto the capsule centre. */
  private seatWorldOf(vehicle: EnterableVehicle): Vec3 {
    if (this.passenger) {
      const seat = this.seatedSeatLocal ?? vehicle.seatLocal;

      return this.passengerPointWorld(vehicle, [seat[0], seat[1], seat[2] + SEAT_RAISE]);
    }
    const [wx, wy] = this.toWorld(vehicle, [vehicle.seatLocal[0], vehicle.seatLocal[1]]);

    return [wx, wy, vehicle.position[2] + vehicle.seatLocal[2] + SEAT_RAISE];
  }

  /** Settled in the seat + Enter → park (brake to a stop) and open the door to climb back out. */
  private startExit(): void {
    if (!this.active) {
      return;
    }
    this.active.rig.setPedalCadence(0);
    if (this.active.kind === 'heli') this.physics.setHeliControls(this.active.body, NEUTRAL_HELI, false);
    if (this.active.kind === 'plane') {
      this.planeStick = { ...NEUTRAL_STICK };
      this.physics.setPlaneControls(this.active.body, NEUTRAL_PLANE, false);
    }
    if (!this.passenger) {
      if (this.active.controller !== null) this.physics.parkVehicle(this.active.controller);
      else this.physics.setBoatControls(this.active.body, 0, 0, 1);
    }
    this.steerAngle = 0;
    this.active.rig.setSteer(0);
    this.phase = 'exitopen';
    this.doorTarget = DOOR_OPEN_ANGLE;
  }

  /** At the doorway → gate the player, start the climb-in clip and slide to the seat. */
  private startGetin(): void {
    if (!this.active) {
      return;
    }
    this.phase = 'getin';
    this.getinElapsed = 0;
    this.getinFrom = this.playerPosition();
    this.seatWorld = this.seatWorldOf(this.active);
    this.passenger = false; // a self-entered car is always the driver's seat
    this.storeHold(this.active); // pin the parked car here while the player climbs in
    this.controller.setEnabled(false);
    this.physics.setColliderSensor(this.playerCollider, true); // rider = sensor → can't shove the car
    this.animation.setScripted(this.active.enterClip ?? CAR_GETIN, { facing: this.active.heading, loop: false });
  }

  /** Door is open → play the climb-out clip and slide from the seat to the doorway. */
  private startGetout(): void {
    if (!this.active) {
      return;
    }
    this.phase = 'exiting';
    this.exitElapsed = 0;
    this.exitFrom = this.playerPosition();
    this.exitTo = this.doorwayWorld(this.active);
    if (!this.passenger) this.storeHold(this.active); // only the driver pins a stopped car
    this.animation.setScripted(this.active.exitClip ?? CAR_GETOUT, { facing: this.active.heading, loop: false });
  }

  /** Settle into the seat: hold the driving pose and shut the door. */
  private startSeated(): void {
    if (!this.active) {
      return;
    }
    if (this.active.canEnter?.() === false) {
      this.cancelApproach();

      return;
    }
    this.phase = 'seated';
    if (isBike(this.active)) this.physics.setBikeRiderActive(this.active.body, true);
    this.previousBikeVelocity = null;
    this.severeBikeTilt = 0;
    this.engine = 0; // start from idle; drive() ramps the throttle
    this.steerAngle = 0; // start straight; drive() takes over the wheels from here
    this.placePlayer(this.seatWorld);
    this.animation.setScripted(this.active.ridingClip ?? CAR_SIT, { facing: this.active.heading, loop: true });
    this.followTarget(this.active.object); // track the car (smooth) — not the per-frame-teleported rider
    this.aimCamera(this.active.heading); // centre behind the rear once; free to orbit while driving
    this.doorTarget = 0; // pull the door shut from inside
    this.logger.log('enter-vehicle', 'seated');
  }

  /** Door is open → walk the player tight into the open doorway (aligned with the seat). */
  private startStepin(): void {
    if (!this.active) {
      return;
    }
    this.phase = 'stepin';
    this.controller.runPath([this.doorwayWorld(this.active)]);
  }

  /** Snapshot the car's current transform so {@link advanceGetin}/{@link advanceGetout} can pin it. */
  private storeHold(car: EnterableVehicle): void {
    const { position, quaternion } = this.physics.readBody(car.body);
    this.holdPos = [position[0], position[1], position[2]];
    this.holdQuat = [quaternion[0], quaternion[1], quaternion[2], quaternion[3]];
  }

  private passengerPointWorld(car: EnterableVehicle, local: Vec3): Vec3 {
    const { position, quaternion } = this.physics.readBody(car.body);
    this.seatOffset.set(...local).applyQuaternion(this.seatQuat.set(...quaternion));

    return [position[0] + this.seatOffset.x, position[1] + this.seatOffset.y, position[2] + this.seatOffset.z];
  }

  private refreshPassengerBody(car: EnterableVehicle): void {
    const { position, quaternion } = this.physics.readBody(car.body);
    car.position[0] = position[0];
    car.position[1] = position[1];
    car.position[2] = position[2];
    car.heading = headingFromQuat(quaternion);
  }

  /** A vehicle-local planar point → world point (Z-up), at the car's height. */
  private toWorld(vehicle: EnterableVehicle, local: [number, number]): Vec3 {
    const cos = Math.cos(vehicle.heading);
    const sin = Math.sin(vehicle.heading);

    return [
      vehicle.position[0] + local[0] * cos - local[1] * sin,
      vehicle.position[1] + local[0] * sin + local[1] * cos,
      vehicle.position[2],
    ];
  }

  /**
   * GTA-style interrupt of the run-to-door (only while 'approaching'): movement input hands control back
   * after a short hold (a slight lag, not an instant cancel on a stray tap); and a blocked path — no planar
   * progress for {@link APPROACH_STALL_TIMEOUT} — auto-cancels so Tommy doesn't run in place forever.
   */
  private updateApproachCancel(delta: number): void {
    const move = this.input.move();
    const moving = move.x !== 0 || move.y !== 0;
    this.approachHeld = moving ? this.approachHeld + delta : 0;

    const [px, py] = this.playerPosition();
    const progressed = Math.hypot(px - this.approachLast[0], py - this.approachLast[1]) > APPROACH_STALL_EPSILON;
    this.approachLast = [px, py, 0];
    this.approachStalled = progressed ? 0 : this.approachStalled + delta;

    if (this.approachHeld >= APPROACH_CANCEL_HOLD || this.approachStalled >= APPROACH_STALL_TIMEOUT) {
      this.cancelApproach();
    }
  }
}

/** Yaw about +Z from a body quaternion `[x, y, z, w]` (the car's heading), via its forward (+Y). */
export function headingFromQuat(q: readonly number[]): number {
  const [x, y, z, w] = q;
  const forwardX = 2 * (x * y - w * z);
  const forwardY = 1 - 2 * (x * x + z * z);

  return Math.atan2(-forwardX, forwardY);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function isBike(vehicle: EnterableVehicle): boolean {
  return vehicle.kind === 'bike' || vehicle.kind === 'bicycle';
}
