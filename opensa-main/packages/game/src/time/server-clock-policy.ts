/**
 * Real seconds per game minute while an SA-MP server runs the clock: the 0.3.7 client re-initialises
 * `CClock` with 1000 ms per minute (samp.dll → gta_sa `push 0x3E8; call CClock::Initialise`, 0x5BA363).
 */
export const SERVER_SECONDS_PER_GAME_MINUTE = 1;

/** The multiplayer clock inputs: connected to a server, and the server's last RPC 30 TogglePlayerClock. */
export interface ServerClockState {
  readonly clockOn: boolean;
  readonly online: boolean;
}

/**
 * Seconds per game minute (0 = frozen). Offline play keeps its own rate; online the clock is FROZEN until
 * the server enables it (samp.dll `ToggleThePassingOfTime` patches `CClock::Update` to a bare `ret`).
 */
export function serverClockRate(state: ServerClockState, offlineSecondsPerGameMinute: number): number {
  if (!state.online) {
    return offlineSecondsPerGameMinute;
  }

  return state.clockOn ? SERVER_SECONDS_PER_GAME_MINUTE : 0;
}

/**
 * Weather transition seconds. With the clock frozen the native `SetWorldWeather` writes forced, new and
 * old weather at once, so the change is instant; otherwise the offline ease is kept.
 */
export function serverWeatherSeconds(state: ServerClockState, offlineTransitionSeconds: number): number {
  return state.online && !state.clockOn ? 0 : offlineTransitionSeconds;
}
