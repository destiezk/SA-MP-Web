import { describe, expect, it } from 'vitest';

import { headingOf, type Quat, withHeading } from './vehicle-twin-yaw';

const IDENTITY: Quat = [0, 0, 0, 1];
const aboutZ = (degrees: number): Quat => {
  const half = (degrees * Math.PI) / 360;

  return [0, 0, Math.sin(half), Math.cos(half)];
};
/** Rotate a vector by a [x,y,z,w] quaternion. */
function rotate(q: Quat, v: [number, number, number]): [number, number, number] {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);

  return [vx + qw * tx + (qy * tz - qz * ty), vy + qw * ty + (qz * tx - qx * tz), vz + qw * tz + (qx * ty - qy * tx)];
}

describe('headingOf', () => {
  describe('negative cases', () => {
    it('is null when the car stands on its nose (forward axis vertical, yaw undefined)', () => {
      const nose: Quat = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2]; // +Y -> +Z
      expect(headingOf(nose)).toBeNull();
    });

    it('is null for a non-finite or zero quaternion', () => {
      expect(headingOf([Number.NaN, 0, 0, 1])).toBeNull();
      expect(headingOf([0, 0, 0, 0])).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('reads 0 for identity (facing +Y) and the degrees for a pure Z rotation (CCW positive)', () => {
      expect(headingOf(IDENTITY)).toBeCloseTo(0, 6);
      expect(headingOf(aboutZ(90))).toBeCloseTo(90, 6);
      expect(headingOf(aboutZ(-90))).toBeCloseTo(-90, 6);
    });
  });
});

describe('withHeading', () => {
  describe('negative cases', () => {
    it('returns null (leave the body alone) for a non-finite angle', () => {
      expect(withHeading(IDENTITY, Number.NaN)).toBeNull();
      expect(withHeading(IDENTITY, Number.POSITIVE_INFINITY)).toBeNull();
    });

    it('returns null when the current heading is undefined (nose-down car)', () => {
      expect(withHeading([-Math.SQRT1_2, 0, 0, Math.SQRT1_2], 90)).toBeNull();
    });

    it('does not change the up axis: a car on its roof stays on its roof', () => {
      const flipped: Quat = [0, 1, 0, 0]; // 180 deg about Y: up = -Z, forward stays +Y
      const out = withHeading(flipped, 90);
      expect(out).not.toBeNull();
      expect(rotate(out as Quat, [0, 0, 1])[2]).toBeCloseTo(-1, 6);
    });
  });

  describe('positive cases', () => {
    it('turns a level car to the requested heading (only about Z)', () => {
      const out = withHeading(IDENTITY, 90) as Quat;
      expect(out[0]).toBeCloseTo(0, 6);
      expect(out[1]).toBeCloseTo(0, 6);
      const f = rotate(out, [0, 1, 0]);
      expect(f[0]).toBeCloseTo(-1, 6); // 90 deg CCW: +Y -> -X
      expect(f[1]).toBeCloseTo(0, 6);
      expect(headingOf(out)).toBeCloseTo(90, 6);
    });

    it('is a no-op rotation when already at the requested heading', () => {
      const out = withHeading(aboutZ(30), 30) as Quat;
      expect(headingOf(out)).toBeCloseTo(30, 6);
    });

    it('keeps pitch (a nose-up car stays nose-up) while changing heading', () => {
      const pitch = (14 * Math.PI) / 360; // 14 deg about X (nose up)
      const nosedUp: Quat = [Math.sin(pitch), 0, 0, Math.cos(pitch)];
      const before = rotate(nosedUp, [0, 1, 0]);
      const out = withHeading(nosedUp, 200) as Quat;
      const after = rotate(out, [0, 1, 0]);
      expect(after[2]).toBeCloseTo(before[2], 6); // same elevation of the nose
      expect(headingOf(out)).toBeCloseTo(-160, 4); // 200 deg normalised
    });

    it('returns a unit quaternion', () => {
      const out = withHeading(aboutZ(77), 12) as Quat;
      expect(Math.hypot(...out)).toBeCloseTo(1, 9);
    });
  });
});
