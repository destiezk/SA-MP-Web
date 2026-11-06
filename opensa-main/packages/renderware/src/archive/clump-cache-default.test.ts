import { describe, expect, it } from 'vitest';

import { assetCacheStats, DEFAULT_CLUMP_CACHE_BYTES } from './asset-cache';

describe('clump cache default budget', () => {
  describe('negative cases', () => {
    it('is bounded out of the box: the budget is finite and 128 MiB, not unlimited', () => {
      const { budgetBytes } = assetCacheStats().clump;

      expect(Number.isFinite(budgetBytes)).toBe(true);
      expect(budgetBytes).toBe(128 * 1024 * 1024);
    });
  });

  describe('positive cases', () => {
    it('starts empty and uses the exported default', () => {
      expect(assetCacheStats().clump).toMatchObject({ budgetBytes: DEFAULT_CLUMP_CACHE_BYTES, bytes: 0, entries: 0 });
    });
  });
});
