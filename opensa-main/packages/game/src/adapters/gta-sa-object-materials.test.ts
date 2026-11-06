import type { AssetFileSystem } from '@opensa/renderware';

import { Texture } from 'three';
import { describe, expect, it, vi } from 'vitest';

import { createObjectMaterialTextureLoader } from './gta-sa-object-materials';

const codecs = vi.hoisted(() => ({ build: vi.fn(), parse: vi.fn() }));
vi.mock('@opensa/renderware', () => ({ buildTextureMap: codecs.build, parseTxd: codecs.parse }));
function fs(get: (name: string) => ArrayBuffer | null): AssetFileSystem {
  return { get } as unknown as AssetFileSystem;
}

describe('createObjectMaterialTextureLoader', () => {
  describe('negative cases', () => {
    it('fails softly for missing dictionaries and caches the miss', async () => {
      const get = vi.fn(() => null);
      const load = createObjectMaterialTextureLoader(fs(get));
      expect(await load('missing', 'a')).toBeNull();
      expect(await load('missing', 'b')).toBeNull();
      expect(get).toHaveBeenCalledTimes(3);
    });
    it('fails softly for malformed dictionaries and none texture requests', async () => {
      codecs.parse.mockImplementationOnce(() => {
        throw new Error('bad txd');
      });
      const get = vi.fn(() => new ArrayBuffer(4));
      const load = createObjectMaterialTextureLoader(fs(get));
      expect(await load('broken', 'a')).toBeNull();
      expect(await load('none', 'a')).toBeNull();
      expect(await load('valid', 'none')).toBeNull();
      expect(get).toHaveBeenCalledOnce();
    });
  });
  describe('positive cases', () => {
    it('resolves addon-only material dictionaries without overriding native names', async () => {
      codecs.parse.mockReturnValue({ textures: [] });
      const texture = new Texture();
      codecs.build.mockReturnValue(new Map([['wall', texture]]));
      const get = vi.fn((name: string) =>
        name === 'samp/all_walls.txd' || name === 'native.txd' ? new ArrayBuffer(4) : null,
      );
      const load = createObjectMaterialTextureLoader(fs(get));
      expect(await load('all_walls', 'wall')).toBe(texture);
      expect(get.mock.calls.map(([name]) => name)).toEqual([
        'all_walls.txd',
        'models/all_walls.txd',
        'samp/all_walls.txd',
      ]);
      get.mockClear();
      expect(await load('native', 'wall')).toBe(texture);
      expect(get.mock.calls.map(([name]) => name)).toEqual(['native.txd']);
    });

    it('deduplicates dictionaries across case-normalized slots and returns borrowed texture identity', async () => {
      const texture = new Texture();
      const other = new Texture();
      codecs.parse.mockReturnValue({ textures: [] });
      codecs.build.mockReturnValue(
        new Map([
          ['Brick', texture],
          ['wall', other],
        ]),
      );
      const get = vi.fn(() => new ArrayBuffer(4));
      const load = createObjectMaterialTextureLoader(fs(get));
      expect(await Promise.all([load('Walls.TXD', 'BRICK'), load('walls', 'wall')])).toEqual([texture, other]);
      expect(get).toHaveBeenCalledOnce();
      expect(get).toHaveBeenCalledWith('walls.txd');
      expect(await load('walls', 'absent')).toBeNull();
      expect(get).toHaveBeenCalledOnce();
    });
  });
});
