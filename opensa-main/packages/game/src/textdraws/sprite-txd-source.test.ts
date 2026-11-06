import { describe, expect, it, vi } from 'vitest';

const textures = vi.hoisted(() => ({
  parsed: [] as { mipmaps: unknown[]; name: string }[],
}));

vi.mock('../adapters/gta-sa-radar-assets', () => ({
  radarRaster: vi.fn((texture: { name: string }) =>
    texture.name === 'Broken' ? null : { height: 1, pixels: new Uint8ClampedArray([1, 2, 3, 4]), width: 1 },
  ),
}));

import { createFsSpriteTxdLoader, spriteTxdCandidates } from './sprite-txd-source';

const parseTxd = vi.fn((): { textures: never[] } => {
  if (textures.parsed.length === 0) throw new Error('Not a TXD');

  return { textures: textures.parsed as never[] };
});

const BYTES = new ArrayBuffer(8);

function fakeFs(names: string[]) {
  const ensure = vi.fn(() => Promise.resolve(undefined));
  const get = vi.fn((name: string) => (names.includes(name) ? BYTES : null));

  return { ensure, get, names };
}

describe('spriteTxdCandidates', () => {
  describe('positive cases', () => {
    it('searches models/txd, models, samp, then the root', () => {
      expect(spriteTxdCandidates('ld_pool')).toEqual([
        'models/txd/ld_pool.txd',
        'models/ld_pool.txd',
        'samp/ld_pool.txd',
        'ld_pool.txd',
      ]);
    });
  });
});

describe('createFsSpriteTxdLoader', () => {
  describe('negative cases', () => {
    it('returns null for a txd the catalogue does not have, without ensure or get', async () => {
      const fs = fakeFs(['models/txd/ld_pool.txd']);
      textures.parsed = [{ mipmaps: [], name: 'ball' }];

      expect(await createFsSpriteTxdLoader(fs, parseTxd)('nosuch')).toBeNull();
      expect(fs.ensure).not.toHaveBeenCalled();
      expect(fs.get).not.toHaveBeenCalled();
    });

    it('rejects when the file is not a TXD so the resolver can mark the txd failed', async () => {
      textures.parsed = [];
      const fs = fakeFs(['models/txd/ld_pool.txd']);

      await expect(createFsSpriteTxdLoader(fs, parseTxd)('ld_pool')).rejects.toThrow('Not a TXD');
    });

    it('returns null when the file vanished after ensure', async () => {
      const fs = { ...fakeFs(['models/txd/ld_pool.txd']), get: () => null };

      expect(await createFsSpriteTxdLoader(fs, parseTxd)('ld_pool')).toBeNull();
    });

    it('answers null for unknown or undecodable textures', async () => {
      textures.parsed = [
        { mipmaps: [], name: 'Ball' },
        { mipmaps: [], name: 'Broken' },
      ];
      const txd = await createFsSpriteTxdLoader(fakeFs(['models/txd/ld_pool.txd']), parseTxd)('ld_pool');

      expect(txd?.raster('nosuch')).toBeNull();
      expect(txd?.raster('broken')).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('makes the first existing candidate resident, parses it, and decodes textures case-insensitively', async () => {
      textures.parsed = [{ mipmaps: [], name: 'Ball' }];
      const fs = fakeFs(['models/hud.txd', 'models/txd/hud.txd', 'samp/hud.txd']);
      const txd = await createFsSpriteTxdLoader(fs, parseTxd)('hud');

      expect(fs.ensure).toHaveBeenCalledWith(['models/txd/hud.txd']);
      expect(txd?.raster('ball')).toEqual({ height: 1, pixels: new Uint8ClampedArray([1, 2, 3, 4]), width: 1 });
    });

    it('falls back to samp/ for the SA-MP dictionaries', async () => {
      textures.parsed = [{ mipmaps: [], name: 'x' }];
      const fs = fakeFs(['samp/sampicons.txd']);
      await createFsSpriteTxdLoader(fs, parseTxd)('sampicons');

      expect(fs.ensure).toHaveBeenCalledWith(['samp/sampicons.txd']);
    });
  });
});
