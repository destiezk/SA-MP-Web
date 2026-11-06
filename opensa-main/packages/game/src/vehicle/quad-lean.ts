import { Quaternion, Vector3 } from 'three';

import type { BikeHandling, Vec3 } from '../interfaces/world-adapter.interface';

/**
 * Pure port of the quad-bike lean forces (samp-web/docs/NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30 §1 Q6/Q9 and §10):
 * `CQuadBike::ProcessControlInputs` 0x6CE020 (rider forward/back lean smoothing) and the local-player branch of
 * `CQuadBike::ProcessAI` 0x6CE460, both read from the user's exe (constants verified there).
 * Native units: metres and radians per native frame (1/50 s, `frames` = `CTimer::ms_fTimeStep`); vectors are world
 * Z-up; the quad's model axes are +X right, +Y forward, +Z up. `ApplyTurnForce(force, point)` adds
 * `((point - R*com) x force) / turnMass` to the turn speed. Every call below passes `force = axis * (k * turnMass)`,
 * so the turn mass cancels exactly and the helpers return the turn-speed delta directly.
 */
/** exe 0x858CC4 (the reversed `/ 5.0f`): LeanFwd smoothing rate per frame. */
export const QUAD_LEAN_SMOOTHING = 0.2;
/** exe 0x871ACC: airborne lean / steering torque per frame (x turn mass). */
export const QUAD_AIR_TORQUE = 0.0015;
/** exe 0x871AD0: airborne steering stops adding once the turn rate about the axis passes this (rad/frame). */
export const QUAD_AIR_RATE_LIMIT = 0.03;
/** exe 0x858B1C: the move-speed factor of the grounded lean torque saturates here (m/frame = 5 m/s). */
export const QUAD_LEAN_SPEED_CAP = 0.1;
/**
 * [JUDGEMENT] The held-lean pitch limiter (not native): `CQuadBike::ProcessAI` keeps applying the lean torque while
 * the pitch rate is inside `LeanBakCOM`/`LeanFwdCOM` (about 7 rad/s) and relies on the native world's 20 m/s^2
 * gravity and its own suspension to keep a held wheelie from flipping. This world runs 9.81 m/s^2 with the accepted
 * car suspension, where a held backward lean reaches a full flip (samp-web/docs/NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30
 * attempt-leftovers-2-backward-lean-flip), so the lean torque stops adding once the quad is pitched this far
 * (radians) from level in the torque's direction; damping and gravity then hold or restore the wheelie.
 */
export const QUAD_LEAN_PITCH_CAP = 0.5;

export interface QuadLeanFrame {
  /** Chassis centre of mass in model space (`m_vecCentreOfMass`). */
  centerOfMass: Readonly<Vec3>;
  /** `m_nNumContactWheels`: wheels touching the ground. */
  contactWheels: number;
  /** `m_vecMoveSpeed`, metres per frame (world). */
  moveSpeed: Readonly<Vec3>;
  /** Body orientation quaternion `[x, y, z, w]`. */
  rotation: readonly [number, number, number, number];
  /** `m_vecTurnSpeed`, radians per frame (world). */
  turnSpeed: Readonly<Vec3>;
}

/** The `!QUADBIKE` handling-row values the quad lean code reads (`m_pHandling` at +0x988). */
export type QuadLeanSettings = Pick<
  BikeHandling,
  | 'desiredLean'
  | 'fullAnimationLeanDegrees'
  | 'leanBackwardCenterOfMass'
  | 'leanBackwardForce'
  | 'leanForwardCenterOfMass'
  | 'leanForwardForce'
>;

export interface QuadRiderInput {
  /** `CPad::GetAccelerate() != 0`. */
  accelerate: boolean;
  /** `m_BrakePedal > 0`: braking forward motion (a reverse request or the handbrake is not the brake pedal). */
  brakePedal: boolean;
  /** `bIsHandbrakeOn`. */
  handbrake: boolean;
  /** Keyboard forward-lean intent, -1 (lean back) .. 1 (lean forward) = `-padUpDown / 128`. */
  lean: number;
  /** `CPad::GetSteeringLeftRight() / 128`: right = +1. */
  steer: number;
}

