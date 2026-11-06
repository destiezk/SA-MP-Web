import { describe, expect, it } from 'vitest';

import { createAnimatedWaterSurface, waterSurfaceSampler } from './water-surface';

describe('waterSurfaceSampler', () => {
  describe('negative cases', () => {
    it('does not invent water in inland holes, outside the water polygons or before loading', () => {
      const sample = waterSurfaceSampler([
        {
          vertices: [
            [0, 0, 0],
            [10, 0, 0],
            [0, 10, 0],
          ],
        },
      ]);
      expect(sample(9, 9)).toBeNull();
      expect(sample(-1, 0)).toBeNull();
      expect(sample(NaN, 0)).toBeNull();
      expect(waterSurfaceSampler([])(0, 0)).toBeNull();
    });
    it('ignores degenerate and invalid source polygons', () => {
      expect(
        waterSurfaceSampler([
          {
            vertices: [
              [0, 0, 0],
              [1, 1, 1],
              [2, 2, 2],
            ],
          },
        ])(1, 1),
      ).toBeNull();
      expect(
        waterSurfaceSampler([
          {
            vertices: [
              [0, 0, NaN],
              [1, 0, 0],
              [0, 1, 0],
            ],
          },
        ])(0, 0),
      ).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('interpolates triangle height and includes its boundary', () => {
      const sample = waterSurfaceSampler([
        {
          vertices: [
            [0, 0, 1],
            [10, 0, 3],
            [0, 10, 5],
          ],
        },
      ]);
      expect(sample(2, 3)).toBeCloseTo(2.6);
      expect(sample(0, 0)).toBe(1);
    });
    it('uses the renderer grid order for both halves of a non-planar quad', () => {
      const sample = waterSurfaceSampler([
        {
          vertices: [
            [0, 0, 0],
            [10, 0, 0],
            [0, 10, 0],
            [10, 10, 10],
          ],
        },
      ]);
      expect(sample(2, 2)).toBe(0);
      expect(sample(8, 8)).toBeCloseTo(6);
    });
  });
});

describe('animated water surface', () => {
  describe('negative cases', () => {
    it('preserves dry holes and zero-wave regions under weather and clock changes', () => {
      const surface = createAnimatedWaterSurface([
        {
          vertices: [
            [0, 0, 0],
            [10, 0, 0],
            [0, 10, 0],
          ],
          waves: [
            [0, 0],
            [0, 0],
            [0, 0],
          ],
        },
      ]);
      surface.setClock(100, 1);
      expect(surface.heightAt(9, 9)).toBeNull();
      expect(surface.heightAt(2, 2)).toBe(0);
      expect(surface.sampleAt(Infinity, 0)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('interpolates native amplitudes and exposes one exact clock to render and physics', () => {
      const surface = createAnimatedWaterSurface([
        {
          vertices: [
            [0, 0, 5],
            [10, 0, 5],
            [0, 10, 5],
          ],
          waves: [
            [0, 0],
            [1, 0],
            [0, 1],
          ],
        },
      ]);
      surface.setClock(4, 0.8);
      const sample = surface.sampleAt(2, 3)!;
      expect(sample.bigWaves).toBeCloseTo(0.2);
      expect(sample.smallWaves).toBeCloseTo(0.3);
      expect(sample.baseHeight).toBe(5);
      expect(surface.clock).toEqual({ seconds: 4, wavyness: 0.8 });
      expect(surface.heightAt(2, 3)).toBe(sample.height);
      const e = 1e-5;
      const gradientX = (surface.heightAt(2 + e, 3)! - surface.heightAt(2 - e, 3)!) / (2 * e);
      const gradientY = (surface.heightAt(2, 3 + e)! - surface.heightAt(2, 3 - e)!) / (2 * e);
      expect(-sample.normal[0] / sample.normal[2]).toBeCloseTo(gradientX, 8);
      expect(-sample.normal[1] / sample.normal[2]).toBeCloseTo(gradientY, 8);
      surface.setClock(5);
      expect(surface.heightAt(2, 3)).not.toBe(sample.height);
    });
  });
});
