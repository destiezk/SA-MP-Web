import { describe, expect, it } from 'vitest';

import type { TextdrawCreate } from './types';

import { computeTextdrawLayout } from './textdraw-geometry';
import { buildView, type TextdrawView } from './textdraw-model';
import { hitRectOf, selectableHits } from './textdraw-select';

/**
 * REAL capture: RevolutionX `/skins` at 1280x800 (public-run-revx-2026-10-23 (historical report, removed)
 * skins-geometry.json + 10-skins-grid.png). The selectable textdraws' raw fields (x, y, size, style,
 * alignment, useBox, model) are copied from `hits[].info`; the harness measured the DOM rect each one
 * ended up with. LetterSize.y is NOT in the dump: it is inverted from the measured label heights
 * (height = lines * 9 * Ly * 1.7857): Close/Prev/Next/1/15 = 1.1, Skins title = 3.0, tile numbers = 0.65.
 * Numbers marked RECONSTRUCTED below are derived that way, not raw payload.
 */
const VIEWPORT = { height: 800, width: 1280 }; // scale x 2.0, y 800 / 448 = 1.785714...

function view(overrides: Partial<TextdrawCreate>): TextdrawView {
  return buildView({
    Alignment: 0,
    BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
    BoxColour: { a: 0x80, b: 0, g: 0, r: 0 },
    Color1: -1,
    Color2: -1,
    LetterColour: { a: 0xff, b: 0xff, g: 0xff, r: 0xff },
    LetterSize: { x: 0.5, y: 1.1 },
    Model: 0,
    Outline: 0,
    PlayerTextDraw: true,
    Position: { x: 0, y: 0 },
    Proportional: true,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: true,
    Shadow: 0,
    Style: 1,
    Text: '',
    TextDrawID: 60,
    TextSize: { x: 0, y: 0 },
    UseBox: true,
    Zoom: 1,
    ...overrides,
  });
}

/** The three buttons: raw info + the hit rect the live code produced in the capture. */
const BUTTONS = [
  { rect: { height: 25.671875, left: 986, top: 728.140625, width: 108 }, text: 'Next', x: 520 },
  { rect: { height: 25.671875, left: 866, top: 728.140625, width: 108 }, text: 'Prev', x: 460 },
  { rect: { height: 25.671875, left: 196, top: 728.140625, width: 108 }, text: 'Close', x: 125 },
] as const;

function button(text: string, x: number): TextdrawView {
  return view({ Alignment: 4, Position: { x, y: 410 }, Text: text, TextSize: { x: 16, y: 50 } });
}

/** Tile i of the 7x3 grid: raw (x, y) = (100 + 61 col, 177.9 + 71 row) as float32, size (60, 70), style 5, alignment 0, no box. */
function tile(index: number): TextdrawView {
  const col = index % 7;
  const row = Math.floor(index / 7);

  return view({
    Model: index,
    Position: { x: 100 + 61 * col, y: Math.fround(177.9 + 71 * row) },
    Style: 5,
    TextSize: { x: 60, y: 70 },
    UseBox: false,
  });
}

const TILE_ROW_TOPS = [317.671875, 444.453125, 571.25]; // measured rect.y per row

function expectRectClose(
  actual: null | { height: number; left: number; top: number; width: number },
  want: object,
): void {
  const a = actual as Record<string, number>;
  const w = want as Record<string, number>;
  for (const key of ['height', 'left', 'top', 'width']) {
    expect(a[key]).toBeCloseTo(w[key], 1); // the DOM snaps to 1/64 px
  }
}

