import type * as Renderware from '@opensa/renderware';

import { parseDff, parseTxd, type RWClump, type RWGeometry } from '@opensa/renderware';
import { Matrix4, Mesh, type MeshStandardMaterial, Texture, Vector3 } from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildGtaSaWeaponClump, createGtaSaWeaponModelLoader } from './gta-sa-weapon-model';

vi.mock('@opensa/renderware', async (importOriginal) => ({
  ...(await importOriginal<typeof Renderware>()),
  parseDff: vi.fn(),
  parseTxd: vi.fn(),
}));

function clump(): RWClump {
  return {
    atomics: [0, 1, 2].map((frameIndex) => ({ frameIndex, geometryIndex: 0 })),
    frames: [
      { name: 'gun', parentIndex: -1, position: [10, 20, 30], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      { name: 'barrel', parentIndex: 0, position: [1, 2, 3], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      { name: 'gunflash', parentIndex: 1, position: [4, 5, 6], rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
    ],
    geometries: [geometry()],
  };
}
function geometry(): RWGeometry {
  return {
    flags: 2,
    lights: [],
    materials: [{ color: [255, 255, 255, 255], texture: { maskName: '', name: 'gun' }, textured: true }],
    nightColors: null,
    normals: null,
    numUVLayers: 0,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    prelitColors: null,
    triangles: [{ a: 0, b: 1, c: 2, materialIndex: 0 }],
    uvLayers: [],
  };
}
function sources(): {
  ensure: ReturnType<typeof vi.fn<() => Promise<undefined>>>;
  get: ReturnType<typeof vi.fn<() => ArrayBuffer>>;
  getText: () => null;
  names: string[];
} {
  const bytes = new ArrayBuffer(4);

  return {
    ensure: vi.fn(() => Promise.resolve(undefined)),
    get: vi.fn(() => bytes),
    getText: (): null => null,
    names: ['colt45.dff', 'colt45.txd'],
  };
}
beforeEach(() => {
  vi.mocked(parseDff).mockReturnValue(clump());
  vi.mocked(parseTxd).mockReturnValue({
    textures: [
      {
        format: 'rgba8888',
        hasAlpha: false,
        height: 1,
        maskName: '',
        mipmaps: [{ data: new Uint8Array([255, 255, 255, 255]), height: 1, width: 1 }],
        name: 'gun',
        width: 1,
      },
    ],
  });
});

describe('GTA SA native held weapon loader', () => {
  describe('negative cases', () => {
    it('rejects unknown model IDs and missing assets without substituting another gun', async () => {
      const fs = sources();
      const load = createGtaSaWeaponModelLoader(fs);
      await expect(load(999)).rejects.toThrow('Unsupported');
      fs.names.length = 0;
      await expect(load(346)).rejects.toThrow('absent');
      expect(fs.ensure).not.toHaveBeenCalled();
      expect(fs.get).not.toHaveBeenCalled();
    });

    it('propagates transfer errors and permits a subsequent explicit retry', async () => {
      const fs = sources();
      fs.ensure.mockRejectedValueOnce(new Error('HTTP interrupted'));
      const load = createGtaSaWeaponModelLoader(fs);
      await expect(load(346)).rejects.toThrow('HTTP interrupted');
      expect(fs.get).not.toHaveBeenCalled();
      const model = await load(346);
      model.dispose();
      expect(fs.ensure).toHaveBeenCalledTimes(2);
    });

    it('rejects cyclic frames and invalid atomics before allocating model meshes', () => {
      const cyclic = clump();
      cyclic.frames[1].parentIndex = 2;
      expect(() => buildGtaSaWeaponClump(cyclic, new Map())).toThrow('hierarchy');
      const invalid = clump();
      invalid.atomics[0].frameIndex = 55;
      expect(() => buildGtaSaWeaponClump(invalid, new Map())).toThrow('no native frame');
    });
  });

  describe('positive cases', () => {
    it('replaces the native root transform, preserves descendant frames and suppresses persistent gunflash', () => {
      const root = buildGtaSaWeaponClump(clump(), new Map());
      root.updateMatrixWorld(true);
      expect(root.getObjectByName('gun')!.matrix.equals(new Matrix4())).toBe(true);
      expect(root.getObjectByName('barrel')!.getWorldPosition(new Vector3()).toArray()).toEqual([1, 2, 3]);
      expect(root.getObjectByName('gunflash')!.getWorldPosition(new Vector3()).toArray()).toEqual([5, 7, 9]);
      expect(root.getObjectByName('gunflash')!.visible).toBe(false);
      const meshes: Mesh[] = [];
      root.traverse((node) => {
        if (node instanceof Mesh) meshes.push(node as Mesh);
      });
      expect(meshes).toHaveLength(3);
      expect(meshes.every((mesh) => mesh.matrix.equals(new Matrix4()))).toBe(true);
    });

    it('demands only native DFF/TXD and owns independent textures/materials/geometries per caller', async () => {
      const fs = sources();
      const load = createGtaSaWeaponModelLoader(fs);
      const a = await load(346);
      const b = await load(346);
      expect(fs.ensure).toHaveBeenCalledWith(['colt45.dff', 'colt45.txd']);
      let meshA!: Mesh;
      let meshB!: Mesh;
      a.object.traverse((node) => {
        if (node instanceof Mesh) meshA = node as Mesh;
      });
      b.object.traverse((node) => {
        if (node instanceof Mesh) meshB = node as Mesh;
      });
      const materialA = (Array.isArray(meshA.material) ? meshA.material[0] : meshA.material) as MeshStandardMaterial;
      const materialB = (Array.isArray(meshB.material) ? meshB.material[0] : meshB.material) as MeshStandardMaterial;
      expect(meshA.geometry).not.toBe(meshB.geometry);
      expect(materialA).not.toBe(materialB);
      expect(materialA.map).toBeInstanceOf(Texture);
      expect(materialA.map).not.toBe(materialB.map);
      const geometryDispose = vi.spyOn(meshA.geometry, 'dispose');
      const materialDispose = vi.spyOn(materialA, 'dispose');
      const textureDispose = vi.spyOn(materialA.map!, 'dispose');
      const otherDispose = vi.spyOn(materialB.map!, 'dispose');
      a.dispose();
      a.dispose();
      expect(geometryDispose).toHaveBeenCalledOnce();
      expect(materialDispose).toHaveBeenCalledOnce();
      expect(textureDispose).toHaveBeenCalledOnce();
      expect(otherDispose).not.toHaveBeenCalled();
      b.dispose();
    });
  });
});
