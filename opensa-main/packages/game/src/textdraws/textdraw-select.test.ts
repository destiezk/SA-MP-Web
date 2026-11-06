import { describe, expect, it } from 'vitest';

import type { TextdrawCreate } from './types';

import { computeTextdrawLayout } from './textdraw-geometry';
import { applyTextdrawSelectEvent } from './textdraw-layer';
import { buildView, type TextdrawView } from './textdraw-model';
import { clickTargetOf, hitRectOf, hoverView, isCancelKey, selectableHits } from './textdraw-select';

/** 640×448: the design grid is the viewport (scale 1). */
const NATIVE = { height: 448, width: 640 };
const HOVER = { a: 200, b: 0, g: 128, r: 255 };

function view(overrides: Partial<TextdrawCreate> = {}): TextdrawView {
  return buildView({
    Alignment: 1,
    BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
    BoxColour: { a: 0x80, b: 0, g: 0, r: 0 },
    Color1: -1,
    Color2: -1,
    LetterColour: { a: 0xff, b: 0xff, g: 0xff, r: 0xff },
    LetterSize: { x: 0.5, y: 1 },
    Model: 0,
    Outline: 0,
    PlayerTextDraw: false,
    Position: { x: 100, y: 100 },
    Proportional: true,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: true,
    Shadow: 0,
    Style: 1,
    Text: 'Button',
    TextDrawID: 7,
    TextSize: { x: 200, y: 20 },
    UseBox: true,
    Zoom: 1,
    ...overrides,
  });
}

