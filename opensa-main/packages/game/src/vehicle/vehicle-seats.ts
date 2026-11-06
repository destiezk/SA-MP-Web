/**
 * SA-MP seat index → vehicle-local seat offset.
 *
 * Seat indexes are the SA-MP convention shared by RPC 70 PutPlayerInVehicle
 * (`u16 VehicleID, u8 SeatID` — open.mp Shared/NetCode/vehicle.hpp) and packet
 * 211 PlayerPassengerSync's `DriveBySeatAdditionalKeyWeapon` low 6 bits:
 *
 *   0 = driver, 1 = front passenger, 2/3 = rear left/right, 4+ = further rows
 *   (buses/coaches). Tandem models ({@link isTandemSeatKind}) have ONE passenger seat on the `ped_backseat` dummy.
 *
 * In this engine's vehicle space (+Y forward, +Z up) the driver sits on the −X
 * side (see `EnterableVehicle.seatLocal`, mirrored from the model's
 * `ped_frontseat` dummy), so even seats (0, 2, 4 …) are −X and odd seats
 * (+X) are mirrored. Rear rows use the model's `ped_backseat` dummy when the
 * host provides it; otherwise the front row is shifted back by a sane default.
 */

/** A seat anchor in vehicle-local space `[x, y, z]`. */
export type SeatLocal = readonly [number, number, number];

/** Front → rear row distance when the model exposes no `ped_backseat` dummy. */
const REAR_ROW_OFFSET = 1.2;
/** Distance between further rows (bus/coach seats beyond the first rear row). */
const EXTRA_ROW_OFFSET = 0.9;
/** Minimum lateral separation between seats — degenerate centred dummies (bikes) still split. */
const MIN_SEAT_SPREAD = 0.3;

/** Vehicle kinds (or vehicles.ide model names, for remote copies) with the native TANDEM_SEATS model flag and a single passenger behind the rider. Native: quad model
 * flags 0x281300 carry 0x200 and `GetMaximumNumberOfPassengersFromNumberOfDoors` (0x4C89B0) returns 1 for a doorless
 * quad whose `ped_backseat` dummy is active. Bikes follow the same rule natively but keep their accepted seating. */
export function isTandemSeatKind(kind?: string): boolean {
  return kind === 'quad';
}

/**
 * The vehicle-local seat offset for a SA-MP seat index.
 *
 * @param seat SA-MP seat index (anything ≤ 0 resolves to the driver's anchor).
 * @param driverSeat the driver seat anchor (already on the −X side, as
 *   `EnterableVehicle.seatLocal` / `RemoteVehicleBody.seatLocal` provide).
 * @param rearSeat the first rear row anchor (`ped_backseat` dummy) when the
 *   model exposes one; null/undefined falls back to the front row shifted back.
 */
export function resolveSeatLocal(
  seat: number,
  driverSeat: SeatLocal,
  rearSeat?: null | SeatLocal,
  tandem = false,
): SeatLocal {
  if (seat <= 0) {
    return driverSeat;
  }
  if (tandem) {
    // Tandem models (quad): the single passenger sits on the `ped_backseat` dummy, behind the rider.
    return rearSeat ?? [driverSeat[0], driverSeat[1] - REAR_ROW_OFFSET, driverSeat[2]];
  }
  if (seat === 1) {
    return [mirroredX(driverSeat[0]), driverSeat[1], driverSeat[2]];
  }
  const row = Math.floor((seat - 2) / 2); // 0 for seats 2/3, 1 for 4/5, …
  const side = seat % 2 === 0 ? -1 : 1; // even = driver (−X) side, odd = +X
  const anchor: SeatLocal = rearSeat ?? [driverSeat[0], driverSeat[1] - REAR_ROW_OFFSET, driverSeat[2]];

  return [side * mirroredX(anchor[0]), anchor[1] - EXTRA_ROW_OFFSET * row, anchor[2]];
}

/** Mirror a dummy's lateral offset to its magnitude (the far side of the car). */
function mirroredX(x: number): number {
  return Math.max(Math.abs(x), MIN_SEAT_SPREAD);
}
