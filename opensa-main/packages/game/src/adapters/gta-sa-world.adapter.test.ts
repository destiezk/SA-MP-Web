import type * as Renderware from '@opensa/renderware';

import {
  buildCell,
  buildCellColliders,
  buildClump,
  buildTextureMap,
  buildWorldGrid,
  getBreakable,
  parseDff,
  parseTxd,
  procObjColliders,
} from '@opensa/renderware';
import { BoxGeometry, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, Texture } from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GtaSaWorldAdapter, toModelColliders } from './gta-sa-world.adapter';

// Stub the map resolution; keep grid/cell builders real. The adapter reads everything from the VFS now.
// The dff/txd parse+build pair is stubbed too (only the object-model loader path below calls it through
// the barrel — the cell builders parse via asset-cache's own imports, so they stay on the real path).
vi.mock('@opensa/renderware', async (importActual) => {
  const actual = await importActual<typeof Renderware>();

  return {
    ...actual,
    buildCell: vi.fn(actual.buildCell),
    buildCellColliders: vi.fn(actual.buildCellColliders),
    buildClump: vi.fn(() => new Group()),
    buildTextureMap: vi.fn(() => new Map()),
    buildWorldGrid: vi.fn(actual.buildWorldGrid),
    getBreakable: vi.fn(actual.getBreakable),
    parseDff: vi.fn(() => ({ atomics: [], frames: [], geometries: [] })),
    parseTxd: vi.fn(() => ({ textures: [] })),
    procObjColliders: vi.fn(actual.procObjColliders),
    resolveMap: (): Renderware.MapDefinitions => ({
      catalog: new Map([[1, { drawDistance: 300, flags: 0, id: 1, modelName: 'house', txdName: 'txd' }]]),
      imgDirs: [],
      instances: [
        { id: 1, interior: 0, lod: -1, modelName: '', position: [10, 10, 0], rotation: [0, 0, 0, 1] },
        { id: 1, interior: 5, lod: -1, modelName: '', position: [370, -130, 1000], rotation: [0, 0, 0, 1] },
      ],
    }),
  };
});

function cfg(): ConstructorParameters<typeof GtaSaWorldAdapter>[0] {
  return { cellSize: 250, fs: fakeFs() };
}

function colModel(partial: Partial<Renderware.ColModel>): Renderware.ColModel {
  return {
    bounds: { center: [0, 0, 0], max: [0, 0, 0], min: [0, 0, 0], radius: 0 },
    boxes: [],
    faces: [],
    modelId: 0,
    name: 'col',
    spheres: [],
    version: 2,
    vertices: new Float32Array(),
    ...partial,
  };
}

/** Empty asset file system — the map comes from the mocked resolveMap; optional data files are absent. */
function fakeFs(): Renderware.AssetFileSystem {
  return { get: () => null, getText: () => null, has: () => false, names: [] };
}

const SURFACE = { brightness: 0, flag: 0, light: 0, material: 0 };

/** A file system serving the three vehicle-data files `ensureVehicleData` requires. */
function vehicleFs(carcols: string): Renderware.AssetFileSystem {
  const files: Record<string, string> = {
    'data/carcols.dat': carcols,
    'data/handling.cfg': '',
    'data/vehicles.ide': '',
  };

  return { get: () => null, getText: (name) => files[name] ?? null, has: (name) => name in files, names: [] };
}

