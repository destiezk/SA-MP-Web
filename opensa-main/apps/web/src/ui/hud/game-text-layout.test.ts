import { GameTextStore } from '@opensa/game/plugins/mp/game-text';
import { describe, expect, it } from 'vitest';

import { layoutGameText, plainTextOf, roomOf } from './game-text-layout';

/** A web face wider than SA's condensed one: 30 px per character at the 1280x800 sizes used below (native is about 25). */
const wideMeasure = (text: string): number => text.length * 30;
const VIEW = { height: 800, width: 1280 };
const FONT = 'bold 20px Arial';

/** The strings seen on RevolutionX (run 5), as GameText in each style. */
const RACE_LINES = '~b~[]Race ~y~(GR3)~n~~w~Type ~r~/join ~w~to join!~n~~b~Starting in ~r~54 ~b~seconds';
const DERBY = '~w~[Derby] Type /Event to join! Starting in 37 seconds';

function entryOf(style: number, text: string): ReturnType<GameTextStore['visible']>[number] {
  const store = new GameTextStore({ now: null });
  store.show({ Style: style, Text: text, Time: 5000 }, 0);

  return store.visible(0)[0];
}

describe('layoutGameText', () => {
  describe('negative cases', () => {
    it('never makes a line wider than the room left on screen, even for a very long unwrapped slot-1 text', () => {
      const entry = entryOf(1, 'W'.repeat(80));
      const [line] = layoutGameText(entry, VIEW, wideMeasure, FONT);
      expect(line.slotPx).toBeLessThanOrEqual(roomOf(entry) * 2);
      expect(line.slotPx).toBe((620 - 8) * 2); // right-aligned at 620: the text may grow left to 8 design px from the edge
    });

    it('keeps a centred line inside the screen: at most twice the nearer edge distance', () => {
      const entry = entryOf(6, 'M'.repeat(200));
      for (const line of layoutGameText(entry, VIEW, wideMeasure, FONT)) {
        expect(line.slotPx).toBeLessThanOrEqual(VIEW.width - 16);
      }
    });

    it('does not stretch without a measurer, nor for a measurer that reports no width', () => {
      expect(layoutGameText(entryOf(3, 'Hello there'), VIEW, null, FONT).every((line) => line.scale === 1)).toBe(true);
      expect(layoutGameText(entryOf(3, 'Hello there'), VIEW, () => 0, FONT).every((line) => line.scale === 1)).toBe(
        true,
      );
    });

    it('falls back to the PRICEDOWN metrics for an unknown style number instead of throwing', () => {
      const entry = { ...entryOf(1, 'Abc'), style: 42 };
      expect(layoutGameText(entry, VIEW, null, FONT)[0].slotPx).toBeGreaterThan(0);
    });

    it('does not wrap the unwrapped slots (0, 1, 2) however long the text', () => {
      for (const style of [0, 1, 2]) {
        expect(layoutGameText(entryOf(style, 'word '.repeat(30)), VIEW, null, FONT)).toHaveLength(1);
      }
    });

    it('wraps a wrapped slot only at the native centre-size: the 56-character slot-4 text is 3 lines, none wider than 350 plus one space', () => {
      const lines = layoutGameText(
        entryOf(4, 'Race (GR3) is about to start type /join to join the race'),
        VIEW,
        null,
        FONT,
      );
      expect(lines).toHaveLength(3);
      for (const line of lines) {
        expect(line.slotPx / 2).toBeLessThanOrEqual(350 + 16);
      }
    });
  });

  describe('positive cases', () => {
    it('sizes the observed three-line race text by native widths (MENU 0.6, edge 2) and stretches the web text to them', () => {
      const lines = layoutGameText(entryOf(3, RACE_LINES), VIEW, wideMeasure, FONT);
      expect(lines.map((line) => plainTextOf(line.runs))).toEqual([
        '[]Race (GR3)',
        'Type /join to join!',
        'Starting in 54 seconds',
      ]);
      for (const line of lines) {
        expect(line.slotPx).toBeGreaterThan(0);
        expect(line.slotPx).toBe(line.nativePx); // every slot fits its room: none is capped
        expect(line.scale).toBeCloseTo(line.slotPx / wideMeasure(plainTextOf(line.runs)), 6); // stretch is slot / web width
      }
      // Native slots with the corrected sub-font digit advances (FONTS.DAT slots 144-153 via the uint8 wrap):
      // the digit-bearing lines now measure wider than the 30 px/char web face, so they stretch UP (scale > 1).
      expect(lines.map((line) => Math.round(line.nativePx * 10) / 10)).toEqual([378, 538.8, 667.2]);
      expect(lines[1].scale).toBeLessThan(1); // the digit-free line: the web face is wider than the native slot
    });

    it('caps the observed slot-1 "[Derby] Type /Event to join! Starting in 37 seconds": native width about 2054 px, room cap 1224 px, so it is squeezed to the cap', () => {
      const entry = entryOf(1, DERBY);
      const [line] = layoutGameText(entry, VIEW, wideMeasure, FONT);
      expect(line.nativePx).toBeCloseTo(2054, -1); // FONTS.DAT PRICEDOWN advances x 1.0 x (1280 / 640), edge 2; digits at slots 144-153 (the uint8 wrap)
      expect(line.nativePx).toBeGreaterThan(1224);
      expect(roomOf(entry) * (VIEW.width / 640)).toBe(1224); // (620 - 8) design px: the room right-anchored at 620 leaves
      expect(line.slotPx).toBe(1224); // so the slot is the cap, not the native width
      expect(line.slotPx + 20 * 2).toBeLessThanOrEqual(VIEW.width - 16); // right edge 20 design px (40 px) in, left edge 8 design px in
    });

    it('scales the slot with the viewport width (design px x width / 640)', () => {
      const entry = entryOf(3, 'Type /join');
      const small = layoutGameText(entry, { height: 448, width: 640 }, null, FONT)[0].slotPx;
      const big = layoutGameText(entry, VIEW, null, FONT)[0].slotPx;
      expect(big / small).toBeCloseTo(2, 9);
    });

    it('caps by the nearer edge for centred and by the anchor for right-aligned slots', () => {
      expect(roomOf(entryOf(6, 'x'))).toBe(640 - 8);
      expect(roomOf(entryOf(1, 'x'))).toBe(620 - 8);
    });
  });
});

