import { describe, expect, it } from 'vitest';

import {
  CameraShake,
  SHAKE_DECAY_PER_SECOND,
  SHAKE_FORCE_MAX,
  SHAKE_NIBBLE_SCALE,
  SHAKE_STRENGTH_SCALE,
} from './camera-shake';

/** A RNG pinned to the lowest nibble: offsets are always −7 · force · 0.1. */
const LOWEST_NIBBLE = (): number => 0;
/** A RNG pinned just below 1: the highest nibble, offsets always +8 · force · 0.1. */
const HIGHEST_NIBBLE = (): number => 0.999999;

describe('CameraShake', () => {
  describe('negative cases', () => {
    it('shakes nothing before any trigger', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });

      expect(shake.currentForce).toBe(0);
      expect(shake.update(0.016)).toEqual([0, 0, 0]);
    });

    it('ignores a zero wire shake', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(0, 0);

      expect(shake.currentForce).toBe(0);
      expect(shake.update(0.016)).toEqual([0, 0, 0]);
    });

    it('ignores a negative wire shake', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(-10, 0);

      expect(shake.currentForce).toBe(0);
      expect(shake.update(0.016)).toEqual([0, 0, 0]);
    });

    it('ignores a non-finite wire shake', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(Number.NaN, 0);
      shake.trigger(Number.POSITIVE_INFINITY, 0);

      expect(shake.currentForce).toBe(0);
    });

    it('ignores a non-finite distance', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(10, Number.NaN);

      expect(shake.currentForce).toBe(0);
    });

    it('shakes nothing beyond the 100 m falloff distance', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(10, 100.5);

      expect(shake.currentForce).toBe(0);
      expect(shake.update(0.016)).toEqual([0, 0, 0]);
    });

    it('shakes nothing again once the force has fully decayed', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(0.8, 0); // 0.8 · 0.35 = 0.28 → exactly one second of decay
      shake.update(1);

      expect(shake.currentForce).toBeLessThan(1e-9);
      const [x, y, z] = shake.update(0.016);
      expect(Math.abs(x)).toBeLessThan(1e-9);
      expect(Math.abs(y)).toBeLessThan(1e-9);
      expect(Math.abs(z)).toBeLessThan(1e-9);
    });
  });

  describe('positive cases', () => {
    it('peaks at the force clamp: (1 − 0/100)·10·0.35 = 3.5 → 2', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(10, 0);

      expect(shake.currentForce).toBe(SHAKE_FORCE_MAX);
    });

    it('applies the falloff golden: (1 − 50/100)·10·0.35 = 1.75', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(10, 50);

      expect(shake.currentForce).toBeCloseTo(0.5 * 10 * SHAKE_STRENGTH_SCALE, 12);
    });

    it('keeps the stronger force when a second, weaker explosion arrives', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(10, 0);
      shake.trigger(2, 100); // falloff 0 at 100 m — must not lower the force

      expect(shake.currentForce).toBe(SHAKE_FORCE_MAX);
    });

    it('returns the (n − 7) · force · 0.1 offsets for the lowest nibble', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(10, 0);
      const [x, y, z] = shake.update(0);

      expect(x).toBeCloseTo(-7 * SHAKE_FORCE_MAX * SHAKE_NIBBLE_SCALE, 12);
      expect(y).toBeCloseTo(-7 * SHAKE_FORCE_MAX * SHAKE_NIBBLE_SCALE, 12);
      expect(z).toBeCloseTo(-7 * SHAKE_FORCE_MAX * SHAKE_NIBBLE_SCALE, 12);
    });

    it('returns the (n − 7) · force · 0.1 offsets for the highest nibble', () => {
      const shake = new CameraShake({ random: HIGHEST_NIBBLE });
      shake.trigger(10, 0);
      const [x, , z] = shake.update(0);

      expect(x).toBeCloseTo(8 * SHAKE_FORCE_MAX * SHAKE_NIBBLE_SCALE, 12);
      expect(z).toBeCloseTo(8 * SHAKE_FORCE_MAX * SHAKE_NIBBLE_SCALE, 12);
    });

    it('draws three independent nibbles per frame', () => {
      let next = 0;
      const sequence = [0, 0.999999, 0.5]; // nibbles 0, 15, 8
      const shake = new CameraShake({ random: (): number => sequence[next++ % 3] });
      shake.trigger(10, 0);
      const [x, y, z] = shake.update(0);

      expect(x).toBeCloseTo(-7 * SHAKE_FORCE_MAX * SHAKE_NIBBLE_SCALE, 12);
      expect(y).toBeCloseTo(8 * SHAKE_FORCE_MAX * SHAKE_NIBBLE_SCALE, 12);
      expect(z).toBeCloseTo(1 * SHAKE_FORCE_MAX * SHAKE_NIBBLE_SCALE, 12);
    });

    it('decays the force by 0.28 per second and scales the offsets with the decayed force', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(10, 0);
      shake.update(0.5); // force 2 − 0.14 = 1.86

      expect(shake.currentForce).toBeCloseTo(SHAKE_FORCE_MAX - 0.5 * SHAKE_DECAY_PER_SECOND, 12);
      const [x] = shake.update(0);
      expect(x).toBeCloseTo(-7 * (SHAKE_FORCE_MAX - 0.5 * SHAKE_DECAY_PER_SECOND) * SHAKE_NIBBLE_SCALE, 12);
    });

    it('never decays below zero or above the clamp through repeated updates', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(10, 0);
      for (let frame = 0; frame < 1000; frame += 1) {
        shake.update(0.1);
        expect(shake.currentForce).toBeGreaterThanOrEqual(0);
        expect(shake.currentForce).toBeLessThanOrEqual(SHAKE_FORCE_MAX);
      }

      expect(shake.currentForce).toBe(0);
    });

    it('treats a non-finite frame delta as no decay', () => {
      const shake = new CameraShake({ random: LOWEST_NIBBLE });
      shake.trigger(10, 0);
      shake.update(Number.NaN);

      expect(shake.currentForce).toBe(SHAKE_FORCE_MAX);
    });
  });
});
