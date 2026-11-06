import { describe, expect, it, vi } from 'vitest';

import type { Vec3 } from '../../interfaces/world-adapter.interface';
import type { VictimBullet } from './victim-hit-history';

import { VehicleHitHistory } from './vehicle-combat-history';

const rotation: [number, number, number, number] = [0, 0, 0, 1];
const shot = (root: Vec3 = [0, 0, 0]): VictimBullet => ({
  HitPos: { x: root[0], y: root[1] - 1, z: root[2] + 0.5 },
  Offset: { x: 0, y: -1, z: 0.5 },
  Origin: { x: root[0], y: root[1] - 10, z: root[2] + 0.5 },
});

describe('VehicleHitHistory', () => {
  describe('negative cases', () => {
    it('rejects stale delivery, future receipts and invalid origin/range/offset', () => {
      const history = new VehicleHitHistory();
      history.record(100, { position: [0, 0, 0], rotation });
      const cast = vi.fn(() => 9);
      expect(history.resolve(shot(), 100, 601, 35, cast).reason).toBe('expired');
      expect(history.resolve(shot(), 200, 100, 35, cast).reason).toBe('invalid');
      expect(history.resolve(shot(), 100, 100, 8, cast).reason).toBe('invalid');
      expect(history.resolve({ ...shot(), Offset: { x: 11, y: 0, z: 0 } }, 100, 100, 35, cast).reason).toBe('invalid');
      expect(history.resolve({ ...shot(), Origin: { x: NaN, y: 0, z: 0 } }, 100, 100, 35, cast).reason).toBe('invalid');
      expect(cast).not.toHaveBeenCalled();
    });

    it('rejects previous claims, stream/life resets and teleport discontinuities', () => {
      const history = new VehicleHitHistory();
      history.record(100, { position: [0, 0, 0], rotation });
      history.clear(150);
      history.record(160, { position: [0, 0, 0], rotation });
      expect(history.resolve(shot(), 150, 170, 35, () => 9).reason).toBe('before-reset');
      history.record(200, { position: [10, 0, 0], rotation });
      expect(history.resolve(shot(), 210, 210, 35, () => 9).reason).toBe('position-mismatch');
    });

    it('never substitutes a bounding box for absent geometry or accepts an early surface', () => {
      const history = new VehicleHitHistory();
      history.record(100, { position: [0, 0, 0], rotation });
      for (const toi of [null, NaN, -1, 5, 10])
        expect(history.resolve(shot(), 110, 110, 35, () => toi).reason).toBe('shape-miss');
      expect(new VehicleHitHistory().resolve(shot(), 110, 110, 35, () => 9).reason).toBe('no-pose');
    });

    it('rejects invalid and future-only historical poses', () => {
      const history = new VehicleHitHistory();
      history.record(100, { position: [0, 0, 0], rotation: [0, 0, 0, 0] });
      history.record(100, { position: [NaN, 0, 0], rotation });
      history.record(200, { position: [0, 0, 0], rotation });
      expect(history.resolve(shot(), 110, 210, 35, () => 9).reason).toBe('no-pose');
    });
  });

  describe('positive cases', () => {
    it('validates actual chassis entry against a captured pose and sender-observed root', () => {
      const history = new VehicleHitHistory();
      history.record(100, { position: [0.2, 0, 0], rotation: [0, 0, 2, 2] });
      const cast = vi.fn(() => 9);
      expect(history.resolve(shot(), 130, 150, 35, cast)).toEqual({ accepted: true, matchedAgeMs: 50, reason: 'hit' });
      const [pose, origin, dir, length] = cast.mock.calls[0] as unknown as [
        { position: Vec3; rotation: number[] },
        Vec3,
        Vec3,
        number,
      ];
      expect(pose.position).toEqual([0, 0, 0]);
      expect(pose.rotation[2]).toBeCloseTo(Math.SQRT1_2);
      expect(origin).toEqual([0, -10, 0.5]);
      expect(dir).toEqual([0, 1, 0]);
      expect(length).toBeCloseTo(9.15);
    });

    it('retains an earlier pose of a moving vehicle without following its newest position', () => {
      const history = new VehicleHitHistory();
      history.record(100, { position: [0, 0, 0], rotation });
      history.record(300, { position: [2, 0, 0], rotation });
      expect(history.resolve(shot(), 350, 350, 35, () => 9)).toEqual({
        accepted: true,
        matchedAgeMs: 250,
        reason: 'hit',
      });
    });

    it('tries captured orientations separately and owns immutable copies of samples', () => {
      const history = new VehicleHitHistory();
      const position: Vec3 = [0, 0, 0];
      const turn: [number, number, number, number] = [0, 0, 0, 1];
      history.record(100, { position, rotation: turn });
      position[0] = 99;
      turn[3] = 0;
      history.record(200, { position: [0, 0, 0], rotation: [0, 0, 1, 0] });
      expect(history.resolve(shot(), 220, 230, 35, (pose) => (pose.rotation[3] === 1 ? 9 : null))).toEqual({
        accepted: true,
        matchedAgeMs: 130,
        reason: 'hit',
      });
    });
  });
});
