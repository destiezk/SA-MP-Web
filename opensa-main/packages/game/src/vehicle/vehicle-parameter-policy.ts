/** Door locks block manual entry; the authoritative force-seat path does not use this gate. */
export function vehicleManualEntryAllowed(params: null | Readonly<{ doors: number }> | undefined): boolean {
  return vehicleParameterOverride(params?.doors) !== true;
}

/** RPC24 uses -1 for unset. Keep it distinct from both explicit off and on. */
export function vehicleParameterOverride(value: null | number | undefined): boolean | null {
  if (value === 0) return false;
  if (value === 1) return true;

  return null;
}

/** Unset uses the caller's ordinary engine behavior, without rewriting the received params. */
export function vehiclePropulsionEnabled(
  params: null | Readonly<{ engine: number }> | undefined,
  fallback = true,
): boolean {
  return vehicleParameterOverride(params?.engine) ?? fallback;
}
