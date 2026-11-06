import { wireByteOf } from '@samp-web/client/cp1251.js';

import type { FontsDat } from './native-font';

import type { TextdrawRun } from './textdraw-model';

import { TEXTDRAW_FONT } from './types';

/**
 * Native glyph advance widths: `DATA\FONTS.DAT` (`CFont::LoadFontValues`,
 * gta-reversed Font.cpp:65-123) copied verbatim from the game's own file
 * (sha256 0b6ecb44...c913c). Two tables: font id 0 = the GOTHIC/MENU texture,
 * font id 1 = the SUBTITLES/PRICEDOWN texture; each has 208 proportional
 * widths (indexed by the sub-font glyph slot), one replacement-space width
 * (slot 208) and one unproportional width.
 */
interface FontTable {
  prop: readonly number[];
  /** `tFontData.m_propValues` has 208 entries; index 208 reads `m_spaceValue` (10 in both tables). */
  spaceChar: number;
  unprop: number;
}

const FONT_TABLES: readonly FontTable[] = [
  {
    prop: [
      12, 13, 13, 28, 28, 28, 28, 8, 17, 17, 30, 28, 28, 12, 9, 21, 28, 14, 28, 28, 28, 28, 28, 28, 28, 28, 13, 13, 30,
      30, 30, 30, 10, 25, 23, 21, 24, 22, 20, 24, 24, 17, 20, 22, 20, 30, 27, 27, 26, 26, 24, 23, 24, 31, 23, 31, 24,
      23, 21, 28, 33, 33, 14, 28, 10, 11, 12, 9, 11, 10, 10, 12, 12, 7, 7, 13, 5, 18, 12, 10, 12, 11, 10, 12, 8, 13, 13,
      18, 17, 13, 12, 30, 30, 37, 35, 37, 25, 25, 25, 25, 33, 21, 24, 24, 24, 24, 17, 17, 17, 17, 27, 27, 27, 27, 31,
      31, 31, 31, 11, 11, 11, 11, 11, 20, 9, 10, 10, 10, 10, 7, 7, 7, 7, 10, 10, 10, 10, 13, 13, 13, 13, 27, 12, 30, 27,
      16, 27, 27, 27, 27, 27, 27, 27, 27, 18, 29, 26, 25, 28, 26, 25, 27, 28, 12, 24, 25, 24, 30, 27, 29, 26, 26, 25,
      26, 25, 26, 28, 32, 27, 26, 26, 29, 29, 29, 29, 33, 25, 26, 26, 26, 26, 14, 14, 14, 14, 29, 29, 29, 29, 26, 26,
      26, 26, 21, 25, 30, 27, 27,
    ],
    spaceChar: 10,
    unprop: 27,
  },
  {
    prop: [
      15, 9, 17, 27, 20, 34, 23, 12, 12, 12, 21, 20, 12, 14, 12, 15, 23, 15, 21, 21, 21, 21, 21, 21, 20, 21, 12, 12, 24,
      24, 24, 19, 10, 22, 19, 19, 22, 16, 19, 24, 22, 11, 16, 21, 15, 28, 24, 27, 20, 25, 19, 19, 18, 23, 23, 31, 23,
      19, 21, 21, 13, 35, 11, 21, 10, 19, 20, 14, 20, 19, 13, 20, 19, 9, 9, 19, 9, 29, 19, 21, 19, 19, 15, 15, 14, 18,
      19, 27, 20, 20, 17, 21, 17, 20, 15, 15, 22, 22, 22, 22, 29, 19, 16, 16, 16, 16, 11, 11, 11, 11, 27, 27, 27, 27,
      23, 23, 23, 23, 20, 19, 19, 19, 19, 30, 14, 19, 19, 19, 19, 9, 9, 9, 9, 21, 21, 21, 21, 18, 18, 18, 18, 24, 19,
      19, 20, 18, 19, 19, 21, 19, 19, 19, 19, 19, 16, 19, 19, 19, 20, 19, 16, 19, 19, 9, 19, 20, 14, 29, 19, 19, 19, 19,
      19, 19, 21, 19, 20, 32, 21, 19, 19, 19, 19, 19, 19, 29, 19, 19, 19, 19, 19, 9, 9, 9, 9, 19, 19, 19, 19, 19, 19,
      19, 19, 19, 21, 19, 10, 9,
    ],
    spaceChar: 10,
    unprop: 20,
  },
];

/**
 * The same tables in the `FontsDat` shape `native-font.ts` consumes, so the
 * native renderer and this module measure from ONE verbatim copy (the install
 * test pins the parity against the real `data/fonts.dat`).
 */
export const FONTS_DAT: FontsDat = { tables: FONT_TABLES };

const CYRILLIC_LETTER = /^\p{Script=Cyrillic}$/u;
const WIDE_CYRILLIC = 'ЖШЩЮФЫМжшщюфым';

/**
 * One character's advance in unscaled FONTS.DAT units plus the outline:
 * `CFont::GetCharacterSize` (Font.cpp:731-752) divided by `m_Scale.x`. The
 * caller multiplies by the letter-size X factor (CFont's `m_Scale.x`).
 * Cyrillic is sized like a Latin look-alike ({@link widthByteOf}). Faithful quirks kept: the `'?'` test runs on the already-shifted glyph id
 * (so it hits `_`, 0x5F), and slots past the 208-entry table read as 0.
 */
