/**
 * Minimum interval between two load attempts of one animation library. A server can re-send the same
 * `ApplyAnimation` every tick; without this a library whose load keeps failing would be fetched again on
 * every apply. Keys are library stems that already passed the policy (at most ~124), so the map is bounded.
 */
export interface RetryGate {
  /** True (and the attempt is recorded) when `key` may be loaded again now. */
  allow: (key: string) => boolean;
  /** Record an attempt made outside {@link allow} (the first request of a library). */
  mark: (key: string) => void;
  reset: () => void;
}

export function createRetryGate(intervalMs: number, clock: () => number): RetryGate {
  const lastAttempt = new Map<string, number>();

  return {
    allow: (key: string): boolean => {
      const now = clock();
      const last = lastAttempt.get(key);
      if (last !== undefined && now - last < intervalMs) {
        return false;
      }
      lastAttempt.set(key, now);

      return true;
    },
    mark: (key: string): void => {
      lastAttempt.set(key, clock());
    },
    reset: (): void => {
      lastAttempt.clear();
    },
  };
}
