import { Quaternion, Vector3 } from 'three';

import type { BikeHandling, Vec3 } from '../interfaces/world-adapter.interface';

export interface BikeBalanceInput {
  angularVelocity: Readonly<Vec3>;
  forwardSpeed: number;
  grounded: boolean;
  mass: number;
  riderLean?: number;
  rotation: readonly [number, number, number, number];
  settings: BikeHandling;
  /** Actual front-wheel steering, radians (positive turns left). */
  steerAngle: number;
  turnMass: number;
  wheelbase: number;
}

/** Continuous rider balance torque; never changes pose or synthesizes wheel contacts. */
export function computeBikeBalanceTorque(input: BikeBalanceInput): {
  targetLean: number;
  targetPitch?: number;
  torque: Vec3;
} {
  const zero = { targetLean: 0, torque: [0, 0, 0] as Vec3 };
  const values = [
    ...input.angularVelocity,
    ...input.rotation,
    input.forwardSpeed,
    input.mass,
    input.steerAngle,
    input.turnMass,
    input.wheelbase,
    input.settings.maxLeanDegrees,
    input.settings.desiredLean,
  ];
  if (
    !input.grounded ||
    !values.every(Number.isFinite) ||
    input.mass <= 0 ||
    input.turnMass <= 0 ||
    input.wheelbase <= 0
  )
    return zero;
  const orientation = new Quaternion(...input.rotation);
  if (orientation.lengthSq() < 0.5) return zero;
  orientation.normalize();
  const up = new Vector3(0, 0, 1).applyQuaternion(orientation);
  const forward = new Vector3(0, 1, 0).applyQuaternion(orientation);
  forward.z = 0;
  if (up.z <= 0 || forward.lengthSq() < 0.01) return zero;
  forward.normalize();
  const right = new Vector3(forward.y, -forward.x, 0);
  const currentLean = Math.atan2(up.dot(right), up.z);
  const maxLean = (Math.min(70, Math.max(0, input.settings.maxLeanDegrees)) * Math.PI) / 180;
  const desiredLean = Math.min(1, Math.max(0, input.settings.desiredLean));
  const rawLean = -Math.atan((input.forwardSpeed ** 2 * Math.tan(input.steerAngle)) / (9.81 * input.wheelbase));
  const targetLean = Math.max(-maxLean, Math.min(maxLean, rawLean * desiredLean));
  const angularRate = new Vector3(...input.angularVelocity).dot(forward);
  const stiffness = input.turnMass * 64;
  const damping = input.turnMass * 16;
  const gravityCompensation = Math.sin(currentLean) * input.mass * 9.81 * 0.35;
  const limit = input.turnMass * 40;
  const magnitude = Math.max(
    -limit,
    Math.min(limit, (targetLean - currentLean) * stiffness - angularRate * damping - gravityCompensation),
  );
  forward.multiplyScalar(magnitude);
  const pitch = computeBikeRiderPitch(input, orientation);

  return {
    targetLean,
    targetPitch: pitch.targetPitch,
    torque: [forward.x + pitch.torque[0], forward.y + pitch.torque[1], pitch.torque[2]],
  };
}

/** Rider weight transfer creates bounded pitch torque while a real wheel supports the bike. */
function computeBikeRiderPitch(
  input: BikeBalanceInput,
  orientation: Quaternion,
): { targetPitch: number; torque: Vec3 } {
  const lean = Math.max(-1, Math.min(1, input.riderLean ?? 0));
  const zero = { targetPitch: 0, torque: [0, 0, 0] as Vec3 };
  if (!Number.isFinite(lean) || lean === 0 || Math.abs(input.forwardSpeed) < 2) return zero;
  const settings = input.settings;
  const force = lean > 0 ? settings.leanForwardForce : settings.leanBackwardForce;
  const targetDegrees = lean > 0 ? settings.stoppieAngleDegrees : settings.wheelieAngleDegrees;
  const stability = lean > 0 ? settings.stoppieStability : settings.wheelieStability;
  if (![force, targetDegrees, stability].every(Number.isFinite) || force <= 0) return zero;
  const targetPitch = ((Math.max(-60, Math.min(60, targetDegrees)) * Math.PI) / 180) * Math.abs(lean);
  const actualForward = new Vector3(0, 1, 0).applyQuaternion(orientation);
  const currentPitch = Math.atan2(actualForward.z, Math.hypot(actualForward.x, actualForward.y));
  const right = new Vector3(1, 0, 0).applyQuaternion(orientation);
  const angularRate = new Vector3(...input.angularVelocity).dot(right);
  const maxTorque = input.mass * 9.81 * force;
  const magnitude = Math.max(
    -maxTorque,
    Math.min(
      maxTorque,
      (targetPitch - currentPitch) * input.turnMass * 12 - angularRate * input.turnMass * Math.max(0.2, stability) * 4,
    ),
  );
  right.multiplyScalar(magnitude);

  return { targetPitch, torque: [right.x, right.y, right.z] };
}
