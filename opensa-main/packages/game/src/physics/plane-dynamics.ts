import { Quaternion, Vector3 } from 'three';

import type { FlyingHandling } from '../interfaces/world-adapter.interface';
import type { Rapier } from './rapier';

import { FRAMES_PER_SECOND } from '../vehicle/aircraft-visual-rules';
import { applyAirResistance, flyHeli } from '../vehicle/heli-flight-model';
import { gearAirResistance, groundSteerAngle, LandingGear, stepNozzle } from '../vehicle/plane-control';
import {
  flyPlane,
  type PlaneControls,
  type PlaneFlightModel,
  planeFlightModel,
} from '../vehicle/plane-flight-model';

type Body = ReturnType<InstanceType<Rapier['World']>['createRigidBody']>;

/** exe 0x8D341C: the Hydra VTOL collective is scaled by this before the helicopter model sees it. */
const VTOL_ACCEL_SCALE = 0.25;
const NEUTRAL: PlaneControls = { accel: 0, pitch: 0, roll: 0, rudder: 0 };

export type PlaneDynamicsOptions = {
  /** `handling.dragMultiplier` (handling.cfg), used for the gear-dependent air resistance. */
  dragMultiplier: number;
  /** Vehicle-space centre of mass. */
  centreOfMass: readonly [number, number, number];
  /** True for the local player's own plane (only then does a Hydra enter VTOL mode). */
  localPlayer: boolean;
  model: number;
  /** vehicles.ide HUNTER's flying row, required for the Hydra VTOL mode (null = no VTOL). */
  hunter: FlyingHandling | null;
  /** Steering lock (degrees) of the handling row, for the nose wheel. */
  steeringLock: number;
  /** Collision bound min Y (negative, the tail), metres. */
  tailY: number;
  /** Number of suspension wheels in contact with the ground. */
  contactWheels: () => number;
  /** True when the (skimmer) hull is in water. */
  submerged?: () => boolean;
};

export type PlaneDynamicsSnapshot = {
  contacts: number;
  flightModel: PlaneFlightModel | 'off';
  gearAngle: number;
  kind: 'plane';
  nozzleWord: number;
  pilot: boolean;
      /** Nose-wheel steering for the host's wheel controller (radians). */
      steer: number;
      stalling: boolean;
      /** TEMP-DIAG (gate D): live control axes, removed once the bank diagnosis lands. */
      rollInput: number;
      pitchInput: number;
      rudderInput: number;
      accelInput: number;
    };

/**
 * Native plane flight on a Rapier body (docs/trailers-planes-2026-10-30), the plane twin of HeliDynamics: each fixed
 * step the body's move/turn speed go through the pure `flyPlane` port in native units (metres / radians per 1/50 s),
 * then `CPhysical::ApplyAirResistance`. Rapier supplies gravity (host: native 0.008/frame^2 gravity scale), collisions and
 * the wheel raycasts; Rapier damping must be off. The Hydra at nozzle >= 3000 flies the helicopter model on the Hunter's row.
 */
export class PlaneDynamics {
  private readonly com: Vector3;
  private controls: PlaneControls = NEUTRAL;
  private flightModel: 'off' | PlaneFlightModel = 'off';
  private readonly gear = new LandingGear();
  private nozzleWord = 0;
  private pilot = false;
  private stalling = false;
  private steer = 0;
  private airResistance: number;

  constructor(
    private readonly body: Body,
    private readonly flying: FlyingHandling,
    private readonly options: PlaneDynamicsOptions,
  ) {
    this.com = new Vector3(...options.centreOfMass);
    this.airResistance = gearAirResistance(options.dragMultiplier, flying.gearUpR, false);
  }

  /** Landing-gear angle for the 200 sync and the local gear visual (0 down .. 1 up). */
  gearAngle(): number {
    return this.gear.angle;
  }

  nozzle(): number {
    return this.nozzleWord;
  }

