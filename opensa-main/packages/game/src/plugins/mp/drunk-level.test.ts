import { describe, expect, it } from 'vitest';

import { DrunkState, NATIVE_DRUNKENNESS_MAX, nativeDrunkBlur, sanitizeDrunkLevel } from './drunk-level';

describe('sanitizeDrunkLevel', () => {
  describe('negative cases', () => {
    it('maps NaN, infinities and non-numbers to 0', () => {
      for (const raw of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '2000', null, undefined, {}]) {
        expect(sanitizeDrunkLevel(raw)).toBe(0);
      }
    });

    it('maps negative levels (and -0) to 0', () => {
      expect(sanitizeDrunkLevel(-1)).toBe(0);
      expect(sanitizeDrunkLevel(-2147483648)).toBe(0);
      expect(sanitizeDrunkLevel(-0)).toBe(0);
      expect(Object.is(sanitizeDrunkLevel(-0.5), 0)).toBe(true);
    });

    it('caps a level above int32 instead of passing it on', () => {
      expect(sanitizeDrunkLevel(1e12)).toBe(2147483647);
    });
  });

  describe('positive cases', () => {
    it('keeps in-range levels as whole numbers', () => {
      expect(sanitizeDrunkLevel(0)).toBe(0);
      expect(sanitizeDrunkLevel(2000)).toBe(2000);
      expect(sanitizeDrunkLevel(50000)).toBe(50000);
      expect(sanitizeDrunkLevel(1234.9)).toBe(1234);
      expect(sanitizeDrunkLevel(2147483647)).toBe(2147483647);
    });
  });
});

describe('nativeDrunkBlur', () => {
  describe('negative cases', () => {
    it('is 0 for non-finite, non-number and negative drunkenness', () => {
      for (const value of [Number.NaN, Number.POSITIVE_INFINITY, undefined, null, '255', -5]) {
        expect(nativeDrunkBlur(value)).toBe(0);
      }
    });

    it('clamps above the uint8 range to full blur', () => {
      expect(nativeDrunkBlur(1000)).toBe(1);
    });
  });

  describe('positive cases', () => {
    it('is drunkenness / 255 inside the native range (CMBlur::SetDrunkBlur)', () => {
      expect(nativeDrunkBlur(0)).toBe(0);
      expect(nativeDrunkBlur(NATIVE_DRUNKENNESS_MAX)).toBe(1);
      expect(nativeDrunkBlur(51)).toBeCloseTo(0.2, 10);
    });
  });
});

describe('DrunkState', () => {
  describe('negative cases', () => {
    it('starts sober and stays sober for unusable input', () => {
      const state = new DrunkState();
      expect(state.active()).toBe(false);
      state.set(Number.NaN);
      state.set(-300);
      expect(state.level()).toBe(0);
      expect(state.active()).toBe(false);
    });

    it('a later unusable value clears an earlier level', () => {
      const state = new DrunkState();
      state.set(5000);
      state.set(Number.NaN);
      expect(state.level()).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('tracks the sanitised level and resets', () => {
      const state = new DrunkState();
      state.set(5000);
      expect(state.level()).toBe(5000);
      expect(state.active()).toBe(true);
      state.set(5000);
      expect(state.level()).toBe(5000);
      state.reset();
      expect(state.level()).toBe(0);
      expect(state.active()).toBe(false);
    });
  });
});