export function charAdvanceUnits(char: string, style: number, proportional: boolean, outline: number): number {
  const { subFont, table } = fontSetupOf(style);
  const data = FONT_TABLES[table];
  // The native table is indexed by the wire BYTE and our strings are Unicode: Latin-1 keeps its byte, other
  // characters go through widthByteOf (a raw code point like 0x41F would wrap to a garbage slot).
  let letterId = (widthByteOf(char) - 0x20) & 0xff;
  let slot = letterId;
  if (letterId === 0x3f) {
    letterId = 0;
    slot = 0;
  }
  if (subFont !== 0) {
    slot = findSubFontCharacter(letterId, subFont);
  } else if (slot === 145) {
    slot = 0x40;
  } else if (slot > 155) {
    slot = 0;
  }
  // `tFontData` is {m_propValues[208]; m_spaceValue; m_unpropValue}: slots past
  // the prop array read the space (208) / unproportional (209) widths, then 0.
  const base = !proportional
    ? data.unprop
    : slot === 208
      ? data.spaceChar
      : slot === 209
        ? data.unprop
        : (data.prop[slot] ?? 0);

  return base + outline;
}

/**
 * The widest line of the parsed runs in design px: the sum of native
 * advances × `letterX`. Colour/newline tokens take no width (`CFont` strips
 * `~x~`); a `~k~` key token is measured as its `[NAME]` placeholder (the key
 * label's real width depends on the local binding — unknown here).
 */
export function nativeTextWidth(
  runs: readonly TextdrawRun[],
  style: number,
  letterX: number,
  proportional: boolean,
  outline: number,
): number {
  let widest = 0;
  let current = 0;
  const add = (text: string): void => {
    for (const char of text) {
      current += charAdvanceUnits(char, style, proportional, outline) * letterX;
    }
  };
  for (const run of runs) {
    if (run.kind === 'newline') {
      widest = Math.max(widest, current);
      current = 0;
    } else {
      add(run.kind === 'key' ? `[${run.name}]` : run.text);
    }
  }

  return Math.max(widest, current);
}

/** `CFont::FindSubFontCharacter` (Font.cpp:766-791, `Reversed = false` in gta-reversed: a straight transcription). */
function findSubFontCharacter(letterId: number, subFont: number): number {
  if (subFont === 1) {
    switch (letterId) {
      case 1:
        return 208;
      case 4:
        return 93;
      case 7:
        return 206;
      case 8:
      case 9:
        return letterId + 86;
      case 14:
        return 207;
      case 26:
        return 154;
    }
  }
  if (letterId === 6) return 10;
  // `letterId - 128` is a uint8 in C: 16..25 wrap to 144..153 (the digit rows of the sub-fonts).
  if (letterId >= 16 && letterId <= 25) return (letterId - 128) & 0xff;
  if (letterId === 31) return 91;
  if (letterId >= 33 && letterId <= 58) return letterId + 122;
  if (letterId === 62) return 32;
  if (letterId >= 65 && letterId <= 90) return letterId + 90;
  if (letterId >= 96 && letterId <= 118) return letterId + 85;
  if (letterId >= 119 && letterId <= 140) return letterId + 62;
  if (letterId >= 141 && letterId <= 142) return 204;
  if (letterId === 143) return 205;

  return letterId;
}

/**
 * `CFont::SetFontStyle` (Font.cpp:481-494): which FONTS.DAT table and which
 * glyph sub-font a style uses. GOTHIC=0 → table 0; SUBTITLES=1 → table 1;
 * MENU=2 → table 0 + sub-font 2; PRICEDOWN=3 → table 1 + sub-font 1.
 * Styles outside 0-3 are not CFont styles (sprite/model/junk): they measure
 * like style 1, SA-MP's default font.
 */
function fontSetupOf(style: number): { subFont: number; table: number } {
  switch (style) {
    case TEXTDRAW_FONT.GOTHIC:
      return { subFont: 0, table: 0 };
    case TEXTDRAW_FONT.MENU:
      return { subFont: 2, table: 0 };
    case TEXTDRAW_FONT.PRICEDOWN:
      return { subFont: 1, table: 1 };
    default:
      return { subFont: 0, table: 1 };
  }
}

/**
 * The byte whose FONTS.DAT slot sizes `char`. The stock (Western) tables have no Cyrillic: the CP1251 bytes
 * 0xF0-0xFF (р-я) fall past the 208 slots (width 0) and the rest are accented Latin glyphs, while the
 * Russian client ships its own table. We only have the stock one, so a Cyrillic letter is sized like a
 * Latin look-alike of the same case (JUDGEMENT, not native data): wide letters like M/m, Ё like E, the
 * rest like H/n. Everything else uses its Latin-1 / CP1252 byte, `?` when it has none.
 */
function widthByteOf(char: string): number {
  if (!CYRILLIC_LETTER.test(char)) {
    return wireByteOf(char);
  }
  const upper = char === char.toUpperCase();
  if (WIDE_CYRILLIC.includes(char)) {
    return upper ? 0x4d : 0x6d;
  }
  if (char === 'Ё' || char === 'ё') {
    return upper ? 0x45 : 0x65;
  }

  return upper ? 0x48 : 0x6e;
}
