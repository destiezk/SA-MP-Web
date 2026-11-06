/**
 * Rail-distance integration for the front carriage, after native train gas/brake
 * inputs have been computed. CTrain::ProcessControl 0x6f8b29..0x6f8c41;
 * raw SHA-256 d89bd96c6cb00367d2f8fa30397fd6d00312ccf931d9451bf8dba462e112617e.
 * Time is in GTA native frames, speed is native rail units/frame. This pure
 * building block does not implement track placement, controls, derailment,
 * carriage linking, multiplayer authority or player-facing train driving.
 */
export interface TrainRailState {
  speed: number;
  distance: number;
}

export interface TrainRailForces {
  /** Signed native m_fTrainGas, normally -255..255. */
  gas: number;
  /** Nonnegative native m_fTrainBrake; a forbidden crossing can use 512. */
  brake: number;
  carriagesPulled: number;
  clockwise: boolean;
  frames: number;
}

/** Native player pad branch 0x6f879b..0x6f8871; SHA-256
 * de00999cd1f508b878b7db484eec0ccb694f32a0b6bfd7919a6708dcd9de9997.
 * Pad inputs are already native analogue magnitudes; no key or authority mapping. */
export function trainPlayerForces(
  trackSpeed: number,
  clockwise: boolean,
  accelerate: number,
  brake: number,
): { gas: number; brake: number } {
  if (![trackSpeed, accelerate, brake].every(Number.isFinite) || accelerate < 0 || brake < 0) {
    throw new Error('Invalid train pad input');
  }
  const speed = clockwise ? trackSpeed : -trackSpeed;
  if (Math.abs(speed) < Math.fround(0.001)) return { gas: accelerate - brake, brake: 0 };
  if (speed > 0) return { gas: accelerate, brake };
  return { gas: -brake, brake: accelerate };
}

/** Input speed uses track direction; gas and brake use the locomotive's direction. */
export function stepTrainRail(state: TrainRailState, force: TrainRailForces): TrainRailState {
  const direction = force.clockwise ? 1 : -1;
  const divisor = force.carriagesPulled + 3;
  let speed = state.speed * direction;
  speed += force.gas / 256 * force.frames * 0.002 / divisor;
  if (force.brake !== 0) {
    const braking = force.brake / 256 * force.frames * 0.006 / divisor;
    speed = Math.abs(speed) >= braking ? speed - Math.sign(speed) * braking : 0;
  }
  speed *= Math.pow(0.999750018119812, force.frames);
  speed *= direction;
  return { speed, distance: state.distance + force.frames * speed };
}
