/**
 * Admission control for on-demand IMG/loose reads: caps how many reads run at once and how many estimated
 * bytes are in flight, so a burst of `ensure()` calls cannot spike memory with transient `slice().arrayBuffer()`
 * copies. A single read bigger than the byte cap is admitted alone (never deadlocks). FIFO.
 */
export interface ReadBudgetLimits {
  maxBytes: number;
  maxConcurrent: number;
}

export class ReadBudget {
  get active(): number {
    return this.running;
  }
  get activeBytes(): number {
    return this.runningBytes;
  }
  private readonly queue: (() => boolean)[] = [];
  private running = 0;
  private runningBytes = 0;

  constructor(private readonly limits: ReadBudgetLimits) {}

  async run<T>(estimateBytes: number, task: () => Promise<T>): Promise<T> {
    await this.acquire(estimateBytes);
    try {
      return await task();
    } finally {
      this.running -= 1;
      this.runningBytes -= estimateBytes;
      this.wake();
    }
  }

  private acquire(estimateBytes: number): Promise<void> {
    return new Promise((resolve) => {
      const attempt = (): boolean => {
        if (!this.fits(estimateBytes)) {
          return false;
        }
        this.running += 1;
        this.runningBytes += estimateBytes;
        resolve();

        return true;
      };
      if (this.queue.length > 0 || !attempt()) {
        this.queue.push(() => attempt());
      }
    });
  }

  private fits(estimateBytes: number): boolean {
    if (this.running >= this.limits.maxConcurrent) {
      return false;
    }

    return this.running === 0 || this.runningBytes + estimateBytes <= this.limits.maxBytes;
  }

  /** Start queued tasks in order while the head fits (strict FIFO — a big head is not starved). */
  private wake(): void {
    while (this.queue.length > 0) {
      const head = this.queue[0];
      if (!head()) {
        return;
      }
      this.queue.shift();
    }
  }
}
