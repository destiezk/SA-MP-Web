/**
 * Insertion/recency ordered cache that keeps at most `limit` EVICTABLE entries.
 *
 * Entries that are not evictable (a render cell still in the scene) are never dropped and do not count against
 * the limit, so the budget bounds only what is retained for nothing: the cells and colliders of areas the
 * player has already left. Eviction takes the oldest evictable entry first and never one used within `graceMs`
 * (a consumer may still be about to attach it). Recency is refreshed by `get`, `set` and {@link touch}: the owner
 * calls `touch` when a value leaves the scene, so an entry that was in the scene for minutes is "recent" from the
 * moment it left, not from the moment it was loaded.
 *
 * Evicted values are handed to `onEvict` in eviction order but not all at once: at most `disposalsPerTick` per
 * scheduled tick, so a teleport back after a long absence does not delete a hundred cells inside one frame. The
 * entry is out of the cache immediately (it can never be returned again); only its release is spread.
 */
export interface BoundedCacheOptions<V> {
  /** Values released per scheduled tick (default 8). */
  disposalsPerTick?: number;
  /** Entries that may be dropped; default: all. */
  evictable?: (value: V) => boolean;
  /** An entry read, written or touched within this many ms is kept (default 0). */
  graceMs?: number;
  /** Evictable entries kept (at least 1). */
  limit: number;
  now?: () => number;
  /** Called once with a dropped value (release GPU buffers); never with a value still cached. */
  onEvict?: (value: V) => void;
  /** Runs `run` soon (default: next animation frame, else a timer); tests inject a manual one. */
  schedule?: (run: () => void) => void;
}

export interface BoundedCacheStats {
  /** Entries currently evictable. */
  evictable: number;
  /** Entries dropped since construction. */
  evictions: number;
  limit: number;
  /** Most entries held at any time. */
  peakSize: number;
  /** Dropped entries whose `onEvict` has not run yet. */
  pendingReleases: number;
  size: number;
}

export class BoundedCache<V extends object> {
  get size(): number {
    return this.entries.size;
  }
  private readonly entries = new Map<string, { usedAt: number; value: V }>();
  private evictions = 0;
  private readonly keys = new WeakMap<V, string>();
  private readonly limit: number;
  private readonly now: () => number;
  private peakSize = 0;
  private readonly pending: V[] = [];
  private scheduled = false;

  constructor(private readonly options: BoundedCacheOptions<V>) {
    this.limit = Math.max(1, Math.floor(options.limit));
    this.now = options.now ?? ((): number => performance.now());
  }

  /** Forget everything without calling `onEvict` (the caller retires the values itself). */
  clear(): void {
    this.entries.clear();
  }

  /** Release every dropped value now (tests, teardown). */
  drain(): void {
    while (this.pending.length > 0) {
      this.options.onEvict?.(this.pending.shift()!);
    }
  }

  get(key: string): undefined | V {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return undefined;
    }
    this.refresh(key, entry);

    return entry.value;
  }

  set(key: string, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, { usedAt: this.now(), value });
    this.keys.set(value, key);
    this.peakSize = Math.max(this.peakSize, this.entries.size);
    this.trim();
  }

  stats(): BoundedCacheStats {
    return {
      evictable: this.evictableCount(),
      evictions: this.evictions,
      limit: this.limit,
      peakSize: this.peakSize,
      pendingReleases: this.pending.length,
      size: this.entries.size,
    };
  }

  /** Mark a cached value as just used (it left the scene); unknown values are ignored. */
  touch(value: V): void {
    const key = this.keys.get(value);
    const entry = key === undefined ? undefined : this.entries.get(key);
    if (key !== undefined && entry !== undefined && entry.value === value) {
      this.refresh(key, entry);
    }
  }

  values(): IterableIterator<V> {
    return [...this.entries.values()].map((entry) => entry.value)[Symbol.iterator]();
  }

  private evictableCount(): number {
    const evictable = this.options.evictable;
    if (evictable === undefined) {
      return this.entries.size;
    }
    let count = 0;
    for (const entry of this.entries.values()) {
      if (evictable(entry.value)) count++;
    }

    return count;
  }

  private refresh(key: string, entry: { usedAt: number; value: V }): void {
    this.entries.delete(key); // move to the newest position
    entry.usedAt = this.now();
    this.entries.set(key, entry);
  }

  private release(): void {
    this.scheduled = false;
    for (let released = 0; released < (this.options.disposalsPerTick ?? 8) && this.pending.length > 0; released++) {
      this.options.onEvict?.(this.pending.shift()!);
    }
    this.scheduleRelease();
  }

  private scheduleRelease(): void {
    if (this.scheduled || this.pending.length === 0) {
      return;
    }
    this.scheduled = true;
    (this.options.schedule ?? defaultSchedule)(() => this.release());
  }

  private trim(): void {
    if (this.entries.size <= this.limit) {
      return; // fewer entries than the limit: nothing can be in excess
    }
    let excess = this.evictableCount() - this.limit;
    if (excess <= 0) {
      return;
    }
    const now = this.now();
    const grace = this.options.graceMs ?? 0;
    const evictable = this.options.evictable;
    for (const [key, entry] of this.entries) {
      if (excess <= 0) {
        break;
      }
      if (now - entry.usedAt < grace || (evictable !== undefined && !evictable(entry.value))) {
        continue;
      }
      this.entries.delete(key); // deleting the visited key while iterating a Map is defined behaviour
      this.evictions++;
      excess--;
      this.pending.push(entry.value);
    }
    this.scheduleRelease();
  }
}

function defaultSchedule(run: () => void): void {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(run);
  } else {
    setTimeout(run, 0);
  }
}
