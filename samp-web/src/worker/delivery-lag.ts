/** Rolling worker→main delivery-lag window (backpressure instrumentation):
 * the worker stamps a probe at post time; the main thread notes the arrival
 * age. Keeps the last samples only — a snapshot is a recent-history view,
 * never a whole-session statistic. */

/** Retained sample count: ~32 s of history at the 500 ms heartbeat. */
const WINDOW_SAMPLES = 64;

export interface DeliveryLag {
  /** Age of the most recent probe (ms), or null before the first one. */
  lastMs: null | number;
  /** Worst age across the retained window, or null before the first one. */
  maxMs: null | number;
  /** Retained sample count (≤ window size). */
  samples: number;
}

export class DeliveryLagWindow {
  private readonly ages: number[] = [];

  /** Record one probe; non-finite or negative ages are refused (clock corruption guard). */
  note(arrivalUtc: number, sentUtc: number): void {
    if (!Number.isFinite(arrivalUtc) || !Number.isFinite(sentUtc)) return;
    const age = arrivalUtc - sentUtc;
    if (!Number.isFinite(age) || age < 0) return;
    this.ages.push(age);
    if (this.ages.length > WINDOW_SAMPLES) this.ages.shift();
  }

  snapshot(): DeliveryLag {
    if (this.ages.length === 0) return { lastMs: null, maxMs: null, samples: 0 };

    return { lastMs: this.ages[this.ages.length - 1], maxMs: Math.max(...this.ages), samples: this.ages.length };
  }

  reset(): void {
    this.ages.length = 0;
  }
}
