/* eslint-disable camelcase, @typescript-eslint/require-await -- fake async loaders; `ug_*` are the car DFF frame names */
import type { RWClump } from '@opensa/renderware';

import { Group, Matrix4, Texture } from 'three';
import { describe, expect, it, vi } from 'vitest';

import type { TuningCodecs } from './vehicle-tuning-loader';

import { attachPointsOf, createVehicleTuningAssets } from './vehicle-tuning-loader';

const bytes = (tag: string): ArrayBuffer => new TextEncoder().encode(tag).buffer;
const tagOf = (buffer: ArrayBuffer): string => new TextDecoder().decode(buffer);

function fixture(files: string[]) {
  const packed = new Set(files);
  const built: { dff: string; textures: string[] }[] = [];
  const sources = {
    ensure: vi.fn(async () => undefined),
    get: (name: string): ArrayBuffer | null => (packed.has(name) ? bytes(name) : null),
    getText: (name: string): null | string => (name === 'data/carcols.dat' ? 'col\n10,20,30\n40,50,60\nend\n' : null),
    names: files,
  };
  const textures = (tag: string): Map<string, Texture> => new Map([[tag, new Texture()]]);
  const codecs = {
    buildTextureMap: vi.fn((txd: unknown) => textures(String(txd))),
    buildVehicle: vi.fn((clump: unknown, map: Map<string, Texture>) => {
      built.push({ dff: String(clump), textures: [...map.keys()] });

      return { root: new Group() };
    }),
    frameMatrix: (rotation: number[], position: [number, number, number]) =>
      new Matrix4()
        .makeTranslation(position[0], position[1], position[2])
        .multiply(
          new Matrix4().set(
            ...(rotation.slice(0, 3) as [number, number, number]),
            0,
            ...(rotation.slice(3, 6) as [number, number, number]),
            0,
            ...(rotation.slice(6, 9) as [number, number, number]),
            0,
            0,
            0,
            0,
            1,
          ),
        ),
    parseCarcols: (text: string) => ({
      palette: text
        .split('\n')
        .filter((line) => /^\d/.test(line))
        .map((line) => line.split(',').map(Number) as [number, number, number]),
    }),
    parseDff: vi.fn((buffer: ArrayBuffer) => ({ frames: [], toString: () => tagOf(buffer) }) as unknown as RWClump),
    parseTxd: vi.fn((buffer: ArrayBuffer) => tagOf(buffer) as unknown),
  } as unknown as TuningCodecs;

  return { built, codecs, sources };
}

