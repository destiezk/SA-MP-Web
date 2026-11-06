import { describe, expect, it } from 'vitest';

import type { FontsDat, NativeAtlas, NativeFont, NativeRun } from './native-font';

import {
  createNativeFont,
  drawNativeBitmap,
  encodeChar,
  EXTENDED_CYRILLIC,
  findSubFontCharacter,
  fontSetupOf,
  glyphSlotOfByte,
  layoutNativeText,
  measureInkAdvances,
  measureNativeText,
  nativeCanDraw,
  parseFontsDat,
  plainRuns,
  renderNativeText,
  widthSlotOfByte,
} from './native-font';

/** A 512 px atlas (cell 32 x 40) with solid opaque blocks in the listed slots (x from the cell's left, `inkW` wide). */
function atlasWith(slots: Record<number, number>, size = 512): NativeAtlas {
  const pixels = new Uint8ClampedArray(size * size * 4);
  const cellW = size / 16;
  const cellH = size / 12.8;
  for (const [slotText, inkW] of Object.entries(slots)) {
    const slot = Number(slotText);
    const x0 = (slot % 16) * cellW;
    const y0 = Math.floor(slot / 16) * cellH;
    for (let y = y0; y < Math.min(size, y0 + cellH); y++) {
      for (let x = x0; x < x0 + inkW; x++) {
        pixels.set([255, 255, 255, 255], (y * size + x) * 4);
      }
    }
  }

  return { height: size, pixels, width: size };
}

function datWith(props: Record<number, number>, unprop = 20, spaceChar = 9): FontsDat {
  const prop = Array.from({ length: 208 }, (_, slot) => props[slot] ?? 10);
  const table = { prop, spaceChar, unprop };

  return { tables: [table, table] };
}

const A = 0x41 - 0x20; // slot of 'A' in a plain font
const B = 0x42 - 0x20;

/** SUBTITLES (style 1, plain font1 atlas): A 16 units wide, B 8; 'A' ink 16 of 32 px wide. */
function subtitlesFont(extra: Record<number, number> = {}, ink: Record<number, number> = {}): NativeFont {
  const font = createNativeFont(1, {
    advance: 'dat',
    dat: datWith({ [A]: 16, [B]: 8, ...extra }),
    textures: () => atlasWith({ [A]: 16, [B]: 8, ...ink }),
  });
  if (font === null) {
    throw new Error('test font');
  }

  return font;
}

