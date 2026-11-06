import { Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';

import { gtaEulerToQuaternion } from './gta-rotation';

describe('gtaEulerToQuaternion', () => {
  describe('negative cases', () => {
    it('maps zero to identity', () => {
      const q = gtaEulerToQuaternion({ x: 0, y: 0, z: 0 }, new Quaternion());
      expect(q.angleTo(new Quaternion())).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('reads RPC yaw in degrees and maps local east onto north at 90 degrees', () => {
      const q = gtaEulerToQuaternion({ x: 0, y: 0, z: 90 }, new Quaternion());
      const right = new Vector3(1, 0, 0).applyQuaternion(q);
      expect(right.x).toBeCloseTo(0);
      expect(right.y).toBeCloseTo(1);
      expect(right.z).toBeCloseTo(0);
    });

    it('tips the local up onto minus Y for positive X rotation', () => {
      const q = gtaEulerToQuaternion({ x: 90, y: 0, z: 0 }, new Quaternion());
      const up = new Vector3(0, 0, 1).applyQuaternion(q);
      expect(up.x).toBeCloseTo(0);
      expect(up.y).toBeCloseTo(-1);
      expect(up.z).toBeCloseTo(0);
    });

    it('matches every CMatrix::SetRotate basis for a mixed 30/45/60 degree rotation', () => {
      // Source oracle: gta-reversed source/game_sa/Core/Matrix.cpp:228.
      const [sx, sy, sz] = [Math.sin(Math.PI / 6), Math.sin(Math.PI / 4), Math.sin(Math.PI / 3)];
      const [cx, cy, cz] = [Math.cos(Math.PI / 6), Math.cos(Math.PI / 4), Math.cos(Math.PI / 3)];
      const bases = [
        [cz * cy - sz * sx * sy, cz * sx * sy + sz * cy, -sy * cx],
        [-sz * cx, cz * cx, sx],
        [cz * sy + sz * sx * cy, sz * sy - cz * sx * cy, cy * cx],
      ];
      const q = gtaEulerToQuaternion({ x: 30, y: 45, z: 60 }, new Quaternion());
      for (const [i, axis] of [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)].entries()) {
        const actual = axis.applyQuaternion(q).toArray();
        actual.forEach((value, component) => expect(value).toBeCloseTo(bases[i][component], 12));
      }
    });

    it('writes into the supplied quaternion', () => {
      const out = new Quaternion();
      expect(gtaEulerToQuaternion({ x: 1, y: 2, z: 3 }, out)).toBe(out);
    });
  });
});