describe('GtaSaWorldAdapter.vehicleColourCombos', () => {
  const CARCOLS = [
    'col',
    '0,0,0',
    '10,20,30',
    '40,50,60',
    'end',
    'car',
    'testcar, 1,2, 2,1',
    'end',
    'car4',
    'quadcar, 0,1,2,1',
    'end',
  ].join('\n');
  const adapter = (): GtaSaWorldAdapter => new GtaSaWorldAdapter({ cellSize: 250, fs: vehicleFs(CARCOLS) });

  describe('negative cases', () => {
    it('returns empty for a car with no carcols entry', async () => {
      expect(await adapter().vehicleColourCombos('nope')).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('returns the car own 2-colour combos in order (case-insensitive)', async () => {
      expect(await adapter().vehicleColourCombos('TestCar')).toEqual([
        [1, 2],
        [2, 1],
      ]);
    });

    it('includes 4-colour combos', async () => {
      expect(await adapter().vehicleColourCombos('quadcar')).toEqual([[0, 1, 2, 1]]);
    });
  });
});

describe('toModelColliders', () => {
  describe('negative cases', () => {
    it('produces empty shape arrays for a model with no geometry', () => {
      const result = toModelColliders({ col: colModel({}), name: 'empty', transforms: [] });

      expect(result.name).toBe('empty');
      expect(result.shape.indices).toHaveLength(0);
      expect(result.shape.boxes).toEqual([]);
      expect(result.shape.spheres).toEqual([]);
      expect(result.transforms).toEqual([]);
    });
  });

  describe('positive cases', () => {
    it('flattens faces into a triangle index array and passes vertices through', () => {
      const vertices = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0]);
      const col = colModel({
        faces: [
          { a: 0, b: 1, c: 2, light: 0, material: 0 },
          { a: 2, b: 3, c: 0, light: 0, material: 0 },
        ],
        vertices,
      });

      const result = toModelColliders({ col, name: 'wall', transforms: [new Matrix4()] });
      expect(Array.from(result.shape.indices)).toEqual([0, 1, 2, 2, 3, 0]);
      expect(result.shape.vertices).toBe(vertices); // passthrough, not copied
      expect(result.transforms).toHaveLength(1);
    });

    it('maps box and sphere primitives with raw authored surface/piece bytes', () => {
      const col = colModel({
        boxes: [{ max: [1, 1, 1], min: [-1, -1, -1], surface: SURFACE }],
        spheres: [{ center: [0, 0, 2], radius: 0.5, surface: SURFACE }],
      });

      const result = toModelColliders({ col, name: 'prop', transforms: [] });
      expect(result.shape.boxes).toEqual([
        { max: [1, 1, 1], min: [-1, -1, -1], surface: { material: SURFACE.material, piece: SURFACE.flag } },
      ]);
      expect(result.shape.spheres).toEqual([
        { center: [0, 0, 2], radius: 0.5, surface: { material: SURFACE.material, piece: SURFACE.flag } },
      ]);
    });
  });
});

describe('GtaSaWorldAdapter native map collision provenance', () => {
  const region = (name = 'house'): Renderware.RegionColliders => ({
    col: colModel({}),
    name,
    transforms: [new Matrix4()],
  });
  const adapter = (objectDat: null | string): GtaSaWorldAdapter =>
    new GtaSaWorldAdapter({
      cellSize: 250,
      fs: { ...fakeFs(), getText: (name) => (name === 'data/object.dat' ? objectDat : null) },
    });
  const load = async (objectDat: null | string, name = 'house') => {
    const world = adapter(objectDat);
    await world.prepare();
    vi.mocked(buildCellColliders).mockReturnValueOnce([region(name)]);

    return (await world.loadCellColliders(0, 0))[0];
  };

  describe('negative cases', () => {
    it('refuses building provenance when object.dat is unavailable or the model is outside the catalog', async () => {
      expect(await load(null)).not.toHaveProperty('nativeCollisionKind');
      expect(await load('', 'unknown')).not.toHaveProperty('nativeCollisionKind');
    });

    it.each(['HOUSE', 'house, invalid', 'house 20 20 0.99 0.03 50 0 invalid invalid'])(
      'refuses model membership from malformed raw object.dat row %s',
      async (raw) => {
        expect(await load(raw)).not.toHaveProperty('nativeCollisionKind');
      },
    );

    it('refuses object.dat objects even when their damage effect is indestructible', async () => {
      expect(await load('house 99999 99999 0.99 0.03 50 0 0 0')).not.toHaveProperty('nativeCollisionKind');
    });

    it('preserves smash keys while refusing breakable map geometry', async () => {
      const value = await load('house 20 20 0.99 0.03 50 0 2.5 20');
      expect(value).not.toHaveProperty('nativeCollisionKind');
      expect(value.instanceKeys).toHaveLength(1);
    });

    it('refuses RW breakable geometry absent from object.dat and preserves its smash keys', async () => {
      vi.mocked(getBreakable).mockReturnValueOnce({
        colours: new Uint8Array(),
        materials: [],
        positions: new Float32Array(),
        triangleMaterials: new Uint16Array(),
        triangles: new Uint16Array(),
        uvs: new Float32Array(),
      });
      const value = await load('');
      expect(value).not.toHaveProperty('nativeCollisionKind');
      expect(value.instanceKeys).toHaveLength(1);
    });

    it('does not give generic/server model conversion native map provenance', () => {
      expect(toModelColliders(region())).not.toHaveProperty('nativeCollisionKind');
    });

    it('leaves procedural colliders unclassified even when their model also has a known IPL placement', async () => {
      const world = new GtaSaWorldAdapter({
        cellSize: 250,
        fs: {
          ...fakeFs(),
          getText: (name) => (['data/object.dat', 'data/procobj.dat', 'data/surfinfo.dat'].includes(name) ? '' : null),
        },
      });
      await world.prepare();
      vi.mocked(buildCellColliders).mockReturnValueOnce([region()]);
      vi.mocked(procObjColliders).mockReturnValueOnce([region()]);
      const [map, clutter] = await world.loadCellColliders(0, 0);
      expect(map.nativeCollisionKind).toBe('building');
      expect(clutter).not.toHaveProperty('nativeCollisionKind');
    });
  });

  describe('positive cases', () => {
    it('tags only catalog-known IPL map models excluded from loaded object.dat', async () => {
      const value = await load('other 20 20 0.99 0.03 50 0 2.5 20', 'HOUSE');
      expect(value.nativeCollisionKind).toBe('building');
      expect(value).not.toHaveProperty('instanceKeys');
    });
  });
});

