import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { TextdrawCreate } from './types';

import { computeTextdrawLayout } from './textdraw-geometry';
import { buildView, type TextdrawView } from './textdraw-model';
import { TextdrawOverlay } from './textdraw-overlay';

/**
 * REAL capture: Stunt Earth `/skins` (public-run-stuntearth-2026-10-23/run1/textdraws-raw.json
 * `skins` + overlay-screenshot-elements.json), 1280x800 (scale x 2.0, y 800/448 = 1.7857).
 * Raw fields copied verbatim. The server builds its panel out of boxed `_` draws with
 * LetterSize.x 0 (an invisible zero-width glyph, so only the BOX shows): panels, thin border
 * lines from boxes whose TextSize.x lies LEFT of Position.x (and tiny/negative LetterSize.y), and a scrollbar.
 */
const VIEWPORT = { height: 800, width: 1280 };
const SY = 800 / 448;

function box(overrides: Partial<TextdrawCreate>): TextdrawView {
  return buildView({
    Alignment: 0,
    BackgroundColour: { a: 255, b: 0, g: 0, r: 0 },
    BoxColour: { a: 150, b: 255, g: 255, r: 255 },
    Color1: -1,
    Color2: -1,
    LetterColour: { a: 255, b: 255, g: 255, r: 255 },
    LetterSize: { x: 0, y: 1 },
    Model: 0,
    Outline: 0,
    PlayerTextDraw: true,
    Position: { x: 0, y: 0 },
    Proportional: true,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: false,
    Shadow: 0,
    Style: 1,
    Text: '_',
    TextDrawID: 18,
    TextSize: { x: 0, y: 19 },
    UseBox: true,
    Zoom: 1,
    ...overrides,
  });
}

function layoutOf(target: TextdrawView): ReturnType<typeof computeTextdrawLayout> {
  return computeTextdrawLayout(target.draw, target.runs, VIEWPORT);
}

function rectOf(target: TextdrawView): { bottom: number; left: number; right: number; top: number } {
  const b = layoutOf(target).box;

  return {
    bottom: (b?.top ?? 0) + (b?.height ?? 0),
    left: b?.left ?? 0,
    right: (b?.left ?? 0) + (b?.width ?? 0),
    top: b?.top ?? 0,
  };
}

// Raw payloads (p-number = textdraw id). BoxColour alpha/colour as sent.
const P18 = box({
  BoxColour: { a: 200, b: 0, g: 0, r: 0 },
  LetterSize: { x: 0, y: 0.6 },
  Position: { x: 173, y: 122 },
  TextSize: { x: 462, y: 19 },
});
const P20 = box({
  BoxColour: { a: 150, b: 0, g: 0, r: 0 },
  LetterSize: { x: 0, y: 21.6 },
  Position: { x: 173, y: 131 },
  TextSize: { x: 462, y: 19 },
});
const P21 = box({
  BoxColour: { a: 100, b: 0, g: 0, r: 0 },
  LetterSize: { x: 0, y: 18.3 },
  Position: { x: 177, y: 135 },
  TextSize: { x: 458, y: 19 },
});
const P22 = box({ LetterSize: { x: 0, y: 18.5 }, Position: { x: 177, y: 134 }, TextSize: { x: 173, y: 19 } });
const P23 = box({ LetterSize: { x: 0, y: 18.3 }, Position: { x: 454, y: 135 }, TextSize: { x: 452, y: 19 } });
const P24 = box({ LetterSize: { x: 0, y: 18.3 }, Position: { x: 461, y: 135 }, TextSize: { x: 459, y: 19 } });
const P25 = box({ LetterSize: { x: 0, y: -0.3 }, Position: { x: 462, y: 134 }, TextSize: { x: 174, y: 19 } });
const P26 = box({ LetterSize: { x: 0, y: -0.4 }, Position: { x: 462, y: 304.25 }, TextSize: { x: 173, y: 19 } });
const P31 = box({ LetterSize: { x: 0, y: -0.4 }, Position: { x: 302, y: 310 }, TextSize: { x: 253, y: 19 } });
const P32 = box({ LetterSize: { x: 0, y: -0.4 }, Position: { x: 302, y: 324 }, TextSize: { x: 253, y: 19 } });
const P38 = box({ LetterSize: { x: 0, y: -0.4 }, Position: { x: 372, y: 310 }, TextSize: { x: 323, y: 19 } });
const P39 = box({ LetterSize: { x: 0, y: -0.4 }, Position: { x: 372, y: 324 }, TextSize: { x: 323, y: 19 } });

