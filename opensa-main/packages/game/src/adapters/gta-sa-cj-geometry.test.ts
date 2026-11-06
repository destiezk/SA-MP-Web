import type { RWClump, RWGeometry } from '@opensa/renderware';

import { describe, expect, it } from 'vitest';

import { rebindCjGeometry, selectNormalCjClump } from './gta-sa-cj-geometry';

function clump(hierarchy: number[], indices = [1, 0, 0, 0], weights = [1, 0, 0, 0]): RWClump {
  const geometry: RWGeometry = {
    flags: 0,
    lights: [],
    materials: [{ color: [255, 255, 255, 255], texture: null, textured: false }],
    nightColors: null,
    normals: null,
    numUVLayers: 1,
    positions: new Float32Array([0, 0, 0]),
    prelitColors: null,
    skin: {
      boneIndices: new Uint8Array(indices),
      boneWeights: new Float32Array(weights),
      inverseBindMatrices: new Float32Array(hierarchy.length * 16),
      numBones: hierarchy.length,
      usedBones: [...new Set(indices)],
    },
    triangles: [],
    uvLayers: [new Float32Array(2)],
  };

  return {
    atomics: [{ frameIndex: 0, geometryIndex: 0 }],
    frames: [
      {
        boneHierarchy: hierarchy,
        boneId: 0,
        name: 'Normal',
        parentIndex: -1,
        position: [0, 0, 0],
        rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      },
    ],
    geometries: [geometry],
  };
}

describe('CJ multipart HAnim binding', () => {
  describe('negative cases', () => {
    it('rejects missing or truncated Normal clumps instead of selecting the first Ripped body', () => {
      expect(() => selectNormalCjClump(new ArrayBuffer(0))).toThrow('Normal');
      const truncated = new ArrayBuffer(12);
      const view = new DataView(truncated);
      view.setUint32(0, 0x10, true);
      view.setUint32(4, 100, true);
      expect(() => selectNormalCjClump(truncated)).toThrow('Normal');
    });

    it('rejects weighted part bones missing from the real base skeleton', () => {
      expect(() => rebindCjGeometry(clump([0, 999]), clump([0, 3]), 'torso')).toThrow('weighted HAnim ID 999');
    });

    it('rejects a base hierarchy inconsistent with its skin matrix table', () => {
      const base = clump([0, 3]);
      base.geometries[0].skin!.numBones = 1;
      expect(() => rebindCjGeometry(clump([0, 3]), base, 'torso')).toThrow('counts disagree');
    });
  });

  describe('positive cases', () => {
    it('remaps by native HAnim IDs and uses base inverse binds without mutating source parts', () => {
      const part = clump([0, 34, 3]);
      const base = clump([0, 3, 34]);
      const rebound = rebindCjGeometry(part, base, 'torso');
      expect([...rebound.geometries[0].skin!.boneIndices]).toEqual([2, 0, 0, 0]);
      expect(rebound.geometries[0].skin!.inverseBindMatrices).toBe(base.geometries[0].skin!.inverseBindMatrices);
      expect(rebound.frames).toBe(base.frames);
      expect([...part.geometries[0].skin!.boneIndices]).toEqual([1, 0, 0, 0]);
      expect(part.geometries[0].materials[0].textured).toBe(false);
      expect(rebound.geometries[0].materials[0].texture?.name).toBe('torso');
    });

    it('safely maps unused extra nub indices to zero while preserving actual nonzero weights', () => {
      const rebound = rebindCjGeometry(clump([0, 3, 303], [1, 2, 2, 2]), clump([0, 3]), 'head');
      expect([...rebound.geometries[0].skin!.boneIndices]).toEqual([1, 0, 0, 0]);
      expect([...rebound.geometries[0].skin!.boneWeights]).toEqual([1, 0, 0, 0]);
    });
  });
});
