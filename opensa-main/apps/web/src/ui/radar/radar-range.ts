/**
 * Native radar range (CRadar::DrawMap, gta-reversed Radar.cpp:1614-1641, constants :92-95). On foot the radar
 * covers {@link RADAR_MIN_RANGE} metres. In a road vehicle it zooms out with speed: up to {@link RADAR_MIN_SPEED}
 * the range stays at the minimum, from there it ramps linearly to {@link RADAR_MAX_RANGE} at
 * {@link RADAR_MAX_SPEED}. In a plane (not the Vortex) the native code ramps from the vehicle's height instead.
 * Speeds are GTA units per 1/50 s frame (CPhysical::m_vecMoveSpeed), the unit of `nativeVelocity`.
 */
export const RADAR_MIN_RANGE = 180;
export const RADAR_MAX_RANGE = 350;
export const RADAR_MIN_SPEED = 0.3;
export const RADAR_MAX_SPEED = 0.9;

/** The local player's vehicle as the radar needs it. */
export interface RadarVehicle {
  /** World height of the vehicle (the plane branch scales this, Radar.cpp:1624). */
  altitude: number;
  /** IsSubPlane() and not the Vortex: the vehicle zooms by height (Radar.cpp:1623). */
  plane: boolean;
  /** Magnitude of the vehicle's velocity, GTA units per 1/50 s frame. */
  speed: number;
}

/**
 * The radar range in metres for the local player's vehicle (null/undefined = on foot). Unusable numbers
 * (NaN, a negative speed) fall back to the on-foot range.
 */
export function radarRangeOf(vehicle: null | RadarVehicle | undefined): number {
  if (vehicle === null || vehicle === undefined) return RADAR_MIN_RANGE;
  if (vehicle.plane) {
    if (!Number.isFinite(vehicle.altitude)) return RADAR_MIN_RANGE;
    // Radar.cpp:1624: gta-reversed derives this from the vehicle's POSITION z (z / 200), not a speed.
    const scaled = vehicle.altitude / 200;
    if (scaled < RADAR_MIN_SPEED) return RADAR_MAX_RANGE - 10;
    if (scaled < RADAR_MAX_SPEED) return (scaled - RADAR_MIN_SPEED) * (1 / 60) + (RADAR_MAX_RANGE - 10);

    return RADAR_MAX_RANGE;
  }
  const speed = vehicle.speed;
  if (!Number.isFinite(speed) || speed < RADAR_MIN_SPEED) return RADAR_MIN_RANGE;
  if (speed >= RADAR_MAX_SPEED) return RADAR_MAX_RANGE;

  return (speed - RADAR_MIN_SPEED) * (850 / (RADAR_MIN_SPEED * 10)) + RADAR_MIN_RANGE;
}

/** A vehicle's velocity as a speed, tolerant of a missing or non-finite sample. */
export function radarVehicleOf(
  state: { position: { z: number }; velocity?: { x: number; y: number; z: number } },
  info: undefined | { plane: boolean },
): RadarVehicle {
  const velocity = state.velocity;

  return {
    altitude: state.position.z,
    plane: info?.plane === true,
    speed: velocity === undefined ? 0 : Math.hypot(velocity.x, velocity.y, velocity.z),
  };
}