const pixelAt = (bitmap: { data: Uint8ClampedArray; width: number }, x: number, y: number): number[] =>
  Array.from(bitmap.data.slice((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 4));

describe('parseFontsDat', () => {
  describe('negative cases', () => {
    it('rejects a file without any font table', () => {
      expect(() => parseFontsDat('# nothing\n[TOTAL_FONTS]\n2\n')).toThrow(/expected 2 fonts, found 0/);
    });

    it('rejects a table with the wrong number of proportional values', () => {
      const text =
        '[TOTAL_FONTS]\n1\n[FONT_ID]\n0\n[PROP]\n1 2 3 4 5 6 7 8\n[UNPROP]\n5\n[REPLACEMENT_SPACE_CHAR]\n10\n';
      expect(() => parseFontsDat(text)).toThrow(/incomplete \(8 props\)/);
    });

    it('rejects a table missing its unproportional or space value', () => {
      const rows = Array.from({ length: 26 }, () => '1 2 3 4 5 6 7 8').join('\n');
      expect(() => parseFontsDat(`[FONT_ID]\n0\n[PROP]\n${rows}\n[UNPROP]\n5\n`)).toThrow(/incomplete/);
    });

    it('rejects a declared font count that disagrees with the tables', () => {
      const rows = Array.from({ length: 26 }, () => '1 2 3 4 5 6 7 8').join('\n');
      const font = `[FONT_ID]\n0\n[PROP]\n${rows}\n[UNPROP]\n5\n[REPLACEMENT_SPACE_CHAR]\n10\n`;
      expect(() => parseFontsDat(`[TOTAL_FONTS]\n2\n${font}`)).toThrow(/expected 2 fonts, found 1/);
    });
  });

  describe('positive cases', () => {
    it('reads tables with comments and CRLF line ends', () => {
      const rows = Array.from({ length: 26 }, (_, row) => `${row} 2 3 4 5 6 7 8 # row ${row}`).join('\r\n');
      const font = (id: number): string =>
        `[FONT_ID]\r\n${id}\r\n[PROP]\r\n${rows}\r\n[UNPROP]\r\n${27 + id}\r\n[REPLACEMENT_SPACE_CHAR]\r\n${10 + id}\r\n`;
      const dat = parseFontsDat(`[TOTAL_FONTS]\r\n2\r\n${font(0)}${font(1)}`);
      expect(dat.tables).toHaveLength(2);
      expect(dat.tables[1]?.prop).toHaveLength(208);
      expect(dat.tables[0]?.prop[8]).toBe(1);
      expect([dat.tables[0]?.unprop, dat.tables[1]?.unprop]).toEqual([27, 28]);
      expect([dat.tables[0]?.spaceChar, dat.tables[1]?.spaceChar]).toEqual([10, 11]);
    });
  });
});

describe('slot rules', () => {
  describe('negative cases', () => {
    it('draws nothing for a space', () => {
      expect(glyphSlotOfByte(0x20, 0)).toBeNull();
      expect(glyphSlotOfByte(0x20, 1)).toBeNull();
    });

    it('draws nothing for bytes the plain fonts send above slot 155', () => {
      expect(glyphSlotOfByte(0xe0, 0)).toBeNull();
    });

    it('draws nothing for sub-font slots beyond the 208-slot atlas', () => {
      expect(glyphSlotOfByte(0xfe, 1)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('maps styles to texture, table and sub-font (SetFontStyle)', () => {
      expect(fontSetupOf(0)).toEqual({ subFont: 0, table: 0, texture: 'font2' });
      expect(fontSetupOf(1)).toEqual({ subFont: 0, table: 1, texture: 'font1' });
      expect(fontSetupOf(2)).toEqual({ subFont: 2, table: 0, texture: 'font2' });
      expect(fontSetupOf(3)).toEqual({ subFont: 1, table: 1, texture: 'font1' });
      expect(fontSetupOf(9)).toEqual(fontSetupOf(1));
    });

    it('wraps the digit rows like a uint8 (letterId 16..25 -> slots 144..153)', () => {
      expect(findSubFontCharacter(16, 1)).toBe(144);
      expect(findSubFontCharacter(25, 2)).toBe(153);
      expect(glyphSlotOfByte('0'.charCodeAt(0), 1)).toBe(144);
    });

    it('folds lower case onto upper case in the sub-fonts', () => {
      expect(glyphSlotOfByte('a'.charCodeAt(0), 2)).toBe(glyphSlotOfByte('A'.charCodeAt(0), 2));
      expect(glyphSlotOfByte('A'.charCodeAt(0), 2)).toBe(155);
    });

    it('keeps the GetCharacterSize quirks: "_" is slot 0 for width but its own blank slot for the glyph', () => {
      expect(widthSlotOfByte('_'.charCodeAt(0), 0)).toBe(0);
      expect(glyphSlotOfByte('_'.charCodeAt(0), 0)).toBe(63);
    });

    it('sends Pricedown "!" to slot 208 for width and slot 0 for the glyph', () => {
      expect(widthSlotOfByte(0x21, 1)).toBe(208);
      expect(glyphSlotOfByte(0x21, 1)).toBe(0);
    });

    it('routes the Cyrillic bytes through the engine sub-font map (0x97 -> 181, 0xAD -> 204, 0xAF -> 205)', () => {
      expect(glyphSlotOfByte(0x97, 1)).toBe(181);
      expect(glyphSlotOfByte(0xad, 1)).toBe(204);
      expect(glyphSlotOfByte(0xaf, 1)).toBe(205);
    });
  });
});

describe('encodeChar', () => {
  describe('negative cases', () => {
    it('has no glyph for scripts and symbols the atlas lacks', () => {
      for (const char of ['中', '\u{1f600}', 'ß', 'ґ', '\u0001', '\u007f']) {
        expect(encodeChar(char)).toBeNull();
      }
    });

    it('reports a string with such a char as not drawable, newline excepted', () => {
      expect(nativeCanDraw('ok 中')).toBe(false);
      expect(nativeCanDraw('two\nlines')).toBe(true);
    });
  });

  describe('positive cases', () => {
    it('is the identity on printable ASCII', () => {
      expect(encodeChar('A')).toEqual({ approximate: false, byte: 0x41 });
      expect(encodeChar('~')).toEqual({ approximate: false, byte: 0x7e });
    });

    it('encodes the appended Cyrillic letters at 0x80 + table index', () => {
      expect(EXTENDED_CYRILLIC).toHaveLength(48);
      expect(encodeChar('Б')).toEqual({ approximate: false, byte: 0x80 });
      expect(encodeChar('я')).toEqual({ approximate: false, byte: 0xac });
      expect(encodeChar('н')).toEqual({ approximate: false, byte: 0xae });
    });

    it('draws look-alike Cyrillic with the Latin glyph and marks it approximate', () => {
      expect(encodeChar('А')).toEqual({ approximate: true, byte: 0x41 });
      expect(encodeChar('с')).toEqual({ approximate: true, byte: 0x63 });
    });

    it('falls back to the base letter for accented Latin (the atlas replaced those glyphs)', () => {
      expect(encodeChar('é')).toEqual({ approximate: true, byte: 0x65 });
      expect(encodeChar('Ü')).toEqual({ approximate: true, byte: 0x55 });
    });

    it('covers the whole Russian alphabet', () => {
      const alphabet = 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ';
      expect(nativeCanDraw(alphabet + alphabet.toLowerCase())).toBe(true);
    });
  });
});

describe('createNativeFont', () => {
  describe('negative cases', () => {
    it('is null when the texture source has no atlas', () => {
      expect(createNativeFont(1, { dat: datWith({}), textures: () => null })).toBeNull();
    });

    it('is null for an atlas whose pixel buffer is too short', () => {
      const short = { height: 512, pixels: new Uint8ClampedArray(16), width: 512 };
      expect(createNativeFont(1, { dat: datWith({}), textures: () => short })).toBeNull();
    });

    it('is null without a FONTS.DAT table for the style', () => {
      expect(createNativeFont(1, { dat: { tables: [] }, textures: () => atlasWith({}) })).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('asks the texture source for the style’s own atlas', () => {
      const asked: string[] = [];
      for (const style of [0, 1, 2, 3]) {
        createNativeFont(style, { dat: datWith({}), textures: (name) => (asked.push(name), atlasWith({})) });
      }
      expect(asked).toEqual(['font2', 'font1', 'font2', 'font1']);
    });

    it('reads slot 208 as the space value and 209 as the unproportional value (tFontData layout)', () => {
      const font = subtitlesFont();
      expect(font.advanceOfSlot(208, true)).toBe(9);
      expect(font.advanceOfSlot(209, true)).toBe(20);
      expect(font.advanceOfSlot(300, true)).toBe(0);
    });

    it('uses the unproportional width when proportional is off', () => {
      expect(subtitlesFont().advanceOfSlot(A, false)).toBe(20);
    });

    it('sizes Cyrillic slots by their ink, not by the western accent width FONTS.DAT has there', () => {
      const dat = datWith({ 96: 11 });
      const textures = (): NativeAtlas => atlasWith({ 96: 20 });
      const ink = createNativeFont(1, { dat, textures });
      const plain = createNativeFont(1, { advance: 'dat', dat, textures });
      expect(plain?.advanceOfSlot(96, true)).toBe(11);
      expect(ink?.advanceOfSlot(96, true)).toBe(Math.round((20 * 32) / 32 + 2));
    });

    it('only widens the sub-fonts in ink-all mode, never narrows', () => {
      const dat = datWith({ 155: 4, [A]: 4 });
      const textures = (): NativeAtlas => atlasWith({ 155: 20, [A]: 20 });
      const pricedown = createNativeFont(3, { advance: 'ink-all', dat, textures });
      const subtitles = createNativeFont(1, { advance: 'ink-all', dat, textures });
      expect(pricedown?.advanceOfSlot(155, true)).toBe(22);
      expect(subtitles?.advanceOfSlot(A, true)).toBe(4);
    });
  });
});

describe('measureInkAdvances', () => {
  describe('negative cases', () => {
    it('gives 0 for empty cells and ignores a stray single-pixel column', () => {
      const atlas = atlasWith({ 33: 8 });
      atlas.pixels.set([255, 255, 255, 255], (45 * 512 + (33 % 16) * 32 + 30) * 4); // lone px at x=30 of slot 33
      const ink = measureInkAdvances(atlas);
      expect(ink[0]).toBe(0);
      expect(ink[33]).toBe(10); // 8 px of ink + 2, the stray px at x=30 does not count
    });
  });

  describe('positive cases', () => {
    it('measures in FONTS.DAT units (32 per cell) plus the 2-unit gap', () => {
      expect(measureInkAdvances(atlasWith({ 5: 16 }, 1024))[5]).toBe(Math.round((16 * 32) / 64) + 2);
    });
  });
});

describe('layoutNativeText and measureNativeText', () => {
  describe('negative cases', () => {
    it('measures empty runs as 0', () => {
      expect(measureNativeText(subtitlesFont(), [], { scaleX: 1 })).toBe(0);
    });

    it('measures an unencodable char like "?" instead of throwing', () => {
      const font = subtitlesFont({ [0x3f - 0x20]: 7 });
      expect(measureNativeText(font, plainRuns('中'), { scaleX: 1 })).toBe(7);
    });

    it('gives a space an advance but no glyph', () => {
      const [line] = layoutNativeText(subtitlesFont({ 0: 6 }), plainRuns(' '), { scaleX: 1 });
      expect(line?.glyphs).toHaveLength(0);
      expect(line?.width).toBe(6);
    });
  });

  describe('positive cases', () => {
    it('sums FONTS.DAT advances times scale.x', () => {
      expect(measureNativeText(subtitlesFont(), plainRuns('ABA'), { scaleX: 0.5 })).toBe((16 + 8 + 16) * 0.5);
    });

    it('adds the outline to every advance', () => {
      expect(measureNativeText(subtitlesFont(), plainRuns('AB'), { edge: 2, scaleX: 1 })).toBe(16 + 2 + 8 + 2);
    });

    it('uses the unproportional width when asked', () => {
      expect(measureNativeText(subtitlesFont(), plainRuns('AB'), { proportional: false, scaleX: 1 })).toBe(40);
    });

    it('splits lines on "\\n" and newline runs and takes the widest', () => {
      const runs: NativeRun[] = [
        { color: null, kind: 'text', text: 'AA\nB' },
        { kind: 'newline' },
        { color: 0xff0000, kind: 'text', text: 'A' },
      ];
      const lines = layoutNativeText(subtitlesFont(), runs, { scaleX: 1 });
      expect(lines.map((line) => line.width)).toEqual([32, 8, 16]);
      expect(lines[2]?.glyphs[0]?.colour).toBe(0xff0000);
    });

    it('measures a key token as its [NAME] placeholder', () => {
      expect(measureNativeText(subtitlesFont(), [{ kind: 'key', name: 'A' }], { scaleX: 1 })).toBe(10 + 16 + 10);
    });
  });
});

describe('renderNativeText', () => {
  describe('negative cases', () => {
    it('returns a 1x1 transparent bitmap for a non-positive or non-finite scale', () => {
      for (const scaleX of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        const bitmap = renderNativeText(subtitlesFont(), plainRuns('A'), { scaleX, scaleY: 1, style: 1 });
        expect([bitmap.width, bitmap.height, ...bitmap.data]).toEqual([1, 1, 0, 0, 0, 0]);
      }
    });

    it('returns a 1x1 bitmap for empty text and for text that draws nothing', () => {
      expect(renderNativeText(subtitlesFont(), [], { scaleX: 1, scaleY: 1, style: 1 }).width).toBe(1);
      expect(renderNativeText(subtitlesFont(), plainRuns(''), { scaleX: 1, scaleY: 1, style: 1 }).height).toBe(1);
    });

    it('draws nothing for a blank (space-only) glyph row but still reports its width', () => {
      const bitmap = renderNativeText(subtitlesFont({ 0: 6 }), plainRuns('  '), { scaleX: 1, scaleY: 1, style: 1 });
      expect(Array.from(bitmap.data).every((value) => value === 0)).toBe(true);
    });

    it('never paints a pixel outside the bitmap, whatever the shadow/edge reach', () => {
      const bitmap = renderNativeText(subtitlesFont(), plainRuns('AB'), { edge: 3, scaleX: 1, scaleY: 1, style: 1 });
      expect(bitmap.data).toHaveLength(bitmap.width * bitmap.height * 4);
    });

    it('ignores the shadow when an outline is set (DrawScriptText uses SetEdge instead)', () => {
      const edgeOnly = renderNativeText(subtitlesFont(), plainRuns('A'), { edge: 1, scaleX: 1, scaleY: 1, style: 1 });
      const both = renderNativeText(subtitlesFont(), plainRuns('A'), {
        edge: 1,
        scaleX: 1,
        scaleY: 1,
        shadow: 5,
        style: 1,
      });
      expect(both.data).toEqual(edgeOnly.data);
    });
  });

  describe('positive cases', () => {
    const opts = { color: 0x112233, scaleX: 1, scaleY: 1, style: 1 } as const;

    it('stretches a glyph cell to 32 x 20 units: half-wide ink of "A" fills 16 of 32 px', () => {
      const bitmap = renderNativeText(subtitlesFont(), plainRuns('A'), opts);
      const { originX, originY } = bitmap;
      expect(pixelAt(bitmap, originX + 4, originY + 4)).toEqual([0x11, 0x22, 0x33, 255]);
      expect(pixelAt(bitmap, originX + 15, originY + 10)[3]).toBe(255);
      expect(pixelAt(bitmap, originX + 20, originY + 10)[3]).toBe(0);
    });

    it('scales the glyph with scaleX/scaleY and px per unit', () => {
      const small = renderNativeText(subtitlesFont(), plainRuns('A'), opts);
      const big = renderNativeText(subtitlesFont(), plainRuns('A'), { ...opts, pxPerUnitX: 2, pxPerUnitY: 2 });
      expect(big.width).toBeGreaterThan(small.width * 1.8);
      expect(big.lineHeightPx).toBe(small.lineHeightPx * 2);
      expect(big.textWidthPx).toBe(32);
    });

    it('lets a run colour win over the default and applies alpha', () => {
      const runs: NativeRun[] = [{ color: 0xff0000, kind: 'text', text: 'A' }];
      const bitmap = renderNativeText(subtitlesFont(), runs, { ...opts, alpha: 0.5 });
      const [r, , , a] = pixelAt(bitmap, bitmap.originX + 4, bitmap.originY + 4);
      expect(r).toBe(255);
      expect(a).toBe(128);
    });

    it('advances the pen by the FONTS.DAT width: "AB" puts B 16 units right of A', () => {
      const bitmap = renderNativeText(subtitlesFont(), plainRuns('AB'), opts);
      expect(pixelAt(bitmap, bitmap.originX + 16 + 2, bitmap.originY + 10)[3]).toBe(255);
      expect(pixelAt(bitmap, bitmap.originX + 16 + 10, bitmap.originY + 10)[3]).toBe(0);
    });

    it('draws the shadow offset behind the fill, in the drop colour', () => {
      const bitmap = renderNativeText(subtitlesFont(), plainRuns('A'), { ...opts, dropColor: 0xff00ff, shadow: 2 });
      const { originX, originY } = bitmap;
      expect(pixelAt(bitmap, originX + 17, originY + 10)).toEqual([0xff, 0, 0xff, 255]); // 16 px of ink + a 2 px shadow offset: x = 17 is shadow only
      expect(pixelAt(bitmap, originX + 4, originY + 4)).toEqual([0x11, 0x22, 0x33, 255]); // fill stays on top
    });

    it('draws an outline ring of the edge radius around the fill', () => {
      const bitmap = renderNativeText(subtitlesFont(), plainRuns('A'), { ...opts, dropColor: 0x00ff00, edge: 2 });
      const { originX, originY } = bitmap;
      expect(pixelAt(bitmap, originX - 1, originY + 10)).toEqual([0, 0xff, 0, 255]);
      expect(pixelAt(bitmap, originX + 10, originY + 10)).toEqual([0x11, 0x22, 0x33, 255]);
    });

    it('centres and right-aligns around the anchor', () => {
      const left = renderNativeText(subtitlesFont(), plainRuns('A'), opts);
      const centre = renderNativeText(subtitlesFont(), plainRuns('A'), { ...opts, align: 'center' });
      const right = renderNativeText(subtitlesFont(), plainRuns('A'), { ...opts, align: 'right' });
      expect(left.originX).toBeLessThan(centre.originX);
      expect(centre.originX - left.originX).toBe(8);
      expect(right.originX - left.originX).toBe(16);
    });

    it('stacks lines at the GetHeight pitch (18 x scale.y)', () => {
      const bitmap = renderNativeText(subtitlesFont(), plainRuns('A\nA'), { ...opts, scaleY: 0.5 });
      expect(bitmap.lineHeightPx).toBe(9);
      expect(pixelAt(bitmap, bitmap.originX + 4, bitmap.originY + 9 + 2)[3]).toBe(255);
    });

    it('draws the 0.8-cell last row (slot 192) 16 units tall, not 20', () => {
      const font = createNativeFont(3, {
        advance: 'dat',
        dat: datWith({ 192: 32 }),
        textures: () => atlasWith({ 160: 32, 192: 32 }),
      });
      // byte 0xA2 -> letterId 130 -> slot 192 (Pricedown sub-font); '\u0432' encodes to 0xA2.
      expect(encodeChar('\u0432')?.byte).toBe(0xa2);
      const short = renderNativeText(font as NativeFont, plainRuns('\u0432'), { ...opts, style: 3 });
      expect(pixelAt(short, short.originX + 8, short.originY + 15)[3]).toBe(255);
      expect(pixelAt(short, short.originX + 8, short.originY + 17)[3]).toBe(0);
    });
  });
});

describe('drawNativeBitmap', () => {
  describe('negative cases', () => {
    it('returns false and draws nothing when no 2D context is available', () => {
      const calls: unknown[] = [];
      const bitmap = renderNativeText(subtitlesFont(), plainRuns('A'), { scaleX: 1, scaleY: 1, style: 1 });
      const drawn = drawNativeBitmap(
        { drawImage: (...args) => calls.push(args) },
        () => ({ getContext: () => null }),
        bitmap,
        5,
        5,
      );
      expect(drawn).toBe(false);
      expect(calls).toHaveLength(0);
    });
  });

  describe('positive cases', () => {
    it('puts the anchor at the requested point and uploads the pixels', () => {
      const bitmap = renderNativeText(subtitlesFont(), plainRuns('A'), { scaleX: 1, scaleY: 1, style: 1 });
      const uploaded: Uint8ClampedArray[] = [];
      const calls: number[][] = [];
      const scratch = {
        getContext: () => ({
          createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
          putImageData: (image: { data: Uint8ClampedArray }) => uploaded.push(image.data),
        }),
      };
      const drawn = drawNativeBitmap(
        { drawImage: (_image, dx, dy) => calls.push([dx, dy]) },
        () => scratch,
        bitmap,
        100,
        50,
      );
      expect(drawn).toBe(true);
      expect(calls).toEqual([[100 - bitmap.originX, 50 - bitmap.originY]]);
      expect(uploaded[0]).toEqual(bitmap.data);
    });
  });
});