function frame(name: string, parentIndex: number, position: [number, number, number]) {
  return { name, parentIndex, position, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
}

describe('vehicle tuning assets', () => {
  describe('negative cases', () => {
    it('rejects an id that is not a component', async () => {
      const { codecs, sources } = fixture([]);

      await expect(createVehicleTuningAssets(sources, codecs).loadComponentModel(999)).rejects.toThrow(
        'not a vehicle component',
      );
    });

    it('rejects a component whose dff is not packed (the generic ones in the current manifest)', async () => {
      const { codecs, sources } = fixture(['models/generic/vehicle.txd']);

      await expect(createVehicleTuningAssets(sources, codecs).loadComponentModel(1008)).rejects.toThrow(
        'dff not packed',
      );
    });

    it('rejects a component whose own txd is not packed', async () => {
      const { codecs, sources } = fixture(['models/generic/vehicle.txd', 'spl_a_f_r.dff']);

      await expect(createVehicleTuningAssets(sources, codecs).loadComponentModel(1049)).rejects.toThrow('not packed');
    });

    it('rejects when the generic vehicle txd is missing', async () => {
      const { codecs, sources } = fixture(['nto_b_l.dff']);

      await expect(createVehicleTuningAssets(sources, codecs).loadComponentModel(1008)).rejects.toThrow(
        'models/generic/vehicle.txd',
      );
    });

    it('returns null attach points for a car whose dff is not packed', async () => {
      const { codecs, sources } = fixture([]);

      expect(await createVehicleTuningAssets(sources, codecs).loadAttachPoints('sultan')).toBeNull();
    });

    it('returns null for a paintjob whose remap txd is not packed (every remap txd in the current manifest)', async () => {
      const { codecs, sources } = fixture(['sultan.txd']);

      expect(await createVehicleTuningAssets(sources, codecs).loadPaintjobTexture('sultan', 0)).toBeNull();
      expect(await createVehicleTuningAssets(sources, codecs).loadPaintjobTexture('sultan', 3)).toBeNull();
    });

    it('answers white for a palette index without a row', () => {
      const { codecs, sources } = fixture([]);
      const assets = createVehicleTuningAssets(sources, codecs);

      expect(assets.paintRgb(2)).toEqual([255, 255, 255]);
      expect(assets.paintRgb(-1)).toEqual([255, 255, 255]);
      expect(assets.paintRgb(255)).toEqual([255, 255, 255]);
    });

    it('does not keep a failed attach-point read: the next call retries', async () => {
      const { codecs, sources } = fixture(['sultan.dff']);
      const parse = codecs.parseDff as unknown as ReturnType<typeof vi.fn>;
      parse.mockImplementationOnce(() => {
        throw new Error('corrupt');
      });
      const assets = createVehicleTuningAssets(sources, codecs);

      expect(await assets.loadAttachPoints('sultan')).toBeNull();
      expect(await assets.loadAttachPoints('sultan')).not.toBeNull();
    });
  });

  describe('positive cases', () => {
    it('builds a generic component from the shared vehicle txd only, with the marker paint', async () => {
      const { built, codecs, sources } = fixture(['models/generic/vehicle.txd', 'nto_b_l.dff']);

      await createVehicleTuningAssets(sources, codecs).loadComponentModel(1008);

      expect(built).toEqual([{ dff: 'nto_b_l.dff', textures: ['models/generic/vehicle.txd'] }]);
      expect(codecs.buildVehicle).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ primary: [60, 255, 0], secondary: [255, 0, 175] }),
      );
    });

    it('merges the car txd over the generic textures for a car-specific component', async () => {
      const { built, codecs, sources } = fixture(['models/generic/vehicle.txd', 'flash.txd', 'spl_a_f_r.dff']);

      await createVehicleTuningAssets(sources, codecs).loadComponentModel(1049);

      expect(built[0].textures).toEqual(['models/generic/vehicle.txd', 'flash.txd']);
    });

    it('parses the generic txd once for many components', async () => {
      const { codecs, sources } = fixture(['models/generic/vehicle.txd', 'nto_b_l.dff', 'nto_b_s.dff']);
      const assets = createVehicleTuningAssets(sources, codecs);

      await assets.loadComponentModel(1008);
      await assets.loadComponentModel(1009);

      const generic = (codecs.parseTxd as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(
        ([buffer]) => tagOf(buffer as ArrayBuffer) === 'models/generic/vehicle.txd',
      );
      expect(generic).toHaveLength(1);
    });

    it('reads the palette from carcols.dat', () => {
      const { codecs, sources } = fixture([]);

      expect(createVehicleTuningAssets(sources, codecs).paintRgb(1)).toEqual([40, 50, 60]);
    });

    it('loads the single texture of the paintjob remap txd <model><index + 1>', async () => {
      const { codecs, sources } = fixture(['sultan2.txd']);

      const texture = await createVehicleTuningAssets(sources, codecs).loadPaintjobTexture('sultan', 1);

      expect(texture).toBeInstanceOf(Texture);
    });

    it('caches attach points per model (one parse for two calls)', async () => {
      const { codecs, sources } = fixture(['vehicles/sultan.dff']);
      const assets = createVehicleTuningAssets(sources, codecs);

      await assets.loadAttachPoints('sultan');
      await assets.loadAttachPoints('SULTAN');

      expect(codecs.parseDff).toHaveBeenCalledTimes(1);
    });
  });
});

describe('attachPointsOf', () => {
  describe('negative cases', () => {
    it('lists only ug_ and misc_ frames and keeps the first of a duplicated name', () => {
      const clump = {
        frames: [
          frame('car', -1, [0, 0, 0]),
          frame('chassis', 0, [0, 0, 0]),
          frame('ug_roof', 1, [1, 0, 0]),
          frame('UG_ROOF', 1, [9, 9, 9]),
          frame('door_lf_dummy', 1, [5, 5, 5]),
        ],
      } as unknown as RWClump;

      const points = attachPointsOf(clump, (rotation, position) => new Matrix4().makeTranslation(...position));

      expect([...points.keys()]).toEqual(['ug_roof']);
      expect(points.get('ug_roof')?.[12]).toBe(1);
    });

    it('returns an empty map for a car without upgrade frames', () => {
      const clump = { frames: [frame('car', -1, [0, 0, 0])] } as unknown as RWClump;

      expect(attachPointsOf(clump, () => new Matrix4()).size).toBe(0);
    });
  });

  describe('positive cases', () => {
    it('composes the world matrix along the parent chain (a spoiler under the boot dummy)', () => {
      const clump = {
        frames: [
          frame('car', -1, [0, 0, 0]),
          frame('chassis_dummy', 0, [0, 0, 0]),
          frame('boot_dummy', 1, [0, -1.59, 0.37]),
          frame('ug_spoiler', 2, [0, -0.68, -0.01]),
        ],
      } as unknown as RWClump;

      const points = attachPointsOf(clump, (rotation, position) => new Matrix4().makeTranslation(...position));

      const matrix = points.get('ug_spoiler')!;
      expect([matrix[12], matrix[13], matrix[14]].map((value) => Number(value.toFixed(2)))).toEqual([0, -2.27, 0.36]);
    });
  });
});
