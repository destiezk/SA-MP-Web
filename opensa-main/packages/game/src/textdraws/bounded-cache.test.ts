import { describe, expect, it } from 'vitest';

import { BoundedCache } from './bounded-cache';

describe('BoundedCache', () => {
  describe('negative cases', () => {
    it('does not store an entry heavier than the whole weight cap, and keeps the others', () => {
      const cache = new BoundedCache<string>({ maxEntries: 10, maxWeight: 10 });
      cache.set('keep', 'a', 5);

      expect(cache.set('huge', 'b', 11)).toBe(false);
      expect(cache.has('huge')).toBe(false);
      expect(cache.get('keep')).toBe('a');
    });

    it('rejects NaN weights instead of corrupting the total', () => {
      const cache = new BoundedCache<string>({ maxEntries: 10, maxWeight: 10 });

      expect(cache.set('nan', 'a', Number.NaN)).toBe(false);
      expect(cache.weight).toBe(0);
    });

    it('stays within both caps under a flood of distinct keys', () => {
      const cache = new BoundedCache<number>({ maxEntries: 8, maxWeight: 100 });
      for (let i = 0; i < 10_000; i += 1) {
        cache.set(`k${i}`, i, 7);
      }

      expect(cache.size).toBeLessThanOrEqual(8);
      expect(cache.weight).toBeLessThanOrEqual(100);
      expect(cache.has('k9999')).toBe(true);
      expect(cache.has('k0')).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('evicts the least recently used entry first (get refreshes)', () => {
      const cache = new BoundedCache<number>({ maxEntries: 2, maxWeight: 100 });
      cache.set('a', 1);
      cache.set('b', 2);
      cache.get('a');
      cache.set('c', 3);

      expect([cache.has('a'), cache.has('b'), cache.has('c')]).toEqual([true, false, true]);
    });

    it('evicts by weight and reports every departure through onEvict', () => {
      const gone: string[] = [];
      const cache = new BoundedCache<string>({ maxEntries: 10, maxWeight: 10, onEvict: (key) => gone.push(key) });
      cache.set('a', 'x', 6);
      cache.set('b', 'y', 6);
      cache.set('b', 'z', 2);
      cache.clear();

      expect(gone).toEqual(['a', 'b', 'b']);
      expect(cache.size).toBe(0);
      expect(cache.weight).toBe(0);
    });
  });
});
