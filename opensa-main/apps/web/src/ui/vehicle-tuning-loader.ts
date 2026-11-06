import type { ObjectModelSources } from '@opensa/game/server-world/object-model-loader';
import type { TuningAttachPoints } from '@opensa/game/vehicle/tuning-visual';
import type { buildTextureMap, buildVehicle, parseCarcols, parseDff, parseTxd, RWClump } from '@opensa/renderware';
import type { frameMatrix } from '@opensa/renderware/three/build-clump';
import type { Matrix4, Object3D, Texture } from 'three';

import { tuningComponentOf } from '@opensa/game/vehicle/tuning-catalog';

/** The renderware entry points the loader needs (injected so tests need no game files). */
export interface TuningCodecs {
  buildTextureMap: typeof buildTextureMap;
  buildVehicle: typeof buildVehicle;
  frameMatrix: typeof frameMatrix;
  parseCarcols: typeof parseCarcols;
  parseDff: typeof parseDff;
  parseTxd: typeof parseTxd;
}

export interface VehicleTuningAssets {
  /** World matrices of the model's `ug_*` and `misc_*` frames; null when the car DFF is not packed. */
  loadAttachPoints: (modelName: string) => Promise<null | TuningAttachPoints>;
  /** Unpainted component template (paint markers intact, DFF frame offset not yet dropped); rejects when its assets are not packed. */
  loadComponentModel: (id: number) => Promise<Object3D>;
  /** The single texture of the model's paintjob remap TXD `<model><index + 1>`; null when it is not packed. */
  loadPaintjobTexture: (modelName: string, index: number) => Promise<null | Texture>;
  /** carcols palette index -> sRGB 0-255; white for an index without a row (the adapter's rule). */
  paintRgb: (index: number) => readonly [number, number, number];
}

const GENERIC_VEHICLE_TXD = 'models/generic/vehicle.txd';
const MAX_ATTACH_CACHE = 32;
const WHITE: readonly [number, number, number] = [255, 255, 255];

/** `buildVehicle` leaves a marker colour alone when the paint it is given IS the marker. */
const MARKER_PAINT = {
  primary: [60, 255, 0],
  quaternary: [255, 255, 0],
  secondary: [255, 0, 175],
  tertiary: [0, 255, 255],
  wheelScale: [1, 1],
} satisfies Parameters<typeof buildVehicle>[2];

/** Vehicle-space world matrix (column-major) of every `ug_*` / `misc_*` frame, composed along the parent chain like `buildVehicle`. */
export function attachPointsOf(clump: RWClump, matrixOf: TuningCodecs['frameMatrix']): TuningAttachPoints {
  const cache = new Map<number, Matrix4>();
  const world = (index: number): Matrix4 => {
    const cached = cache.get(index);
    if (cached !== undefined) return cached;
    const frame = clump.frames[index];
    const local = matrixOf(frame.rotation, frame.position);
    const composed =
      frame.parentIndex >= 0 && frame.parentIndex !== index ? world(frame.parentIndex).clone().multiply(local) : local;
    cache.set(index, composed);

    return composed;
  };
  const points = new Map<string, readonly number[]>();
  clump.frames.forEach((frame, index) => {
    const name = frame.name.toLowerCase();
    if ((name.startsWith('ug_') || name.startsWith('misc_')) && !points.has(name)) {
      points.set(name, world(index).toArray());
    }
  });

  return points;
}

/** Component, attach-point and paintjob assets from the packed VFS, built with the car builder's own materials. */
export function createVehicleTuningAssets(sources: ObjectModelSources, codecs: TuningCodecs): VehicleTuningAssets {
  let palette: null | readonly (readonly [number, number, number])[] = null;
  let generic: Map<string, Texture> | null = null;
  const attachPoints = new Map<string, Promise<null | TuningAttachPoints>>();

  const firstName = (candidates: readonly string[]): null | string =>
    candidates.find((name) => sources.names.includes(name)) ?? null;

  const bytesOf = async (name: string): Promise<ArrayBuffer> => {
    await sources.ensure?.([name]);
    const bytes = sources.get(name);
    if (bytes === null) throw new Error(`tuning asset not packed: ${name}`);

    return bytes;
  };

  const genericTextures = async (): Promise<Map<string, Texture>> => {
    generic ??= codecs.buildTextureMap(codecs.parseTxd(await bytesOf(GENERIC_VEHICLE_TXD)));

    return generic;
  };

  const loadComponentModel = async (id: number): Promise<Object3D> => {
    const component = tuningComponentOf(id);
    if (component === null) throw new Error(`not a vehicle component: ${id}`);
    const dff = firstName([`${component.name}.dff`, `models/${component.name}.dff`]);
    if (dff === null) throw new Error(`component ${id} (${component.name}): dff not packed`);
    const textures = new Map(await genericTextures());
    if (component.txd !== 'vehicle') {
      const txd = firstName([`${component.txd}.txd`, `models/${component.txd}.txd`]);
      if (txd === null) throw new Error(`component ${id} (${component.name}): ${component.txd}.txd not packed`);
      for (const [name, texture] of codecs.buildTextureMap(codecs.parseTxd(await bytesOf(txd)))) {
        textures.set(name, texture);
      }
    }

    return codecs.buildVehicle(codecs.parseDff(await bytesOf(dff)), textures, MARKER_PAINT).root;
  };

  const readAttachPoints = async (modelName: string): Promise<null | TuningAttachPoints> => {
    const dff = firstName([`vehicles/${modelName}.dff`, `${modelName}.dff`]);
    if (dff === null) return null;

    return attachPointsOf(codecs.parseDff(await bytesOf(dff)), codecs.frameMatrix);
  };

  return {
    loadAttachPoints: (modelName) => {
      const key = modelName.toLowerCase();
      let cached = attachPoints.get(key);
      if (cached === undefined) {
        cached = readAttachPoints(key).catch(() => {
          attachPoints.delete(key);

          return null;
        });
        attachPoints.set(key, cached);
        if (attachPoints.size > MAX_ATTACH_CACHE) attachPoints.delete(attachPoints.keys().next().value as string);
      }

      return cached;
    },
    loadComponentModel,
    loadPaintjobTexture: async (modelName, index) => {
      const txd = firstName([
        `${modelName.toLowerCase()}${index + 1}.txd`,
        `models/${modelName.toLowerCase()}${index + 1}.txd`,
      ]);
      if (txd === null) return null;
      const textures = codecs.buildTextureMap(codecs.parseTxd(await bytesOf(txd)));

      return textures.values().next().value ?? null;
    },
    paintRgb: (index) => {
      palette ??= codecs.parseCarcols(sources.getText('data/carcols.dat') ?? '').palette;

      return palette[index] ?? WHITE;
    },
  };
}
