import { describe, expect, it } from 'vitest';

import type { TextdrawCreate } from './types';

import { bytesPerCall } from '../diagnostics/alloc-probe';
import { computeTextdrawLayout, hitLayoutOf, layoutOf } from './textdraw-geometry';
import { buildView, type TextdrawView } from './textdraw-model';
import { hitRectOf, selectableHits } from './textdraw-select';

const VIEWPORT = { height: 800, width: 1280 };

function random(seed: number): () => number {
  let state = seed;

  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function view(overrides: Partial<TextdrawCreate> = {}): TextdrawView {
  return buildView({
    Alignment: 1,
    BackgroundColour: { a: 255, b: 0, g: 0, r: 0 },
    BoxColour: { a: 100, b: 0, g: 0, r: 0 },
    Color1: -1,
    Color2: -1,
    LetterColour: { a: 255, b: 255, g: 255, r: 255 },
    LetterSize: { x: 0.4, y: 1.2 },
    Model: 0,
    Outline: 1,
    PlayerTextDraw: false,
    Position: { x: 320, y: 224 },
    Proportional: true,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: true,
    Shadow: 0,
    Style: 1,
    Text: '~y~Hello ~w~world~n~second line of text that is long enough to wrap around',
    TextDrawID: 7,
    TextSize: { x: 200, y: 17 },
    UseBox: false,
    Zoom: 1,
    ...overrides,
  });
}

function randomView(next: () => number, id: number): TextdrawView {
  const pick = <T>(values: readonly T[]): T => values[Math.floor(next() * values.length)];
  const texts = ['~y~S~w~TUNT ~y~E~w~ARTH', '_', 'Next', 'a b c d e f g h i j k l m n o p q r s t u v w x y z', '~r~~h~Red~n~~b~Blue', 'Привет мир', ''];

  return buildView({
    Alignment: pick([0, 1, 2, 3]),
    BackgroundColour: { a: 255, b: 0, g: 0, r: 0 },
    BoxColour: { a: Math.floor(next() * 256), b: 0, g: 0, r: 0 },
    Color1: -1,
    Color2: -1,
    LetterColour: { a: 255, b: 255, g: 255, r: 255 },
    LetterSize: { x: next() * 2 - (next() < 0.1 ? 0.5 : 0), y: next() * 3 - (next() < 0.1 ? 1 : 0) },
    Model: 0,
    Outline: pick([0, 0, 1, 2]),
    PlayerTextDraw: next() < 0.5,
    Position: { x: next() * 700 - 30, y: next() * 500 - 30 },
    Proportional: next() < 0.8,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: next() < 0.6,
    Shadow: pick([0, 1, 2]),
    Style: pick([0, 1, 2, 3, 4, 5]),
    Text: pick(texts),
    TextDrawID: id,
    TextSize: { x: next() * 700 - 50, y: next() * 120 },
    UseBox: next() < 0.5,
    Zoom: 1,
  });
}

describe('textdraw layout cache', () => {
  describe('negative cases', () => {
    it('recomputes when the viewport size changes (a resize must re-layout)', () => {
      const v = view();
      const small = layoutOf(v.draw, v.runs, { height: 448, width: 640 });
      const big = layoutOf(v.draw, v.runs, { height: 896, width: 1280 });
      expect(big).not.toBe(small);
      expect(big).toEqual(computeTextdrawLayout(v.draw, v.runs, { height: 896, width: 1280 }));
      expect(small).toEqual(computeTextdrawLayout(v.draw, v.runs, { height: 448, width: 640 }));
    });

    it('recomputes when the draw object differs even with the same runs (a replaced create payload)', () => {
      const v = view();
      const before = layoutOf(v.draw, v.runs, VIEWPORT);
      const moved = { ...v.draw, Position: { x: 10, y: 10 } };
      const after = layoutOf(moved, v.runs, VIEWPORT);
      expect(after).not.toBe(before);
      expect(after).toEqual(computeTextdrawLayout(moved, v.runs, VIEWPORT));
      expect(after.left).not.toBe(before.left);
    });

    it('a new view (setString / hover build one) never reads another view\'s layout', () => {
      const a = view({ Text: 'first' });
      const b = view({ Text: 'a much longer second text' });
      expect(layoutOf(a.draw, a.runs, VIEWPORT).textWidth).not.toBe(layoutOf(b.draw, b.runs, VIEWPORT).textWidth);
    });

    it('keeps the plain and the hit layout apart: the hit layout always has the box, the drawn one only with UseBox', () => {
      const v = view({ UseBox: false });
      expect(layoutOf(v.draw, v.runs, VIEWPORT).box).toBeNull();
      expect(hitLayoutOf(v.draw, v.runs, VIEWPORT).box).not.toBeNull();
      expect(layoutOf(v.draw, v.runs, VIEWPORT).box).toBeNull(); // the hit call did not poison the plain entry
    });

    it('hitRectOf is still null for a non-selectable view and for one fully off the viewport', () => {
      expect(hitRectOf(view({ Selectable: false }), VIEWPORT)).toBeNull();
      expect(hitRectOf(view({ Position: { x: 5000, y: 5000 } }), VIEWPORT)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('returns the very same layout object for the same view and viewport size (any viewport object)', () => {
      const v = view();
      const first = layoutOf(v.draw, v.runs, VIEWPORT);
      expect(layoutOf(v.draw, v.runs, { ...VIEWPORT })).toBe(first);
      expect(hitLayoutOf(v.draw, v.runs, VIEWPORT)).toBe(hitLayoutOf(v.draw, v.runs, { ...VIEWPORT }));
    });

    it('equals computeTextdrawLayout for 4000 seeded random draws at two viewports, repeated (cold and warm)', () => {
      const next = random(0xbeef);
      const views = Array.from({ length: 2000 }, (_, i) => randomView(next, i));
      for (const size of [VIEWPORT, { height: 448, width: 640 }]) {
        for (let pass = 0; pass < 2; pass++) {
          for (const v of views) {
            expect(layoutOf(v.draw, v.runs, size)).toEqual(computeTextdrawLayout(v.draw, v.runs, size));
          }
        }
      }
    });

    it('hit layouts and hit rects equal the uncached UseBox:true computation for random draws', () => {
      const next = random(0xfeed);
      for (let i = 0; i < 1500; i++) {
        const v = randomView(next, i);
        const expected = computeTextdrawLayout({ ...v.draw, UseBox: true }, v.runs, VIEWPORT);
        expect(hitLayoutOf(v.draw, v.runs, VIEWPORT)).toEqual(expected);
        expect(hitLayoutOf(v.draw, v.runs, VIEWPORT)).toEqual(expected); // warm
        expect(hitRectOf(v, VIEWPORT)).toEqual(!v.draw.Selectable || !expected.visible ? null : hitRectFrom(expected));
      }
      const views = Array.from({ length: 60 }, (_, i) => randomView(next, i));
      expect(selectableHits(views, VIEWPORT).map((hit) => hit.view)).toEqual(views.filter((v) => hitRectOf(v, VIEWPORT) !== null));
    });

    it('a warm lookup allocates (almost) nothing; the layout it replaces cost ~5 KB for this text', () => {
      const v = view();
      layoutOf(v.draw, v.runs, VIEWPORT);
      let sink = 0;
      const warm = bytesPerCall(() => {
        sink += layoutOf(v.draw, v.runs, VIEWPORT).lines.length;
      });
      const cold = bytesPerCall(() => {
        sink += computeTextdrawLayout(v.draw, v.runs, VIEWPORT).lines.length;
      }, 4_000);
      expect(sink).toBeGreaterThan(0);
      expect(warm).toBeLessThan(16);
      expect(cold).toBeGreaterThan(warm * 50);
    });
  });
});

/** The rect `hitRectOf` derives from a UseBox layout (same rules as textdraw-select.ts). */
function hitRectFrom(layout: ReturnType<typeof computeTextdrawLayout>): ReturnType<typeof hitRectOf> {
  if (layout.frame !== null) {
    const shift = layout.anchorTransform === 'translateX(-50%)' ? 0.5 : layout.anchorTransform === 'translateX(-100%)' ? 1 : 0;

    return { height: layout.frame.height, left: layout.left - layout.frame.width * shift, top: layout.top, width: layout.frame.width };
  }

  return layout.box;
}