const ZERO: Vec3 = [0, 0, 0];

/**
 * The airborne steering torque of `CQuadBike::ProcessAI` (exe 0x6CE7D9-0x6CEA39), only while no wheel touches:
 * handbrake on -> a yaw torque (force along right at `com + forward`) while the yaw rate is inside +-0.03;
 * handbrake off and no accelerate -> a roll torque (force along right at `com + up`) with the same gate.
 * `steer` > 0 is right. [exe note: gta-reversed has both lever points as `com + right` and the second branch on
 * `GetAccelerate() != 0`; the exe uses `com + forward` / `com + up` and skips the roll when accelerate != 0.]
 */
export function quadAirSteerTurnDelta(
  frame: QuadLeanFrame,
  rider: Pick<QuadRiderInput, 'accelerate' | 'handbrake' | 'steer'>,
  frames: number,
): Vec3 {
  const steer = rider.steer;
  if (!Number.isFinite(steer) || !Number.isFinite(frames) || frames <= 0 || steer === 0 || frame.contactWheels > 0)
    return [...ZERO];
  if (![...frame.turnSpeed, ...frame.rotation].every(Number.isFinite)) return [...ZERO];
  if (!rider.handbrake && rider.accelerate) return [...ZERO];
  const { forward, right, up, world } = axes(frame);
  const turn = new Vector3(...frame.turnSpeed);
  const rate = turn.dot(rider.handbrake ? up : forward);
  const open = (rate < QUAD_AIR_RATE_LIMIT && steer < 0) || (rate > -QUAD_AIR_RATE_LIMIT && steer > 0);
  if (!open) return [...ZERO];

  return turnDelta(
    rider.handbrake ? forward : up,
    right.multiplyScalar(frames * QUAD_AIR_TORQUE * steer),
    frame,
    world,
  );
}

/**
 * The rider's visual lean angle (`m_sRideAnimData.LeanAngle`, ProcessAI end): it eases toward
 * `-FullAnimLean * steerAngle / steeringLock` by `DesLean^dt`. `steerAngle` is the front-wheel angle (positive left)
 * and `steeringLockDegrees` the handling lock; the result is in radians.
 */
export function quadLeanAngle(
  previous: number,
  settings: Pick<QuadLeanSettings, 'desiredLean' | 'fullAnimationLeanDegrees'>,
  steerAngle: number,
  steeringLockDegrees: number,
  frames: number,
): number {
  const lock = (steeringLockDegrees * Math.PI) / 180;
  if (![previous, steerAngle, frames, settings.desiredLean, settings.fullAnimationLeanDegrees].every(Number.isFinite))
    return 0;
  if (!Number.isFinite(lock) || lock <= 0 || frames <= 0) return previous;
  const keep = Math.pow(settings.desiredLean, frames);
  const full = (settings.fullAnimationLeanDegrees * Math.PI) / 180;

  return keep * previous - ((full * steerAngle) / lock) * (1 - keep);
}

/**
 * The rider-lean torque of `CQuadBike::ProcessAI` (exe 0x6CE5B1-0x6CE7D9): leaning back (LeanFwd < 0) while the turn
 * rate about the quad's right axis is below `LeanBakCOM`, or forward (LeanFwd > 0) while it is above `-LeanFwdCOM`.
 * Grounded: forward lean acts only while braking (`LeanFwdForce * LeanFwd * min(0.1, |v|)`), backward lean only with
 * neither brake nor handbrake (`LeanBakForce * ...`); airborne (no contact wheel): `LeanFwd * 0.0015` either way.
 * The force is `-dt * T` along the quad's up axis at `com + forward`: a positive LeanFwd pitches the nose DOWN.
 */
