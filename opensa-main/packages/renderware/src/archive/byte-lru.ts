/**
 * Recency-ordered cache with a byte budget. `size` is estimated by the caller; the newest entry is always kept
 * (a single value larger than the budget still works, it is just the only one). Zero-byte entries (negative
 * lookups) never count against the budget.
 */
export interface ByteLruStats {
  budgetBytes: number;
  bytes: number;
  entries: number;
  evictions: number;
  hits: number;
  misses: number;
}

export class ByteLru<V> {
  private bytes = 0;
  private readonly entries = new Map<string, { bytes: number; value: V }>();
  private evictions = 0;
  private hits = 0;
  private misses = 0;

  constructor(
    private budgetBytes: number,
    private readonly sizeOf: (value: V) => number,
  ) {}

  /** The cached value (refreshing its recency), or undefined. Counts a hit or a miss. */
  get(key: string): undefined | V {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      this.misses++;

      return undefined;
    }
    this.hits++;
    this.entries.delete(key);
    this.entries.set(key, entry);

    return entry.value;
  }

  /** Change the budget and drop the oldest entries that no longer fit. */
  resize(budgetBytes: number): void {
    this.budgetBytes = budgetBytes;
    this.trim();
  }

  set(key: string, value: V): void {
    const previous = this.entries.get(key);
    if (previous !== undefined) {
      this.bytes -= previous.bytes;
      this.entries.delete(key);
    }
    const bytes = Math.max(0, this.sizeOf(value));
    this.entries.set(key, { bytes, value });
    this.bytes += bytes;
    this.trim();
  }

  stats(): ByteLruStats {
    return {
      budgetBytes: this.budgetBytes,
      bytes: this.bytes,
      entries: this.entries.size,
      evictions: this.evictions,
      hits: this.hits,
      misses: this.misses,
    };
  }

  /** Every cached value, oldest first (diagnostics). */
  values(): V[] {
    return [...this.entries.values()].map((entry) => entry.value);
  }

  private trim(): void {
    if (this.bytes <= this.budgetBytes) {
      return;
    }
    // Oldest first, in place (deleting the visited key while iterating a Map is defined behaviour).
    for (const [key, entry] of this.entries) {
      if (this.bytes <= this.budgetBytes || this.entries.size <= 1) {
        break;
      }
      if (entry.bytes === 0) {
        continue;
      }
      this.entries.delete(key);
      this.bytes -= entry.bytes;
      this.evictions++;
    }
  }
}