describe('GtaSaWorldAdapter cell streaming', () => {
  describe('negative cases', () => {
    it('throws when loadCell is called before prepare', async () => {
      await expect(new GtaSaWorldAdapter(cfg()).loadCell({ cx: 0, cy: 0, lod: false })).rejects.toThrow();
    });

    it('throws when loadCellColliders is called before prepare', async () => {
      await expect(new GtaSaWorldAdapter(cfg()).loadCellColliders(0, 0)).rejects.toThrow();
    });

    it('does not retain more retired cells than cellCacheRetained: the oldest is rebuilt on revisit', async () => {
      const adapter = new GtaSaWorldAdapter({ ...cfg(), cellCacheGraceMs: 0, cellCacheRetained: 1 });
      await adapter.prepare();
      const first = await adapter.loadCell({ cx: 0, cy: 0, lod: false });
      await adapter.loadCell({ cx: 0, cy: 0, lod: true });

      expect(adapter.cacheStats().cells).toMatchObject({ evictable: 1, evictions: 1, size: 1 });
      expect(await adapter.loadCell({ cx: 0, cy: 0, lod: false })).not.toBe(first);
    });

    it('does not retain more cell colliders than colliderCacheLimit', async () => {
      const adapter = new GtaSaWorldAdapter({ ...cfg(), cellCacheGraceMs: 0, colliderCacheLimit: 1 });
      await adapter.prepare();
      const first = await adapter.loadCellColliders(0, 0);
      adapter.setInterior(5);
      await adapter.loadCellColliders(0, 0);

      expect(adapter.cacheStats().colliders).toMatchObject({ evictions: 1, size: 1 });
      adapter.setInterior(0);
      expect(await adapter.loadCellColliders(0, 0)).not.toBe(first);
    });

    it('does not evict a cell that is still in the scene, however many others are cached', async () => {
      const adapter = new GtaSaWorldAdapter({ ...cfg(), cellCacheGraceMs: 0, cellCacheRetained: 1 });
      await adapter.prepare();
      const inScene = await adapter.loadCell({ cx: 0, cy: 0, lod: false });
      const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
      new Group().add(mesh); // attached: the streaming system has it under the scene root
      inScene.push(mesh);

      await adapter.loadCell({ cx: 0, cy: 0, lod: true });
      adapter.setInterior(5);
      await adapter.loadCell({ cx: 0, cy: 0, lod: false });
      adapter.setInterior(0);

      expect(await adapter.loadCell({ cx: 0, cy: 0, lod: false })).toBe(inScene);
    });

    it('releases the GPU resources of a cell it evicts, and only of that cell', async () => {
      const adapter = new GtaSaWorldAdapter({ ...cfg(), cellCacheGraceMs: 0, cellCacheRetained: 1 });
      await adapter.prepare();
      const retired = await adapter.loadCell({ cx: 0, cy: 0, lod: false });
      const geometry = new BoxGeometry(1, 1, 1);
      let disposed = 0;
      geometry.addEventListener('dispose', () => disposed++);
      retired.push(new Mesh(geometry, new MeshBasicMaterial()));

      await adapter.loadCell({ cx: 0, cy: 0, lod: true });
      expect(disposed).toBe(0); // dropped from the cache now, released on a later tick (spread across frames)
      await new Promise((resolve) => setTimeout(resolve, 5));

      expect(disposed).toBe(1);
      const keeper = await adapter.loadCell({ cx: 0, cy: 0, lod: true });
      expect(keeper).toBeDefined();
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(disposed).toBe(1);
    });

    it('starts a cell’s retention clock when it LEAVES the scene: after releaseCell the longest-resident cell is not evicted first', async () => {
      const adapter = new GtaSaWorldAdapter({ ...cfg(), cellCacheGraceMs: 0, cellCacheRetained: 2 });
      await adapter.prepare();
      const longResident = await adapter.loadCell({ cx: 0, cy: 0, lod: false }); // loaded first, in the scene for minutes
      const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
      new Group().add(mesh);
      longResident.push(mesh);
      const other = await adapter.loadCell({ cx: 0, cy: 0, lod: true });

      mesh.removeFromParent(); // streamed out
      adapter.releaseCell(longResident);
      adapter.setInterior(5);
      await adapter.loadCell({ cx: 0, cy: 0, lod: false }); // third retired cell: one must go
      adapter.setInterior(0);

      expect(await adapter.loadCell({ cx: 0, cy: 0, lod: false })).toBe(longResident);
      expect(await adapter.loadCell({ cx: 0, cy: 0, lod: true })).not.toBe(other);
    });

    it('does not evict a cell within the grace period (a consumer may be about to add it)', async () => {
      const adapter = new GtaSaWorldAdapter({ ...cfg(), cellCacheRetained: 1 });
      await adapter.prepare();
      const first = await adapter.loadCell({ cx: 0, cy: 0, lod: false });
      await adapter.loadCell({ cx: 0, cy: 0, lod: true });

      expect(adapter.cacheStats().cells.evictions).toBe(0);
      expect(await adapter.loadCell({ cx: 0, cy: 0, lod: false })).toBe(first);
    });
  });

  describe('positive cases', () => {
    it('changes selected cells and revision only when the interior changes', async () => {
      const adapter = new GtaSaWorldAdapter(cfg());
      await adapter.prepare();
      expect(adapter.listCells()).toEqual([[0, 0]]);
      expect(adapter.worldRevision()).toBe(0);
      adapter.setInterior(5);
      expect(adapter.listCells()).toEqual([[1, -1]]);
      expect(adapter.worldRevision()).toBe(1);
      adapter.setInterior(5);
      expect(adapter.worldRevision()).toBe(1);
      adapter.setInterior(0);
      expect(adapter.listCells()).toEqual([[0, 0]]);
    });

    it('keeps per-area render and collider caches separate and reuses exterior cache on reset', async () => {
      const adapter = new GtaSaWorldAdapter(cfg());
      await adapter.prepare();
      const exteriorMeshes = await adapter.loadCell({ cx: 0, cy: 0, lod: false });
      const exteriorColliders = await adapter.loadCellColliders(0, 0);
      adapter.setInterior(5);
      expect(await adapter.loadCell({ cx: 0, cy: 0, lod: false })).not.toBe(exteriorMeshes);
      expect(await adapter.loadCellColliders(0, 0)).not.toBe(exteriorColliders);
      adapter.setInterior(0);
      expect(await adapter.loadCell({ cx: 0, cy: 0, lod: false })).toBe(exteriorMeshes);
      expect(await adapter.loadCellColliders(0, 0)).toBe(exteriorColliders);
    });

    it('exposes the configured cell size', () => {
      expect(new GtaSaWorldAdapter(cfg()).cellSize).toBe(250);
    });

    it('caches a built cell (same array on repeat loads)', async () => {
      const adapter = new GtaSaWorldAdapter(cfg());
      await adapter.prepare();

      const first = await adapter.loadCell({ cx: 0, cy: 0, lod: false });
      const second = await adapter.loadCell({ cx: 0, cy: 0, lod: false });

      expect(second).toBe(first);
    });

    it('caches a cell’s colliders (same array on repeat loads)', async () => {
      const adapter = new GtaSaWorldAdapter(cfg());
      await adapter.prepare();

      const first = await adapter.loadCellColliders(0, 0);
      const second = await adapter.loadCellColliders(0, 0);

      expect(second).toBe(first);
    });
  });
});

