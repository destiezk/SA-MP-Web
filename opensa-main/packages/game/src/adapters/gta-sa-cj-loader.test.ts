import { BufferGeometry, Group, MeshStandardMaterial, Skeleton, SkinnedMesh, Texture } from 'three';
import { describe, expect, it, vi } from 'vitest';

import { disposeDefaultCjModel, loadDefaultCjModel } from './gta-sa-cj-loader';

describe('native CJ model resources', () => {
  describe('negative cases', () => {
    it('rejects missing required assets without substituting an ordinary ped', async () => {
      await expect(loadDefaultCjModel({ get: () => null })).rejects.toThrow('Native CJ asset not found: cj/player.dff');
    });
  });

  describe('positive cases', () => {
    it('releases every owned resource once, including textures shared by multiple outfit parts', () => {
      const root = new Group();
      const map = new Texture();
      const material = new MeshStandardMaterial({ map });
      const geometries = [new BufferGeometry(), new BufferGeometry()];
      const skeleton = new Skeleton([]);
      const disposers = [map, material, ...geometries, skeleton].map((resource) => vi.spyOn(resource, 'dispose'));
      for (const geometry of geometries) root.add(new SkinnedMesh(geometry, material));
      const model = { bonesByName: new Map(), object: root, skeleton };
      disposeDefaultCjModel(model);
      disposeDefaultCjModel(model);
      expect(disposers.every((dispose) => dispose.mock.calls.length === 1)).toBe(true);
    });
  });
});
