import { Quaternion, Vector3 } from 'three';

import type { FlyingHandling } from '../interfaces/world-adapter.interface';

/**
 * Pure port of the PLANE branch of `CVehicle::FlyingControl` (flight models 1 RC, 3 plane, 4 low power, 5 glider;
 * exe 0x6D85F0, reversed in gta-reversed `Vehicle.cpp:3465-3590` + the shared resistance tail `3752-3782`,
 * docs/trailers-planes-2026-10-30). Native units throughout: metres and radians per native frame (1/50 s).
 * `ApplyMoveForce(f)` adds `f/mass`; `ApplyTurnForce(f, p)` adds `((p - com) x f)/turnMass`, so every call below is written
 * with mass / turn mass already cancelled (native torques carry `turnMass * dt`).
 * [JUDGEMENT] no wind (`CWeather::WindDir * windMult`), same seam as the helicopter port.
 * The Hydra VTOL (nozzle >= 3000) is NOT here: natively that is flight model 6 with the Hunter's row (see {@link planeFlightModel}).
 */
export const GAME_GRAVITY = 0.008;
const CEILING = 800;
const MOVE_SPEED_CAP = 1.5;
const TURN_SPEED_CAP = 0.2;
/** 7.76 brake-on-ground factor (exe 0x871F88). */
const GROUND_BRAKE_FACTOR = 7.76;
/**
 * Lift engagement on the ground (native m/frame; 0.57 = 28.5 m/s). Through the taildragger stance's
 * attack (~0.245 rad) the wing lift reaches the weight at ~24.8 m/s, and the lift≈weight band is where
 * the raycast gear flaps: the plane rides it touching down on its mains every few steps, and each
 * main-wheel catch throws its lateral grip at a 1.165 m arm AHEAD of the COM — a weathercock
 * destabiliser — while the castoring tail pair, the only straight-roll stabiliser, is out of reach at
 * the skim's nose-down trim (the high-speed crab gate defect; the 2026-10-31 browser bisect: zeroing
 * yawStab / pitchStab-always / rollStab / sideSlip, the tail grip, the gear damping and every
 * suspension-travel split still diverge — only a gear-borne roll is straight, and it reaches 40 m/s on
 * the strip). Native's rigid gear departs cleanly at the band's bottom, so the band never exists there.
 * The seam keeps the plane gear-borne through the band and engages the lift above it — a monotonic,
 * single-departure take-off instead of a skim. [JUDGEMENT] seam threshold; the same authority split as
 * the pitch-stability gate below (the aero terms apply airborne, the gear rules on the ground).
 */
export const GROUND_LIFT_ENGAGE = 0.57;
const STALL_ATTACK_ANGLE = Math.PI / 9;
/** CPlane::HARRIER_NOZZLE_ROTATE_LIMIT (exe 0x8D33C4) and HARRIER_NOZZLE_SWITCH_LIMIT (0x8D33C8). */
export const HARRIER_NOZZLE_ROTATE_LIMIT = 5000;
export const HARRIER_NOZZLE_SWITCH_LIMIT = 3000;
/**
 * Above the flight ceiling `CPlane::ProcessFlyingCarStuff` bleeds the throttle field before `FlyingControl` reads it
 * (exe 0x6CC2A0-0x6CC2CE, SHA-256 of the 46 raw bytes 76a87e69...3de21a; multiplier dword 0x858CEC = 0.04):
 * `accel = max(accel - HeightAboveCeiling * 0.04, -1)`.
 */
export const CEILING_ACCEL_BLEED = 0.04;

export const MODEL_RCBARON = 464;
export const MODEL_HYDRA = 520;
export const MODEL_VORTEX = 539;
export const MODEL_SKIMMER = 460;

/** eFlightModel subset handled here (3 plane, 1 RC plane, 4 low power, 5 glider) plus 6 = helicopter (Hydra VTOL). */
export type PlaneFlightModel = 1 | 3 | 4 | 5 | 6;

/**
 * Model selection in `CPlane::ProcessFlyingCarStuff` (exe 0x6CC33E-0x6CC47B): RCBARON -> 1; the LOCAL player's Hydra with its
 * nozzle word at or above 3000 -> 6 (helicopter model on the Hunter's flying row); every other plane incl. Dodo -> 3.
 */
export function planeFlightModel(model: number, nozzleWord: number, localPlayer: boolean): PlaneFlightModel {
  if (model === MODEL_RCBARON) return 1;
  if (model === MODEL_HYDRA && localPlayer && nozzleWord >= HARRIER_NOZZLE_SWITCH_LIMIT) return 6;

  return 3;
}

export type PlaneControls = {
  /** Native accelerate - brake, -1..1 ([+0x994]). */
  accel: number;
  /** Native steering up/down field, stick forward = -1 ([+0x98C]); pulling back (+1) raises the nose. */
  pitch: number;
  /** Native steering left/right field, right = +1 ([+0x990]); banks the plane. */
  roll: number;
  /** Rudder, look-left -1 / look-right +1 ([+0x988]); nose follows the sign. */
  rudder: number;
};

