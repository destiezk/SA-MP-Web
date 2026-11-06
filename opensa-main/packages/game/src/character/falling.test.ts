import { describe, expect, it } from 'vitest';

import { FallingController, nativeVerticalFallDamage } from './falling';

describe('ordinary native vertical landing damage', () => {
  describe('negative cases', () => {
    it('rejects invalid and safe impacts', () => {
      for (const speed of [NaN, Infinity, -1, 0, 6, 12.5]) expect(nativeVerticalFallDamage(speed)).toBe(0);
    });

    it('does not injure without an uninterrupted descending landing', () => {
      const falling = new FallingController();
      expect(falling.step(true, -25, [0, 0, 0], true)).toBeNull();
      falling.step(false, -25, [0, 0, 20], true);
      falling.reset();
      expect(falling.step(true, -25, [0, 0, 0], true)).toBeNull();
      falling.step(false, -25, [0, 0, 20], true);
      expect(falling.step(true, 1, [0, 0, 0], true)).toBeNull();
    });

    it('uses contact speed rather than a stale peak and suppresses unsupported injury', () => {
      const falling = new FallingController();
      falling.step(false, -40, [0, 0, 20], true);
      expect(falling.step(true, -6, [0, 0, 0], true)?.damage).toBe(0);
      falling.step(false, -25, [0, 0, 20], true);
      expect(falling.step(true, -25, [0, 0, 0], false)?.damage).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('uses the native vertical curve and strict catastrophic boundary', () => {
      expect(nativeVerticalFallDamage(15)).toBeCloseTo(6.6);
      expect(nativeVerticalFallDamage(25)).toBe(33);
      expect(nativeVerticalFallDamage(30)).toBeCloseTo(46.2);
      expect(nativeVerticalFallDamage(30.001)).toBe(165);
    });

    it('emits once and preserves bounded diagnostics across a flight reset', () => {
      const falling = new FallingController();
      falling.step(false, -20, [0, 0, 10], true);
      expect(falling.snapshot()).toMatchObject({ active: true, peakDownwardSpeed: 20 });
      expect(falling.step(true, -25, [1, 2, 3], true)).toEqual({
        damage: 33,
        impactSpeed: 25,
        position: [1, 2, 3],
        sequence: 1,
      });
      expect(falling.step(true, -25, [1, 2, 3], true)).toBeNull();
      falling.reset();
      expect(falling.snapshot()).toMatchObject({ active: false, landings: 1, lastLanding: { damage: 33 } });
      const snapshot = falling.snapshot();
      snapshot.lastLanding!.position[0] = 99;
      expect(falling.snapshot().lastLanding?.position[0]).toBe(1);
    });
  });
});
