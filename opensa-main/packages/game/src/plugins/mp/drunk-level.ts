/**
 * Server-script drunk level (SA-MP RPC 35 SetPlayerDrunkLevel, an i32 on the wire; open.mp stores any int and
 * only the packet-205 echo of it matters to the server, so the session keeps the raw value).
 *
 * Native-evidenced (gta-reversed-master/source/game_sa):
 *  - The native quantity is CPlayerPedData::m_nDrunkenness, a uint8 (PlayerPedData.h:62), set by script command
 *    SET_PLAYER_DRUNKENNESS (PlayerCommands.cpp:293-299) and cleared (blur and time scale) on resurrection
 *    (GameLogic.cpp:372-374).
 *  - CPlayerPed::ProcessControl feeds CMBlur::SetDrunkBlur(m_nDrunkenness / 255) every frame while it is non-zero
 *    (PlayerPed.cpp:1008-1009); SetDrunkBlur clamps to [0, 1] (MBlur.cpp:45-47).
 *  - CPad keeps a 10-entry steering history and an index chosen by SetDrunkInputDelay (Pad.h:58-59, 151;
 *    Pad.cpp:162, 206, 638-639), the mechanism behind delayed steering.
 * UNKNOWN (stays unmapped): how SA-MP's level maps onto the uint8 (no source; the 0-50000 range and any
 * "drunk above N" thresholds are documentation recollection), the blur's appearance (MBlur render functions are
 * stubs in gta-reversed, MBlur.cpp:23-42), who calls SetDrunkInputDelay (no caller in the tree), the client-side
 * decay, and the reset on respawn (native resets it, but open.mp's server keeps the level across a spawn).
 * So this module only keeps the level hygienically and exposes the native normalisation; nothing renders it yet.
 */

/** PlayerPedData.h:62 — the native drunkenness is a uint8. */
export const NATIVE_DRUNKENNESS_MAX = 255;

const INT32_MAX = 2147483647;

/** The local player's drunk level; reset on disconnect/new session. */
export class DrunkState {
  private current = 0;

  active(): boolean {
    return this.current > 0;
  }

  level(): number {
    return this.current;
  }

  reset(): void {
    this.current = 0;
  }

  set(raw: unknown): void {
    this.current = sanitizeDrunkLevel(raw);
  }
}

/** Native CMBlur::SetDrunkBlur(d / 255) for a native drunkenness value; non-finite or negative input is 0. */
export function nativeDrunkBlur(drunkenness: unknown): number {
  if (typeof drunkenness !== 'number' || !Number.isFinite(drunkenness)) return 0;

  return Math.min(Math.max(drunkenness / NATIVE_DRUNKENNESS_MAX, 0), 1);
}

/** A usable level: a whole number in [0, INT32_MAX]; NaN, infinities, non-numbers and negatives are 0. */
export function sanitizeDrunkLevel(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;

  return Math.min(Math.max(Math.trunc(raw), 0), INT32_MAX);
}
