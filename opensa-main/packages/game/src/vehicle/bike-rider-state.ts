import type { Vec3 } from '../interfaces/world-adapter.interface';

export type BikeFallReason = 'impact' | 'tilt';

export function bicycleRidingPose(
  rideClip: string,
  speed: number,
  throttle: number,
  braking: boolean,
  sprint: boolean,
): {
  clip: string;
  speed: number;
} {
  if (braking || throttle <= 0) return { clip: rideClip, speed: 1 };
  const prefix = rideClip.replace(/_ride$/i, '');

  return {
    clip: `${prefix}_${sprint ? 'sprint' : 'pedal'}`,
    speed: Math.max(0.6, Math.min(2.2, Math.abs(speed) / (sprint ? 7 : 4))),
  };
}

/** Preserve the momentum of the actual seat, including angular motion about the chassis centre. */
export function bikeRiderReleaseVelocity(
  velocity: Readonly<Vec3>,
  angular: Readonly<Vec3>,
  seat: Readonly<Vec3>,
): Vec3 {
  return [
    velocity[0] + angular[1] * seat[2] - angular[2] * seat[1],
    velocity[1] + angular[2] * seat[0] - angular[0] * seat[2],
    velocity[2] + angular[0] * seat[1] - angular[1] * seat[0],
  ];
}

/** Conservative local rider policy. Native impact damage/skill tasks are not available in this controller. */
export function evaluateBikeFallOff(input: {
  grounded: boolean;
  previousVelocity: null | Readonly<Vec3>;
  rotation: readonly [number, number, number, number];
  severeTiltSeconds: number;
  step: number;
  velocity: Readonly<Vec3>;
}): { reason: BikeFallReason | null; severeTiltSeconds: number } {
  if (
    !Number.isFinite(input.step) ||
    input.step <= 0 ||
    input.step > 0.1 ||
    ![...input.rotation, ...input.velocity].every(Number.isFinite)
  )
    return { reason: null, severeTiltSeconds: 0 };
  const [x, y] = input.rotation;
  const upZ = 1 - 2 * (x * x + y * y);
  const severeTiltSeconds = upZ < 0.17 ? input.severeTiltSeconds + input.step : 0;
  if (severeTiltSeconds >= 0.25) return { reason: 'tilt', severeTiltSeconds };
  if (input.grounded && input.previousVelocity?.every(Number.isFinite)) {
    const [px, py] = input.previousVelocity;
    const previousSpeed = Math.hypot(px, py);
    const retainedSpeed = (input.velocity[0] * px + input.velocity[1] * py) / Math.max(previousSpeed, 0.001);
    if (previousSpeed >= 8 && previousSpeed - retainedSpeed >= 5.5) return { reason: 'impact', severeTiltSeconds };
  }

  return { reason: null, severeTiltSeconds };
}
