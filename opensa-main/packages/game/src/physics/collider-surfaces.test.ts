import { FeatureType } from '@dimforge/rapier3d-compat';
import { describe, expect, it } from 'vitest';

import { ColliderSurfaces } from './collider-surfaces';

describe('authored collider feature mapping', () => {
  describe('negative cases', () => {
    it('never maps unknown, edge, vertex, missing or unbounded IDs onto triangle materials', () => {
      const registry = new ColliderSurfaces();
      registry.triangles(4, 2, [
        { material: 6, piece: null },
        { material: 7, piece: null },
      ]);
      for (const type of [FeatureType.Edge, FeatureType.Vertex, FeatureType.Unknown])
        expect(registry.resolve(4, type, 0)).toBeNull();
      for (const id of [undefined, -1, 0.5, 4, 99, NaN]) expect(registry.resolve(4, FeatureType.Face, id)).toBeNull();
      expect(registry.resolve(99, FeatureType.Face, 0)).toBeNull();
    });
    it('keeps missing/invalid surface bytes explicit rather than inventing material or triangle pieces', () => {
      const registry = new ColliderSurfaces();
      registry.triangles(4, 2, [{ material: 44, piece: null }]);
      expect(registry.resolve(4, FeatureType.Face, 1)).toEqual({ index: 1, kind: 'triangle', surface: null });
      registry.primitive(5, 'sphere', 0, { material: 256, piece: 1 });
      expect(registry.resolve(5, FeatureType.Unknown)?.surface).toBeNull();
      registry.primitive(5, 'box', 0, { material: 0, piece: -1 });
      expect(registry.resolve(5, FeatureType.Unknown)?.surface).toEqual({ material: 0, piece: null });
    });
    it('does not carry an old handle entry into a new untagged or invalid registration', () => {
      const registry = new ColliderSurfaces();
      registry.primitive(7, 'sphere', 2, { material: 10, piece: 5 });
      registry.forget(7);
      registry.primitive(7, 'box', 0);
      expect(registry.resolve(7, FeatureType.Face, 0)).toBeNull();
      registry.triangles(7, 0.5, []);
      expect(registry.size).toBe(0);
    });
  });
  describe('positive cases', () => {
    it('maps only the bounded installed-Rapier front/back triangle face ranges', () => {
      const registry = new ColliderSurfaces();
      registry.triangles(4, 2, [
        { material: 6, piece: null },
        { material: 7, piece: null },
      ]);
      for (const id of [0, 1, 2, 3])
        expect(registry.resolve(4, FeatureType.Face, id)).toEqual({
          index: id % 2,
          kind: 'triangle',
          surface: { material: 6 + (id % 2), piece: null },
        });
    });
    it('snapshots borrowed bytes and returns independent values, including valid zero material/piece', () => {
      const registry = new ColliderSurfaces();
      const source = { material: 0, piece: 0 };
      registry.primitive(5, 'box', 3, source);
      source.material = 8;
      const first = registry.resolve(5, FeatureType.Unknown)!;
      expect(first.surface).toEqual({ material: 0, piece: 0 });
      first.surface!.piece = 22;
      expect(registry.resolve(5, FeatureType.Face, 2)).toEqual({
        index: 3,
        kind: 'box',
        surface: { material: 0, piece: 0 },
      });
      registry.clear();
      expect(registry.size).toBe(0);
    });
  });
});
