/** Preserve the engine's tuned default while applying the server's relative gravity.
 * Native SA's 0.008 at50Hz corresponds to20m/s²; this character-only policy scales
 * the existing9.81m/s² engine baseline and does not claim literal native SI parity.
 */
export function serverCharacterGravity(wire: null | number): number {
  if (wire === null || !Number.isFinite(wire)) return -9.81;
  const native = Math.fround(wire);
  const acceleration = -9.81 * (native / Math.fround(0.008));
  if (!Number.isFinite(Math.fround(acceleration))) return -9.81;

  return acceleration === 0 ? 0 : acceleration;
}
