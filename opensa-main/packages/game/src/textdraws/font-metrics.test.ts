import { describe, expect, it } from 'vitest';

import type { TextdrawRun } from './textdraw-model';

import { charAdvanceUnits, nativeTextWidth } from './font-metrics';

/**
 * Expected values are read by hand from the comment-annotated rows of the game's
 * own `data/fonts.dat` (row = 8 glyph slots; slot = char code - 0x20), then pushed
 * through the CFont::GetCharacterSize / FindSubFontCharacter rules by hand.
 */
const text = (value: string): TextdrawRun => ({ color: null, kind: 'text', text: value });

describe('charAdvanceUnits', () => {
  describe('negative cases', () => {
    it('reads a glyph slot past the 208-entry table as 0 (plus the outline)', () => {
      // byte 0xFE ('þ') → slot (254 - 32) & 0xff = 222; PRICEDOWN sub-font returns 222 unchanged → out of table.
      expect(charAdvanceUnits('\u00fe', 3, true, 0)).toBe(0);
      expect(charAdvanceUnits('\u00fe', 3, true, 2)).toBe(2);
    });

    it('sends style-0/1 slots above 155 to slot 0 instead of reading garbage', () => {
      // slot 222 > 155 → slot 0: GOTHIC 12, SUBTITLES 15.
      expect(charAdvanceUnits('\u00fe', 0, true, 0)).toBe(12);
      expect(charAdvanceUnits('\u00fe', 1, true, 0)).toBe(15);
    });

    it('gives characters without a wire byte the "?" glyph instead of a wrapped code-point slot', () => {
      for (const style of [0, 1, 2, 3]) {
        const question = charAdvanceUnits('?', style, true, 0);
        expect(charAdvanceUnits('日', style, true, 0)).toBe(question);
        expect(charAdvanceUnits('😀', style, true, 0)).toBe(question);
        expect(charAdvanceUnits('Ā', style, true, 0)).toBe(question);
      }
    });

    it('does not give Cyrillic the zero advance its raw code point used to wrap to (styles 2 and 3)', () => {
      for (const style of [1, 2, 3]) {
        for (const char of 'АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯабвгдежзийклмнопрстуфхцчшщъыьэюяЁё') {
          expect(charAdvanceUnits(char, style, true, 0)).toBeGreaterThan(0);
        }
      }
    });

    it('does not read the proportional table when proportional is off', () => {
      expect(charAdvanceUnits('i', 1, false, 0)).toBe(20); // unprop of table 1, not i's 9
      expect(charAdvanceUnits('i', 0, false, 0)).toBe(27); // unprop of table 0
    });

    it('treats sprite/model/junk styles as the default style-1 font, not as an error', () => {
      expect(charAdvanceUnits('h', 4, true, 0)).toBe(charAdvanceUnits('h', 1, true, 0));
      expect(charAdvanceUnits('h', 99, true, 0)).toBe(charAdvanceUnits('h', 1, true, 0));
    });
  });

  describe('positive cases', () => {
    it('sizes Cyrillic like a same-case Latin look-alike in every style (JUDGEMENT: the stock tables have no Cyrillic)', () => {
      for (const style of [0, 1, 2, 3]) {
        for (const [cyrillic, latin] of [
          ['П', 'H'],
          ['Д', 'H'],
          ['п', 'n'],
          ['я', 'n'],
          ['Ш', 'M'],
          ['ш', 'm'],
          ['Ё', 'E'],
          ['ё', 'e'],
          ['Ї', 'H'],
          ['ґ', 'n'],
        ]) {
          expect(charAdvanceUnits(cyrillic, style, true, 0)).toBe(charAdvanceUnits(latin, style, true, 0));
        }
      }
      expect(nativeTextWidth([text('Привет')], 3, 1, true, 0)).toBe(
        charAdvanceUnits('H', 3, true, 0) + 4 * charAdvanceUnits('n', 3, true, 0) + charAdvanceUnits('n', 3, true, 0),
      );
    });

    it('keeps Latin-1 accents on their own byte (É = 0xC9, not a Cyrillic look-alike) and CP1252 symbols on theirs', () => {
      expect(charAdvanceUnits('É', 3, true, 0)).toBe(charAdvanceUnits(String.fromCharCode(0xc9), 3, true, 0));
      expect(charAdvanceUnits('ƒ', 1, true, 0)).toBe(charAdvanceUnits(String.fromCharCode(0x83), 1, true, 0));
    });

    it('measures "h" and "i" per style from the right table row (slot 72/73)', () => {
      expect(charAdvanceUnits('h', 1, true, 0)).toBe(19); // table 1 row "72 h i j k l m n o": 19 9 9 19 9 29 19 21
      expect(charAdvanceUnits('i', 1, true, 0)).toBe(9);
      expect(charAdvanceUnits('h', 0, true, 0)).toBe(12); // table 0 same row: 12 7 7 13 5 18 12 10
      expect(charAdvanceUnits('i', 0, true, 0)).toBe(7);
    });

    it('routes "A" through each style: GOTHIC slot 33, SUBTITLES slot 33, MENU/PRICEDOWN sub-font slot 155', () => {
      expect(charAdvanceUnits('A', 0, true, 0)).toBe(25); // table 0 slot 33
      expect(charAdvanceUnits('A', 1, true, 0)).toBe(22); // table 1 slot 33
      expect(charAdvanceUnits('A', 2, true, 0)).toBe(29); // table 0 slot 155 (33 + 122)
      expect(charAdvanceUnits('A', 3, true, 0)).toBe(19); // table 1 slot 155
    });

    it('applies the PRICEDOWN-only sub-font remaps (slot 1 "!" → 208 reads m_spaceValue, slot 4 "$" → 93)', () => {
      // letterId 1 → slot 208: tFontData is {prop[208]; m_spaceValue; m_unpropValue}, so this reads the
      // replacement-space width (10 in both tables) — the uint8 struct read, not the old out-of-table 0.
      expect(charAdvanceUnits('!', 3, true, 0)).toBe(10);
      expect(charAdvanceUnits('$', 3, true, 0)).toBe(20); // letterId 4 → slot 93: table 1 row 88..95 = 20 20 17 21 17 20 15 15
    });

    it('wraps sub-font digits to the uint8 rows 144-153 (the C `letterId - 128`, not a JS negative)', () => {
      // Before the `& 0xff`: `letterId - 128` was -112..-103 → prop[negative] undefined → 0, so every
      // Pricedown/MENU digit measured zero and money/score text collapsed (samp-web/docs/NATIVE_EVIDENCE.md#native-fonts-2026-10-23 §4).
      expect(charAdvanceUnits('0', 2, true, 0)).toBe(27); // table 0 slot 144
      expect(charAdvanceUnits('1', 2, true, 0)).toBe(16); // table 0 slot 145
      expect(charAdvanceUnits('9', 2, true, 0)).toBe(27); // table 0 slot 153
      expect(charAdvanceUnits('0', 3, true, 0)).toBe(20); // table 1 slot 144
      expect(charAdvanceUnits('1', 3, true, 0)).toBe(18); // table 1 slot 145
      expect(charAdvanceUnits('4', 3, true, 0)).toBe(21); // table 1 slot 148
      expect(charAdvanceUnits('9', 3, true, 0)).toBe(19); // table 1 slot 153
      // Plain fonts keep their own digit slots (16-25): unchanged.
      expect(charAdvanceUnits('0', 1, true, 0)).toBe(23);
      expect(charAdvanceUnits('9', 1, true, 0)).toBe(21);
    });

    it('quirk kept from GetCharacterSize: the "?" test hits the shifted id 63, i.e. "_"', () => {
      expect(charAdvanceUnits('_', 1, true, 0)).toBe(15); // treated as slot 0 (= the space width)
      expect(charAdvanceUnits(' ', 1, true, 0)).toBe(15);
      expect(charAdvanceUnits('?', 1, true, 0)).toBe(19); // a normal slot 31
    });

    it('maps sub-font ids 118 / 119 / 140 across the range boundaries (+85, +62, +62; fonts.dat table 0 slots 203 / 181 / 202)', () => {
      expect(charAdvanceUnits(String.fromCharCode(0x20 + 118), 2, true, 0)).toBe(21); // slot 203
      expect(charAdvanceUnits(String.fromCharCode(0x20 + 119), 2, true, 0)).toBe(29); // slot 181
      expect(charAdvanceUnits(String.fromCharCode(0x20 + 140), 2, true, 0)).toBe(26); // slot 202
    });

    it('adds the outline size to every glyph advance (SetEdge widens the pitch)', () => {
      expect(charAdvanceUnits('h', 1, true, 2)).toBe(21);
      expect(charAdvanceUnits('h', 1, false, 2)).toBe(22);
    });
  });
});

