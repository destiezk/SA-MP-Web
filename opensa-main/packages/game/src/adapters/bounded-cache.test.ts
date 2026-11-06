import { describe, expect, it } from 'vitest';

import { BoundedCache } from './bounded-cache';

interface Entry {
  inScene: boolean;
  name: string;
}

interface Harness {
  cache: BoundedCache<Entry>;
  evicted: string[];
  /** Runs every scheduled release tick (each releases at most `disposalsPerTick` values). */
  ticks: () => number;
}

function entry(name: string, inScene = false): Entry {
  return { inScene, name };
}

function harness(
  limit: number,
  options: { disposalsPerTick?: number; graceMs?: number; now?: () => number } = {},
): Harness {
  const evicted: string[] = [];
  const queue: (() => void)[] = [];
  const cache = new BoundedCache<Entry>({
    evictable: (value) => !value.inScene,
    limit,
    onEvict: (value) => evicted.push(value.name),
    schedule: (run) => queue.push(run),
    ...options,
  });

  return {
    cache,
    evicted,
    ticks: (): number => {
      let ran = 0;
      while (queue.length > 0) {
        queue.shift()!();
        ran++;
      }

      return ran;
    },
  };
}

describe('BoundedCache', () => {
  describe('negative cases', () => {
    it('never drops an entry that is not evictable, however many others arrive', () => {
      const { cache, evicted, ticks } = harness(2);
      cache.set('live', entry('live', true));
      for (let index = 0; index < 50; index++) cache.set(`gone${index}`, entry(`gone${index}`));
      ticks();

      expect(cache.get('live')?.name).toBe('live');
      expect(evicted).not.toContain('live');
      expect(cache.stats().evictable).toBe(2);
      expect(cache.size).toBe(3);
    });

    it('does not count in-scene entries against the limit', () => {
      const { cache, evicted, ticks } = harness(1);
      for (let index = 0; index < 20; index++) cache.set(`live${index}`, entry(`live${index}`, true));
      ticks();

      expect(evicted).toEqual([]);
      expect(cache.size).toBe(20);
    });

    it('does not drop an entry used within the grace period, even when over the limit', () => {
      let now = 0;
      const { cache, evicted, ticks } = harness(1, { graceMs: 1000, now: () => now });
      cache.set('a', entry('a'));
      cache.set('b', entry('b'));
      cache.set('c', entry('c'));
      ticks();

      expect(evicted).toEqual([]);
      expect(cache.size).toBe(3);

      now = 5000;
      cache.set('d', entry('d'));
      ticks();
      expect(evicted).toEqual(['a', 'b', 'c']);
      expect(cache.get('d')?.name).toBe('d');
    });

    it('does not evict the entry that was just read: a read refreshes recency', () => {
      const { cache, evicted, ticks } = harness(2);
      cache.set('a', entry('a'));
      cache.set('b', entry('b'));
      cache.get('a');
      cache.set('c', entry('c'));
      ticks();

      expect(evicted).toEqual(['b']);
      expect(cache.get('a')?.name).toBe('a');
      expect(cache.get('b')).toBeUndefined();
    });

    it('does not evict an entry that just LEFT the scene: touch refreshes recency (the oldest-loaded one goes first)', () => {
      const { cache, evicted, ticks } = harness(2);
      const longResident = entry('longResident', true);
      cache.set('longResident', longResident); // loaded first, sat in the scene for minutes
      cache.set('b', entry('b'));
      cache.set('c', entry('c'));
      longResident.inScene = false; // streamed out
      cache.touch(longResident);
      cache.set('d', entry('d'));
      ticks();

      expect(evicted).toEqual(['b', 'c']);
      expect(cache.get('longResident')).toBe(longResident);
    });

    it('does not let a touch of an unknown, replaced or evicted value change anything', () => {
      const { cache, evicted, ticks } = harness(2);
      const stranger = entry('stranger');
      const replaced = entry('replaced');
      cache.set('k', replaced);
      cache.set('k', entry('k2'));
      cache.set('b', entry('b'));
      cache.touch(stranger);
      cache.touch(replaced); // the key now holds another value: this must not refresh it
      cache.set('c', entry('c'));
      ticks();

      expect(evicted).toEqual(['k2']);
      expect(cache.get('k')).toBeUndefined();
    });

    it('does not release a touched entry within the grace period that starts at the touch', () => {
      let now = 0;
      const { cache, evicted, ticks } = harness(1, { graceMs: 1000, now: () => now });
      const a = entry('a');
      cache.set('a', a);
      cache.set('b', entry('b'));
      now = 5000;
      cache.touch(a); // just left the scene
      cache.set('c', entry('c'));
      ticks();

      expect(evicted).toEqual(['b']);
      expect(cache.get('a')).toBe(a);
    });

    it('does not call onEvict for clear(), nor for a value replaced under the same key', () => {
      const { cache, evicted, ticks } = harness(5);
      cache.set('a', entry('a'));
      cache.set('a', entry('a2'));
      cache.clear();
      ticks();

      expect(evicted).toEqual([]);
      expect(cache.size).toBe(0);
    });

    it('does not become unbounded when every entry is protected: it holds them and evicts as soon as they are released', () => {
      const { cache, evicted, ticks } = harness(1);
      const live = [entry('a', true), entry('b', true), entry('c', true)];
      live.forEach((value) => cache.set(value.name, value));
      expect(evicted).toEqual([]);

      live.forEach((value) => (value.inScene = false));
      cache.set('d', entry('d'));
      ticks();

      expect(evicted).toEqual(['a', 'b', 'c']);
      expect(cache.stats().evictable).toBe(1);
    });

    it('clamps a zero or negative limit to one retained entry', () => {
      const { cache } = harness(0);
      cache.set('a', entry('a'));
      cache.set('b', entry('b'));

      expect(cache.size).toBe(1);
      expect(cache.get('b')?.name).toBe('b');
    });

    it('does not release a dropped value inside the call that dropped it, and never hands it out again', () => {
      const { cache, evicted, ticks } = harness(1);
      cache.set('a', entry('a'));
      cache.set('b', entry('b'));

      expect(cache.get('a')).toBeUndefined();
      expect(evicted).toEqual([]);
      expect(cache.stats().pendingReleases).toBe(1);
      ticks();
      expect(evicted).toEqual(['a']);
      expect(cache.stats().pendingReleases).toBe(0);
    });

    it('does not release more than disposalsPerTick values in one tick (a burst is spread), each exactly once and in eviction order', () => {
      const { cache, evicted } = harness(1, { disposalsPerTick: 3 });
      const queue: (() => void)[] = [];
      const spread = new BoundedCache<Entry>({
        disposalsPerTick: 3,
        limit: 1,
        onEvict: (value) => evicted.push(value.name),
        schedule: (run) => queue.push(run),
      });
      for (let index = 0; index < 11; index++) spread.set(`k${index}`, entry(`k${index}`));
      void cache;

      expect(evicted).toEqual([]);
      const perTick: number[] = [];
      while (queue.length > 0) {
        const before = evicted.length;
        queue.shift()!();
        perTick.push(evicted.length - before);
      }

      expect(perTick).toEqual([3, 3, 3, 1]);
      expect(evicted).toEqual(Array.from({ length: 10 }, (_, index) => `k${index}`));
    });
  });

  describe('positive cases', () => {
    it('keeps the newest `limit` evictable entries and drops the oldest first', () => {
      const { cache, evicted, ticks } = harness(3);
      for (const name of ['a', 'b', 'c', 'd', 'e']) cache.set(name, entry(name));
      ticks();

      expect(evicted).toEqual(['a', 'b']);
      expect(['a', 'b', 'c', 'd', 'e'].map((name) => cache.get(name)?.name)).toEqual([
        undefined,
        undefined,
        'c',
        'd',
        'e',
      ]);
    });

    it('drain() releases everything pending at once', () => {
      const { cache, evicted } = harness(1, { disposalsPerTick: 1 });
      for (const name of ['a', 'b', 'c', 'd']) cache.set(name, entry(name));
      cache.drain();

      expect(evicted).toEqual(['a', 'b', 'c']);
      expect(cache.stats().pendingReleases).toBe(0);
    });

    it('reports size, evictable count, peak, pending and evictions', () => {
      const { cache } = harness(2);
      cache.set('live', entry('live', true));
      for (const name of ['a', 'b', 'c']) cache.set(name, entry(name));

      expect(cache.stats()).toEqual({ evictable: 2, evictions: 1, limit: 2, peakSize: 4, pendingReleases: 1, size: 3 });
    });

    it('values() lists the cached values oldest first', () => {
      const { cache } = harness(5);
      cache.set('a', entry('a'));
      cache.set('b', entry('b'));
      cache.get('a');

      expect([...cache.values()].map((value) => value.name)).toEqual(['b', 'a']);
    });

    it('works without an evictable predicate or onEvict (every entry may go)', () => {
      const cache = new BoundedCache<{ n: number }>({ limit: 2, schedule: () => undefined });
      for (let index = 0; index < 10; index++) cache.set(`k${index}`, { n: index });

      expect([...cache.values()].map((value) => value.n)).toEqual([8, 9]);
      expect(cache.stats().evictions).toBe(8);
    });
  });
});
