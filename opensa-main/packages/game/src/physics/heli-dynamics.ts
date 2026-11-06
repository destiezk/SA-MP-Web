import { Quaternion, Vector3 } from 'three';

import type { FlyingHandling } from '../interfaces/world-adapter.interface';
import type { Rapier } from './rapier';

import { FRAMES_PER_SECOND, heliRotorSpeedStep } from '../vehicle/aircraft-visual-rules';
import { applyAirResistance, flyHeli, GAME_GRAVITY, type HeliControls } from '../vehicle/heli-flight-model';

type Body = ReturnType<InstanceType<Rapier['World']>['createRigidBody']>;

/** CHeli::ProcessFlyingCarStuff (exe 0x6C4E60): FlyingControl runs only above this rotor speed. */
export const HELI_ROTOR_GATE = 0.15;
/** ...and, resting on its skids with no collective, only once it moves at least this fast (m/frame, per axis). */
const REST_SPEED = 0.02;

export type HeliDynamicsSnapshot = {
  collective: number;
  flying: boolean;
  grounded: boolean;
  kind: 'heli';
  pilot: boolean;
  rotorSpeed: number;
  yaw: number;
};

/**
 * Native helicopter flight on a Rapier body (samp-web/docs/NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30): the rotor spins up while piloted,
 * and above the gate `flyHeli` (pure `FlyingControl` port) advances the body's move/turn speed each fixed step in
 * native units (m or rad per 1/50 s frame). Rapier supplies gravity (the host scales it to the native 0.008/frame^2),
 * collisions and the skid raycast contacts; its own damping is off because the native resistances are explicit.
 */
export class HeliDynamics {
  private controls: HeliControls = { collective: 0, pitch: 0, roll: 0, yaw: 0 };
  private flying = false;
  private pilot = false;
  private rotorSpeed = 0;

  constructor(
    private readonly body: Body,
    private readonly flyingHandling: FlyingHandling,
    private readonly airResistance: number,
    private readonly grounded: () => boolean,
  ) {}

  /** Host-side rotor speed (the local rotor visual follows this). */
  rotor(): number {
    return this.rotorSpeed;
  }

  setControls(controls: HeliControls): void {
    const clamp = (value: number): number => (Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0);
    this.controls = {
      collective: clamp(controls.collective),
      pitch: clamp(controls.pitch),
      roll: clamp(controls.roll),
      yaw: clamp(controls.yaw),
    };
  }

  setPilot(active: boolean): void {
    this.pilot = active;
    if (!active) this.controls = { collective: 0, pitch: 0, roll: 0, yaw: 0 };
  }

  snapshot(): HeliDynamicsSnapshot {
    return {
      collective: this.controls.collective,
      flying: this.flying,
      grounded: this.grounded(),
      kind: 'heli',
      pilot: this.pilot,
      rotorSpeed: this.rotorSpeed,
      yaw: this.controls.yaw,
    };
  }

  step(dt: number): void {
    const frames = dt * FRAMES_PER_SECOND;
    this.rotorSpeed = heliRotorSpeedStep(this.rotorSpeed, frames, this.pilot, false);
    this.flying = false;
    if (!this.pilot) return;
    const velocity = this.body.linvel();
    const angular = this.body.angvel();
    const rotation = this.body.rotation();
    let move = new Vector3(velocity.x, velocity.y, velocity.z).divideScalar(FRAMES_PER_SECOND);
    let turn = new Vector3(angular.x, angular.y, angular.z).divideScalar(FRAMES_PER_SECOND);
    const resting =
      this.grounded() &&
      this.controls.collective <= 0 &&
      Math.abs(move.x) < REST_SPEED &&
      Math.abs(move.y) < REST_SPEED &&
      Math.abs(move.z) < REST_SPEED;
    if (this.rotorSpeed > HELI_ROTOR_GATE && !resting) {
      this.flying = true;
      ({ move, turn } = flyHeli(
        {
          move,
          orientation: new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w),
          turn,
          z: this.body.translation().z,
        },
        this.flyingHandling,
        this.controls,
        frames,
      ));
    }
    ({ move, turn } = applyAirResistance(move, turn, this.airResistance, frames));
    move.multiplyScalar(FRAMES_PER_SECOND);
    turn.multiplyScalar(FRAMES_PER_SECOND);
    this.body.setLinvel({ x: move.x, y: move.y, z: move.z }, true);
    this.body.setAngvel({ x: turn.x, y: turn.y, z: turn.z }, true);
  }
}

/** Rapier gravity scale that turns the world's 9.81 m/s^2 into the native 0.008 m/frame^2 (= 20 m/s^2). [JUDGEMENT] */
export function nativeGravityScale(worldGravity: number): number {
  return (GAME_GRAVITY * FRAMES_PER_SECOND * FRAMES_PER_SECOND) / worldGravity;
}
