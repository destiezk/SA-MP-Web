import { describe, expect, it } from 'vitest';

import type { RWClump } from '../parsers/binary/types';

import { buildSkinnedClump } from './build-skinned-clump';

describe('native HAnim bone tags for attachments', () => {
  describe('positive cases', () => {
    it('retains numeric tags independently of model frame names and skin-array order', () => {
      const clump: RWClump = {
        atomics: [{ frameIndex: 0, geometryIndex: 0 }],
        frames: [
          { name: 'dummy', parentIndex: -1, position: [0, 0, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
          {
            boneHierarchy: [0, 34, 5],
            boneId: 0,
            name: 'mod-root',
            parentIndex: 0,
            position: [0, 0, 0],
            rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
          },
          { boneId: 5, name: 'mod-head', parentIndex: 1, position: [0, 0, 1], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
          { boneId: 34, name: 'mod-hand', parentIndex: 1, position: [1, 0, 0], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
        ],
        geometries: [
          {
            flags: 0,
            lights: [],
            materials: [{ color: [255, 255, 255, 255], texture: null, textured: false }],
            nightColors: null,
            normals: null,
            numUVLayers: 0,
            positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
            prelitColors: null,
            skin: {
              boneIndices: new Uint8Array(12),
              boneWeights: new Float32Array(12),
              inverseBindMatrices: new Float32Array(48),
              numBones: 3,
              usedBones: [],
            },
            triangles: [{ a: 0, b: 1, c: 2, materialIndex: 0 }],
            uvLayers: [],
          },
        ],
      };
      const skinned = buildSkinnedClump(clump)!;
      expect(skinned.skeleton.bones.map((bone) => bone.userData.hanimId as number)).toEqual([0, 34, 5]);
      expect(skinned.bonesByName.get('mod-head')!.userData.hanimId as number).toBe(5);
    });
  });
});
