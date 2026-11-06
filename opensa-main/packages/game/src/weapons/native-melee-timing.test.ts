import { describe, expect, it } from 'vitest';

import { crossedMeleeMarker, meleeMarkerSeconds } from './native-melee-timing';

describe('native melee marker clock', () => {
  describe('negative cases', () => {
    it('rejects invalid authored fields and float32 overflow', () => {
      for (const frames of [-1, NaN, Infinity, Number.MAX_VALUE]) expect(meleeMarkerSeconds(frames)).toBeNull();
    });

    it('does not cross on equality, repeats, backwards clocks or invalid samples', () => {
      const marker = meleeMarkerSeconds(5)!;
      expect(crossedMeleeMarker(0, marker, marker)).toBe(false);
      expect(crossedMeleeMarker(marker + 0.01, marker + 0.02, marker)).toBe(false);
      expect(crossedMeleeMarker(marker + 0.01, 0, marker)).toBe(false);
      for (const bad of [NaN, Infinity, -1]) {
        expect(crossedMeleeMarker(bad, marker + 0.01, marker)).toBe(false);
        expect(crossedMeleeMarker(0, bad, marker)).toBe(false);
        expect(crossedMeleeMarker(0, marker + 0.01, bad)).toBe(false);
      }
    });
  });

  describe('positive cases', () => {
    it('matches stored native float32 hit fields, independently of clip length', () => {
      expect(meleeMarkerSeconds(5)).toBe(0.1666666716337204);
      expect(meleeMarkerSeconds(8)).toBe(0.2666666805744171);
      expect(meleeMarkerSeconds(10)).toBe(0.3333333432674408);
      expect(meleeMarkerSeconds(10.5)).toBe(0.3500000238418579);
    });

    it('crosses on the first sample strictly beyond the marker, including a skipped sample', () => {
      const marker = meleeMarkerSeconds(5)!;
      expect(crossedMeleeMarker(marker, marker + 0.001, marker)).toBe(true);
      expect(crossedMeleeMarker(0, marker + 0.05, marker)).toBe(true);
      expect(crossedMeleeMarker(0, 0.01, 0)).toBe(true);
    });
  });
});
