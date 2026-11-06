import { describe, expect, it, vi } from 'vitest';

import type { Vec3 } from '../../interfaces/world-adapter.interface';

import { DestinationPlacement, type DestinationReadiness } from './destination-placement';

function deferred(): { promise: Promise<void>; reject: (error: Error) => void; resolve: () => void } {
  let reject!: (error: Error) => void;
  let resolve!: () => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });

  return { promise, reject, resolve };
}

function fixture(): {
  errors: unknown[];
  flights: { signal: AbortSignal; task: ReturnType<typeof deferred> }[];
  pending: boolean[];
  placed: Vec3[];
  placement: DestinationPlacement;
  readiness: DestinationReadiness;
  retry: ReturnType<typeof vi.fn>;
  settled: Vec3[];
} {
  const flights: { signal: AbortSignal; task: ReturnType<typeof deferred> }[] = [];
  const pending: boolean[] = [];
  const placed: Vec3[] = [];
  const settled: Vec3[] = [];
  const errors: unknown[] = [];
  const retry = vi.fn();
  const readiness: DestinationReadiness = { pendingObjectIds: [7], ready: false, version: '0:1' };
  const placement = new DestinationPlacement({
    onError: (error) => errors.push(error),
    place: (position) => placed.push(position),
    prepareAt: (_position, signal) => {
      const task = deferred();
      flights.push({ signal, task });

      return task.promise;
    },
    readinessAt: () => readiness,
    retryAt: retry,
    setPending: (value) => pending.push(value),
    settle: (position) => settled.push(position),
  });

  return { errors, flights, pending, placed, placement, readiness, retry, settled };
}

describe('DestinationPlacement', () => {
  describe('negative cases', () => {
    it('never releases against ready native ground while the demanded platform is pending', async () => {
      const f = fixture();
      f.placement.request([1, 2, 36.3], 'server');
      for (let i = 0; i < 400; i++) f.placement.update();
      expect(f.placed).toEqual([[1, 2, 36.3]]);
      expect(f.pending).toEqual([true]);
      expect(f.settled).toEqual([]);
      expect(f.placement.snapshot().pendingObjectIds).toEqual([7]);
      f.flights[0].task.resolve();
      await Promise.resolve();
      f.placement.update();
      expect(f.placement.isPending()).toBe(true);
    });

    it('ignores superseded teleports even when their success arrives last', async () => {
      const f = fixture();
      f.placement.request([1, 2, 3], 'server');
      f.placement.request([4, 5, 6], 'server');
      expect(f.flights[0].signal.aborted).toBe(true);
      f.readiness.ready = true;
      f.flights[1].task.resolve();
      await Promise.resolve();
      f.placement.update();
      f.placement.update();
      f.flights[0].task.resolve();
      await Promise.resolve();
      f.placement.update();
      expect(f.settled).toEqual([[4, 5, 6]]);
    });

    it('invalidates a completed candidate for a new object burst or world revision', async () => {
      const f = fixture();
      f.placement.request([1, 2, 3], 'spawn');
      f.readiness.ready = true;
      f.flights[0].task.resolve();
      await Promise.resolve();
      f.placement.update();
      f.readiness.version = '1:2';
      f.readiness.ready = false;
      f.placement.update();
      expect(f.flights).toHaveLength(2);
      f.flights[1].task.resolve();
      await Promise.resolve();
      f.readiness.ready = true;
      f.placement.update();
      expect(f.settled).toEqual([]);
      f.placement.update();
      expect(f.settled).toEqual([[1, 2, 3]]);
    });

    it('disconnect cancellation prevents late writes, errors and control changes', async () => {
      const f = fixture();
      f.placement.request([1, 2, 3], 'server');
      f.placement.cancel();
      f.flights[0].task.reject(new Error('obsolete network error'));
      await Promise.resolve();
      f.placement.update();
      expect(f.placement.snapshot().state).toBe('idle');
      expect(f.settled).toEqual([]);
      expect(f.errors).toEqual([]);
      expect(f.pending).toEqual([true, false]);
    });

    it('keeps failed dependency loads suspended, retaining the full error for explicit retry', async () => {
      const f = fixture();
      f.placement.request([1, 2, 3], 'server');
      const error = new Error('native COL transfer failed');
      f.flights[0].task.reject(error);
      await Promise.resolve();
      expect(f.placement.snapshot().state).toBe('failed');
      expect(f.placement.snapshot().error).toContain(error.stack);
      f.readiness.ready = true;
      f.placement.update();
      expect(f.placement.isPending()).toBe(true);
      expect(f.pending).toEqual([true]);
      f.placement.retry();
      expect(f.retry).toHaveBeenCalledWith([1, 2, 3]);
      expect(f.flights).toHaveLength(2);
    });

    it('ignores invalid positions and does not expose mutable destination state', () => {
      const f = fixture();
      f.placement.request([NaN, 2, 3], 'server');
      expect(f.placed).toEqual([]);
      const target: Vec3 = [1, 2, 3];
      f.placement.request(target, 'debug');
      target[0] = 99;
      f.placement.snapshot().target![1] = 99;
      expect(f.placement.snapshot().target).toEqual([1, 2, 3]);
    });
  });

  describe('positive cases', () => {
    it('releases after actual dependencies and one stable frame without polling for an invented floor', async () => {
      const f = fixture();
      f.placement.request([1, 2, 100], 'server');
      f.readiness.ready = true;
      f.readiness.pendingObjectIds = [];
      f.flights[0].task.resolve();
      await Promise.resolve();
      f.placement.update();
      expect(f.placement.isPending()).toBe(true);
      f.placement.update();
      expect(f.placement.snapshot().state).toBe('ready');
      expect(f.pending).toEqual([true, false]);
      expect(f.placed).toEqual([[1, 2, 100]]);
      expect(f.settled).toEqual([[1, 2, 100]]);
      for (let i = 0; i < 100; i++) f.placement.update();
      expect(f.settled).toHaveLength(1);
    });

    it('notifies loading UI and permits a new life after cancellation', async () => {
      const f = fixture();
      const listener = vi.fn();
      const unsubscribe = f.placement.subscribe(listener);
      f.placement.request([1, 2, 3], 'server');
      f.placement.cancel();
      f.placement.request([4, 5, 6], 'spawn');
      expect(f.placement.snapshot().generation).toBe(2);
      expect(listener).toHaveBeenCalledTimes(3);
      unsubscribe();
      f.flights[1].task.resolve();
      await Promise.resolve();
      f.readiness.ready = true;
      f.placement.update();
      f.placement.update();
      expect(f.placement.isPending()).toBe(false);
      expect(listener).toHaveBeenCalledTimes(3);
    });
  });
});
