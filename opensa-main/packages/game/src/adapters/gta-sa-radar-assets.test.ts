import type * as Renderware from '@opensa/renderware';
import type { AssetFileSystem, RWTexture } from '@opensa/renderware';
import type { Mock } from 'vitest';

import { parseTxd } from '@opensa/renderware';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GtaSaRadarAssets, parseWeaponModels, radarRaster } from './gta-sa-radar-assets';

vi.mock('@opensa/renderware', async (importActual) => ({
  ...(await importActual<typeof Renderware>()),
  parseTxd: vi.fn(),
}));

function source(
  files: Record<string, ArrayBuffer> = {},
  texts: Record<string, string> = {},
): AssetFileSystem & { read: Mock<(name: string) => ArrayBuffer | null> } {
  const read = vi.fn((name: string): ArrayBuffer | null => files[name] ?? null);

  return {
    get: read,
    getText: (name: string) => texts[name] ?? null,
    has: (name: string) => name in files,
    names: Object.keys(files),
    read,
  };
}

function texture(overrides: Partial<RWTexture> = {}): RWTexture {
  return {
    format: 'rgba8888',
    hasAlpha: true,
    height: 1,
    maskName: '',
    mipmaps: [{ data: new Uint8Array([1, 2, 3, 255]), height: 1, width: 1 }],
    name: 'radar00',
    width: 1,
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(parseTxd).mockReset();
  vi.mocked(parseTxd).mockReturnValue({ textures: [texture()] });
});

describe('radarRaster', () => {
  describe('negative cases', () => {
    it('rejects missing and truncated mip data', () => {
      expect(radarRaster(texture({ mipmaps: [] }))).toBeNull();
      expect(radarRaster(texture({ mipmaps: [{ data: new Uint8Array(3), height: 1, width: 1 }] }))).toBeNull();
      expect(
        radarRaster(texture({ format: 'dxt1', mipmaps: [{ data: new Uint8Array(7), height: 1, width: 1 }] })),
      ).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('copies RGBA base mip data with no vertical flip', () => {
      const tex = texture({
        height: 2,
        mipmaps: [{ data: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]), height: 2, width: 1 }],
      });
      const raster = radarRaster(tex)!;
      expect([...raster.pixels]).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
      expect(raster.pixels.buffer).not.toBe(tex.mipmaps[0].data.buffer);
    });

    it('decodes DXT1 transparent index and DXT3 explicit alpha using the shared decoder', () => {
      const dxt1 = new Uint8Array([0, 0, 255, 255, 255, 255, 255, 255]);
      expect(
        radarRaster(texture({ format: 'dxt1', mipmaps: [{ data: dxt1, height: 4, width: 4 }] }))!.pixels.every(
          (v) => v === 0,
        ),
      ).toBe(true);
      const dxt3 = new Uint8Array([0x21, 0x43, 0, 0, 0, 0, 0, 0, 0, 248, 0, 0, 0, 0, 0, 0]);
      const raster = radarRaster(texture({ format: 'dxt3', mipmaps: [{ data: dxt3, height: 4, width: 4 }] }))!;
      expect([...raster.pixels.slice(0, 16)]).toEqual([255, 0, 0, 17, 255, 0, 0, 34, 255, 0, 0, 51, 255, 0, 0, 68]);
    });
  });
});

describe('GtaSaRadarAssets', () => {
  describe('negative cases', () => {
    it('rejects invalid tile/weapon ids without reading files', async () => {
      const fs = source();
      const assets = new GtaSaRadarAssets(fs);
      for (const id of [-1, 144, 1.5, NaN]) expect(await assets.loadRadarTile(id)).toBeNull();
      expect(await assets.loadWeaponIcon(99)).toBeNull();
      expect(fs.read).not.toHaveBeenCalled();
    });

    it('caches missing and corrupt dictionaries without retry storms', async () => {
      const fs = source({ 'radar01.txd': new ArrayBuffer(1) });
      const assets = new GtaSaRadarAssets(fs);
      vi.mocked(parseTxd).mockImplementation(() => {
        throw new Error('corrupt');
      });
      expect(await assets.loadRadarTile(0)).toBeNull();
      expect(await assets.loadRadarTile(0)).toBeNull();
      expect(await assets.loadRadarTile(1)).toBeNull();
      expect(await assets.loadRadarTile(1)).toBeNull();
      expect(fs.read).toHaveBeenCalledTimes(2);
      expect(parseTxd).toHaveBeenCalledTimes(1);
      expect((await assets.loadHudTextures()).size).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('deduplicates concurrent tile requests and returns shared immutable-by-contract rasters', async () => {
      const fs = source({ 'radar00.txd': new ArrayBuffer(1) });
      const assets = new GtaSaRadarAssets(fs);
      const [first, second] = await Promise.all([assets.loadRadarTile(0), assets.loadRadarTile(0)]);
      expect(first).not.toBeNull();
      expect(first).toBe(second);
      expect(fs.read).toHaveBeenCalledTimes(1);
      expect(parseTxd).toHaveBeenCalledTimes(1);
    });

    it('prefers loose HUD, lowercases sprite names, resolves weapon TXD and exact model icon', async () => {
      const fs = source(
        { 'models/hud.txd': new ArrayBuffer(1), 'shotgspa.txd': new ArrayBuffer(2) },
        { 'data/default.ide': 'weap\n351, shotgspa, shotgspa, buddy, 1, 50, 0\nend' },
      );
      vi.mocked(parseTxd).mockImplementation((buffer) => ({
        textures: buffer.byteLength === 1 ? [texture({ name: 'FIST' })] : [texture({ name: 'shotgspaICON' })],
      }));
      const assets = new GtaSaRadarAssets(fs);
      expect((await assets.loadHudTextures()).has('fist')).toBe(true);
      expect(await assets.loadWeaponIcon(0)).not.toBeNull();
      expect(await assets.loadWeaponIcon(27)).not.toBeNull();
      expect(await assets.loadWeaponIcon(22)).toBeNull();
      expect(fs.read).toHaveBeenCalledTimes(2);
    });
  });
});

describe('parseWeaponModels', () => {
  describe('negative cases', () => {
    it('ignores unrelated sections, comments and malformed rows', () => {
      expect([...parseWeaponModels('objs\n351, incorrect, wrong\nend\nweap\n# comment\nword, bad, bad\nend')]).toEqual(
        [],
      );
    });
  });

  describe('positive cases', () => {
    it('uses model and TXD columns from the native weapon section', () => {
      expect(
        parseWeaponModels('weap\r\n351, SHOTGSPA, SPAS_TEXTURE, buddy, 1, 50, 0 # comment\r\nend').get(351),
      ).toEqual({ model: 'shotgspa', txd: 'spas_texture' });
    });
  });
});
