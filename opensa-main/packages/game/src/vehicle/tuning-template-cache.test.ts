/* eslint-disable camelcase, @typescript-eslint/require-await -- fake async loaders; `ug_*` are the car DFF frame names */
import { Group, type Object3D } from 'three';
import { describe, expect, it, vi } from 'vitest';

import { TuningTemplateCache } from './tuning-template-cache';

describe('TuningTemplateCache', () => {
  describe('negative cases', () => {
    it('returns null for a failed load and does not retry during the cooldown', async () => {
      let now = 0;
      const load = vi.fn<(id: number) => Promise<Object3D>>().mockRejectedValue(new Error('missing'));
      const cache = new TuningTemplateCache(load, 8, () => now);

      expect(await cache.get(1008)).toBeNull();
      expect(await cache.get(1008)).toBeNull();
      now = 29_999;
      expect(await cache.get(1008)).toBeNull();

      expect(load).toHaveBeenCalledTimes(1);
    });

    it('retries a failed load after the cooldown', async () => {
      let now = 0;
      const template = new Group();
      const load = vi
        .fn<(id: number) => Promise<Object3D>>()
        .mockRejectedValueOnce(new Error('network'))
        .mockResolvedValueOnce(template);
      const cache = new TuningTemplateCache(load, 8, () => now);

      expect(await cache.get(1008)).toBeNull();
      now = 30_001;

      expect(await cache.get(1008)).toBe(template);
      expect(load).toHaveBeenCalledTimes(2);
    });

    it('never holds more entries than the limit and evicts the least recently used', async () => {
      const load = vi.fn(async () => new Group());
      const cache = new TuningTemplateCache(load, 3);

      for (const id of [1000, 1001, 1002]) await cache.get(id);
      await cache.get(1000); // touch: 1001 is now the oldest
      await cache.get(1003);

      expect(cache.size).toBe(3);
      load.mockClear();
      await cache.get(1000);
      await cache.get(1002);
      expect(load).not.toHaveBeenCalled();
      await cache.get(1001);
      expect(load).toHaveBeenCalledTimes(1);
    });
  });

  describe('positive cases', () => {
    it('shares one load between concurrent requests and one template between callers', async () => {
      const template = new Group();
      const load = vi.fn(async () => template);
      const cache = new TuningTemplateCache(load);

      const [a, b] = await Promise.all([cache.get(1008), cache.get(1008)]);

      expect(a).toBe(template);
      expect(b).toBe(template);
      expect(load).toHaveBeenCalledTimes(1);
    });
  });
});
