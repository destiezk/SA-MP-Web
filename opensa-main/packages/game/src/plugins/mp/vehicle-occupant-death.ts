export interface VehicleOccupantDeath {
  readonly armour: number;
  readonly health: 0;
  readonly healthLoss: number;
  readonly weaponId: 51;
}

export interface VehicleOccupantState {
  readonly armour: number;
  readonly health: number;
  readonly inVehicle: boolean;
  readonly leavingVehicle: boolean;
  readonly sameVehicle: boolean;
}

/** Call only for a confirmed automobile destruction, with exact current vehicle
 * identity supplied by the host. A server health replacement alone is not that
 * event. Native EventVehicleDied::AffectsPed (0x4B0E00) includes a matching leave
 * task; a pedestrian who already completed exit is no longer an occupant.
 * ComputeVehicleDiedResponse (0x4BA8B0) directly zeroes health and starts explosion
 * death (51), without an armour/proof damage calculation. Driver and passengers
 * receive the same event through KillPedsInVehicle (0x6D1C80). */
export function vehicleOccupantDeath(state: VehicleOccupantState): null | VehicleOccupantDeath {
  if (
    !state.sameVehicle ||
    (!state.inVehicle && !state.leavingVehicle) ||
    !Number.isFinite(state.health) ||
    state.health <= 0 ||
    !Number.isFinite(state.armour) ||
    state.armour < 0
  )
    return null;

  return { armour: state.armour, health: 0, healthLoss: state.health, weaponId: 51 };
}