describe('layoutGameText observed Stunt Earth briefcase text (run 3, 1280x800)', () => {
  /**
   * `Cookie briefcase has spawned in "The Farm"!` / `Type /briefcase to join!`, drawn in pixels as three lines spanning
   * x 160-1105, 485-795 and 290-990 (945 / 310 / 700 px; 25 px cap height, 43 px line pitch) at 1280x800. Style 3 (MENU 0.6 x 1.35,
   * centre size 500, top 155, Hud.cpp:996-1012) breaks the long line at the native wrap width exactly there.
   */
  const BRIEFCASE = '~w~Cookie briefcase has spawned in ~r~"The Farm"~w~!~n~Type ~r~/briefcase ~w~to join!';
  const OBSERVED_PX = [945, 310, 700];

  describe('negative cases', () => {
    it('never draws a line wider than the native wrap (500 design = 1000 px) plus one space, nor wider than the screen room', () => {
      const entry = entryOf(3, BRIEFCASE);
      for (const line of layoutGameText(entry, VIEW, wideMeasure, FONT)) {
        expect(line.slotPx).toBeLessThanOrEqual(1000 + 16);
        expect(line.slotPx).toBeLessThanOrEqual(roomOf(entry) * 2);
        expect(line.nativePx).toBe(line.slotPx); // nothing is squeezed: the native text fits its room
      }
    });

    it('does not draw the text larger than native: the line pitch stays within 3 % of CFont::GetHeight (1.35 x 18 units = 43.4 px at 1280x800)', () => {
      const entry = entryOf(3, BRIEFCASE);
      const pitch = ((entry.placement.scale * 16) / 448) * VIEW.height * 1.1; // the overlay's font-size (vh) x its 1.1 line-height
      const native = entry.placement.scale * 18 * (VIEW.height / 448);
      expect(Math.abs(pitch - native) / native).toBeLessThan(0.03);
    });
  });

  describe('positive cases', () => {
    it('lays the observed text out as three native lines that match the measured pixel widths within 4 %', () => {
      const lines = layoutGameText(entryOf(3, BRIEFCASE), VIEW, wideMeasure, FONT);
      expect(lines.map((line) => plainTextOf(line.runs))).toEqual([
        'Cookie briefcase has spawned in ',
        '"The Farm"!',
        'Type /briefcase to join!',
      ]);
      lines.forEach((line, index) => {
        const trimmed = index === 0 ? line.slotPx - 2 * (12 + 2) * 0.6 : line.slotPx; // the first slot also holds its trailing space: (advance 12 + edge 2) x 0.6 x 2 px
        expect(Math.abs(trimmed - OBSERVED_PX[index]) / OBSERVED_PX[index]).toBeLessThan(0.04);
      });
    });
  });
});

describe('layoutGameText horizontal stretch on wide screens', () => {
  /**
   * A web face `ratio` times as wide as SA's face at a 4:3 screen of the same height (Arial against the condensed SA
   * face is about 2): its px width is ratio x the native design width x H / 480. The slot grows with the WIDTH (the HUD text
   * is stretched like SCREEN_STRETCH_X), so the stretch factor is (W / H) x 0.75 / ratio.
   */
  const TEXT = 'Starting in 54 seconds';
  const designWidth = layoutGameText(entryOf(3, TEXT), { height: 448, width: 640 }, null, FONT)[0].nativePx;
  const stretchOf = (view: { height: number; width: number }, ratio: number): number => {
    const measure = (): number => ratio * designWidth * (view.height / 480);

    return layoutGameText(entryOf(3, TEXT), view, measure, FONT)[0].scale;
  };
  const WIDE = [
    { aspect: 4 / 3, view: { height: 480, width: 640 } },
    { aspect: 16 / 10, view: { height: 800, width: 1280 } },
    { aspect: 16 / 9, view: { height: 1080, width: 1920 } },
    { aspect: 21 / 9, view: { height: 1080, width: 2520 } },
    { aspect: 32 / 9, view: { height: 1440, width: 5120 } },
  ] as const;

  describe('negative cases', () => {
    it.each(WIDE)(
      'never hits the 3x clamp up to 32:9, for a web face 1x or 2x as wide as native (aspect $aspect)',
      ({ view }) => {
        for (const ratio of [1, 2]) {
          expect(stretchOf(view, ratio)).toBeLessThan(3);
        }
      },
    );

    it('leaves the text unstretched at 4:3 when the web face is exactly native width (the reference the 2x face is squeezed from)', () => {
      expect(stretchOf(WIDE[0].view, 1)).toBeCloseTo(1, 6);
      expect(stretchOf(WIDE[0].view, 2)).toBeCloseTo(0.5, 6);
    });
  });

  describe('positive cases', () => {
    it.each(WIDE)(
      'stretches by the screen aspect like SCREEN_STRETCH_X: (W / H) x 0.75 / ratio (aspect $aspect)',
      ({ aspect, view }) => {
        for (const ratio of [1, 2]) {
          expect(stretchOf(view, ratio)).toBeCloseTo((aspect * 0.75) / ratio, 6);
        }
      },
    );
  });
});
