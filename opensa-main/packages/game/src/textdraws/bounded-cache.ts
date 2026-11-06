/**
 * A least-recently-used map bounded by entry count AND total weight (bytes).
 * Both limits are hard: after every `set` the oldest entries are evicted until
 * the map fits again, so a hostile or merely busy server (thousands of distinct
 * sprite names / preview parameters) can never grow it past its caps. A single
 * entry heavier than `maxWeight` is not stored at all (it would evict
 * everything and still not fit).
 */
export class BoundedCache<V> {
  get size(): number {
    return this.entries.size;
  }
  get weight(): number {
    return this.totalWeight;
  }

  private readonly entries = new Map<string, { value: V; weight: number }>();

  private totalWeight = 0;

  constructor(
    private readonly options: {
      maxEntries: number;
      maxWeight: number;
      /** Called for every entry that leaves the cache (eviction, replacement, delete, clear). */
      onEvict?: (key: string, value: V) => void;
    },
  ) {}

  clear(): void {
    for (const [key, entry] of this.entries) {
      this.options.onEvict?.(key, entry.value);
    }
    this.entries.clear();
    this.totalWeight = 0;
  }

  delete(key: string): void {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return;
    }
    this.entries.delete(key);
    this.totalWeight -= entry.weight;
    this.options.onEvict?.(key, entry.value);
  }

  /** Remove every entry whose value matches (each reported through onEvict). */
  deleteWhere(predicate: (value: V, key: string) => boolean): void {
    for (const [key, entry] of [...this.entries]) {
      if (predicate(entry.value, key)) {
        this.delete(key);
      }
    }
  }

  /** Read and mark most-recently-used. */
  get(key: string): undefined | V {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);

    return entry.value;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** Store (replacing any previous value); returns false when the entry alone exceeds the weight cap. */
  set(key: string, value: V, weight = 1): boolean {
    this.delete(key);
    if (Number.isNaN(weight) || weight > this.options.maxWeight || this.options.maxEntries < 1) {
      return false;
    }
    this.entries.set(key, { value, weight });
    this.totalWeight += weight;
    while (this.entries.size > this.options.maxEntries || this.totalWeight > this.options.maxWeight) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) {
        break;
      }
      this.delete(oldest.value);
    }

    return true;
  }
}
