import { Quaternion, Vector3 } from 'three';

import type { FlyingHandling } from '../interfaces/world-adapter.interface';

/**
 * Pure port of the helicopter branch of `CVehicle::FlyingControl` (flight model 6, exe 0x6D85F0, reversed in
 * gta-reversed `Vehicle.cpp:3590-3760`, constants cross-checked against the exe in the evidence folder).
 * Every quantity is in native units: metres and radians per native frame (1/50 s). `ApplyMoveForce(f)` adds
 * `f/mass` to the move speed and `ApplyTurnForce(f, p)` adds `((p - com) x f)/turnMass` to the turn speed; every
 * call here has the form `(axis + com)`, so mass, turn mass and the centre of mass cancel exactly.
 * [JUDGEMENT] The native wind vector (`CWeather::WindDir * windMult`) is not modelled (calm air).
 */
export const GAME_GRAVITY = 0.008;
/** exe 0x6D2600 HeightAboveCeiling for flight models other than the RC ones. */
const CEILING = 800;
/** Native post-clamps at the end of FlyingControl. */
const MOVE_SPEED_CAP = 1.5;
const TURN_SPEED_CAP = 0.2;
/** exe 0x544C40 CPhysical::ApplyAirResistance, vehicle branch. */
const TURN_AIR_RESISTANCE = 0.99;

export type HeliControls = {
  /** Native accelerate - brake, -1..1. */
  collective: number;
  /** Native steering up/down field (stick forward = -1), -1..1. */
  pitch: number;
  /** Native steering left/right field (stick right = -1), -1..1. */
  roll: number;
  /** Native look-left/look-right rudder: left -1, right +1. */
  yaw: number;
};

export type HeliState = {
  /** m_vecMoveSpeed, metres per native frame (world). */
  move: Vector3;
  /** Body orientation (model +X right, +Y forward, +Z up -> world). */
  orientation: Quaternion;
  /** m_vecTurnSpeed, radians per native frame (world). */
  turn: Vector3;
  /** World height, for the flight ceiling. */
  z: number;
};

export type HeliResult = { move: Vector3; turn: Vector3 };

export function flyHeli(state: HeliState, h: FlyingHandling, c: HeliControls, dt: number): HeliResult {
  const move = state.move.clone();
  const turn = state.turn.clone();
  if (!(dt > 0)) return { move, turn };
  const right = new Vector3(1, 0, 0).applyQuaternion(state.orientation);
  const forward = new Vector3(0, 1, 0).applyQuaternion(state.orientation);
  const up = new Vector3(0, 0, 1).applyQuaternion(state.orientation);
  const airVelocity = state.move.clone();
  const cross = new Vector3();
  /** ApplyTurnForce(force * (k * turnMass), dir + com): turn += (dir x force) * k. */
  const applyTurn = (dir: Vector3, force: Vector3, k: number): void => {
    turn.addScaledVector(cross.crossVectors(dir, force), k);
  };

  move.multiplyScalar(Math.pow(h.moveRes, dt));
  let thrustAxisSpeed = airVelocity.dot(up);
  if (thrustAxisSpeed > 0) thrustAxisSpeed *= 2;
  move.z += (0.5 - move.z) * GAME_GRAVITY * dt; // hover compensation
  let accel = c.collective * h.thrust + 0.45 - thrustAxisSpeed * h.thrustFallOff;
  const aboveCeiling = state.z < CEILING ? -1 : state.z - CEILING;
  if (aboveCeiling > 0) accel = (accel / (aboveCeiling + 10)) * 10;
  move.addScaledVector(up, accel * GAME_GRAVITY * dt);

  let pitchLevel: number;
  if (up.z <= 0) {
    applyTurn(right, up, (right.z < 0 ? h.formLift : -h.formLift) * h.attackLift * dt);
    pitchLevel = (forward.z < 0 ? h.formLift : -h.formLift) * h.attackLift;
  } else {
    const rollTilt = Math.max(-h.formLift, Math.min(h.formLift, right.z));
    applyTurn(right, up, -rollTilt * h.attackLift * dt);
    const pitchTilt = Math.max(-h.formLift, Math.min(h.formLift, forward.z));
    pitchLevel = -pitchTilt * h.attackLift;
  }
  applyTurn(forward, up, pitchLevel * dt);

  applyTurn(forward, up, c.pitch * h.pitch * dt);
  applyTurn(right, up, c.roll * h.roll * dt);

  const sideSpeed = -airVelocity.dot(right);
  move.addScaledVector(right, sideSpeed * Math.abs(sideSpeed) * h.sideSlip * dt);
  const yawStab = (sideSpeed * Math.abs(sideSpeed) * h.yawStab + c.yaw * h.yaw) * dt;
  applyTurn(forward.clone().negate(), right, yawStab);
  applyTurn(right, forward, c.yaw * h.yaw * dt);

  // Resistance block: TurnRes/SpeedRes in the body frame, then the native speed caps.
  const dampExp = move.length() + 1;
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

  return { move, turn };
}

/** CPhysical::ApplyAirResistance for a vehicle (exe 0x544C40): move *= (1 - |v|*airRes)^dt, turn *= 0.99^dt. */
export function applyAirResistance(move: Vector3, turn: Vector3, airResistance: number, dt: number): HeliResult {
  const factor = Math.pow(1 - move.length() * airResistance, dt);

  return {
    move: move.clone().multiplyScalar(factor),
    turn: turn.clone().multiplyScalar(Math.pow(TURN_AIR_RESISTANCE, dt)),
  };
}