describe('nativeTextWidth', () => {
  describe('negative cases', () => {
    it('is 0 for no runs and for newline-only runs', () => {
      expect(nativeTextWidth([], 1, 0.5, true, 0)).toBe(0);
      expect(nativeTextWidth([{ kind: 'newline' }], 1, 0.5, true, 0)).toBe(0);
    });

    it('is 0 at letter width 0', () => {
      expect(nativeTextWidth([text('hello')], 1, 0, true, 0)).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('sums advances × letter width: style 1 "Close" = (19+9+21+15+19) × 0.5', () => {
      // C slot 35 (19), l slot 76 (9), o slot 79 (21), s slot 83 (15), e slot 69 (19).
      expect(nativeTextWidth([text('Close')], 1, 0.5, true, 0)).toBe(41.5);
    });

    it('returns the widest line, not the sum', () => {
      const runs: TextdrawRun[] = [text('hi'), { kind: 'newline' }, text('hhhh'), { kind: 'newline' }, text('i')];

      expect(nativeTextWidth(runs, 1, 1, true, 0)).toBe(4 * 19);
    });

    it('measures a ~k~ key token as its [NAME] placeholder', () => {
      expect(nativeTextWidth([{ kind: 'key', name: 'A' }], 1, 1, true, 0)).toBe(
        nativeTextWidth([text('[A]')], 1, 1, true, 0),
      );
    });
  });
});