describe('GtaSaWorldAdapter building removals', () => {
  describe('negative cases', () => {
    it('does not build or cache stale placements when removals change during a demand transfer', async () => {
      let finishTransfer: () => void = () => undefined;
      const transfer = new Promise<void>((resolve) => {
        finishTransfer = resolve;
      });
      const ensure = vi.fn(async (names: readonly string[]): Promise<void> => {
        if (names.includes('house.dff')) await transfer;
      });
      const adapter = new GtaSaWorldAdapter({
        cellSize: 250,
        fs: { ...fakeFs(), ensure, names: ['house.dff', 'txd.txd'] },
      });
      await adapter.prepare();
      vi.mocked(buildCell).mockClear();
      const pending = adapter.loadCell({ cx: 0, cy: 0, lod: false });
      expect(ensure).toHaveBeenLastCalledWith(['house.dff', 'txd.txd']);
      expect(buildCell).not.toHaveBeenCalled();
      adapter.removeBuilding(1, [10, 10, 0], 1);
      adapter.listCells();
      finishTransfer();
      const result = await pending;
      expect(buildCell).toHaveBeenCalledTimes(1);
      expect(vi.mocked(buildCell).mock.calls[0][2].size).toBe(0);
      expect(result).toEqual([]);
      expect(await adapter.loadCell({ cx: 0, cy: 0, lod: false })).toBe(result);
    });

    it('ignores invalid input, duplicate removals and empty resets without re-streaming', async () => {
      const adapter = new GtaSaWorldAdapter(cfg());
      await adapter.prepare();
      adapter.resetBuildingRemovals();
      adapter.removeBuilding(1, [0, 0, 0], NaN);
      expect(adapter.worldRevision()).toBe(0);
      adapter.removeBuilding(-1, [10, 10, 0], 1);
      adapter.removeBuilding(0xffffffff, [10, 10, 0], 1);
      expect(adapter.worldRevision()).toBe(1);
      expect(adapter.buildingRemovalCount()).toBe(1);
    });
  });

  describe('positive cases', () => {
    it('coalesces a burst of RPC rules into one lazy grid rebuild', async () => {
      const adapter = new GtaSaWorldAdapter(cfg());
      await adapter.prepare();
      vi.mocked(buildWorldGrid).mockClear();
      for (let index = 0; index < 200; index++) adapter.removeBuilding(index + 100, [index, 0, 0], 1);
      expect(buildWorldGrid).not.toHaveBeenCalled();
      await adapter.loadCell({ cx: 0, cy: 0, lod: false });
      await adapter.loadCellColliders(0, 0);
      expect(buildWorldGrid).toHaveBeenCalledTimes(1);
      expect(adapter.worldRevision()).toBe(200);
    });

    it('defers disposal of attached cells until release and disposes unattached pending/cache cells on invalidation', async () => {
      const adapter = new GtaSaWorldAdapter(cfg());
      await adapter.prepare();
      const geometry = new BoxGeometry();
      const material = new MeshBasicMaterial();
      const mesh = new InstancedMesh(geometry, material, 1);
      const geometryDispose = vi.spyOn(geometry, 'dispose');
      const materialDispose = vi.spyOn(material, 'dispose');
      const instanceDispose = vi.spyOn(mesh, 'dispose');
      vi.mocked(buildCell).mockReturnValueOnce([mesh]);
      const attached = await adapter.loadCell({ cx: 0, cy: 0, lod: false });
      const root = new Group().add(mesh);
      root.remove(mesh);
      adapter.releaseCell(attached);
      expect(geometryDispose).not.toHaveBeenCalled();
      root.add(mesh);
      adapter.removeBuilding(1, [10, 10, 0], 1);
      adapter.listCells();
      expect(geometryDispose).not.toHaveBeenCalled();
      root.remove(mesh);
      adapter.releaseCell(attached);
      adapter.releaseCell(attached);
      expect(geometryDispose).toHaveBeenCalledTimes(1);
      expect(materialDispose).toHaveBeenCalledTimes(1);
      expect(instanceDispose).toHaveBeenCalledTimes(1);
      const pending = new InstancedMesh(new BoxGeometry(), new MeshBasicMaterial(), 1);
      const pendingDispose = vi.spyOn(pending.geometry, 'dispose');
      vi.mocked(buildCell).mockReturnValueOnce([pending]);
      const pendingCell = await adapter.loadCell({ cx: 0, cy: 0, lod: false });
      adapter.resetBuildingRemovals();
      adapter.listCells();
      expect(pendingDispose).toHaveBeenCalledTimes(1);
      adapter.releaseCell(pendingCell);
      expect(pendingDispose).toHaveBeenCalledTimes(1);
    });

    it('removes geometry and collider cache entries, survives area changes and restores on reset', async () => {
      const adapter = new GtaSaWorldAdapter(cfg());
      await adapter.prepare();
      const meshes = await adapter.loadCell({ cx: 0, cy: 0, lod: false });
      const colliders = await adapter.loadCellColliders(0, 0);
      adapter.removeBuilding(1, [10, 10, 0], 1);
      expect(adapter.worldRevision()).toBe(1);
      expect(adapter.listCells()).toEqual([]);
      expect(await adapter.loadCell({ cx: 0, cy: 0, lod: false })).not.toBe(meshes);
      expect(await adapter.loadCellColliders(0, 0)).not.toBe(colliders);
      adapter.setInterior(5);
      expect(adapter.listCells()).toEqual([[1, -1]]);
      adapter.setInterior(0);
      expect(adapter.listCells()).toEqual([]);
      adapter.resetBuildingRemovals();
      expect(adapter.buildingRemovalCount()).toBe(0);
      expect(adapter.listCells()).toEqual([[0, 0]]);
      expect(adapter.worldRevision()).toBe(4);
      expect(await adapter.loadCell({ cx: 0, cy: 0, lod: false })).not.toBe(meshes);
    });

    it('records removals before prepare and applies them to later interior selection', async () => {
      const adapter = new GtaSaWorldAdapter(cfg());
      adapter.removeBuilding(-1, [370, -130, 1000], 2);
      await adapter.prepare();
      expect(adapter.listCells()).toEqual([[0, 0]]);
      adapter.setInterior(5);
      expect(adapter.listCells()).toEqual([]);
      adapter.resetBuildingRemovals();
      expect(adapter.listCells()).toEqual([[1, -1]]);
    });
  });
});

