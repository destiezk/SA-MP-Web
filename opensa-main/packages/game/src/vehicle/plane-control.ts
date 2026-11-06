import type { PlaneControls } from './plane-flight-model';

/**
 * Plane input path (docs/trailers-planes-2026-10-30; `CPlane::ProcessControlInputs`, exe 0x6CADD0, keyboard path):
 * stick roll/pitch ease toward the pad value, the rudder toward the look-left/right sign, accel is the instant
 * accelerate - brake, the landing gear toggles on the right-stick click (airborne retractable planes only) and travels
 * at 0.02 per native frame, the nose wheel steers from the rudder, the Hydra nozzle word moves from the car-gun axis.
 */
export const PLANE_INPUT_SMOOTHING = 0.2;
/** exe 0x871904: landing gear angle step per native frame. */
export const GEAR_STEP_PER_FRAME = 0.02;
/** CPlane::HARRIER_NOZZLE_ROTATE_LIMIT. */
export const NOZZLE_LIMIT = 5000;
/** exe: nozzle word += carGunUpDown * dt * 25 / 128. */
const NOZZLE_RATE = 25 / 128;
const MODEL_RCBARON = 464;
const MODEL_VORTEX = 539;

const clamp = (value: number, lo: number, hi: number): number =>
  Number.isFinite(value) ? Math.max(lo, Math.min(hi, value)) : 0;

/** Smoothed stick state ([+0x990] roll, [+0x98C] pitch, [+0x988] rudder). */
export type PlaneStick = { pitch: number; roll: number; rudder: number };
export const NEUTRAL_STICK: PlaneStick = { pitch: 0, roll: 0, rudder: 0 };

/** Pad targets in -1..1 (native pad axis / 128): `lr` right = +1, `ud` stick forward = -1, `rudder` look-right = +1. */
export type PlaneRawInput = { accelerate: number; brake: number; lr: number; rudder: number; ud: number };

/** `v' = clamp(v + (target - v) * dt * 0.2, -1, 1)` with `dt` in native frames. */
export function easeToward(value: number, target: number, frames: number): number {
  return clamp(value + (clamp(target, -1, 1) - value) * frames * PLANE_INPUT_SMOOTHING, -1, 1);
}

/** One input step. The Vortex steers its rudder from the pad left/right instead of the look keys. */
export function stepPlaneStick(stick: PlaneStick, raw: PlaneRawInput, frames: number, model = 0): PlaneStick {
  if (!(frames > 0)) return stick;

  return {
    pitch: easeToward(stick.pitch, raw.ud, frames),
    roll: easeToward(stick.roll, raw.lr, frames),
    rudder: easeToward(stick.rudder, model === MODEL_VORTEX ? raw.lr : raw.rudder, frames),
  };
}

/** The four FlyingControl arguments: accelerate - brake is not smoothed. */
export function planeControlsOf(stick: PlaneStick, raw: PlaneRawInput): PlaneControls {
  return {
    accel: clamp(raw.accelerate - raw.brake, -1, 1),
    pitch: stick.pitch,
    roll: stick.roll,
    rudder: stick.rudder,
  };
}

/**
 * Nose-wheel steering angle (radians, `m_fSteerAngle` +0x494): `-lock deg * rudder * max(0.1, 1 - forwardSpeed)`;
 * the Vortex with its handbrake on steers 1.5x. `forwardSpeed` is native m/frame.
 */
export function groundSteerAngle(
  rudder: number,
  forwardSpeed: number,
  steeringLockDeg: number,
  vortexHandbrake = false,
): number {
  const scale = Math.max(0.1, 1 - forwardSpeed);
  const angle = -((steeringLockDeg * Math.PI) / 180) * clamp(rudder, -1, 1) * scale;

  return vortexHandbrake ? angle * 1.5 : angle;
}

/** Hydra nozzle word step from the car-gun axis (-1..1, scaled to the native +-128). */
export function stepNozzle(word: number, gunAxis: number, frames: number): number {
  return clamp(word + clamp(gunAxis, -1, 1) * 128 * frames * NOZZLE_RATE, 0, NOZZLE_LIMIT);
}

export type GearTransition = 'down' | 'none' | 'up';

/**
 * `m_LandingGearAngle` (+0x9CC) machine: 0 = down, 1 = up, positive = raising, negative = lowering (|angle| = how far
 * up the gear still is). The toggle needs every suspension ratio 1.0 (airborne), `GearUpR < 1` (a retractable gear) and
 * not the RC Baron; the exe reads the gear row as `GearUpR >= 1 -> no gear`.
 */
export class LandingGear {
  private value = 0;

  get angle(): number {
    return this.value;
  }

  /** The gear is raised: wheels missing, drag uses GearUpR. */
  get isUp(): boolean {
    return this.value >= 1;
  }

  /** True while the gear is moving. */
  get moving(): boolean {
    return this.value !== 0 && this.value < 1;
  }

  /** The press edge (right-stick click). Returns whether it was accepted. */
  toggle(allWheelsAirborne: boolean, gearUpR: number, model: number, frames: number): boolean {
    if (!allWheelsAirborne || !(gearUpR < 1) || model === MODEL_RCBARON || !(frames > 0)) return false;
    if (this.value === 0) this.value = frames * GEAR_STEP_PER_FRAME;
    else if (this.value === 1) this.value = frames * GEAR_STEP_PER_FRAME - 1;
    else this.value = -this.value;

    return true;
  }

  /** Advance one frame batch; reports the SetGearUp / SetGearDown moment. */
  step(frames: number): GearTransition {
    if (!(frames > 0)) return 'none';
    if (this.value < 0) {
      this.value += frames * GEAR_STEP_PER_FRAME;
      if (this.value < 0) return 'none';
      this.value = 0;

      return 'down';
    }
    if (this.value <= 0 || this.value >= 1) return 'none';
    this.value += frames * GEAR_STEP_PER_FRAME;
    if (this.value < 1) return 'none';
    this.value = 1;

    return 'up';
  }
}

/** Air resistance after SetGearUp / SetGearDown (Plane.cpp:259-277): `dragMult/1000/2` (times GearUpR when up). */
export function gearAirResistance(dragMultiplier: number, gearUpR: number, up: boolean): number {
  const base = (Number.isFinite(dragMultiplier) ? dragMultiplier : 0) / 1000 / 2;

  return up ? base * gearUpR : base;
}
