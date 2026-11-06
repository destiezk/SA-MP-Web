import type {
  LocalAimState,
  LocalPassengerState,
  LocalPlayerState,
  LocalVehicleState,
} from "../client/samp-session.js";

/** Valid plain-data snapshots already accepted by the worker/session boundary. */
export interface CachedInputSnapshot {
  localState: Readonly<LocalPlayerState> | null;
  vehicleState: Readonly<LocalVehicleState> | null;
  passengerState: Readonly<LocalPassengerState> | null;
  /** Timer-cached aim, or the last accepted one-shot aimSync from the renderer. */
  aimState: Readonly<LocalAimState> | null;
}

export interface NeutralizedCachedInput {
  localState: LocalPlayerState | null;
  vehicleState: LocalVehicleState | null;
  passengerState: LocalPassengerState | null;
  /** Stop the optional session aim timer. The browser currently uses one-shot aimSync. */
  aimState: null;
  /** Send at most once for this boundary, before stopping the optional aim timer. */
  aimRelease: LocalAimState | null;
}

/** Pure suspension preparation; no timers, packets, mode transitions or authority changes.
 * Physical velocity is not a held control and remains intact by default. The
 * optional stale-foot policy is explicit; this helper never advances physics.
 */
export function neutralizeCachedInput(
  snapshot: CachedInputSnapshot,
  policy: { clearStaleFootVelocity?: boolean } = {},
): NeutralizedCachedInput {
  // Clone each mode independently: even source modes sharing a nested pose must
  // not become aliases of the caller or each other in the returned snapshots.
  const localState: LocalPlayerState | null = snapshot.localState === null ? null : structuredClone(snapshot.localState);
  const vehicleState: LocalVehicleState | null = snapshot.vehicleState === null ? null : structuredClone(snapshot.vehicleState);
  const passengerState: LocalPassengerState | null = snapshot.passengerState === null ? null : structuredClone(snapshot.passengerState);
  const aimRelease: LocalAimState | null = snapshot.aimState === null ? null : structuredClone(snapshot.aimState);

  if (localState !== null) {
    localState.keys = 0;
    localState.leftRight = 0;
    localState.upDown = 0;
    // Opt in only with independent evidence that the cached velocity is stale
    // locomotion, not falling/platform/impulse motion. Default suspension preserves it.
    if (policy.clearStaleFootVelocity) localState.velocity = { x: 0, y: 0, z: 0 };
    // Foot/driver wire bytes combine weapon ID with two held additional-key bits.
    if (localState.weapon !== undefined) localState.weapon &= 0x3f;
  }
  if (vehicleState !== null) {
    vehicleState.keys = 0;
    vehicleState.leftRight = 0;
    vehicleState.upDown = 0;
    if (vehicleState.weapon !== undefined) vehicleState.weapon &= 0x3f;
  }
  if (passengerState !== null) {
    passengerState.keys = 0;
    passengerState.leftRight = 0;
    passengerState.upDown = 0;
    passengerState.additionalKey = 0;
    passengerState.driveBy = false;
  }
  // FOLLOWPED explicitly releases weapon aim. The upper two ammo/reload bits
  // describe a committed task, not a held aim/fire key, and must not be reset.
  if (aimRelease !== null) aimRelease.camMode = 4;

  return { localState, vehicleState, passengerState, aimState: null, aimRelease };
}
