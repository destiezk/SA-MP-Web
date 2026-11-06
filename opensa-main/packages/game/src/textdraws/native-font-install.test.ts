import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// eslint-disable-next-line no-restricted-imports -- test-only read of the user's install; no adapter exports parseTxd
import { parseTxd } from '../../../renderware/src/parsers/binary/txd';
import { radarRaster } from '../adapters/gta-sa-radar-assets';
import { nativeTextWidth } from './font-metrics';
import {
  createNativeFont,
  encodeChar,
  EXTENDED_CYRILLIC,
  glyphSlotOfByte,
  measureNativeText,
  type NativeAtlas,
  parseFontsDat,
  plainRuns,
  renderNativeText,
} from './native-font';

/** Real files of the user's install (read-only); skipped when the install is not next to the repo. */
const INSTALL = join(process.cwd(), '..', 'GTA San Andreas');
const haveInstall = existsSync(join(INSTALL, 'models', 'fonts.txd')) && existsSync(join(INSTALL, 'data', 'fonts.dat'));

function inkOfSlot(atlas: NativeAtlas, slot: number): number {
  const cellW = atlas.width / 16;
  const cellH = atlas.width / 12.8;
  let ink = 0;
  for (
    let y = Math.round(Math.floor(slot / 16) * cellH);
    y < Math.min(atlas.height, Math.round((Math.floor(slot / 16) + 1) * cellH));
    y++
  ) {
    for (let x = Math.round((slot % 16) * cellW); x < Math.round(((slot % 16) + 1) * cellW); x++) {
      ink += (atlas.pixels[(y * atlas.width + x) * 4 + 3] ?? 0) > 128 ? 1 : 0;
    }
  }

  return ink;
}

function load(): { atlases: Map<string, NativeAtlas>; dat: ReturnType<typeof parseFontsDat> } {
  const bytes = readFileSync(join(INSTALL, 'models', 'fonts.txd'));
  const txd = parseTxd(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const atlases = new Map<string, NativeAtlas>();
  for (const texture of txd.textures) {
    const raster = radarRaster(texture);
    if (raster !== null) {
      atlases.set(texture.name, raster);
    }
  }

  return { atlases, dat: parseFontsDat(readFileSync(join(INSTALL, 'data', 'fonts.dat'), 'latin1')) };
}

describe.skipIf(!haveInstall)('native fonts (install files)', () => {
  const { atlases, dat } = haveInstall ? load() : { atlases: new Map<string, NativeAtlas>(), dat: { tables: [] } };

  describe('negative cases', () => {
    it('has no atlas other than font1/font2, and accented Latin is only approximated (Cyrillic took its slots)', () => {
      expect([...atlases.keys()].sort()).toEqual(['font1', 'font2']);
      expect(encodeChar('À')?.byte).toBe(0x41); // approximated by its base letter
    });
  });

  describe('positive cases', () => {
    it('decodes both atlases at the sizes the cell geometry assumes', () => {
      expect([atlases.get('font1')?.width, atlases.get('font1')?.height]).toEqual([512, 512]);
      expect([atlases.get('font2')?.width, atlases.get('font2')?.height]).toEqual([1024, 1024]);
    });

    it('draws A-Z/a-z/0-9 and every appended Cyrillic letter from a non-empty cell, in all four styles', () => {
      const texts = `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789${EXTENDED_CYRILLIC}`;
      for (const style of [0, 1, 2, 3]) {
        const font = createNativeFont(style, { dat, textures: (name) => atlases.get(name) ?? null });
        expect(font).not.toBeNull();
        for (const char of texts) {
          const byte = encodeChar(char)?.byte ?? 0;
          const slot = glyphSlotOfByte(byte, font?.setup.subFont ?? 0);
          expect(slot, `${char} in style ${style}`).not.toBeNull();
          expect(
            inkOfSlot(font?.atlas as NativeAtlas, slot ?? 0),
            `${char} slot ${slot} style ${style}`,
          ).toBeGreaterThan(20);
        }
      }
    });

    it('measures like font-metrics for ASCII in the plain fonts (same FONTS.DAT rules)', () => {
      for (const style of [0, 1]) {
        const font = createNativeFont(style, { advance: 'dat', dat, textures: (name) => atlases.get(name) ?? null });
        const text = 'Los Santos, 0123456789 AaBbZz!?-+';
        const expected = nativeTextWidth([{ color: null, kind: 'text', text }], style, 0.5, true, 0);
        expect(measureNativeText(font as NonNullable<typeof font>, plainRuns(text), { scaleX: 0.5 })).toBeCloseTo(
          expected,
          6,
        );
      }
    });

    it('gives Menu/Pricedown digits their real width (FONTS.DAT slots 144-153), unlike a negative slot', () => {
      for (const style of [2, 3]) {
        const font = createNativeFont(style, { advance: 'dat', dat, textures: (name) => atlases.get(name) ?? null });
        expect(measureNativeText(font as NonNullable<typeof font>, plainRuns('0'), { scaleX: 1 })).toBeGreaterThan(10);
      }
    });

    it('renders a visible string for every style', () => {
      for (const style of [0, 1, 2, 3]) {
        const font = createNativeFont(style, { dat, textures: (name) => atlases.get(name) ?? null }) as NonNullable<
          ReturnType<typeof createNativeFont>
        >;
        const bitmap = renderNativeText(font, plainRuns('Hello, Привет'), { scaleX: 0.5, scaleY: 0.6, style });
        let opaque = 0;
        for (let i = 3; i < bitmap.data.length; i += 4) {
          opaque += (bitmap.data[i] ?? 0) > 128 ? 1 : 0;
        }
        expect(opaque).toBeGreaterThan(200);
      }
    });
  });
});