describe('real /skins capture (RevolutionX, 1280x800)', () => {
  describe('negative cases', () => {
    it('no longer hits the region above the Close label where the retired -5/-10 offset put its box', () => {
      // Old rule on this grid: left (125 - 8 - 5) * 2 = 224, top (410 - 10) * 1.7857 = 714.3, so (240, 722) was a hit.
      const hits = selectableHits([button('Close', 125)], VIEWPORT);

      expect(hits).toHaveLength(1);
      const rect = hitRectOf(button('Close', 125), VIEWPORT);
      expect(240 >= (rect?.left ?? 0) && 240 <= (rect?.left ?? 0) + (rect?.width ?? 0)).toBe(true);
      expect(722 < (rect?.top ?? 0)).toBe(true); // above the new rect: a miss
    });

    it('does not place the last tile row on the 480-grid position (649.8 px): the 448 grid ends it at 696.25 px', () => {
      const rect = hitRectOf(tile(20), VIEWPORT);
      const bottom = (rect?.top ?? 0) + (rect?.height ?? 0);

      expect(bottom).toBeCloseTo(696.25, 1);
      expect(Math.abs(bottom - (319.9 + 70) * (800 / 480))).toBeGreaterThan(40);
    });

    it('draws no box for the style-5 tiles even though they are selectable (the frame is the hit rect)', () => {
      const target = tile(3);

      expect(computeTextdrawLayout(target.draw, target.runs, VIEWPORT).box).toBeNull();
      expect(computeTextdrawLayout(target.draw, target.runs, VIEWPORT).frame).not.toBeNull();
    });
  });

  describe('positive cases', () => {
    it('reproduces all 21 measured tile rects (frame = [Position, Position + TextSize], pitch 61 x 71, gap 1)', () => {
      for (let index = 0; index < 21; index++) {
        const col = index % 7;
        const row = Math.floor(index / 7);

        expectRectClose(hitRectOf(tile(index), VIEWPORT), {
          height: 125, // 70 * 1.7857
          left: 200 + 122 * col, // (100 + 61 col) * 2
          top: TILE_ROW_TOPS[row],
          width: 120,
        });
      }
    });

    it('lays the tiles out edge to edge with a 1 design-unit gap, which only holds if TextSize is (w, h) from the top-left', () => {
      const first = hitRectOf(tile(0), VIEWPORT);
      const second = hitRectOf(tile(1), VIEWPORT);
      const below = hitRectOf(tile(7), VIEWPORT);

      expect((second?.left ?? 0) - ((first?.left ?? 0) + (first?.width ?? 0))).toBeCloseTo(2, 5); // 1 unit * 2.0
      expect((below?.top ?? 0) - ((first?.top ?? 0) + (first?.height ?? 0))).toBeCloseTo(1.7857, 3); // 1 unit * 1.7857
    });

    it.each(BUTTONS)(
      'reproduces the $text hit rect (centre box: width = TextSize.y 50 x 2 + 8 px pad; the round-2 capture drew 40 px from TextSize.x 16)',
      ({ rect, text, x }) => {
        expectRectClose(hitRectOf(button(text, x), VIEWPORT), rect);
      },
    );

    it('keeps each button box centred on its label anchor (x * 2) and tight around one line (height = 1.1 * 9 * 1.7857 + 8)', () => {
      for (const { text, x } of BUTTONS) {
        const rect = hitRectOf(button(text, x), VIEWPORT);

        expect((rect?.left ?? 0) + (rect?.width ?? 0) / 2).toBeCloseTo(x * 2, 5);
        expect(rect?.height).toBeCloseTo(1.1 * 9 * (800 / 448) + 8, 1);
      }
    });

    it('reproduces the measured label tops: Close label top 732.14 (410 * 1.7857), tile numbers at (+2, +2) inside the tile', () => {
      const close = computeTextdrawLayout(button('Close', 125).draw, button('Close', 125).runs, VIEWPORT);
      const number = view({
        LetterSize: { x: 0.5, y: 0.65 },
        Position: { x: 102, y: Math.fround(179.9) },
        Selectable: false,
        Text: '0',
        UseBox: false,
      });
      const numberLayout = computeTextdrawLayout(number.draw, number.runs, VIEWPORT);

      expect(close.top).toBeCloseTo(732.14, 1);
      expect(numberLayout.left).toBe(204); // measured label x
      expect(numberLayout.top).toBeCloseTo(321.25, 1);
      expect(numberLayout.lineHeight).toBeCloseTo(0.65 * 9 * (800 / 448), 1); // measured height 10.45
    });

    it('RECONSTRUCTED title (Ly 3.0, y 130) and counter (Ly 1.1, y 145): measured tops 232.14 and 258.92, heights 48.22 / 17.67', () => {
      const title = view({
        LetterSize: { x: 0.5, y: 3 },
        Position: { x: 75, y: 130 },
        Selectable: false,
        Text: 'Skins',
        UseBox: false,
      });
      const counter = view({ Position: { x: 520, y: 145 }, Selectable: false, Text: '1/15', UseBox: false });
      const titleLayout = computeTextdrawLayout(title.draw, title.runs, VIEWPORT);
      const counterLayout = computeTextdrawLayout(counter.draw, counter.runs, VIEWPORT);

      expect(titleLayout.top).toBeCloseTo(232.14, 1);
      expect(titleLayout.lineHeight).toBeCloseTo(48.21, 1);
      expect(counterLayout.top).toBeCloseTo(258.93, 1);
      expect(counterLayout.lineHeight).toBeCloseTo(17.68, 1);
    });

    it('RAW panel (run3 textdraws-raw.json p57: style 0, (75,150), LetterSize (5,5), TextSize (550,180), 44 spaces + ~n~): 6 lines, box 146..1104 x 263.8..754.0', () => {
      const panel = view({
        BoxColour: { a: 153, b: 0, g: 0, r: 0 },
        LetterSize: { x: 5, y: 5 },
        Position: { x: 75, y: 150 },
        Selectable: false,
        Style: 0,
        Text: `${' '.repeat(44)}~n~`,
        TextSize: { x: 550, y: 180 },
      });
      const layout = computeTextdrawLayout(panel.draw, panel.runs, VIEWPORT);
      const box = layout.box;

      expect(layout.lines).toHaveLength(6); // 9+9+9+9+8 spaces, then the empty ~n~ line
      expect(box?.left).toBe(146);
      expect((box?.left ?? 0) + (box?.width ?? 0)).toBe(1104);
      expect(box?.top).toBeCloseTo(263.84, 1);
      expect(box?.height).toBeCloseTo(6 * 9 * 5 * (800 / 448) + 8, 5); // 490.14
      expect((box?.top ?? 0) + (box?.height ?? 0)).toBeCloseTo(754.0, 1);
    });

    it('the wrapped panel encloses the whole grid, the title, the counter and the three buttons, and stops above the bottom labels', () => {
      const panel = view({
        LetterSize: { x: 5, y: 5 },
        Position: { x: 75, y: 150 },
        Selectable: false,
        Style: 0,
        Text: `${' '.repeat(44)}~n~`,
        TextSize: { x: 550, y: 180 },
      });
      const box = computeTextdrawLayout(panel.draw, panel.runs, VIEWPORT).box;
      const right = (box?.left ?? 0) + (box?.width ?? 0);
      const bottom = (box?.top ?? 0) + (box?.height ?? 0);
      const inside = (rect: null | { height: number; left: number; top: number; width: number }): boolean =>
        rect !== null &&
        rect.left >= (box?.left ?? 0) &&
        rect.left + rect.width <= right &&
        rect.top >= (box?.top ?? 0) &&
        rect.top + rect.height <= bottom;

      for (let index = 0; index < 21; index++) {
        expect(inside(hitRectOf(tile(index), VIEWPORT))).toBe(true);
      }
      for (const { text, x } of BUTTONS) {
        expect(inside(hitRectOf(button(text, x), VIEWPORT))).toBe(true);
      }
      expect(bottom).toBeLessThan(430 * (800 / 448)); // the bottom label row (y 429..437 design) starts at 766 px
    });
  });
});
