import { describe, expect, it } from 'vitest';

import type { TextdrawRun } from './textdraw-model';
import type { TextdrawCreate } from './types';

import {
  BOX_PADDING_PX,
  computeTextdrawLayout,
  DESIGN_HEIGHT,
  DESIGN_WIDTH,
  LETTER_HEIGHT_PX_PER_UNIT,
  LINE_PITCH_PX_PER_UNIT,
} from './textdraw-geometry';

/** 640×448 → 1:1 (the design grid IS the viewport). */
const NATIVE = { height: 448, width: 640 };
/** 640×448 → uniform ×2. */
const DOUBLE = { height: 896, width: 1280 };
/** 640×448 → non-uniform ×3 / ×2.25 (the widescreen aspect caveat). */
const WIDE = { height: 1008, width: 1920 };

function draw(overrides: Partial<TextdrawCreate> = {}): TextdrawCreate {
  return {
    Alignment: 0,
    BackgroundColour: { a: 0xff, b: 0, g: 0, r: 0 },
    BoxColour: { a: 0x7f, b: 0, g: 0, r: 0 },
    Color1: -1,
    Color2: -1,
    LetterColour: { a: 0xff, b: 0xff, g: 0xff, r: 0xff },
    LetterSize: { x: 0.5, y: 1 },
    Model: 0,
    Outline: 0,
    PlayerTextDraw: false,
    Position: { x: 100, y: 200 },
    Proportional: true,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: false,
    Shadow: 0,
    Style: 1,
    Text: 'hi',
    TextDrawID: 1,
    TextSize: { x: 300, y: 50 },
    UseBox: false,
    Zoom: 1,
    ...overrides,
  };
}

function runs(lines: string[]): TextdrawRun[] {
  return lines.flatMap((line, index): TextdrawRun[] =>
    index === 0
      ? [{ color: null, kind: 'text' as const, text: line }]
      : [{ kind: 'newline' as const }, { color: null, kind: 'text' as const, text: line }],
  );
}