describe('real Stunt Earth /skins boxes (1280x800)', () => {
  describe('negative cases', () => {
    it('draws NO glyph for the zero-width `_` texts: with LetterSize.x 0 they are invisible (the "white rectangles" were their web-font underscores)', () => {
      for (const withMeasurer of [false, true]) {
        const markup = renderToStaticMarkup(
          createElement(TextdrawOverlay, {
            draws: [P20, P21, P22],
            textMeasurer: withMeasurer ? (value: string): number => value.length * 100 : null,
            viewport: VIEWPORT,
          }),
        );

        expect(markup).not.toContain('>_<');
        expect(markup).not.toContain('Arial Black');
      }
    });

    it('does not collapse the swapped-edge boxes to 1 px: p25 and p26 are 568 / 570 px wide lines, not slivers', () => {
      expect(layoutOf(P25).box?.width).toBe(568);
      expect(layoutOf(P26).box?.width).toBe(570);
    });

    it('gives the coinciding-edge box p22 (x 177 vs TextSize.x 173 at scale 2) zero width instead of a 1 px clamp', () => {
      expect(layoutOf(P22).box?.width).toBe(0);
    });

    it('does not give the negative-LetterSize.y lines the 1-line floor height (9.6 px): they are 1.6 / 3.2 px thick', () => {
      expect(layoutOf(P26).box?.height).toBeCloseTo(1.571, 2);
      expect(layoutOf(P25).box?.height).toBeCloseTo(3.179, 2);
    });
  });

  describe('positive cases', () => {
    it('reproduces the measured title bar and panels (GetTextRect LEFT: x-4 .. T+4, lines x 9 x Ly)', () => {
      expect(layoutOf(P18).box).toMatchObject({ left: 342, width: 586 });
      expect(layoutOf(P18).box?.top).toBeCloseTo(213.84, 1);
      expect(layoutOf(P18).box?.height).toBeCloseTo(17.64, 1); // 0.6 x 9 x 1.7857 + 8
      expect(layoutOf(P20).box?.top).toBeCloseTo(229.93, 1);
      expect(layoutOf(P20).box?.height).toBeCloseTo(355.14, 1); // 21.6 x 9 x 1.7857 + 8
      expect(layoutOf(P21).box).toMatchObject({ left: 350, width: 570 });
      expect(layoutOf(P21).box?.height).toBeCloseTo(302.11, 1);
    });

    it('reproduces the 4 px scrollbar edges (T 2 units left of x: width 8 - 2 x 2 = 4)', () => {
      expect(layoutOf(P23).box).toMatchObject({ left: 904, width: 4 });
      expect(layoutOf(P24).box).toMatchObject({ left: 918, width: 4 });
      expect(layoutOf(P23).box?.height).toBeCloseTo(302.11, 1);
    });

    it('turns p25/p26 into the top and bottom border lines of the inner panel p21 (x 350..920)', () => {
      const panel = rectOf(P21);
      const top = rectOf(P25);
      const bottom = rectOf(P26);

      expect(top.left).toBeGreaterThanOrEqual(panel.left - 0.01);
      expect(top.right).toBe(panel.right);
      expect(Math.abs(top.top - panel.top)).toBeLessThan(3); // hairline on the panel's top edge
      expect(bottom.left).toBe(panel.left);
      expect(bottom.right).toBe(panel.right);
      expect(Math.abs(bottom.bottom - panel.bottom)).toBeLessThan(3); // and on its bottom edge
    });

    it('turns p31/p32 and p38/p39 into the top and bottom hairlines of the Back / Next button frames (x 508..600, 648..740)', () => {
      // Frames (style 4 ld_plan:tvbase): (254,309) size (46,13) and (324,309) size (46,13).
      const frames = [
        { bottom: 322 * SY, left: 508, right: 600, top: 309 * SY },
        { bottom: 322 * SY, left: 648, right: 740, top: 309 * SY },
      ];
      const pairs: [TextdrawView, TextdrawView, (typeof frames)[number]][] = [
        [P31, P32, frames[0]],
        [P38, P39, frames[1]],
      ];

      for (const [upper, lower, frame] of pairs) {
        const u = rectOf(upper);
        const l = rectOf(lower);

        expect(Math.abs(u.left - (frame.left + 2))).toBeLessThan(0.01); // 2 px inside the frame's left edge
        expect(u.right).toBe(frame.right);
        expect(l.left).toBe(u.left);
        expect(l.right).toBe(u.right);
        expect(Math.abs(u.top - frame.top)).toBeLessThan(3); // just above the top edge
        expect(Math.abs(l.top - frame.bottom)).toBeLessThan(3); // just under the bottom edge
      }
    });

    it('matches the measured p31 / p38 rects after normalising (x 510..600 and 650..740, y 549.6, 574.6)', () => {
      expect(layoutOf(P31).box).toMatchObject({ left: 510, width: 90 });
      expect(layoutOf(P31).box?.top).toBeCloseTo(549.57, 1);
      expect(layoutOf(P32).box?.top).toBeCloseTo(574.57, 1);
      expect(layoutOf(P38).box).toMatchObject({ left: 650, width: 90 });
      expect(layoutOf(P39).box?.top).toBeCloseTo(574.57, 1);
    });

    it('draws the red scroll thumb p92 (L.y 0.768, T.x 458 at x 455) at the measured 906..920 x 253.1', () => {
      const thumb = box({
        BoxColour: { a: 200, b: 209, g: 84, r: 84 },
        LetterColour: { a: 0, b: 0, g: 0, r: 0 },
        LetterSize: { x: 0, y: 0.7678062319755554 },
        Position: { x: 455, y: 144 },
        TextSize: { x: 458, y: 0 },
      });

      expect(layoutOf(thumb).box).toMatchObject({ left: 906, width: 14 });
      expect(layoutOf(thumb).box?.top).toBeCloseTo(253.14, 1);
      expect(layoutOf(thumb).box?.height).toBeCloseTo(20.34, 1);
    });
  });
});
