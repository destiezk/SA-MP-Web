import { describe, expect, it } from 'vitest';

import { ReadBudget } from './read-budget';

/** A task that stays "running" until `release()` is called; records the peak concurrency/bytes it saw. */
function gate(): { promise: Promise<void>; release: () => void } {
  let release = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { promise, release };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('ReadBudget', () => {
  describe('negative cases', () => {
    it('never runs more than maxConcurrent tasks at once', async () => {
      const budget = new ReadBudget({ maxBytes: 1000, maxConcurrent: 2 });
      const gates = [gate(), gate(), gate()];
      let running = 0;
      let peak = 0;
      const tasks = gates.map((g) =>
        budget.run(1, async () => {
          running += 1;
          peak = Math.max(peak, running);
          await g.promise;
          running -= 1;
        }),
      );
      await tick();
      expect(running).toBe(2); // the third is queued
      gates.forEach((g) => g.release());
      await Promise.all(tasks);

      expect(peak).toBe(2);
    });

    it('holds a task back while the byte budget is exhausted', async () => {
      const budget = new ReadBudget({ maxBytes: 100, maxConcurrent: 8 });
      const first = gate();
      let secondStarted = false;
      const a = budget.run(80, () => first.promise);
      const b = budget.run(80, () => {
        secondStarted = true;

        return Promise.resolve();
      });
      await tick();
      expect(secondStarted).toBe(false);
      first.release();
      await Promise.all([a, b]);

      expect(secondStarted).toBe(true);
    });

    it('releases its slot when a task throws, so queued tasks still run', async () => {
      const budget = new ReadBudget({ maxBytes: 10, maxConcurrent: 1 });
      const failing = budget.run(5, () => Promise.reject(new Error('read failed')));
      const next = budget.run(5, () => Promise.resolve('ok'));

      await expect(failing).rejects.toThrow('read failed');
      await expect(next).resolves.toBe('ok');
      expect(budget.activeBytes).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('admits one oversize task on its own instead of deadlocking', async () => {
      const budget = new ReadBudget({ maxBytes: 10, maxConcurrent: 4 });

      await expect(budget.run(500, () => Promise.resolve('big'))).resolves.toBe('big');
    });

    it('returns the task result and ends with nothing active', async () => {
      const budget = new ReadBudget({ maxBytes: 10, maxConcurrent: 2 });

      await expect(budget.run(3, () => Promise.resolve(42))).resolves.toBe(42);
      expect(budget.active).toBe(0);
      expect(budget.activeBytes).toBe(0);
    });
  });
});
