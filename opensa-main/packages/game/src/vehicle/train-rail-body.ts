import { stepTrainRail, trainPlayerForces, type TrainRailState } from './train-dynamics';
import { trainTrackPosition, type TrainTrack } from './train-track';

/** Standalone rail pose and state. No ownership, collision, or packet handling. */
export interface TrainRailBody {
  state: TrainRailState;
  position: [number, number, number];
  forward: [number, number, number];
}

/** Native rail pose branch 0x6f8f40..0x6f9468, SHA-256
 * de4540dc4fc4648808eb2be14d90f361f2c01150be052bbbf4dfe1b4e1a5d539.
 * Invalid/degenerate poses are rejected [JUDGEMENT]. */
export function trainRailBodyPose(track: TrainTrack, state: TrainRailState, length: number,
  height: number, clockwise: boolean): TrainRailBody | null {
  if (![state.speed, state.distance, length, height, track.totalDistance].every(Number.isFinite)
    || length <= 0 || track.totalDistance <= 0 || track.nodes.length < 2) return null;
  const a = trainTrackPosition(track, state.distance);
  const b = trainTrackPosition(track, state.distance + length);
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const magnitude = Math.hypot(dx, dy, dz);
  if (!Number.isFinite(magnitude) || magnitude < 1e-8 || Math.hypot(dx, dy) < 1e-8) return null;
  const sign = clockwise ? 1 : -1;
  return { state: { ...state }, position: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2 + height],
    forward: [sign * dx / magnitude, sign * dy / magnitude, sign * dz / magnitude] };
}

/** A fixed-step input-to-pose calculation. Native speed is metres per 1/50 s;
 * conversion to fixed-step time and refusal of invalid inputs are [JUDGEMENT]. */
export function stepTrainRailBody(track: TrainTrack, body: TrainRailBody, options: {
  length: number; height: number; clockwise: boolean; accelerate: number; brake: number;
  carriagesPulled: number; seconds: number; propulsion?: boolean;
}): TrainRailBody | null {
  const { length, height, clockwise, accelerate, brake, carriagesPulled, seconds } = options;
  if (![body.state.speed, body.state.distance, accelerate, brake, carriagesPulled, seconds].every(Number.isFinite) || accelerate < 0 || brake < 0
    || !Number.isInteger(carriagesPulled) || carriagesPulled < 0 || seconds <= 0) return null;
  const controls = trainPlayerForces(body.state.speed, clockwise, accelerate, brake);
  const state = stepTrainRail(body.state, { ...controls, gas: options.propulsion === false ? 0 : controls.gas, clockwise, carriagesPulled, frames: seconds * 50 });
  return trainRailBodyPose(track, state, length, height, clockwise);
}