export function quadLeanTurnDelta(
  frame: QuadLeanFrame,
  rider: Pick<QuadRiderInput, 'brakePedal' | 'handbrake'>,
  lean: number,
  settings: QuadLeanSettings,
  frames: number,
): Vec3 {
  const values = [
    lean,
    frames,
    ...frame.turnSpeed,
    ...frame.moveSpeed,
    ...frame.rotation,
    settings.leanBackwardCenterOfMass,
    settings.leanBackwardForce,
    settings.leanForwardCenterOfMass,
    settings.leanForwardForce,
  ];
  if (!values.every(Number.isFinite) || frames <= 0 || lean === 0) return [...ZERO];
  const { forward, right, up, world } = axes(frame);
  const turnRight = new Vector3(...frame.turnSpeed).dot(right);
  const speed = Math.min(QUAD_LEAN_SPEED_CAP, new Vector3(...frame.moveSpeed).length());
  const grounded = frame.contactWheels > 0;
  let torque = 0;
  if (lean < 0 && turnRight < settings.leanBackwardCenterOfMass) {
    if (!grounded) torque = lean * QUAD_AIR_TORQUE;
    else if (!rider.brakePedal && !rider.handbrake) torque = settings.leanBackwardForce * lean * speed;
  } else if (lean > 0 && turnRight > -settings.leanForwardCenterOfMass) {
    if (!grounded) torque = lean * QUAD_AIR_TORQUE;
    else if (rider.brakePedal) torque = settings.leanForwardForce * lean * speed;
  }
  if (torque === 0) return [...ZERO];

  return turnDelta(forward, up.multiplyScalar(-frames * torque), frame, world);
}

/** `LeanFwd += (target - LeanFwd) * dt * 0.2`, clamped to +-1 (exe 0x6CE1A4-0x6CE262; keyboard path). */
export function smoothQuadLean(current: number, target: number, frames: number): number {
  const step = Number.isFinite(frames) && frames > 0 ? frames : 0;
  const goal = Math.max(-1, Math.min(1, finite(target)));
  const next = finite(current) + (goal - finite(current)) * step * QUAD_LEAN_SMOOTHING;

  return Math.max(-1, Math.min(1, next));
}

function axes(frame: QuadLeanFrame): { forward: Vector3; right: Vector3; up: Vector3; world: Quaternion } {
  const world = new Quaternion(...frame.rotation);
  if (world.lengthSq() < 0.5) world.set(0, 0, 0, 1);
  world.normalize();

  return {
    forward: new Vector3(0, 1, 0).applyQuaternion(world),
    right: new Vector3(1, 0, 0).applyQuaternion(world),
    up: new Vector3(0, 0, 1).applyQuaternion(world),
    world,
  };
}

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}

/** `CPhysical::ApplyTurnForce(force, com + lever)`: the point is relative to the object's rotated COM. */
function turnDelta(lever: Vector3, force: Vector3, frame: QuadLeanFrame, world: Quaternion): Vec3 {
  const com = new Vector3(...frame.centerOfMass);
  const point = lever.clone().add(com).sub(com.clone().applyQuaternion(world));
  const delta = new Vector3().crossVectors(point, force);

  return [delta.x, delta.y, delta.z];
}

/**
 * The [JUDGEMENT] limiter applied to the rider-lean torque before it reaches the body: a lean delta that would
 * pitch the quad further than `QUAD_LEAN_PITCH_CAP` radians from level is dropped entirely (the pitch already
 * built up decays through the ProcessControl damping and gravity). `leanDelta` is a world turn-speed delta
 * (rad/frame) from `quadLeanTurnDelta`; the frame is the same native-frame state. Non-finite input is dropped.
 */
export function capLeanPitch(leanDelta: Vec3, frame: QuadLeanFrame): Vec3 {
  if (!leanDelta.every(Number.isFinite)) return [...ZERO];
  const held = new Quaternion(...frame.rotation);
  const orientation = Number.isFinite(held.lengthSq()) && held.lengthSq() >= 0.5 ? held.normalize() : new Quaternion();
  const deltaRight = new Vector3(...leanDelta).dot(new Vector3(1, 0, 0).applyQuaternion(orientation));
  if (deltaRight === 0) return [...leanDelta];
  const forwardZ = new Vector3(0, 1, 0).applyQuaternion(orientation).z;
  const pitch = Math.asin(Math.max(-1, Math.min(1, forwardZ)));
  const opens = deltaRight > 0 ? pitch < QUAD_LEAN_PITCH_CAP : pitch > -QUAD_LEAN_PITCH_CAP;

  return opens ? [...leanDelta] : [...ZERO];
}