describe('GtaSaWorldAdapter.objectModelLoader', () => {
  const DFF = new Uint8Array([1, 1, 1]).buffer;
  const TXD = new Uint8Array([2, 2, 2]).buffer;
  const IDE = [
    'objs',
    '968, barrierturn, CJ_BARR_SET_1, 60, 0',
    '1431, DYN_BOX_PILE, BREAK_S_BOX, 50, 128',
    'end',
  ].join('\n');

  /** A packed source with the IDE above plus whatever dff/txd bytes are given (strings are texts). */
  function objectFs(assets: Record<string, ArrayBuffer | string>): Renderware.AssetFileSystem {
    const files: Record<string, ArrayBuffer | string> = { 'data/maps/generic/barriers.ide': IDE, ...assets };

    return {
      get: (name) => (files[name] instanceof ArrayBuffer ? files[name] : null),
      getText: (name) => (typeof files[name] === 'string' ? files[name] : null),
      has: (name) => name in files,
      names: Object.keys(files),
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('negative cases', () => {
    it('rejects an id no packed .ide defines', async () => {
      const loader = new GtaSaWorldAdapter({ cellSize: 250, fs: objectFs({}) }).objectModelLoader();

      await expect(loader(19083)).rejects.toThrow('object model 19083 is not defined in any packed .ide');
    });

    it('rejects when the model dff is not packed', async () => {
      const loader = new GtaSaWorldAdapter({
        cellSize: 250,
        fs: objectFs({ 'cj_barr_set_1.txd': TXD }),
      }).objectModelLoader();

      await expect(loader(968)).rejects.toThrow('asset not found: barrierturn.dff');
    });

    it('rejects when the model txd is not packed', async () => {
      const loader = new GtaSaWorldAdapter({
        cellSize: 250,
        fs: objectFs({ 'dyn_box_pile.dff': DFF }),
      }).objectModelLoader();

      await expect(loader(1431)).rejects.toThrow('asset not found: break_s_box.txd');
    });
  });

  describe('positive cases', () => {
    it('resolves an ide-defined id to a built native Z-up clump', async () => {
      const loader = new GtaSaWorldAdapter({
        cellSize: 250,
        fs: objectFs({ 'barrierturn.dff': DFF, 'cj_barr_set_1.txd': TXD }),
      }).objectModelLoader();

      const model = await loader(968);

      expect(model).toBeInstanceOf(Group);
      expect(vi.mocked(parseDff)).toHaveBeenCalledTimes(1);
      expect(vi.mocked(parseDff).mock.calls[0][0]).toBe(DFF);
      expect(vi.mocked(parseTxd).mock.calls[0][0]).toBe(TXD);
      expect(vi.mocked(buildClump)).toHaveBeenCalledWith({ atomics: [], frames: [], geometries: [] }, new Map(), {
        convertToYUp: false,
      });
    });

    it('memoizes per id — one parse+build shared by repeat loads', async () => {
      const loader = new GtaSaWorldAdapter({
        cellSize: 250,
        fs: objectFs({ 'barrierturn.dff': DFF, 'cj_barr_set_1.txd': TXD }),
      }).objectModelLoader();

      const [first, second] = await Promise.all([loader(968), loader(968)]);

      expect(vi.mocked(parseDff)).toHaveBeenCalledTimes(1);
      expect(second).not.toBe(first);
    });
  });
});

describe('GtaSaWorldAdapter native water support', () => {
  const waterAdapter = (water: string): GtaSaWorldAdapter =>
    new GtaSaWorldAdapter({
      cellSize: 250,
      fs: {
        get: () => new ArrayBuffer(0),
        getText: (name) => (name === 'data/water.dat' ? water : null),
        has: () => true,
        names: ['data/water.dat', 'models/particle.txd'],
      },
    });

  describe('negative cases', () => {
    it('does not synthesize a full ocean plane from an empty water file', async () => {
      vi.mocked(buildTextureMap).mockReturnValueOnce(new Map([['waterclear256', new Texture()]]));
      const adapter = waterAdapter('processed\n');
      await adapter.loadWater('data/water.dat', 'models/particle.txd');
      expect(adapter.waterHeightAt(2700, -2300)).toBeNull();
    });

    it('does not apply exterior boat support to another interior area', async () => {
      vi.mocked(buildTextureMap).mockReturnValueOnce(new Map([['waterclear256', new Texture()]]));
      const adapter = waterAdapter('processed\n0 0 2 0 0 0 0 10 0 2 0 0 0 0 0 10 2 0 0 0 0 1');
      await adapter.loadWater('data/water.dat', 'models/particle.txd');
      adapter.setInterior(5);
      expect(adapter.waterHeightAt(1, 1)).toBeNull();
    });
  });

  describe('positive cases', () => {
    it('samples the authored water height and restores it when returning to the exterior', async () => {
      vi.mocked(buildTextureMap).mockReturnValueOnce(new Map([['waterclear256', new Texture()]]));
      const adapter = waterAdapter('processed\n0 0 2 0 0 0 0 10 0 2 0 0 0 0 0 10 2 0 0 0 0 1');
      await adapter.loadWater('data/water.dat', 'models/particle.txd');
      expect(adapter.waterHeightAt(1, 1)).toBe(2);
      expect(adapter.waterHeightAt(8, 8)).toBeNull();
      adapter.setInterior(5);
      adapter.setInterior(0);
      expect(adapter.waterHeightAt(1, 1)).toBe(2);
    });
  });
});