describe('textdraw selection logic', () => {
  describe('negative cases', () => {
    it('gives a non-selectable textdraw no hit rect, even with a box', () => {
      expect(hitRectOf(view({ Selectable: false }), NATIVE)).toBeNull();
    });

    it('gives a selectable textdraw fully off the viewport no hit rect', () => {
      expect(hitRectOf(view({ Position: { x: 5000, y: 5000 }, TextSize: { x: 5100, y: 20 } }), NATIVE)).toBeNull();
    });

    it('lists no hits for an empty snapshot or only non-selectable textdraws', () => {
      expect(selectableHits([], NATIVE)).toEqual([]);
      expect(selectableHits([view({ Selectable: false })], NATIVE)).toEqual([]);
    });

    it('ignores every key but Escape', () => {
      expect(isCancelKey({ key: 'Enter', target: null })).toBe(false);
      expect(isCancelKey({ key: 'escape', target: null })).toBe(false);
    });

    it('leaves Escape to a focused input or the dialog focus host', () => {
      expect(isCancelKey({ key: 'Escape', target: { tagName: 'INPUT' } })).toBe(false);
      expect(isCancelKey({ key: 'Escape', target: { tagName: 'TEXTAREA' } })).toBe(false);
      expect(isCancelKey({ key: 'Escape', target: { tagName: 'DIV' } })).toBe(false);
    });

    it('keeps colour codes embedded in the text when hovered', () => {
      const hovered = hoverView(view({ Text: '~r~Red' }), HOVER);

      expect(hovered.runs).toEqual([{ color: 0x9c1634, kind: 'text', text: 'Red' }]);
    });

    it('does not mutate the original view when hovered', () => {
      const original = view();
      hoverView(original, HOVER);

      expect(original.draw.LetterColour).toEqual({ a: 0xff, b: 0xff, g: 0xff, r: 0xff });
    });

    it('no longer hits the area the retired -5/-10 origin offset used to cover above-left of the label', () => {
      const rect = hitRectOf(view(), NATIVE);
      const retired = { height: 9, left: 95, top: 90, width: 100 }; // (x-5, y-10), old width, one line

      expect(rect).not.toEqual(retired);
      // A point inside the retired rect but above the new one (top 96): a click there must miss.
      const px = 97;
      const py = 92;
      expect(px >= retired.left && py >= retired.top && py <= retired.top + retired.height).toBe(true);
      expect(py < (rect?.top ?? 0)).toBe(true);
    });

    it('does not treat the pad as design units: a click 4 px outside the box on the left misses at any scale', () => {
      const rect = hitRectOf(view(), { height: 1008, width: 1920 });

      expect(rect?.left).toBe(300 - 4);
      expect(300 - 5).toBeLessThan(rect?.left ?? 0);
    });
  });

  describe('positive cases', () => {
    // CFont::GetTextRect at scale 1: left x-4, right wrapx+4, top y-4, bottom y+4+GetHeight*lines (9 per y unit).
    it('hits the GetTextRect box of left-aligned text (x-4 .. TextSize.x+4, y-4 .. y+4+9)', () => {
      expect(hitRectOf(view(), NATIVE)).toEqual({ height: 17, left: 96, top: 96, width: 108 });
    });

    it('centres the box on the anchor for centre alignment (TextSize.y is the width, 4 px pad each side)', () => {
      expect(hitRectOf(view({ Alignment: 4 }), NATIVE)).toEqual({ height: 17, left: 86, top: 96, width: 28 }); // y 20 -> 100 -+ (10 + 4)
    });

    it('uses the box geometry even when the box is not drawn (UseBox false)', () => {
      expect(hitRectOf(view({ UseBox: false }), NATIVE)).toEqual({ height: 17, left: 96, top: 96, width: 108 });
    });

    it('scales the rect with the viewport but not the 4 px pad', () => {
      // scale 2: anchor (200,200); right edge 2*200 = 400 → +4; width 404 - 196 = 208; height 18 + 8.
      expect(hitRectOf(view(), { height: 896, width: 1280 })).toEqual({ height: 26, left: 196, top: 196, width: 208 });
    });

    it('hit rect equals the drawn box, and contains the label anchor and its first line', () => {
      const target = view();
      const hit = hitRectOf(target, NATIVE);
      const drawn = computeTextdrawLayout(target.draw, target.runs, NATIVE).box;

      expect(hit).toEqual(drawn);
      const left = hit?.left ?? 0;
      const top = hit?.top ?? 0;
      expect(100 >= left && 100 <= left + (hit?.width ?? 0)).toBe(true); // anchor x
      expect(100 >= top && 100 + 9 <= top + (hit?.height ?? 0)).toBe(true); // first line pitch
    });

    it('keeps the native label inside its centred button box (real Close payload: TextSize (16, 50), width from y)', () => {
      const close = view({ Alignment: 4, Position: { x: 125, y: 400 }, Text: 'Close', TextSize: { x: 16, y: 50 } });
      const layout = computeTextdrawLayout(close.draw, close.runs, NATIVE);

      expect(hitRectOf(close, NATIVE)?.width).toBe(58); // 50 + 2 × 4
      expect(layout.textWidth).toBe(41.5); // (19+9+21+15+19) × 0.5: 8.25 px of box margin each side
    });

    it('hits the sprite frame, anchored by alignment (left / centre / right)', () => {
      const sprite = { Position: { x: 300, y: 200 }, Style: 4, Text: 'ld_spac:white', TextSize: { x: 60, y: 30 } };

      expect(hitRectOf(view({ ...sprite, Alignment: 1 }), NATIVE)).toEqual({
        height: 30,
        left: 300,
        top: 200,
        width: 60,
      });
      expect(hitRectOf(view({ ...sprite, Alignment: 4 }), NATIVE)).toEqual({
        height: 30,
        left: 270,
        top: 200,
        width: 60,
      });
      expect(hitRectOf(view({ ...sprite, Alignment: 2 }), NATIVE)).toEqual({
        height: 30,
        left: 240,
        top: 200,
        width: 60,
      });
    });

    it('lists only the selectable textdraws, in draw order', () => {
      const hits = selectableHits(
        [view({ TextDrawID: 1 }), view({ Selectable: false, TextDrawID: 2 }), view({ TextDrawID: 3 })],
        NATIVE,
      );

      expect(hits.map((hit) => hit.view.key)).toEqual(['g1', 'g3']);
    });

    it('names the clicked pool and slot (global and per-player)', () => {
      expect(clickTargetOf(view({ TextDrawID: 12 }))).toEqual({ playerTextDraw: false, textDrawId: 12 });
      expect(clickTargetOf(view({ PlayerTextDraw: true, TextDrawID: 3 }))).toEqual({
        playerTextDraw: true,
        textDrawId: 3,
      });
    });

    it('recolours un-embedded text with the hover colour, keeping its alpha', () => {
      const hovered = hoverView(view(), HOVER);

      expect(hovered.draw.LetterColour).toEqual(HOVER);
      expect(hovered.runs).toEqual([{ color: 0xff8000, kind: 'text', text: 'Button' }]);
      expect(hovered.key).toBe('g7');
    });

    it('cancels on Escape when the game owns the keyboard', () => {
      expect(isCancelKey({ key: 'Escape', target: { tagName: 'BODY' } })).toBe(true);
      expect(isCancelKey({ key: 'Escape', target: { tagName: 'CANVAS' } })).toBe(true);
      expect(isCancelKey({ key: 'Escape', target: null })).toBe(true);
    });

    it('maps RPC 83 begin/end events onto the selection state', () => {
      expect(applyTextdrawSelectEvent({ hoverColour: HOVER, type: 'begin' })).toEqual({ hoverColour: HOVER });
      expect(applyTextdrawSelectEvent({ type: 'end' })).toBeNull();
    });
  });
});
