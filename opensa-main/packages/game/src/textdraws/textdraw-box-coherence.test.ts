import { describe, expect, it } from 'vitest';

import type { TextdrawCreate } from './types';

import { computeTextdrawLayout } from './textdraw-geometry';
import { buildView, type TextdrawView } from './textdraw-model';

/**
 * DESIGN-COHERENCE TEST of the box rule. Server authors tune layouts against the real
 * client, so the box rule the real client uses is the one that makes their layouts
 * coherent: borders flush with panels, hairlines on button-frame edges, labels centred
 * inside their buttons, grids inside panels. Real payloads: Stunt Earth /skins
 * (public-run-stuntearth-2026-10-23/run1) and RevolutionX /skins + race box (run3/run5/run6),
 * 1280x800 (scale 2.0 x 1.7857). Frames (styles 4/5) and label cells are not boxes and carry
 * no offset in any hypothesis. Tables of every margin under each hypothesis:
 * textdraw-fidelity-2026-10-23 (historical report, removed) "Design-coherence test".
 */
const VIEWPORT = { height: 800, width: 1280 };
const SX = 2;
const SY = 800 / 448;

interface Rect {
  bottom: number;
  left: number;
  right: number;
  top: number;
}

/** The documented / retired rule: whole rect moved 5 design units left and 10 up of the anchor, no pad, pitch 9/unit. */
function documentedRect(target: TextdrawView, lines = 1): Rect {
  const { Alignment, LetterSize, Position, TextSize } = target.draw;
  const centre = Alignment === 4;
  const span = centre ? TextSize.y : TextSize.x;
  const a = centre ? Position.x - span / 2 : Position.x;
  const b = centre ? Position.x + span / 2 : TextSize.x;
  const top = Position.y - 10;
  const bottom = top + lines * 9 * LetterSize.y;

  return {
    bottom: Math.max(top, bottom) * SY,
    left: (Math.min(a, b) - 5) * SX,
    right: (Math.max(a, b) - 5) * SX,
    top: Math.min(top, bottom) * SY,
  };
}

/** The live rule. */
function rectOf(target: TextdrawView): Rect {
  const box = computeTextdrawLayout(target.draw, target.runs, VIEWPORT).box;

  return {
    bottom: (box?.top ?? 0) + (box?.height ?? 0),
    left: box?.left ?? 0,
    right: (box?.left ?? 0) + (box?.width ?? 0),
    top: box?.top ?? 0,
  };
}

function view(overrides: Partial<TextdrawCreate>): TextdrawView {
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
    TextDrawID: 1,
    TextSize: { x: 0, y: 19 },
    UseBox: true,
    Zoom: 1,
    ...overrides,
  });
}

const mid = (low: number, high: number): number => (low + high) / 2;

// Stunt Earth raw payloads.
const P18 = view({ LetterSize: { x: 0, y: 0.6 }, Position: { x: 173, y: 122 }, TextSize: { x: 462, y: 19 } });
const P20 = view({ LetterSize: { x: 0, y: 21.6 }, Position: { x: 173, y: 131 }, TextSize: { x: 462, y: 19 } });
const P21 = view({ LetterSize: { x: 0, y: 18.3 }, Position: { x: 177, y: 135 }, TextSize: { x: 458, y: 19 } });
const P25 = view({ LetterSize: { x: 0, y: -0.3 }, Position: { x: 462, y: 134 }, TextSize: { x: 174, y: 19 } });
const P26 = view({ LetterSize: { x: 0, y: -0.4 }, Position: { x: 462, y: 304.25 }, TextSize: { x: 173, y: 19 } });
const P31 = view({ LetterSize: { x: 0, y: -0.4 }, Position: { x: 302, y: 310 }, TextSize: { x: 253, y: 19 } });
const P32 = view({ LetterSize: { x: 0, y: -0.4 }, Position: { x: 302, y: 324 }, TextSize: { x: 253, y: 19 } });
const BACK_FRAME = { bottom: 322 * SY, left: 254 * SX, right: 300 * SX, top: 309 * SY }; // p35: (254,309) size (46,13)

// RevolutionX raw payloads.
const CLOSE = view({
  Alignment: 4,
  LetterSize: { x: 0.4, y: 1.1 },
  Position: { x: 125, y: 410 },
  Text: 'Close',
  TextSize: { x: 16, y: 50 },
});
const RACE = view({
  Alignment: 4,
  LetterSize: { x: 0.22, y: 0.9 },
  Position: { x: 570, y: 99 },
  Style: 2,
  Text: '~b~[]Race ~y~(GR10)~n~~w~Type ~r~/join ~w~to join!~n~~b~~h~~h~~h~Starting in ~r~40 ~b~~h~~h~~h~seconds',
  TextSize: { x: 0, y: 138 },
});
const PANEL = view({
  LetterSize: { x: 5, y: 5 },
  Position: { x: 75, y: 150 },
  Style: 0,
  Text: `${' '.repeat(44)}~n~`,
  TextSize: { x: 550, y: 180 },
});
const GRID = { bottom: (177.9 + 71 * 2 + 70) * SY, left: 100 * SX, right: (100 + 61 * 6 + 60) * SX, top: 177.9 * SY };

