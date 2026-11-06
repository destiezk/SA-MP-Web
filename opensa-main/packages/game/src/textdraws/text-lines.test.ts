import { describe, expect, it } from 'vitest';

import type { TextdrawRun } from './textdraw-model';

import { breakIntoLines, type LineBreakOptions, wrapWidthOf } from './text-lines';

const text = (value: string): TextdrawRun => ({ color: null, kind: 'text', text: value });
const NEWLINE: TextdrawRun = { kind: 'newline' };

/** Style 1, LetterSize.x 1, proportional: advance = fonts.dat table-1 value in design px. */
function options(overrides: Partial<LineBreakOptions> = {}): LineBreakOptions {
  return { letterX: 1, outline: 0, proportional: true, style: 1, wrapWidth: null, ...overrides };
}

describe('breakIntoLines', () => {
  describe('negative cases', () => {
    it('never wraps without a wrap width, however long the text', () => {
      const lines = breakIntoLines([text('aa bb cc dd ee ff gg hh')], options());

      expect(lines).toHaveLength(1);
    });

    it('never breaks a single over-long word', () => {
      // "hhhhhhhh" = 8 x 19 = 152 units, far beyond a 50-unit wrap.
      const lines = breakIntoLines([text('hhhhhhhh')], options({ wrapWidth: 50 }));

      expect(lines).toHaveLength(1);
      expect(lines[0].width).toBe(152);
    });

    it('does not wrap when the next word still fits', () => {
      // "hi" = 28 units, space = 15: pen before the space 28, next word "hi" 28 -> 56 <= 100.
      expect(breakIntoLines([text('hi hi')], options({ wrapWidth: 100 }))).toHaveLength(1);
    });

    it('keeps an empty text as one empty line', () => {
      expect(breakIntoLines([], options())).toEqual([{ runs: [], width: 0 }]);
    });
  });

  describe('positive cases', () => {
    it('breaks on explicit newline runs and counts a trailing newline as a line', () => {
      const lines = breakIntoLines([text('hi'), NEWLINE, text('i'), NEWLINE], options());

      expect(lines.map((line) => line.width)).toEqual([28, 9, 0]);
    });

    it('wraps after a space when pen-before-space + next word exceeds the wrap width', () => {
      // "hi" 28, space 15, "hi" 28: at the space pen is 28; 28 + 28 = 56 > 50 -> break after the space.
      const lines = breakIntoLines([text('hi hi')], options({ wrapWidth: 50 }));

      expect(lines.map((line) => line.runs)).toEqual([
        [{ color: null, kind: 'text', text: 'hi ' }],
        [{ color: null, kind: 'text', text: 'hi' }],
      ]);
      expect(lines.map((line) => line.width)).toEqual([43, 28]);
    });

    it('splits a colour run across the break and keeps each part its colour', () => {
      const lines = breakIntoLines([{ color: 0xff0000, kind: 'text', text: 'hi hi' }], options({ wrapWidth: 50 }));

      expect(lines.every((line) => line.runs.every((run) => run.kind === 'text' && run.color === 0xff0000))).toBe(true);
    });

    it('scales advances by the letter width', () => {
      expect(breakIntoLines([text('hi')], options({ letterX: 0.5 }))[0].width).toBe(14);
    });

    it('REAL payload (RevolutionX /skins panel): 44 spaces, GOTHIC, LetterSize.x 5, wrap 475 -> 9 spaces per line, 5 lines + the trailing ~n~ line = 6', () => {
      // Style 0: space = table-0 slot 0 = 12 units x 5 = 60 design px. Wrap width 550 - 75 = 475.
      const lines = breakIntoLines([text(' '.repeat(44)), NEWLINE], options({ letterX: 5, style: 0, wrapWidth: 475 }));

      expect(lines.map((line) => line.width / 60)).toEqual([9, 9, 9, 9, 8, 0]);
    });
  });
});

describe('wrapWidthOf', () => {
  describe('negative cases', () => {
    it('has no wrap width for a non-positive span (the real payload TextSize.x -82 at x 723)', () => {
      expect(wrapWidthOf('left', 723, -82)).toBeNull();
      expect(wrapWidthOf('center', 100, 0)).toBeNull();
      expect(wrapWidthOf('right', 100, 300)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('reads TextSize.x as the absolute right edge for LEFT, the width for CENTER, the absolute left edge for RIGHT', () => {
      expect(wrapWidthOf('left', 75, 550)).toBe(475);
      expect(wrapWidthOf('center', 320, 200)).toBe(200);
      expect(wrapWidthOf('right', 400, 100)).toBe(300);
    });
  });
});
