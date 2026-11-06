import { describe, expect, it } from 'vitest';

import { serverCharacterGravity } from './server-character-gravity';

describe('server character gravity tuning policy', () => {
  describe('negative cases', () => {
    it.each([null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.MAX_VALUE, 1e37])(
      'keeps the accepted engine default for absent or nonrepresentable acceleration %s',
      (wire) => expect(serverCharacterGravity(wire)).toBe(-9.81),
    );
  });

  describe('positive cases', () => {
    it('keeps raw and received float32 native defaults exactly at the engine baseline', () => {
      expect(serverCharacterGravity(0.008)).toBe(-9.81);
      expect(serverCharacterGravity(Math.fround(0.008))).toBe(-9.81);
    });

    it('scales half and double gravity without changing the engine baseline', () => {
      expect(serverCharacterGravity(Math.fround(0.004))).toBe(-4.905);
      expect(serverCharacterGravity(Math.fround(0.016))).toBe(-19.62);
    });

    it('preserves true zero, float32 underflow and inverted gravity', () => {
      expect(serverCharacterGravity(0)).toBe(0);
      expect(serverCharacterGravity(-0)).toBe(0);
      expect(serverCharacterGravity(Number.MIN_VALUE)).toBe(0);
      expect(serverCharacterGravity(-0.008)).toBe(9.81);
    });
  });
});
