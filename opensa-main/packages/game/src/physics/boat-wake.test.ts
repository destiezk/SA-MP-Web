import { describe, expect, it } from 'vitest';

import { BOAT_WAKE_MAX_POINTS, BoatWake } from './boat-wake';
import { BoatWakeMesh } from './boat-wake-mesh';

describe('bounded native-style boat wakes', () => {
  describe('negative cases', () => {
    it('creates no foam at rest, on land or outside authored water', () => {
      const wake = new BoatWake();
      wake.update(1 / 60, [0, 0, 0], [0, 1, 0], 1, 0, true);
      wake.update(1 / 60, [0, 0, 0], [0, 1, 0], 1, 5, false);
      expect(wake.snapshot(() => 0)).toEqual([]);
      wake.update(1 / 60, [0, 0, 0], [0, 1, 0], 1, 5, true);
      expect(wake.snapshot(() => null)).toEqual([]);
    });
    it('ages out stopped trails and does not draw across teleports', () => {
      const wake = new BoatWake();
      wake.update(0.1, [0, 0, 0], [0, 1, 0], 1, 5, true);
      wake.update(0.1, [0, 100, 0], [0, 1, 0], 1, 5, true);
      expect(wake.snapshot(() => 0)).toHaveLength(1);
      wake.update(3, [0, 100, 0], [0, 1, 0], 1, 0, true);
      expect(wake.snapshot(() => 0)).toHaveLength(0);
    });
    it('clips foam whose corners cross a dry shore and clears old geometry', () => {
      const wake = new BoatWake();
      wake.update(0.1, [0, 0, 0], [0, 1, 0], 1, 5, true);
      wake.update(0.1, [0, 3, 0], [0, 1, 0], 1, 5, true);
      const mesh = new BoatWakeMesh((x) => (x < 0 ? null : 0));
      mesh.update([{ body: 1, points: wake.snapshot(() => 0) }]);
      expect(mesh.object.geometry.drawRange.count).toBe(0);
      mesh.update([]);
      expect(mesh.object.visible).toBe(false);
      mesh.dispose();
    });
  });

  describe('positive cases', () => {
    it('uses a fixed-size trail, grows/fades foam with age and follows the live water surface', () => {
      const wake = new BoatWake();
      for (let i = 0; i < 100; i += 1) wake.update(0.001, [0, i * 2.1, 0], [0, 1, 0], 1, 10, true);
      const points = wake.snapshot(() => 5);
      expect(points.length).toBe(BOAT_WAKE_MAX_POINTS);
      expect(points.every((point) => point.position[2] === 5)).toBe(true);
      expect(points[points.length - 1].width).toBeGreaterThan(points[0].width);
      expect(points[points.length - 1].opacity).toBeLessThan(points[0].opacity);
      const mesh = new BoatWakeMesh(() => 6);
      mesh.update([{ body: 1, points }]);
      expect(mesh.object.geometry.drawRange.count).toBe(31 * 6);
      expect(mesh.object.geometry.getAttribute('position').getZ(0)).toBeCloseTo(6.025);
      let disposed = false;
      mesh.object.geometry.addEventListener('dispose', () => {
        disposed = true;
      });
      mesh.dispose();
      expect(disposed).toBe(true);
    });
  });
});
