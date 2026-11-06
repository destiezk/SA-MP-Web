import { describe, expect, it } from 'vitest';

import type { ColModel } from '../parsers/binary/col-types';
import type { IplInstance, MapDefinitions } from '../parsers/text';

import { buildCellColliders } from '../collision/build-cell-colliders';
import { cellGroups } from './build-cell';
import { buildingRemoval, isBuildingRemoved } from './building-removals';
import { buildWorldGrid } from './world-grid';

function placement(id = 1, position: [number, number, number] = [10, 20, 30], interior = 0): IplInstance {
  return { id, interior, lod: -1, modelName: '', position, rotation: [0, 0, 0, 1] };
}

describe('SA-MP building removal matching', () => {
  describe('negative cases', () => {
    it('rejects malformed IDs, coordinates and radii', () => {
      for (const id of [-2, 0x100000000, 1.5, NaN]) expect(buildingRemoval(id, [0, 0, 0], 1)).toBeNull();
      for (const radius of [-1, Infinity, NaN]) expect(buildingRemoval(1, [0, 0, 0], radius)).toBeNull();
      expect(buildingRemoval(1, [0, NaN, 0], 1)).toBeNull();
    });

    it('preserves different models and excludes vertically distant placement origins', () => {
      const removal = buildingRemoval(1, [10, 20, 0], 29)!;
      expect(isBuildingRemoved(placement(), [removal])).toBe(false);
      expect(isBuildingRemoved(placement(2, [10, 20, 0]), [removal])).toBe(false);
    });

    it('does not follow HD lod indices and erase a differently numbered/shared LOD', () => {
      const hd = { ...placement(1), lod: 1 };
      const lod = placement(2);
      const removals = [buildingRemoval(1, hd.position, 0)!];
      expect(isBuildingRemoved(hd, removals)).toBe(true);
      expect(isBuildingRemoved(lod, removals)).toBe(false);
    });
  });

  describe('positive cases', () => {
    it('uses inclusive 3D distance and permits exact zero-radius removal', () => {
      expect(isBuildingRemoved(placement(1, [3, 4, 12]), [buildingRemoval(1, [0, 0, 0], 13)!])).toBe(true);
      expect(isBuildingRemoved(placement(), [buildingRemoval(1, [10, 20, 30], 0)!])).toBe(true);
    });

    it('accepts signed and unsigned wire wildcards and copies input coordinates', () => {
      const position: [number, number, number] = [10, 20, 30];
      const removal = buildingRemoval(0xffffffff, position, 1)!;
      position[0] = 999;
      expect(removal.modelId).toBe(-1);
      expect(isBuildingRemoved(placement(2), [removal])).toBe(true);
      expect(isBuildingRemoved(placement(2), [buildingRemoval(-1, [10, 20, 30], 1)!])).toBe(true);
    });

    it('filters the same placements before merged rendering and collider binding, preserving neighbors', () => {
      const instances = [placement(), placement(1, [40, 20, 30]), placement(2), placement(1, [10, 20, 30], 5)];
      const defs: MapDefinitions = {
        catalog: new Map(
          [1, 2].map((id) => [
            id,
            {
              drawDistance: 300,
              flags: 0,
              id,
              modelName: id === 1 ? 'wall' : 'lodwall',
              txdName: 'txd',
            },
          ]),
        ),
        imgDirs: [],
        instances,
      };
      const col: ColModel = {
        bounds: { center: [0, 0, 0], max: [1, 1, 1], min: [-1, -1, -1], radius: 1 },
        boxes: [],
        faces: [],
        modelId: 1,
        name: 'wall',
        spheres: [],
        version: 2,
        vertices: new Float32Array(),
      };
      const removals = [buildingRemoval(1, [10, 20, 30], 1)!];
      const grid = buildWorldGrid(defs, 250, 0, removals);
      const cell = grid.get('0,0')!;
      expect([...cellGroups(defs, cell, false).values()].flatMap((group) => group.instances)).toEqual([instances[1]]);
      expect(cell.lod).toEqual([instances[2]]);
      const colliders = buildCellColliders(new Map([['wall', col]]), defs, grid, 0, 0);
      expect(colliders).toHaveLength(1);
      expect(colliders[0].transforms).toHaveLength(1);
      expect(colliders[0].transforms[0].elements.slice(12, 15)).toEqual([40, 20, 30]);
      expect(buildWorldGrid(defs, 250, 5, removals).size).toBe(0);
      expect(buildWorldGrid(defs, 250, 0, [...removals, buildingRemoval(2, [10, 20, 30], 1)!]).get('0,0')!.lod).toEqual(
        [],
      );
    });
  });
});
