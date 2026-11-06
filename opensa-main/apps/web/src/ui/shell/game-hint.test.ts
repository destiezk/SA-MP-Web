// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GameHint } from './game-hint';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('GameHint F2 tip in the release build (__DEBUGGER_HIDE__ = true)', () => {
  describe('negative cases', () => {
    it('never shows the F2 debug-menu tip, neither at the first nor at the repeat delay', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', true);
      const view = render(createElement(GameHint));
      advance(5_000 + 1);
      expect(view.queryByText(/F2/)).toBeNull();
      expect(view.container.innerHTML).toBe('');
      advance(5 * 60 * 1000 + 10_000);
      expect(view.queryByText(/F2/)).toBeNull();
      expect(view.container.innerHTML).toBe('');
    });

    it('schedules no timers at all in release', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', true);
      render(createElement(GameHint));
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('GameHint in the dev build (__DEBUGGER_HIDE__ = false) is unchanged', () => {
  describe('positive cases', () => {
    it('shows the F2 tip about 5 s after mount and hides it again after its lifetime', () => {
      vi.stubGlobal('__DEBUGGER_HIDE__', false);
      const view = render(createElement(GameHint));
      expect(view.container.innerHTML).toBe('');
      advance(5_000 + 1);
      expect(view.getByText(/Press F2 to open the debug menu/)).toBeDefined();
      advance(9_000 + 1);
      expect(view.queryByText(/F2/)).toBeNull();
    });
  });
});
