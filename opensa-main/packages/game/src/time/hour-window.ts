import type { LitFadeConfig } from '../interfaces/config.interface';

/**
 * Native dusk window of the day/night prelit balance: 20:00 → 21:00. Byte-read from gta_sa 1.0 US —
 * `UpdateDayNightBalanceParam` 0x5D7F80 and `GetDayNightBalance` 0x6FAB30 compare the minute-of-day against
 * 360 (0x859E2C), 420 (0x86BE9C), 1200 (0x86BE98) and 1260 (0x86BE94): `<06:00 → 1`, `06–07 → (420-m)/60`,
 * `07–20 → 0`, `20–21 → 1-(1260-m)/60`, `>=21 → 1` (night-brightness native report, delta D10).
 * Deliberately NOT `LitFadeConfig.duskStart/duskEnd` (19–20): those still drive the sun window.
 */
export const NATIVE_DN_DUSK_START_HOUR = 20;
export const NATIVE_DN_DUSK_END_HOUR = 21;

/**
 * Night factor for night-lit map content — the day/night prelit vertex-colour balance of the world material.
 * The dawn window comes from {@link LitFadeConfig} (debug-tunable, default 6–7 = native); the dusk window is
 * the fixed native 20–21 ({@link NATIVE_DN_DUSK_START_HOUR}). The sun window keeps reading `litFade`.
 */
export function clockNightFactor(hour: number, fade: LitFadeConfig): number {
  return nightHourFactor(hour, NATIVE_DN_DUSK_START_HOUR, NATIVE_DN_DUSK_END_HOUR, fade.dawnStart, fade.dawnEnd);
}

/**
 * Whether `hour` (0–24) falls in the window `[on, off)`, wrapping midnight when `on > off`
 * (e.g. `[20, 6)` = 20:00 through 06:00). A degenerate window (`on === off`) is always true.
 * Shared by the timed-object gating and the night-lights/coronas.
 */
export function inHourWindow(hour: number, on: number, off: number): boolean {
  if (on === off) {
    return true;
  }

  return on < off ? hour >= on && hour < off : hour >= on || hour < off;
}

/**
 * Smooth 0–1 night factor driven by the game clock (not sun height): 1 across the full night core
 * `[onEnd, offStart)` (wrapping midnight), 0 by day, with linear fades over `[onStart, onEnd)` (dusk,
 * 0→1) and `[offStart, offEnd)` (dawn, 1→0). The two fade ramps must each lie within a single day
 * (no midnight wrap); the always-on core does the wrapping. Used to gate the night vertex colours on a
 * fixed schedule (e.g. dawn fade 06:00→07:00) instead of the sun-height signal.
 */
export function nightHourFactor(
  hour: number,
  onStart: number,
  onEnd: number,
  offStart: number,
  offEnd: number,
): number {
  if (hour >= onStart && hour < onEnd) {
    return (hour - onStart) / (onEnd - onStart); // dusk fade-in
  }
  if (hour >= offStart && hour < offEnd) {
    return 1 - (hour - offStart) / (offEnd - offStart); // dawn fade-out
  }

  return inHourWindow(hour, onEnd, offStart) ? 1 : 0; // full overnight vs flat day
}
