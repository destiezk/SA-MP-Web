import { describe, expect, it } from 'vitest';

import { ByteLru } from './byte-lru';

const sized = (budget: number): ByteLru<number> => new ByteLru<number>(budget, (value) => value);

describe('ByteLru', () => {
  describe('negative cases', () => {
    it('never holds more bytes than the budget once more than one entry is cached', () => {
      const cache = sized(100);
      for (let index = 0; index < 50; index++) cache.set(`k${index}`, 30);

      expect(cache.stats().bytes).toBeLessThanOrEqual(100);
      expect(cache.stats().entries).toBe(3);
      expect(cache.stats().evictions).toBe(47);
    });

    it('does not drop the newest entry even when it alone exceeds the budget', () => {
      const cache = sized(10);
      cache.set('big', 500);

      expect(cache.get('big')).toBe(500);
      expect(cache.stats()).toMatchObject({ bytes: 500, entries: 1, evictions: 0 });
    });

    it('does not count zero-byte entries against the budget and never evicts them for it', () => {
      const cache = sized(10);
      for (let index = 0; index < 20; index++) cache.set(`absent${index}`, 0);
      cache.set('a', 8);
      cache.set('b', 8);

      expect(cache.stats().entries).toBe(21);
      expect(cache.get('absent0')).toBe(0);
      expect(cache.get('a')).toBeUndefined();
      expect(cache.get('b')).toBe(8);
    });

    it('does not evict an entry that was just read', () => {
      const cache = sized(60);
      cache.set('a', 30);
      cache.set('b', 30);
      cache.get('a');
      cache.set('c', 30);

      expect(cache.get('a')).toBe(30);
      expect(cache.get('b')).toBeUndefined();
    });

    it('does not double count a key that is replaced', () => {
      const cache = sized(100);
      cache.set('a', 40);
      cache.set('a', 10);

      expect(cache.stats()).toMatchObject({ bytes: 10, entries: 1 });
    });

    it('reports a miss for an unknown key and a hit only for a cached one', () => {
      const cache = sized(100);
      cache.get('nope');
      cache.set('a', 1);
      cache.get('a');

      expect(cache.stats()).toMatchObject({ hits: 1, misses: 1 });
    });
  });

  describe('positive cases', () => {
    it('evicts oldest first', () => {
      const cache = sized(90);
      for (const key of ['a', 'b', 'c', 'd']) cache.set(key, 30);

      expect(['a', 'b', 'c', 'd'].map((key) => cache.get(key))).toEqual([undefined, 30, 30, 30]);
    });

    it('resize drops what no longer fits and keeps the newest', () => {
      const cache = sized(1000);
      for (const key of ['a', 'b', 'c']) cache.set(key, 100);
      cache.resize(150);

      expect(cache.stats()).toMatchObject({ budgetBytes: 150, bytes: 100, entries: 1 });
      expect(cache.get('c')).toBe(100);
    });
  });
});
