import { describe, expect, it, vi } from 'vitest';

import { ensureAvailableAssets, textureAssetNames } from './gta-sa-demand-assets';

describe('demand asset dependencies', () => {
  describe('negative cases', () => {
    it('does not request absent optional files or invent aliases', async () => {
      const ensure = vi.fn().mockResolvedValue(undefined);
      await ensureAvailableAssets({ ensure, names: ['models/vehicle.txd'] }, ['vehicle.txd']);
      expect(ensure).toHaveBeenCalledWith([]);
    });

    it('propagates transfer failures instead of caching an empty model', async () => {
      const ensure = vi.fn().mockRejectedValue(new Error('offline'));
      await expect(ensureAvailableAssets({ ensure, names: ['mesa.dff'] }, ['mesa.dff'])).rejects.toThrow('offline');
    });

    it('terminates cyclic texture inheritance', () => {
      expect(
        textureAssetNames(
          'child',
          new Map([
            ['child', 'parent'],
            ['parent', 'child'],
          ]),
        ),
      ).toEqual(['child.txd', 'parent.txd']);
    });
  });

  describe('positive cases', () => {
    it('normalizes and deduplicates requested resident dependencies', async () => {
      const ensure = vi.fn().mockResolvedValue(undefined);
      await ensureAvailableAssets({ ensure, names: ['mesa.dff', 'mesa.txd'] }, ['MESA.DFF', 'mesa.dff', 'mesa.txd']);
      expect(ensure).toHaveBeenCalledWith(['mesa.dff', 'mesa.txd']);
    });

    it('retains compatibility with fully resident file systems', async () => {
      await expect(ensureAvailableAssets({ names: [] }, ['mesa.dff'])).resolves.toBeUndefined();
    });

    it('includes every texture ancestor', () => {
      expect(
        textureAssetNames(
          'child',
          new Map([
            ['child', 'parent'],
            ['parent', 'root'],
          ]),
        ),
      ).toEqual(['child.txd', 'parent.txd', 'root.txd']);
    });
  });
});
