import { describe, expect, it } from 'vitest';

import { evaluateWaterWaves, waterWeatherWavyness } from './water-waves';

describe('shared water waves', () => {
  describe('negative cases', () => {
    it('does not invent displacement for dry amplitude, disabled waves or invalid input', () => {
      expect(evaluateWaterWaves(1, 2, 3, 0, 0, 1).height).toBe(0);
      expect(evaluateWaterWaves(1, 2, 3, 1, 1, 0).height).toBe(0);
      expect(evaluateWaterWaves(NaN, 2, 3, 1, 1, 1).height).toBe(0);
      expect(waterWeatherWavyness(999)).toBe(0.3);
    });
  });

  describe('positive cases', () => {
    it('uses the native weather wind table and transition before clipping wavyness', () => {
      expect(waterWeatherWavyness(0)).toBe(0.3);
      expect(waterWeatherWavyness(1)).toBe(0.55);
      expect(waterWeatherWavyness(8)).toBe(1);
      expect(waterWeatherWavyness(19)).toBe(1);
      expect(waterWeatherWavyness(0, 8, 0.5)).toBe(0.8);
    });
    it('returns coherent spatial slope and vertical water velocity for physical damping', () => {
      const sample = evaluateWaterWaves(2, 3, 4, 0.199, 0.241, 0.7);
      const e = 1e-5;
      const height = (x: number, y: number, t: number): number => evaluateWaterWaves(x, y, t, 0.199, 0.241, 0.7).height;
      expect(sample.gradientX).toBeCloseTo((height(2 + e, 3, 4) - height(2 - e, 3, 4)) / (2 * e), 8);
      expect(sample.gradientY).toBeCloseTo((height(2, 3 + e, 4) - height(2, 3 - e, 4)) / (2 * e), 8);
      expect(sample.velocityZ).toBeCloseTo((height(2, 3, 4 + e) - height(2, 3, 4 - e)) / (2 * e), 8);
    });
    it('keeps displacement bounded by the authored amplitudes and responds to weather', () => {
      for (let time = 0; time < 20; time += 0.1) {
        const calm = evaluateWaterWaves(5, 7, time, 0.199, 0.241, 0.3);
        const storm = evaluateWaterWaves(5, 7, time, 0.199, 0.241, 1);
        expect(Math.abs(storm.height)).toBeLessThanOrEqual(0.199 * 1.15 + 0.241 * 0.75);
        expect(calm.height).toBeCloseTo(storm.height * 0.3, 10);
      }
    });
  });
});