export type PlaneContext = {
  /** Vehicle-space centre of mass (handling.cfg), metres. */
  centreOfMass: Vector3;
  flightModel: 1 | 3 | 4 | 5;
  /** `m_LandingGearAngle`: 0 = down, 1 = up. */
  gearAngle: number;
  model: number;
  /** Hydra nozzle word 0..5000 (rotates the thrust vector up). */
  nozzleWord: number;
  skimmerSubmerged: boolean;
  /** Collision bound min Y (negative: the tail), metres. */
  tailY: number;
  /** Any suspension wheel touching the ground (`IsAnyWheelMakingContactWithGround`). */
  wheelContact: boolean;
};

export type PlaneState = {
  move: Vector3;
  orientation: Quaternion;
  turn: Vector3;
  z: number;
};

export type PlaneResult = { move: Vector3; stalling: boolean; turn: Vector3 };

/** Circle-to-square normalisation of the combined stick (rudder, elevator) at the top of the plane branch. */
export function stickSquareMultiplier(rudder: number, elevator: number): number {
  const angle = Math.atan2(elevator, rudder);
  const quarter = Math.PI / 4;
  if (angle > -quarter && angle <= quarter) return 1 / Math.cos(angle);
  if (angle > quarter && angle <= 3 * quarter) return 1 / Math.cos(angle - Math.PI / 2);
  if (angle > 3 * quarter) return 1 / Math.cos(angle - Math.PI);
  if (angle <= -3 * quarter) return 1 / Math.cos(angle + Math.PI);

  return 1 / Math.cos(angle + Math.PI / 2);
}

