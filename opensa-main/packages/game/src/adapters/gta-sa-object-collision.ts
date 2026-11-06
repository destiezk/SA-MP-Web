import { buildCollisionIndex, parseDffCollision, parseIde, parseTimedObjects } from '@opensa/renderware';

import type { ModelColliders } from '../interfaces/collider.interface';
import type { ObjectModelSources } from '../server-world/object-model-loader';

import { buildObjectModelCatalog, resolveObjectAssetName } from '../server-world/object-model-loader';

/** Numeric server-object ids resolve through the same IDE and namespace policy as their rendered models. */
export function createObjectCollisionLoader(
  sources: ObjectModelSources,
): (modelId: number) => Promise<ModelColliders | null> {
  let catalog: ReturnType<typeof buildObjectModelCatalog> | undefined;
  const indices = new Map<string, ReturnType<typeof buildCollisionIndex>>();
  const models = new Map<number, Promise<ModelColliders | null>>();

  return (modelId): Promise<ModelColliders | null> => {
    let model = models.get(modelId);
    if (model !== undefined) return model;
    model = Promise.resolve()
      .then(async () => {
        if (!catalog) await sources.ensure?.(sources.names.filter((name) => /\.(?:ide|col)$/.test(name)));
        catalog ??= buildObjectModelCatalog(sources, (text) => [...parseIde(text), ...parseTimedObjects(text)]);
        const entry = catalog.get(modelId);
        if (!entry) return null;
        const prefix = entry.assetPrefix ?? '';
        let index = indices.get(prefix);
        if (!index) {
          index = buildCollisionIndex({
            get: (name) => sources.get(name),
            names: sources.names.filter((name) =>
              prefix === 'samp/' ? name.startsWith('samp/') : !name.startsWith('samp/'),
            ),
          });
          indices.set(prefix, index);
        }
        const dffName = resolveObjectAssetName(sources, entry, `${entry.modelName.toLowerCase()}.dff`);
        await sources.ensure?.(sources.names.includes(dffName) ? [dffName] : []);
        const dff = sources.get(dffName);
        if (dff === null) return null;
        // Native archives bind COL library models by DFF name; some mod DFFs embed their own COL.
        const col = index.get(entry.modelName.toLowerCase()) ?? parseDffCollision(dff);
        if (col === null) return null;

        return {
          name: entry.modelName,
          shape: {
            boxes: col.boxes.map(({ max, min }) => ({ max, min })),
            indices: Uint32Array.from(col.faces.flatMap(({ a, b, c }) => [a, b, c])),
            spheres: col.spheres.map(({ center, radius }) => ({ center, radius })),
            vertices: col.vertices,
          },
          transforms: [],
        };
      })
      .catch((error: unknown) => {
        if (models.get(modelId) === model) models.delete(modelId);
        throw error;
      });
    models.set(modelId, model);

    return model;
  };
}
