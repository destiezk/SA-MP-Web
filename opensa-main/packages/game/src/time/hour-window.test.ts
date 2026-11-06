import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import type { LitFadeConfig } from '../interfaces/config.interface';

import {
  clockNightFactor,
  inHourWindow,
  NATIVE_DN_DUSK_END_HOUR,
  NATIVE_DN_DUSK_START_HOUR,
  nightHourFactor,
} from './hour-window';

describe('inHourWindow', () => {
  describe('negative cases', () => {
    it('returns false before a non-wrapping window opens', () => {
      expect(inHourWindow(5, 8, 18)).toBe(false);
    });

    it('returns false inside the daytime gap of a midnight-wrapping window', () => {
      expect(inHourWindow(12, 20, 6)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('returns true inside a non-wrapping window', () => {
      expect(inHourWindow(10, 8, 18)).toBe(true);
    });

    it('returns true across midnight for a wrapping window', () => {
      expect(inHourWindow(2, 20, 6)).toBe(true);
    });

    it('is always true for a degenerate window', () => {
      expect(inHourWindow(13, 6, 6)).toBe(true);
    });
  });
});

describe('nightHourFactor', () => {
  describe('negative cases', () => {
    it('is 0 in broad daylight (outside the night window)', () => {
      expect(nightHourFactor(12, 20, 21, 6, 7)).toBe(0);
    });

    it('is 0 once the dawn fade has completed', () => {
      expect(nightHourFactor(7, 20, 21, 6, 7)).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('is 1 across the overnight core', () => {
      expect(nightHourFactor(2, 20, 21, 6, 7)).toBe(1);
    });

    it('ramps 0→1 through the dusk fade-in', () => {
      expect(nightHourFactor(20.5, 20, 21, 6, 7)).toBeCloseTo(0.5);
    });

    it('ramps 1→0 through the dawn fade-out', () => {
      expect(nightHourFactor(6.5, 20, 21, 6, 7)).toBeCloseTo(0.5);
    });
  });
});

// Engine default (canvas-host `graphics.night.litFade`): the 19–20 dusk here still drives the SUN window only.
const ENGINE_LIT_FADE: LitFadeConfig = { dawnEnd: 7, dawnStart: 6, duskEnd: 20, duskStart: 19 };

// evidence/gate-reference.json `native_day_night_balance` (gta_sa 0x5D7F80 / 0x6FAB30), copied so the test needs no
// path into samp-web; the drift test below re-reads the JSON when it is present in the workspace.
const NATIVE_DN_BALANCE: Readonly<Record<string, number>> = {
  '0': 1,
  '3': 1,
  '5.5': 1,
  '6': 1,
  '6.5': 0.5,
  '7': 0,
  '12': 0,
  '19': 0,
  '19.5': 0,
  '20': 0,
  '20.5': 0.5,
  '21': 1,
  '22': 1,
  '23': 1,
};

describe('clockNightFactor (day/night prelit balance, native dusk window)', () => {
  describe('negative cases', () => {
    it('stays 0 across the old engine dusk hour 19-20 (the sun window no longer moves the balance)', () => {
      expect(clockNightFactor(19, ENGINE_LIT_FADE)).toBe(0);
      expect(clockNightFactor(19.5, ENGINE_LIT_FADE)).toBe(0);
      expect(clockNightFactor(20, ENGINE_LIT_FADE)).toBe(0);
    });

    it('ignores litFade.duskStart / duskEnd entirely', () => {
      const shifted = { ...ENGINE_LIT_FADE, duskEnd: 23, duskStart: 15 };

      expect(clockNightFactor(20.5, shifted)).toBeCloseTo(0.5);
      expect(clockNightFactor(16, shifted)).toBe(0);
    });

    it('is 0 at 07:00 and through the day', () => {
      expect(clockNightFactor(7, ENGINE_LIT_FADE)).toBe(0);
      expect(clockNightFactor(12, ENGINE_LIT_FADE)).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('exposes the native dusk window constants 20 and 21', () => {
      expect(NATIVE_DN_DUSK_START_HOUR).toBe(20);
      expect(NATIVE_DN_DUSK_END_HOUR).toBe(21);
    });

    it.each(Object.entries(NATIVE_DN_BALANCE))('equals the native balance at hour %s', (hour, expected) => {
      expect(clockNightFactor(Number(hour), ENGINE_LIT_FADE)).toBeCloseTo(expected, 10);
    });

    it('still takes the dawn window from litFade', () => {
      expect(clockNightFactor(6.5, { ...ENGINE_LIT_FADE, dawnEnd: 8, dawnStart: 6 })).toBeCloseTo(0.75);
    });

    it('matches native-day-night-reference.json native_day_night_balance', () => {
      const reference = (
        JSON.parse(readFileSync(resolve(__dirname, 'native-day-night-reference.json'), 'utf8')) as {
          native_day_night_balance: Record<string, number>;
        }
      ).native_day_night_balance;

      expect(reference).toEqual(NATIVE_DN_BALANCE);
    });
  });
});
