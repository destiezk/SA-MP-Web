import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { SnapshotBuffer } from './interpolation';

describe('SnapshotBuffer', () => {
  describe('negative cases', () => {
    it('returns false before any snapshot was pushed', () => {
      const buffer = new SnapshotBuffer();
      const out = { position: new Vector3(), rotation: new Quaternion() };

      expect(buffer.sample(1000, out)).toBe(false);
      expect(buffer.age(1000)).toBe(Number.POSITIVE_INFINITY);
    });

    it('ignores out-of-order snapshots', () => {
      const buffer = new SnapshotBuffer();
      buffer.push({ position: new Vector3(1, 1, 1), receivedMs: 1000, rotation: new Quaternion() });
      buffer.push({ position: new Vector3(9, 9, 9), receivedMs: 900, rotation: new Quaternion() });
      const out = { position: new Vector3(), rotation: new Quaternion() };
      buffer.sample(2000, out);

      expect(out.position.x).toBe(1);
      expect(buffer.age(2000)).toBe(1000);
    });
  });

  describe('positive cases', () => {
    it('holds the only snapshot until a second arrives', () => {
      const buffer = new SnapshotBuffer();
      buffer.push({ position: new Vector3(10, 20, 30), receivedMs: 100, rotation: new Quaternion() });
      const out = { position: new Vector3(), rotation: new Quaternion() };

      expect(buffer.sample(5000, out)).toBe(true);
      expect(out.position).toEqual(new Vector3(10, 20, 30));
    });

    it('lerps positions over one sync interval', () => {
      const buffer = new SnapshotBuffer();
      buffer.push({ position: new Vector3(0, 0, 0), receivedMs: 1000, rotation: new Quaternion() });
      buffer.push({ position: new Vector3(10, 0, 0), receivedMs: 1100, rotation: new Quaternion() });
      const out = { position: new Vector3(), rotation: new Quaternion() };

      // Halfway through the interval between the two packets (1150): x = 5.
      buffer.sample(1150, out);
      expect(out.position.x).toBeCloseTo(5);
      // At the newest snapshot's time: still the previous pose (alpha 0).
      buffer.sample(1100, out);
      expect(out.position.x).toBeCloseTo(0);
      // Beyond the interval: clamped to the newest snapshot (no overshoot).
      buffer.sample(5000, out);
      expect(out.position.x).toBeCloseTo(10);
    });

    it('slerps rotations and keeps the yaw direction', () => {
      const buffer = new SnapshotBuffer();
      const facingA = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0);
      const facingB = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
      buffer.push({ position: new Vector3(), receivedMs: 0, rotation: facingA });
      buffer.push({ position: new Vector3(), receivedMs: 100, rotation: facingB });
      const out = { position: new Vector3(), rotation: new Quaternion() };

      // Halfway through the interval AFTER the newest snapshot (150 = 100 + span/2).
      buffer.sample(150, out);
      const angle = 2 * Math.acos(Math.min(1, Math.abs(out.rotation.w)));
      expect(angle).toBeCloseTo(Math.PI / 4);
    });
  });
});
