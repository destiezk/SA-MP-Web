import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import type { TextdrawCreate } from './types';

import { computeTextdrawLayout } from './textdraw-geometry';
import { buildView, type TextdrawView } from './textdraw-model';
import { TextdrawOverlay } from './textdraw-overlay';

/**
 * REAL spawn-time textdraws of RevolutionX (run3/textdraws-raw.json `spawn`), 1280x800.
 * Raw fields copied verbatim; the old web-font capture measured the DOM rects quoted below
 * (skins-geometry.json labels): Rx-info 627.75 px wide, watermark 216.95 px, commands 484.97 px.
 */
const VIEWPORT = { height: 800, width: 1280 };

function view(overrides: Partial<TextdrawCreate>): TextdrawView {
  return buildView({
    Alignment: 0,
    BackgroundColour: { a: 255, b: 0, g: 0, r: 0 },
    BoxColour: { a: 128, b: 128, g: 128, r: 128 },
    Color1: -1,
    Color2: -1,
    LetterColour: { a: 255, b: 255, g: 255, r: 255 },
    LetterSize: { x: 0.2, y: 1.1 },
    Model: 0,
    Outline: 0,
    PlayerTextDraw: false,
    Position: { x: 0, y: 0 },
    Proportional: true,
    Rotation: { x: 0, y: 0, z: 0 },
    Selectable: false,
    Shadow: 1,
    Style: 1,
    Text: '',
    TextDrawID: 1100,
    TextSize: { x: 1280, y: 1280 },
    UseBox: false,
    Zoom: 1,
    ...overrides,
  });
}

const RX_INFO = view({
  Position: { x: 8, y: 430 },
  Text: '~b~~h~Rx~h~-info: ~y~ZiziGulu ~h~is the~h~ best player~w~! (~r~7048 score~w~)',
});
const JOIN = view({ Position: { x: 258, y: 429 }, Text: 'TanOLi (ID:1) joined (/join) the race' });
const COMMANDS = view({
  Position: { x: 239, y: 437 },
  Text: '~g~/rules   ~h~/teles   ~h~/cmds   ~h~/credits   ~h~/stunts   ~h~/help',
});
const WATERMARK = view({
  LetterSize: { x: 0.17, y: 0.9 },
  Outline: 1,
  Position: { x: 554, y: 430 },
  Shadow: 2,
  Text: 'RXDM - Revolution X ~n~~g~Stunt/~p~Race/~r~DM/~b~Freeroam',
});

function layoutOf(target: TextdrawView): ReturnType<typeof computeTextdrawLayout> {
  return computeTextdrawLayout(target.draw, target.runs, VIEWPORT);
}

describe('real spawn-time textdraws (RevolutionX, 1280x800)', () => {
  describe('negative cases', () => {
    it('does not size labels by the web font: the Rx-info line is 160.8 design px (321.6 px), not the measured 627.75 px', () => {
      expect(layoutOf(RX_INFO).textWidth).toBeCloseTo(321.6, 1);
      expect(layoutOf(RX_INFO).textWidth).toBeLessThan(627.75 / 1.5);
    });

    it('does not let the Rx-info line run into the join message (it ends at 337.6 px, the join message starts at 516 px)', () => {
      const left = layoutOf(RX_INFO);

      expect(left.left + left.textWidth).toBeLessThan(layoutOf(JOIN).left);
    });

    it('does not push the watermark off the right edge: it ends at 1253.6 px of 1280', () => {
      const mark = layoutOf(WATERMARK);

      expect(mark.left + mark.textWidth).toBeLessThan(VIEWPORT.width);
    });

    it('wraps none of these (TextSize 1280 leaves at least 726 design px)', () => {
      for (const target of [RX_INFO, JOIN, COMMANDS]) {
        expect(layoutOf(target).lines).toHaveLength(1);
      }
    });

    it('draws no box and, with an outline on the watermark, no shadow', () => {
      expect(layoutOf(RX_INFO).box).toBeNull();
      expect(layoutOf(WATERMARK).shadow).toBeNull(); // Shadow 2 + Outline 1: the outline wins
      expect(layoutOf(WATERMARK).outline).not.toBeNull();
    });
  });

  describe('positive cases', () => {
    it('measures the commands line at 162.4 design px, centred on the screen centre: the author hand-placed it at x 239 for exactly that', () => {
      const commands = layoutOf(COMMANDS);

      expect(commands.textWidth).toBeCloseTo(324.8, 1);
      expect(commands.left + commands.textWidth / 2).toBeCloseTo(VIEWPORT.width / 2, 0); // 478 + 162.4 = 640.4
    });

    it('measures the watermark at 72.8 design px so "RXDM - Revolution X" ends inside the 640 grid (554 + 72.8 = 626.8)', () => {
      const mark = layoutOf(WATERMARK);

      expect(mark.lines).toHaveLength(2);
      expect(mark.textWidth).toBeCloseTo(145.52, 1);
      expect(mark.left + mark.textWidth).toBeCloseTo(1253.5, 0);
    });

    it('sits the join message centred too (258 + 115.8/2 = 315.9 of 640)', () => {
      const join = layoutOf(JOIN);

      expect(join.textWidth).toBeCloseTo(231.6, 1);
      expect((join.left + join.textWidth / 2) / 2).toBeCloseTo(315.9, 1);
    });

    it('renders each line in a native-width slot and stretches the web text to it when a measurer is given', () => {
      const markup = renderToStaticMarkup(
        createElement(TextdrawOverlay, {
          draws: [COMMANDS],
          textMeasurer: (value: string): number => value.length * 10,
          viewport: VIEWPORT,
        }),
      );
      const plainLength = '/rules   /teles   /cmds   /credits   /stunts   /help'.length; // 53 chars

      expect(markup).toContain('width:324.8');
      const scale = Number(/scaleX\(([\d.]+)\)/.exec(markup)?.[1]);

      expect(scale).toBeCloseTo(324.8 / (plainLength * 10), 6);
    });
  });
});
