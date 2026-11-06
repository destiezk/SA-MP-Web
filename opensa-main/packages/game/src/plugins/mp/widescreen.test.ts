import { describe, expect, it, vi } from 'vitest';

import {
  WIDESCREEN_BOTTOM_BAR_FRACTION,
  WIDESCREEN_TOP_BAR_FRACTION,
  widescreenBarHeights,
  WidescreenState,
} from './widescreen';

describe('widescreen bars', () => {
  describe('negative cases', () => {
    it('yields no bars for a missing, zero, negative or non-finite viewport height', () => {
      const none = { bottom: 0, top: 0 };
      expect(widescreenBarHeights(0)).toEqual(none);
      expect(widescreenBarHeights(-720)).toEqual(none);
      expect(widescreenBarHeights(Number.NaN)).toEqual(none);
      expect(widescreenBarHeights(Number.POSITIVE_INFINITY)).toEqual(none);
    });

    it('never lets the two bars cover the whole screen', () => {
      expect(WIDESCREEN_TOP_BAR_FRACTION + WIDESCREEN_BOTTOM_BAR_FRACTION).toBeLessThan(0.5);
    });
  });

  describe('positive cases', () => {
    it('matches the native GetScreenRect offsets on the 448-unit reference screen', () => {
      // top = 224 * 0.30 - 22 = 45.2 units, bottom bar = 224 * 0.30 + 14 = 81.2 units (Camera.cpp:1724-1725).
      const bars = widescreenBarHeights(448);
      expect(bars.top).toBeCloseTo(45.2, 10);
      expect(bars.bottom).toBeCloseTo(81.2, 10);
    });

    it('scales linearly with the viewport height and the bars differ', () => {
      const bars = widescreenBarHeights(896);
      expect(bars.top).toBeCloseTo(90.4, 10);
      expect(bars.bottom).toBeCloseTo(162.4, 10);
      expect(bars.bottom).toBeGreaterThan(bars.top);
    });
  });
});

describe('WidescreenState', () => {
  describe('negative cases', () => {
    it('starts off and ignores values that are not a strict true', () => {
      const state = new WidescreenState();
      expect(state.enabled()).toBe(false);
      for (const value of [1, 'true', 'on', {}, [], Number.NaN, undefined, null]) {
        state.set(value);
        expect(state.enabled()).toBe(false);
      }
    });

    it('does not notify on repeated identical toggles', () => {
      const state = new WidescreenState();
      const seen = vi.fn();
      state.onChange(seen);
      state.set(false);
      state.set(true);
      state.set(true);
      state.set(true);
      expect(seen).toHaveBeenCalledTimes(1);
      state.set(false);
      state.set(false);
      expect(seen).toHaveBeenCalledTimes(2);
    });

    it('stops notifying after unsubscribe', () => {
      const state = new WidescreenState();
      const seen = vi.fn();
      const off = state.onChange(seen);
      off();
      state.set(true);
      expect(seen).not.toHaveBeenCalled();
    });

    it('turns off again when a non-true value follows an on', () => {
      const state = new WidescreenState();
      state.set(true);
      state.set(undefined);
      expect(state.enabled()).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('turns on and off and reports each flip', () => {
      const state = new WidescreenState();
      const seen: boolean[] = [];
      state.onChange((on) => seen.push(on));
      state.set(true);
      expect(state.enabled()).toBe(true);
      state.set(false);
      expect(state.enabled()).toBe(false);
      expect(seen).toEqual([true, false]);
    });

    it('reset (disconnect / new session) clears an active flag and notifies', () => {
      const state = new WidescreenState();
      const seen = vi.fn();
      state.set(true);
      state.onChange(seen);
      state.reset();
      expect(state.enabled()).toBe(false);
      expect(seen).toHaveBeenCalledWith(false);
      state.reset();
      expect(seen).toHaveBeenCalledTimes(1);
    });
  });
});