describe('box-rule design coherence on real payloads (1280x800)', () => {
  describe('negative cases (the documented -5/-10 origin is incoherent with the same layouts)', () => {
    it('would put the Close label outside its own button box: label top 17.9 px below the box top, box bottom 17.9 px above the label bottom', () => {
      const box = documentedRect(CLOSE);
      const labelTop = 410 * SY;
      const labelBottom = (410 + 9 * 1.1) * SY;

      expect(labelTop - box.top).toBeCloseTo(17.86, 1);
      expect(box.bottom - labelBottom).toBeCloseTo(-17.86, 1);
    });

    it('would leave the Back hairlines about 18 px above the button frame edges they decorate', () => {
      const upper = documentedRect(P31);
      const lower = documentedRect(P32);

      expect(Math.abs(mid(upper.top, upper.bottom) - BACK_FRAME.top)).toBeGreaterThan(15);
      expect(Math.abs(mid(lower.top, lower.bottom) - BACK_FRAME.bottom)).toBeGreaterThan(15);
    });

    it('would push the /skins buttons 17.7 px below the bottom of their panel', () => {
      const panel = documentedRect(PANEL, 6); // 6 wrapped lines of 9 x 5

      expect((410 + 9 * 1.1) * SY - panel.bottom).toBeCloseTo(17.7, 1);
    });

    it('without any pad the Stunt Earth borders would overshoot their panel by 14 / 16 px (the live rule overshoots by 0)', () => {
      // No pad: edges exactly at the anchors, LEFT boxes span [min(x, T), max(x, T)] x 2.
      const noPad = (x: number, t: number): Rect => ({
        bottom: 0,
        left: Math.min(x, t) * SX,
        right: Math.max(x, t) * SX,
        top: 0,
      });
      const overshoot = (panel: Rect, border: Rect): number =>
        Math.max(0, panel.left - border.left) + Math.max(0, border.right - panel.right);
      const bare = noPad(177, 458);

      expect(overshoot(bare, noPad(462, 174))).toBe(14);
      expect(overshoot(bare, noPad(462, 173))).toBe(16);
      expect(overshoot(rectOf(P21), rectOf(P25))).toBe(0);
      expect(overshoot(rectOf(P21), rectOf(P26))).toBe(0);
    });

    it('does not read the centre width from TextSize.x: the race box would be an 8 px sliver and the buttons narrower than their labels', () => {
      const race = rectOf(RACE);
      const close = rectOf(CLOSE);

      expect(race.right - race.left).not.toBe(8);
      expect(close.right - close.left).toBeGreaterThan(66.4); // wider than the native label (33.2 design px)
    });
  });

  describe('positive cases (the live rule: GetTextRect pad 4 px, TextSize.y centre width)', () => {
    it('centres the Stunt Earth top border on the inner panel top edge (-0.2 px) and the bottom border on its bottom edge (0.9 px)', () => {
      const panel = rectOf(P21);
      const top = rectOf(P25);
      const bottom = rectOf(P26);

      expect(mid(top.top, top.bottom) - panel.top).toBeCloseTo(-0.2, 1);
      expect(mid(bottom.top, bottom.bottom) - panel.bottom).toBeCloseTo(0.91, 1);
    });

    it('keeps both borders inside the panel horizontally (no overshoot)', () => {
      const panel = rectOf(P21);

      for (const border of [rectOf(P25), rectOf(P26)]) {
        expect(border.left).toBeGreaterThanOrEqual(panel.left - 2.01);
        expect(border.right).toBeLessThanOrEqual(panel.right + 0.01);
      }
    });

    it('puts the Back hairlines on the button frame top and bottom edges (mean 0.9 px) and within 2 px of its x extent', () => {
      const upper = rectOf(P31);
      const lower = rectOf(P32);

      expect(Math.abs(mid(upper.top, upper.bottom) - BACK_FRAME.top)).toBeLessThan(1.5);
      expect(Math.abs(mid(lower.top, lower.bottom) - BACK_FRAME.bottom)).toBeLessThan(1.5);
      expect(Math.abs(upper.left - BACK_FRAME.left)).toBeLessThanOrEqual(2.01);
      expect(upper.right).toBe(BACK_FRAME.right);
    });

    it('lets the "Skin selection" label sit inside its title bar with 2.2 / 2.6 px margins and the bar meet the outer panel (1.6 px overlap)', () => {
      const bar = rectOf(P18);
      const labelTop = 121 * SY;
      const labelBottom = (121 + 9 * 0.8) * SY;

      expect(labelTop - bar.top).toBeCloseTo(2.21, 1);
      expect(bar.bottom - labelBottom).toBeCloseTo(2.57, 1);
      expect(bar.bottom - rectOf(P20).top).toBeCloseTo(1.57, 1);
    });

    it('centres the Close label in its button: 20.8 px each side, 4 px top and bottom (symmetric)', () => {
      const box = rectOf(CLOSE);
      const half = (33.2 * SX) / 2;

      expect(125 * SX - half - box.left).toBeCloseTo(20.8, 1);
      expect(box.right - (125 * SX + half)).toBeCloseTo(20.8, 1);
      expect(410 * SY - box.top).toBeCloseTo(4, 5);
      expect(box.bottom - (410 + 9 * 1.1) * SY).toBeCloseTo(4, 5);
    });

    it('seats the RevolutionX tile grid in its panel with 54 / 52 px side margins (asymmetry 2 px) and the buttons 4.2 px inside the bottom', () => {
      const panel = rectOf(PANEL);

      expect(GRID.left - panel.left).toBeCloseTo(54, 1);
      expect(panel.right - GRID.right).toBeCloseTo(52, 1);
      expect(panel.bottom - (410 + 9 * 1.1) * SY).toBeCloseTo(4.2, 1);
    });

    it('draws the race box 284 px wide, flush with the right screen edge (right edge 1282 of 1280)', () => {
      const race = rectOf(RACE);

      expect(race.right - race.left).toBe(284); // y 138 x 2 + 8
      expect(race.right).toBe(1282);
    });
  });
});