export function flyPlane(state: PlaneState, h: FlyingHandling, c: PlaneControls, ctx: PlaneContext, dt: number): PlaneResult {
  const move = state.move.clone();
  const turn = state.turn.clone();
  if (!(dt > 0)) return { move, stalling: false, turn };
  const right = new Vector3(1, 0, 0).applyQuaternion(state.orientation);
  const forward = new Vector3(0, 1, 0).applyQuaternion(state.orientation);
  const up = new Vector3(0, 0, 1).applyQuaternion(state.orientation);
  const air = state.move.clone();
  const comWorld = ctx.centreOfMass.clone().applyQuaternion(state.orientation);
  const cross = new Vector3();
  const applyTurn = (dir: Vector3, force: Vector3, k: number): void => {
    turn.addScaledVector(cross.crossVectors(dir, force), k);
  };
  /** CPhysical::GetSpeed(point): move + turn x (point - com). */
  const speedAt = (point: Vector3): Vector3 =>
    new Vector3().crossVectors(turn, point.clone().sub(comWorld)).add(move);

  const accel = ceilingAccelBleed(c.accel, state.z, ctx.flightModel);
  const steerMult = stickSquareMultiplier(c.rudder, c.pitch);
  const rudder = c.rudder * steerMult;
  const elevator = c.pitch * -steerMult;
  const tailOffset = forward.clone().multiplyScalar(ctx.tailY);
  const fwdSpeed = air.dot(forward);
  const isVortex = ctx.model === MODEL_VORTEX;

  if (ctx.flightModel === 1) move.z += 0.004 * dt;

  const grounded =
    accel <= 0 && (isVortex || ctx.wheelContact || (ctx.model === MODEL_SKIMMER && ctx.skimmerSubmerged && fwdSpeed <= 0.2));
  let thrust = 0;
  if (grounded) {
    if (accel !== 0 && forward.dot(move) < 0.02) thrust = Math.min(accel - fwdSpeed * GROUND_BRAKE_FACTOR, 0) * h.thrust;
  } else {
    thrust = isVortex ? accel * h.thrust : (1 + accel) * h.thrust * 0.5;
    if (fwdSpeed > 0 && h.thrustFallOff < 1) {
      const fo = h.thrustFallOff;
      const falloff = fo < 0 ? (fwdSpeed + fo) ** 2 * 3 : (fwdSpeed - fo) ** 2 * 0.65;
      thrust *= Math.max(1 - falloff, 0);
    }
  }
  if (ctx.flightModel === 4) thrust *= 0.3;
  else if (ctx.flightModel === 5) thrust *= 0.1;

  const thrustDir = forward.clone();
  if (ctx.model === MODEL_HYDRA) {
    const nozzle = (ctx.nozzleWord * Math.PI) / 2 / HARRIER_NOZZLE_ROTATE_LIMIT;
    thrustDir.copy(up).multiplyScalar(Math.sin(nozzle)).addScaledVector(forward, Math.cos(nozzle));
  }
  move.addScaledVector(thrustDir, thrust * GAME_GRAVITY * dt);

  const sideSpeed = -air.dot(right);
  move.addScaledVector(right, sideSpeed * Math.abs(sideSpeed) * h.sideSlip * dt);

  const tailSideSpeed = -speedAt(tailOffset).dot(right);
  const fwdAdj = isVortex ? (fwdSpeed > 0 ? Math.max(fwdSpeed, thrust) : Math.min(fwdSpeed, thrust)) : fwdSpeed;
  const yawAccel = tailSideSpeed * Math.abs(tailSideSpeed) * h.yawStab;
  applyTurn(tailOffset, right, (yawAccel + fwdAdj * h.yaw * rudder) * dt);

  applyTurn(up, right, h.roll * fwdSpeed * c.roll * dt);

  const horizontality = cross.crossVectors(forward, new Vector3(0, 0, 1)).clone();
  if (up.z <= 0) horizontality.negate();
  const rollSide = right.z > 0 ? -1 : 1;
  const rollStab =
    (1 - Math.abs(forward.z)) * (1 - horizontality.dot(right)) * rollSide * h.rollStab * dt * 0.5;
  applyTurn(up, right, rollStab);

  const tailUpSpeed = -speedAt(tailOffset).dot(up);
  // The pitch-stability moment is a free-air term: while the wheels carry the plane the suspension owns the
  // pitch attitude, and layering the stance's speed-growing tail bias (`v²·sin(pitch)·pitchStab`) on the gear
  // unloads the tail wheel and mushes the take-off into the one-wheel scuff spiral (the divergent-yaw gate
  // defect). Native's rigid gear contacts hold the stance against the same moment; the raycast-wheel seam
  // gets the same authority split — the aero pitch moment applies airborne, the gear rules on the ground.
  const pitchStab = ctx.wheelContact ? 0 : h.pitchStab;
  applyTurn(tailOffset, up, (tailUpSpeed * Math.abs(tailUpSpeed) * pitchStab + fwdSpeed * h.pitch * elevator) * dt);

  const upRatio = air.dot(up) / Math.max(0.01, air.length());
  const attackAngle = -Math.asin(Math.max(-1, Math.min(1, upRatio)));
  const stalling = attackAngle > STALL_ATTACK_ANGLE;

  let formLift = h.formLift;
  if (ctx.flightModel === 1) {
    const limit = 0.5 * GAME_GRAVITY;
    if (fwdSpeed * fwdSpeed * formLift > limit) formLift = limit / (fwdSpeed * fwdSpeed);
  } else if (ctx.gearAngle < 1) {
    formLift *= h.gearDownL;
  }
  const gravityStep = GAME_GRAVITY * dt;
  let lift = (attackAngle * h.attackLift + formLift) * dt * fwdSpeed * fwdSpeed;
  if (lift > gravityStep) {
    const above = ceilingExcess(state.z, ctx.flightModel);
    if (above > 0) lift = Math.max(0, 1 - above * 0.02) * gravityStep;
  }
  if (ctx.wheelContact && fwdSpeed < GROUND_LIFT_ENGAGE) lift = 0;
  move.addScaledVector(up, lift);

  // Shared resistance tail (identical for every flight model, only the damping exponent differs).
  const dampExp = move.length() * (ctx.flightModel === 1 ? 6 : 2);
  const local = [turn.dot(right), turn.dot(forward), turn.dot(up)];
  const delta = [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    const turnRes = Math.pow(h.turnRes[i], dt);
    if (h.speedRes[i] <= 0) local[i] *= Math.pow(turnRes, dampExp);
    else delta[i] = Math.pow(turnRes / (local[i] * local[i] * h.speedRes[i] + 1), dt) * local[i] - local[i];
  }
  turn.set(0, 0, 0).addScaledVector(right, local[0]).addScaledVector(forward, local[1]).addScaledVector(up, local[2]);
  applyTurn(up, forward, -delta[0] * dampExp);
  applyTurn(right, up, -delta[1] * dampExp);
  applyTurn(forward, right, -delta[2] * dampExp);

  if (move.length() > MOVE_SPEED_CAP) move.setLength(MOVE_SPEED_CAP);
  if (turn.length() > TURN_SPEED_CAP) turn.setLength(TURN_SPEED_CAP);

  return { move, stalling, turn };
}

/** CVehicle::HeightAboveCeiling (exe 0x6D2600): RC models 500/950/1500, the rest 800; -1 below. */
export function ceilingExcess(z: number, flightModel: number): number {
  if (flightModel === 1) {
    if (z >= 500) {
      if (z < 950) return z - 500;
      if (z >= 1500) return z - 1000 + 500;
    }

    return -1;
  }

  return z < CEILING ? -1 : z - CEILING;
}

/**
 * The throttle `FlyingControl` sees: the pad value minus `HeightAboveCeiling * 0.04`, floored at -1, only above the
 * ceiling (the native guard is `HeightAboveCeiling > 0`; `flightModel` 1 = the RC bands, every other model 800 m).
 */
export function ceilingAccelBleed(accel: number, z: number, flightModel: number): number {
  const above = ceilingExcess(z, flightModel);
  if (!(above > 0)) return accel;

  return Math.max(accel - above * CEILING_ACCEL_BLEED, -1);
}
