import { describe, expect, it } from 'vitest';

import type { WeaponHitTarget, WeaponTargetRayHit } from './hit-events';

import { nearestTargetHit, pointAlong, rayBoxToi } from './ray-hits';

const ORIGIN = [0, 0, 0] as const;
const FORWARD = [0, 1, 0] as const; // +Y in GTA Z-up

/** A static AABB target at a center. */
function targetAt(id: number, center: readonly [number, number, number]): WeaponHitTarget {
  return { center: (): [number, number, number] => [...center], halfExtents: [0.5, 0.5, 1], id, kind: 'ped' };
}

describe('rayBoxToi', () => {
  describe('negative cases', () => {
    it('misses a box off to the side', () => {
      expect(rayBoxToi(ORIGIN, FORWARD, [5, 5, 0], [0.5, 0.5, 1], 50)).toBeNull();
    });

    it('misses a box behind the origin', () => {
      expect(rayBoxToi(ORIGIN, FORWARD, [0, -5, 0], [0.5, 0.5, 1], 50)).toBeNull();
    });

    it('misses when parallel to a slab it lies outside of', () => {
      expect(rayBoxToi(ORIGIN, FORWARD, [2, 5, 0], [0.5, 0.5, 1], 50)).toBeNull(); // offset along X
    });

    it('misses a box beyond maxToi', () => {
      expect(rayBoxToi(ORIGIN, FORWARD, [0, 10, 0], [0.5, 0.5, 1], 5)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('hits a box ahead head-on at its near face', () => {
      expect(rayBoxToi(ORIGIN, FORWARD, [0, 10, 0], [0.5, 0.5, 1], 50)).toBeCloseTo(9.5, 6);
    });

    it('returns 0 when the origin is inside the box', () => {
      expect(rayBoxToi(ORIGIN, FORWARD, [0, 0.2, 0], [0.5, 0.5, 1], 50)).toBe(0);
    });

    it('hits a diagonal ray', () => {
      const toi = rayBoxToi([0, 0, 0], [0.5, 0.5, 0], [5, 5, 0], [0.5, 0.5, 1], 50);

      expect(toi).not.toBeNull();
      expect(toi!).toBeGreaterThan(0);
    });
  });
});

describe('nearestTargetHit', () => {
  describe('negative cases', () => {
    it('returns null with no targets', () => {
      expect(nearestTargetHit([0, 0, 0], [0, 1, 0], 50, [])).toBeNull();
    });

    it('treats a detailed miss as a miss even when the old target box intersects', () => {
      const target = { ...targetAt(1, [0, 5, 0]), raycast: (): null => null };
      expect(nearestTargetHit([0, 0, 0], [0, 1, 0], 50, [target])).toBeNull();
    });

    it('rejects malformed detailed hit distances and points', () => {
      const target = targetAt(1, [0, 5, 0]);
      for (const toi of [-1, NaN, Infinity, 51]) {
        expect(
          nearestTargetHit([0, 0, 0], [0, 1, 0], 50, [
            { ...target, raycast: (): WeaponTargetRayHit => ({ point: [0, 5, 0], toi }) },
          ]),
        ).toBeNull();
      }
      expect(
        nearestTargetHit([0, 0, 0], [0, 1, 0], 50, [
          { ...target, raycast: (): WeaponTargetRayHit => ({ point: [NaN, 5, 0], toi: 5 }) },
        ]),
      ).toBeNull();
    });

    it('returns null when every target misses', () => {
      expect(nearestTargetHit([0, 0, 0], [0, 1, 0], 50, [targetAt(1, [50, 0, 0])])).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('picks the nearest of several hits', () => {
      const near = targetAt(7, [0, 5, 0]);
      const far = targetAt(8, [0, 15, 0]);

      expect(nearestTargetHit([0, 0, 0], [0, 1, 0], 50, [far, near])).toMatchObject({
        target: { id: 7 },
        toi: 4.5,
      });
    });

    it('compares detailed limbs and ordinary boxes by actual intersection distance', () => {
      const detailed: WeaponHitTarget = {
        ...targetAt(1, [50, 50, 50]),
        raycast: (): WeaponTargetRayHit => ({ bodypart: 9, point: [0, 3, 0], toi: 3 }),
      };
      expect(nearestTargetHit([0, 0, 0], [0, 1, 0], 50, [targetAt(2, [0, 5, 0]), detailed])).toMatchObject({
        bodypart: 9,
        point: [0, 3, 0],
        target: { id: 1 },
        toi: 3,
      });
    });

    it('reads live positions (a moved target is hit where it stands now)', () => {
      let center: [number, number, number] = [0, 5, 0];
      const mover: WeaponHitTarget = {
        center: (): [number, number, number] => center,
        halfExtents: [0.5, 0.5, 1],
        id: 1,
        kind: 'ped',
      };

      expect(nearestTargetHit([0, 0, 0], [0, 1, 0], 50, [mover])).not.toBeNull();
      center = [50, 0, 0];
      expect(nearestTargetHit([0, 0, 0], [0, 1, 0], 50, [mover])).toBeNull();
    });
  });
});

describe('pointAlong', () => {
  it('walks the ray from the origin', () => {
    expect(pointAlong([1, 2, 3], [0, 1, 0], 10)).toEqual([1, 12, 3]);
  });
});
