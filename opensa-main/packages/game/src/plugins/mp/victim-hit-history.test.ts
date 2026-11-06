import { describe, expect, it } from 'vitest';

import type { Vec3 } from '../../interfaces/world-adapter.interface';
import type { PedHitZone } from './ped-hit-zones';

import { type VictimBullet, VictimHitHistory } from './victim-hit-history';

const zones = (x = 0): readonly PedHitZone[] => [
  { bodypart: 9, boneId: 5, center: [x, 0, 1.7], radius: 0.15 },
  { bodypart: 3, boneId: 3, center: [x, 0, 1.1], radius: 0.2 },
  { bodypart: 7, boneId: 42, center: [x - 0.15, 0, 0.4], radius: 0.18 },
];
function bullet(point: Vec3, root: Vec3 = [0, 0, 0]): VictimBullet {
  return {
    HitPos: { x: point[0], y: point[1], z: point[2] },
    Offset: { x: point[0] - root[0], y: point[1] - root[1], z: point[2] - root[2] },
    Origin: { x: point[0], y: -5, z: point[2] },
  };
}

describe('VictimHitHistory', () => {
  describe('negative cases', () => {
    it('rejects unloaded geometry, nonfinite input, excessive offsets and future clocks', () => {
      const history = new VictimHitHistory();
      history.record(100, [0, 0, 0], []);
      expect(history.resolve(bullet([0, 0, 1.1]), 100, 100).reason).toBe('no-pose');
      expect(history.resolve(bullet([NaN, 0, 1]), 100, 100).reason).toBe('invalid');
      expect(history.resolve(bullet([0, 0, 5]), 100, 100).reason).toBe('invalid');
      expect(history.resolve(bullet([0, 0, 1]), 200, 100).reason).toBe('invalid');
    });
    it('rejects an event held in the worker-to-main queue beyond the window', () => {
      const history = new VictimHitHistory();
      history.record(100, [0, 0, 0], zones());
      history.record(700, [0, 0, 0], zones());
      expect(history.resolve(bullet([0, 0, 1.1]), 100, 700).reason).toBe('expired');
    });
    it('never reuses a previous life, teleport or interior pose', () => {
      const history = new VictimHitHistory();
      history.record(100, [0, 0, 0], zones());
      history.clear(150);
      history.record(160, [0, 0, 0], zones());
      expect(history.resolve(bullet([0, 0, 1.1]), 140, 170).reason).toBe('before-reset');
      expect(history.resolve(bullet([0, 0, 1.1]), 150, 170).reason).toBe('before-reset');
    });
    it('drops pre-teleport history on a discontinuity', () => {
      const history = new VictimHitHistory();
      history.record(100, [0, 0, 0], zones());
      history.record(200, [10, 0, 0], zones(10));
      expect(history.resolve(bullet([0, 0, 1.1]), 210, 210).reason).toBe('position-mismatch');
    });
    it('rejects old poses, mismatched roots and points between limbs', () => {
      const history = new VictimHitHistory();
      history.record(100, [0, 0, 0], zones());
      expect(history.resolve(bullet([0, 0, 1.1]), 700, 700).reason).toBe('no-pose');
      history.record(700, [2, 0, 0], zones(2));
      expect(history.resolve(bullet([0, 0, 1.1]), 700, 700).reason).toBe('position-mismatch');
      expect(history.resolve(bullet([2.7, 0, 1.1], [2, 0, 0]), 700, 700).reason).toBe('zone-miss');
    });
  });
  describe('positive cases', () => {
    it('classifies actual head, torso and leg geometry', () => {
      const history = new VictimHitHistory();
      history.record(100, [0, 0, 0], zones());
      for (const [point, part] of [
        [[0, 0, 1.7], 9],
        [[0, 0, 1.1], 3],
        [[-0.15, 0, 0.4], 7],
      ] as const) {
        expect(history.resolve(bullet([...point]), 120, 130)).toMatchObject({
          accepted: true,
          bodypart: part,
          matchedAgeMs: 30,
        });
      }
    });
    it('matches a shooter-observed old root after the victim has moved away', () => {
      const history = new VictimHitHistory();
      history.record(100, [0, 0, 0], zones());
      history.record(300, [2, 0, 0], zones(2));
      expect(history.resolve(bullet([0, 0, 1.7]), 350, 350)).toMatchObject({
        accepted: true,
        bodypart: 9,
        matchedAgeMs: 250,
      });
    });
    it('preserves the bone pose while tolerating bounded sync position error', () => {
      const history = new VictimHitHistory();
      history.record(100, [0.2, 0, 0], zones(0.2));
      expect(history.resolve(bullet([0, 0, 1.7]), 120, 120)).toMatchObject({ accepted: true, bodypart: 9 });
    });
    it('finds an earlier animated limb even when the stationary root has a newer pose', () => {
      const history = new VictimHitHistory();
      history.record(100, [0, 0, 0], [{ bodypart: 5, boneId: 33, center: [1, 0, 1.1], radius: 0.14 }]);
      history.record(200, [0, 0, 0], [{ bodypart: 5, boneId: 33, center: [-1, 0, 1.1], radius: 0.14 }]);
      expect(history.resolve(bullet([1, 0, 1.1]), 220, 230)).toMatchObject({
        accepted: true,
        bodypart: 5,
        matchedAgeMs: 130,
      });
    });
    it('copies zones so later animation cannot mutate a recorded pose', () => {
      const history = new VictimHitHistory();
      const mutable = [
        { bodypart: 9 as const, boneId: 5, center: [0, 0, 1.7] as [number, number, number], radius: 0.15 },
      ];
      history.record(100, [0, 0, 0], mutable);
      mutable[0].center[2] = 30;
      expect(history.resolve(bullet([0, 0, 1.7]), 120, 120).accepted).toBe(true);
    });
    it('exposes the matched pose zones translated to the sender-observed root', () => {
      const history = new VictimHitHistory();
      history.record(100, [0, 0, 0], zones());
      const decision = history.resolve(bullet([0.3, 0, 1.1], [0.3, 0, 0]), 120, 130);

      expect(decision.accepted).toBe(true);
      expect(decision.zones).toBeDefined();
      expect(decision.zones!.map((zone) => zone.bodypart)).toEqual([9, 3, 7]);
      for (const [zone, expected] of [
        [decision.zones![0].center, [0.3, 0, 1.7]],
        [decision.zones![1].center, [0.3, 0, 1.1]],
        [decision.zones![2].center, [0.15, 0, 0.4]],
      ] as const) {
        expect(zone[0]).toBeCloseTo(expected[0], 8);
        expect(zone[1]).toBeCloseTo(expected[1], 8);
        expect(zone[2]).toBeCloseTo(expected[2], 8);
      }
      // Rejected decisions never leak pose geometry.
      expect(history.resolve(bullet([9, 9, 9]), 140, 140).zones).toBeUndefined();
    });
  });
});
