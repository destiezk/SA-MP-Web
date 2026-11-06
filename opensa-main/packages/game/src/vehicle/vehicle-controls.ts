import type { VehicleHandling, VehicleKind } from '../interfaces/world-adapter.interface';

/** Rapier brake impulse calibration at the existing 1500 kg car reference mass. */
const BRAKE_REFERENCE = 480;
const BRAKE_DECEL_REFERENCE = 8.5;
const FIXED_STEPS_PER_SECOND = 60;
/**
 * [JUDGEMENT] Browser calibration (samp-web/docs/NATIVE_EVIDENCE.md#aircraft-quads-2026-10-30 attempt-leftovers-1-brake-baseline): the full
 * mass-proportional budget (8 m/s^2) pitches the 400 kg quad hard enough at a ~7 m/s entry that the rear raycast
 * wheels leave the ground (a stoppie), which collapses the brake to a measured ~3.6 m/s^2 and oscillates the wheel
 * contacts. 75% keeps the wheels grounded through a straight brake and still stops ~7 m/s well inside a 2.5 s hold;
 * re-tune here (not the wheel controller) if a later gate moves the entry speeds.
 */
const QUAD_BRAKE_FACTOR = 0.75;

/** Total wheel brake impulse: two-wheel source deceleration is interpreted as desired SI acceleration
 * on the client's fixed 60Hz step. Preserve the existing car calibration separately.
 * Tyre grip and weight transfer can limit braking or produce a real stoppie; no pose correction applies.
 */
export function vehicleBrakeForce(handling: VehicleHandling, kind?: VehicleKind): number {
  // [JUDGEMENT] the 400 kg quad is far below the car reference mass, so it takes the same mass-proportional budget as bikes.
  if (kind === 'bike' || kind === 'bicycle' || kind === 'quad')
    return (
      Math.max(0, handling.mass * handling.brakeDecel * (kind === 'quad' ? QUAD_BRAKE_FACTOR : 1)) /
      FIXED_STEPS_PER_SECOND
    );

  return BRAKE_REFERENCE * (handling.brakeDecel / BRAKE_DECEL_REFERENCE);
}