describe('computeTextdrawLayout', () => {
  describe('negative cases (off-screen behaviour)', () => {
    it('culls a draw anchored fully right of the viewport', () => {
      expect(computeTextdrawLayout(draw({ Position: { x: 700, y: 240 } }), runs(['hi']), NATIVE).visible).toBe(false);
    });

    it('culls a draw anchored fully below the 448-high grid (480 is not the bottom edge)', () => {
      expect(computeTextdrawLayout(draw({ Position: { x: 100, y: 450 } }), runs(['hi']), NATIVE).visible).toBe(false);
      expect(computeTextdrawLayout(draw({ Position: { x: 100, y: 440 } }), runs(['hi']), NATIVE).visible).toBe(true);
    });

    it('culls a draw anchored fully above the viewport', () => {
      // y=-50 with a 9 px line pitch: the rect ends at -41, short of the top edge.
      expect(computeTextdrawLayout(draw({ Position: { x: 100, y: -50 } }), runs(['hi']), NATIVE).visible).toBe(false);
    });

    it('keeps partially off-screen draws visible (they clip via overflow)', () => {
      const pokingLeft = computeTextdrawLayout(
        draw({ Position: { x: 630, y: 240 } }),
        runs(['hi!!!!!!!!!!!!!!!!']),
        NATIVE,
      );
      const pokingTop = computeTextdrawLayout(draw({ Position: { x: 100, y: -5 } }), runs(['hi']), NATIVE);
      expect(pokingLeft.visible).toBe(true);
      expect(pokingTop.visible).toBe(true);
    });

    it('never clamps coordinates — SA does not, the browser clips instead', () => {
      const layout = computeTextdrawLayout(draw({ Position: { x: 700, y: 240 } }), runs(['hi']), NATIVE);
      expect(layout.left).toBe(700); // raw, not pulled back to the edge
    });

    it('omits the box when UseBox is off', () => {
      expect(computeTextdrawLayout(draw({ UseBox: false }), runs(['hi']), DOUBLE).box).toBeNull();
    });

    it('never draws a box for sprite (4) and model-preview (5) frames', () => {
      for (const style of [4, 5]) {
        const layout = computeTextdrawLayout(draw({ Style: style, UseBox: true }), runs([]), DOUBLE);
        expect(layout.box).toBeNull(); // a frame is never also a box
      }
    });

    it('keeps text styles frame-less', () => {
      expect(computeTextdrawLayout(draw({ Style: 3 }), runs(['hi']), DOUBLE).frame).toBeNull();
    });

    it('does NOT shift the box by the retired -5/-10 design-unit origin offset', () => {
      const layout = computeTextdrawLayout(draw({ Position: { x: 100, y: 200 }, UseBox: true }), runs(['hi']), DOUBLE);

      expect(layout.box?.left).not.toBe((100 - 5) * 2);
      expect(layout.box?.top).not.toBe((200 - 10) * 2);
    });

    it('drops the shadow when an outline is set (CHud::DrawScriptText: SetEdge instead of SetDropShadowPosition)', () => {
      const layout = computeTextdrawLayout(draw({ Outline: 1, Shadow: 2 }), runs(['hi']), DOUBLE);

      expect(layout.shadow).toBeNull();
      expect(layout.outline).not.toBeNull();
    });

    it('keeps a centred text poking in from the left edge by its native half-width (anchor alone would cull it)', () => {
      // CENTER at x=-20, "hhhhhhhh" = 76 px: rect [-58, 18] reaches the screen; a zero-width estimate would sit at -20.
      const layout = computeTextdrawLayout(
        draw({ Alignment: 4, Position: { x: -20, y: 200 } }),
        runs(['hhhhhhhh']),
        NATIVE,
      );

      expect(layout.visible).toBe(true);
      expect(
        computeTextdrawLayout(draw({ Alignment: 4, Position: { x: -50, y: 200 } }), runs(['hi']), NATIVE).visible,
      ).toBe(false);
    });

    it('culls a short right-aligned text just past the right edge but keeps a wide one that reaches back in', () => {
      // Style 1, LetterSize.x 0.5: "hi" = (19+9)*0.5 = 14 px, "hhhhhhhh" = 8*19*0.5 = 76 px; anchor x=700 → rect starts 700 - w.
      const pos = { Alignment: 2, Position: { x: 700, y: 200 } };

      expect(computeTextdrawLayout(draw(pos), runs(['hi']), NATIVE).visible).toBe(false);
      expect(computeTextdrawLayout(draw(pos), runs(['hhhhhhhh']), NATIVE).visible).toBe(true);
    });

    it('culls a frame draw anchored fully off-screen', () => {
      const layout = computeTextdrawLayout(
        draw({ Position: { x: 700, y: 240 }, Style: 4, TextSize: { x: 60, y: 30 } }),
        runs([]),
        NATIVE,
      );
      expect(layout.visible).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('pins the evidence constants: 640x448 grid (DEFAULT_SCREEN_HEIGHT), 9 px pitch, 4 px box pad', () => {
      expect([DESIGN_WIDTH, DESIGN_HEIGHT]).toEqual([640, 448]);
      expect(LINE_PITCH_PX_PER_UNIT).toBe(9);
      expect(BOX_PADDING_PX).toBe(4);
    });

    it('scales the 640×448 design grid onto the viewport', () => {
      const doubled = computeTextdrawLayout(draw({ Position: { x: 320, y: 224 } }), runs(['hi']), DOUBLE);
      expect(doubled.left).toBe(640);
      expect(doubled.top).toBe(448);

      const wide = computeTextdrawLayout(draw({ Position: { x: 320, y: 224 } }), runs(['hi']), WIDE);
      expect(wide.left).toBe(960); // ×3
      expect(wide.top).toBe(504); // ×2.25 — non-uniform, like SA's stretched grid
    });

    it('maps LetterSize.y to a glyph cell (10/unit) and a line pitch (9/unit) through the design grid', () => {
      const one = computeTextdrawLayout(draw({ LetterSize: { x: 0.5, y: 1 } }), runs(['hi']), DOUBLE);
      expect(one.fontSize).toBe(LETTER_HEIGHT_PX_PER_UNIT * 2);
      expect(one.lineHeight).toBe(18); // CFont::GetHeight = 9 × y design px, ×2 scale

      const big = computeTextdrawLayout(draw({ LetterSize: { x: 0.5, y: 2 } }), runs(['hi']), DOUBLE);
      expect(big.fontSize).toBe(40);
      expect(big.lineHeight).toBe(36);
    });

    it('floors a zero letter height at 1 design px and caps absurd ones at the design height', () => {
      expect(computeTextdrawLayout(draw({ LetterSize: { x: 0.5, y: 0 } }), runs(['hi']), DOUBLE).fontSize).toBe(2);
      expect(computeTextdrawLayout(draw({ LetterSize: { x: 0.5, y: 1000 } }), runs(['hi']), DOUBLE).fontSize).toBe(
        DESIGN_HEIGHT * 2,
      );
    });

    it('sizes glyphs and line pitch with the Y scale and the shadow/outline per axis on a non-square viewport', () => {
      const layout = computeTextdrawLayout(draw({ Outline: 0, Shadow: 2 }), runs(['hi']), WIDE); // scale 3 x 2.25
      const outlined = computeTextdrawLayout(draw({ Outline: 2 }), runs(['hi']), WIDE);

      expect(layout.fontSize).toBe(22.5); // 10 design px × scaleY 2.25 (not × 3)
      expect(layout.lineHeight).toBe(20.25); // 9 × 2.25
      expect(layout.shadow).toEqual({ dx: 6, dy: 4.5 }); // 2 × 3, 2 × 2.25
      expect(outlined.outline).toEqual({ width: 5.25 }); // 2 × (3 + 2.25) / 2
    });

    it('sanitizes NaN positions to 0 instead of poisoning the layout', () => {
      const layout = computeTextdrawLayout(draw({ Position: { x: Number.NaN, y: 240 } }), runs(['hi']), NATIVE);
      expect(layout.left).toBe(0);
      expect(Number.isNaN(layout.top)).toBe(false);
    });

    it('maps alignment flags to anchors and text alignment', () => {
      // Wire codes (open.mp TextDraws/textdraw.hpp): Default=0, Left=1, Right=2, Center=4.
      const left = computeTextdrawLayout(draw({ Alignment: 0 }), runs(['hi']), NATIVE);
      expect(left.anchorTransform).toBe('none');
      expect(left.textAlign).toBe('left');

      const explicitLeft = computeTextdrawLayout(draw({ Alignment: 1 }), runs(['hi']), NATIVE);
      expect(explicitLeft.anchorTransform).toBe('none');
      expect(explicitLeft.textAlign).toBe('left');

      const center = computeTextdrawLayout(draw({ Alignment: 4 }), runs(['hi']), NATIVE);
      expect(center.anchorTransform).toBe('translateX(-50%)');
      expect(center.textAlign).toBe('center');

      const right = computeTextdrawLayout(draw({ Alignment: 2 }), runs(['hi']), NATIVE);
      expect(right.anchorTransform).toBe('translateX(-100%)');
      expect(right.textAlign).toBe('right');

      const unknown = computeTextdrawLayout(draw({ Alignment: 3 }), runs(['hi']), NATIVE);
      expect(unknown.anchorTransform).toBe('none'); // SA clamps junk flags left
    });

    it('scales shadow and outline sizes with the grid', () => {
      const shadowed = computeTextdrawLayout(draw({ Shadow: 2 }), runs(['hi']), DOUBLE);
      expect(shadowed.shadow).toEqual({ dx: 4, dy: 4 });
      expect(shadowed.outline).toBeNull();

      const outlined = computeTextdrawLayout(draw({ Outline: 2 }), runs(['hi']), DOUBLE);
      expect(outlined.shadow).toBeNull();
      expect(outlined.outline).toEqual({ width: 4 }); // (scaleX + scaleY) / 2

      expect(computeTextdrawLayout(draw({ Outline: 0, Shadow: 0 }), runs(['hi']), DOUBLE)).toMatchObject({
        outline: null,
        shadow: null,
      });
    });

    // The next four are CFont::GetTextRect (Font.cpp:675-691) worked by hand at scale 2:
    // text anchor (x, y) in px; a literal 4 px pad; bottom = y + 4 + GetHeight * lines.
    it('sizes a left-aligned box from x-4 to wrapx+4 (TextSize.x is the absolute right edge)', () => {
      const layout = computeTextdrawLayout(
        draw({ Position: { x: 100, y: 200 }, TextSize: { x: 300, y: 50 }, UseBox: true }),
        runs(['hi']),
        DOUBLE,
      );
      expect(layout.box).toEqual({
        height: 26, // 4 + 1 line × 18 + 4 (rect.top 396 .. rect.bottom 422)
        left: 196, // x 200 - 4
        top: 396, // y 400 - 4
        width: 408, // wrapx 600 + 4 - 196
      });
    });

    it('sizes a right-aligned box from the absolute left edge - 4 back to the anchor', () => {
      const layout = computeTextdrawLayout(
        draw({ Alignment: 2, Position: { x: 400, y: 200 }, TextSize: { x: 100, y: 50 }, UseBox: true }),
        runs(['hi']),
        DOUBLE,
      );
      expect(layout.box).toEqual({
        height: 26,
        left: 196, // rightJustifyWrap 200 - 4
        top: 396,
        width: 604, // right edge = anchor x 800 (no right pad) - 196
      });
    });

    it('treats a centred box TextSize.y as the overall width (x is ignored), padded 4 px each side', () => {
      const layout = computeTextdrawLayout(
        draw({ Alignment: 4, Position: { x: 320, y: 224 }, TextSize: { x: 0, y: 200 }, UseBox: true }),
        runs(['hi']),
        DOUBLE,
      );
      expect(layout.box).toEqual({
        height: 26,
        left: 436, // anchor 640 - (centre 400 / 2 + 4)
        top: 444,
        width: 408, // 400 + 2 × 4
      });
    });

    it('draws a right-aligned box with TextSize.x right of the anchor as the mirrored rect between them (DrawRect does not collapse swapped corners)', () => {
      const layout = computeTextdrawLayout(
        draw({ Alignment: 2, Position: { x: 100, y: 200 }, TextSize: { x: 300, y: 0 }, UseBox: true }),
        runs(['hi']),
        NATIVE,
      );

      // edges: left = TextSize.x - 4 = 296, right = anchor 100 -> region [100, 296]
      expect(layout.box).toMatchObject({ left: 100, width: 196 });
    });

    it('normalises a LEFT box whose TextSize.x is left of the anchor: edges (x-4, T+4) swap, the region between them is drawn', () => {
      const layout = computeTextdrawLayout(
        draw({ Position: { x: 462, y: 100 }, TextSize: { x: 173, y: 19 }, UseBox: true }),
        runs(['_']),
        DOUBLE,
      );

      expect(layout.box).toMatchObject({ left: 350, width: 570 }); // edges 462*2-4 = 920 and 173*2+4 = 350
    });

    it('gives a zero-width box (not a 1 px clamp) when the two edges coincide', () => {
      // x 177 / TextSize.x 173 at scale 2: left edge 350, right edge 350.
      const layout = computeTextdrawLayout(
        draw({ Position: { x: 177, y: 134 }, TextSize: { x: 173, y: 19 }, UseBox: true }),
        runs(['_']),
        DOUBLE,
      );

      expect(layout.box?.width).toBe(0);
    });

    it('uses the SIGNED line pitch for the box: a negative LetterSize.y pulls the bottom edge up (height 8 - 0.4*9*sy)', () => {
      const layout = computeTextdrawLayout(
        draw({ LetterSize: { x: 0, y: -0.4 }, Position: { x: 100, y: 200 }, UseBox: true }),
        runs(['_']),
        DOUBLE,
      );

      expect(layout.box?.height).toBeCloseTo(8 - 0.4 * 9 * 2, 6); // 0.8 px
      expect(layout.box?.top).toBe(396); // y 400 - 4: the top edge does not move
    });

    it('normalises a box whose negative line pitch pushes the bottom edge above the top edge (LetterSize.y -2: edges y-4 and y+4-36)', () => {
      const layout = computeTextdrawLayout(
        draw({ LetterSize: { x: 0, y: -2 }, Position: { x: 100, y: 200 }, UseBox: true }),
        runs(['_']),
        DOUBLE,
      );

      expect(layout.box).toMatchObject({ height: 28, top: 368 }); // edges 396 (y-4) and 400 + 4 - 36 = 368
    });

    it('keeps a box visible for culling even when its zero-width text is not', () => {
      const layout = computeTextdrawLayout(
        draw({ LetterSize: { x: 0, y: 18 }, Position: { x: 100, y: 100 }, TextSize: { x: 300, y: 0 }, UseBox: true }),
        runs(['_']),
        NATIVE,
      );

      expect(layout.textWidth).toBe(0);
      expect(layout.visible).toBe(true);
    });

    it('grows the box height by one line pitch per line', () => {
      const layout = computeTextdrawLayout(draw({ UseBox: true }), runs(['a', 'b', 'c']), DOUBLE);
      expect(layout.box?.height).toBe(3 * 18 + 8);
    });

    it('keeps the 4 px pad resolution-independent (screen pixels, not design units)', () => {
      const at1x = computeTextdrawLayout(draw({ Position: { x: 100, y: 200 }, UseBox: true }), runs(['hi']), NATIVE);
      const at3x = computeTextdrawLayout(draw({ Position: { x: 100, y: 200 }, UseBox: true }), runs(['hi']), WIDE);

      expect(100 - (at1x.box?.left ?? 0)).toBe(4);
      expect(300 - (at3x.box?.left ?? 0)).toBe(4);
      expect(200 - (at1x.box?.top ?? 0)).toBe(4);
      expect(450 - (at3x.box?.top ?? 0)).toBe(4);
    });

    it('measures the text with the native FONTS.DAT advances (style 1 "hi": h 19 + i 9, × LetterSize.x 0.5, × scale 2)', () => {
      const layout = computeTextdrawLayout(draw({ LetterSize: { x: 0.5, y: 1 }, Style: 1 }), runs(['hi']), DOUBLE);

      expect(layout.textWidth).toBe((19 + 9) * 0.5 * 2);
    });

    it('turns TextSize into frame width/height offsets for sprite (4) and model-preview (5) styles', () => {
      for (const style of [4, 5]) {
        const layout = computeTextdrawLayout(
          draw({ Style: style, TextSize: { x: 60, y: 30 }, UseBox: true }),
          runs([]),
          DOUBLE,
        );
        expect(layout.frame).toEqual({ height: 60, width: 120 });
        expect(layout.textWidth).toBe(0);
      }
    });
  });
});
