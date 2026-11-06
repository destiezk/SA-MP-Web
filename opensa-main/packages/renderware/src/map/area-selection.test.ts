import { describe, expect, it } from 'vitest';

import { matchesWorldArea } from './area-selection';

describe('native GTA area selection', () => {
  describe('negative cases', () => {
    it('excludes other rooms and ordinary exterior placements while indoors', () => {
      expect(matchesWorldArea(0, 5)).toBe(false);
      expect(matchesWorldArea(6, 5)).toBe(false);
      expect(matchesWorldArea(5, 0)).toBe(false);
    });
  });
  describe('positive cases', () => {
    it('matches the area low byte while masking IPL flags', () => {
      expect(matchesWorldArea(1029, 5)).toBe(true);
      expect(matchesWorldArea(1024, 0)).toBe(true);
    });
    it('keeps area 13 visible in every area as CEntity::IsInArea requires', () => {
      for (const area of [0, 1, 5, 13, 255]) {
        expect(matchesWorldArea(13, area)).toBe(true);
        expect(matchesWorldArea(269, area)).toBe(true);
      }
    });
  });
});
