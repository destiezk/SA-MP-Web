import type { InputState } from '../../input/input-state';
import type { Vec3 } from '../../interfaces/world-adapter.interface';
import type { DriverInput } from '../../vehicle/driver-input-policy';

export interface FootControls {
  keys: number;
  leftRight: number;
  upDown: number;
}

/** Native vehicle keys: horn2, accelerate8, service brake32, handbrake128 and enter/exit16.
 * Steering up/down is the implemented bike lean axis, independently from throttle.
 * open.mp/docs/scripting/resources/keys; native CPad separates accelerate/brake from LeftStickY.
 */
export function driverControls(input: DriverInput): FootControls {
  if (!input.enabled) return { keys: 0, leftRight: 0, upDown: 0 };
  const throttle = finite(input.throttle);

  return {
    keys:
      (input.horn ? 2 : 0) |
      (throttle > 0 ? 8 : throttle < 0 ? 32 : 0) |
      (input.handbrake ? 128 : 0) |
      (input.exit ? 16 : 0),
    leftRight: padAxis(input.steerInput),
    upDown: padAxis(-input.lean),
  };
}

/** Driver drive-by KEY_FIRE (4) only; steering, throttle and the 128 handbrake bit stay as driverControls reports them.
 * [JUDGEMENT] the driver aim bit is not sent (128 is the handbrake) - steering-driveby-2026-11-05 (historical report, removed) */
export function driverDriveByKeys(intent: Readonly<{ fire: boolean }>, driveBy: boolean): number {
  return driveBy && intent.fire ? 4 : 0;
}

/** Report implemented on-foot controls, independently from accepted shots and duck posture. */
export function footControls(input: InputState, enabled: boolean, weaponsEnabled = true): FootControls {
  if (!enabled) return { keys: 0, leftRight: 0, upDown: 0 };
  const move = input.move();

  return {
    keys:
      (input.isActive('crouch') ? 2 : 0) |
      (weaponsEnabled && input.isActive('fire') ? 4 : 0) |
      (input.isActive('run') ? 8 : 0) |
      (input.isActive('jump') ? 32 : 0) |
      (weaponsEnabled && input.isActive('aim') ? 128 : 0),
    leftRight: padAxis(move.x),
    upDown: padAxis(-move.y),
  };
}

/** SA-MP key bits for the helicopter rudder (a_samp.inc KEY_LOOK_RIGHT 64 / KEY_LOOK_LEFT 256 = native look left/right). */
export function heliYawKeys(yaw: number): number {
  return Number.isFinite(yaw) ? (yaw > 0 ? 64 : yaw < 0 ? 256 : 0) : 0;
}

/** CPhysical integrates m_vecMoveSpeed with a timestep measured in 1/50-second frames. */
export function nativeVelocity(velocity: Vec3): { x: number; y: number; z: number } {
  return { x: finite(velocity[0]) / 50, y: finite(velocity[1]) / 50, z: finite(velocity[2]) / 50 };
}

/** Native signed pad axes, encoded as the u16 values consumed by the existing session encoder. */
export function padAxis(value: number): number {
  return Math.round(Math.max(-1, Math.min(1, finite(value))) * 128) & 0xffff;
}

/** Passenger intent never advertises driver axes or on-foot jump/sprint. Permission/release
 * filtering belongs to WeaponSystem.controlIntent; packet211 remains the seat authority route. */
export function passengerControls(intent: Readonly<{ aim: boolean; fire: boolean }>): FootControls {
  return { keys: (intent.fire ? 4 : 0) | (intent.aim ? 128 : 0), leftRight: 0, upDown: 0 };
}

function finite(value: number): number {
  return Number.isFinite(value) ? value : 0;
}
