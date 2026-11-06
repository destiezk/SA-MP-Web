/**
 * PC 1.0 US LoadMeleeData (0x5BEDC0) stores hit/chain frames multiplied by
 * float32 0x3d088889. ProcessPed (0x629920) crosses hit only when current
 * animation time > marker and current - timeStep <= marker.
 * Evidence: samp-web/docs/NATIVE_EVIDENCE.md#melee-native-2026-10-27. No damage policy here.
 */
const NATIVE_MELEE_FRAME_SECONDS = Math.fround(1 / 30);

/** Unit-rate animation clock only; blend/task eligibility belongs to the caller. */
export function crossedMeleeMarker(previousSeconds: number, currentSeconds: number, markerSeconds: number): boolean {
  return (
    Number.isFinite(previousSeconds) &&
    Number.isFinite(currentSeconds) &&
    Number.isFinite(markerSeconds) &&
    previousSeconds >= 0 &&
    markerSeconds >= 0 &&
    currentSeconds > markerSeconds &&
    previousSeconds <= markerSeconds
  );
}

export function meleeMarkerSeconds(frames: number): null | number {
  if (!Number.isFinite(frames) || frames < 0) return null;
  const seconds = Math.fround(Math.fround(frames) * NATIVE_MELEE_FRAME_SECONDS);

  return Number.isFinite(seconds) ? seconds : null;
}