  /** The right-stick click. Accepted only airborne with a retractable gear. */
  pressGear(): boolean {
    return this.gear.toggle(this.options.contactWheels() === 0, this.flying.gearUpR, this.options.model, 1);
  }

  setControls(controls: PlaneControls): void {
    const clamp = (value: number): number => (Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0);
    this.controls = {
      accel: clamp(controls.accel),
      pitch: clamp(controls.pitch),
      roll: clamp(controls.roll),
      rudder: clamp(controls.rudder),
    };
  }

  /** Hydra nozzle axis (-1..1), ignored by every other model. */
  setNozzleAxis(axis: number, frames: number): void {
    if (this.pilot && this.options.hunter !== null) this.nozzleWord = stepNozzle(this.nozzleWord, axis, frames);
  }

  setPilot(active: boolean): void {
    this.pilot = active;
    if (!active) this.controls = NEUTRAL;
  }

  snapshot(): PlaneDynamicsSnapshot {
    return {
      contacts: this.options.contactWheels(),
      flightModel: this.flightModel,
      gearAngle: this.gear.angle,
      kind: 'plane',
      nozzleWord: this.nozzleWord,
      pilot: this.pilot,
      steer: this.steer,
      stalling: this.stalling,
      rollInput: this.controls.roll,
      pitchInput: this.controls.pitch,
      rudderInput: this.controls.rudder,
      accelInput: this.controls.accel,
    };
  }

  step(dt: number): void {
    const frames = dt * FRAMES_PER_SECOND;
    const transition = this.gear.step(frames);
    if (transition !== 'none') {
      this.airResistance = gearAirResistance(this.options.dragMultiplier, this.flying.gearUpR, transition === 'up');
    }
    this.flightModel = 'off';
    this.stalling = false;
    this.steer = 0;
    if (!this.pilot) return;
    const velocity = this.body.linvel();
    const angular = this.body.angvel();
    const rotation = this.body.rotation();
    const orientation = new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w);
    let move = new Vector3(velocity.x, velocity.y, velocity.z).divideScalar(FRAMES_PER_SECOND);
    let turn = new Vector3(angular.x, angular.y, angular.z).divideScalar(FRAMES_PER_SECOND);
    const state = { move, orientation, turn, z: this.body.translation().z };
    const model = planeFlightModel(this.options.model, this.nozzleWord, this.options.localPlayer);
    this.flightModel = model;
    if (model === 6 && this.options.hunter !== null) {
      ({ move, turn } = flyHeli(
        state,
        this.options.hunter,
        {
          collective: this.controls.accel * VTOL_ACCEL_SCALE,
          pitch: this.controls.pitch,
          roll: this.controls.roll,
          yaw: this.controls.rudder,
        },
        frames,
      ));
    } else {
      const result = flyPlane(
        state,
        this.flying,
        this.controls,
        {
          centreOfMass: this.com,
          flightModel: model === 1 ? 1 : 3,
          gearAngle: this.gear.angle,
          model: this.options.model,
          nozzleWord: this.nozzleWord,
          skimmerSubmerged: this.options.submerged?.() ?? false,
          tailY: this.options.tailY,
          wheelContact: this.options.contactWheels() > 0,
        },
        frames,
      );
      ({ move, turn } = result);
      this.stalling = result.stalling;
    }
    ({ move, turn } = applyAirResistance(move, turn, this.airResistance, frames));
    const forward = new Vector3(0, 1, 0).applyQuaternion(orientation);
    this.steer = groundSteerAngle(
      this.controls.rudder,
      move.dot(forward),
      this.options.steeringLock,
      false,
    );
    move.multiplyScalar(FRAMES_PER_SECOND);
    turn.multiplyScalar(FRAMES_PER_SECOND);
    this.body.setLinvel({ x: move.x, y: move.y, z: move.z }, true);
    this.body.setAngvel({ x: turn.x, y: turn.y, z: turn.z }, true);
  }
}
