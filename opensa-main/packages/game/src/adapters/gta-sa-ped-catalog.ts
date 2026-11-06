import { parsePedDefs, type PedDef } from '@opensa/renderware/parsers/text/ped-defs.parser';

import type { ObjectModelSources } from '../server-world/object-model-loader';

/** Native names remain stable; addon model keys are namespaced so they cannot replace native skins. */
export function buildPedModelCatalog(sources: ObjectModelSources): Map<string, PedDef> {
  const catalog = parsePedDefs(sources.getText('data/peds.ide') ?? '');
  const ids = new Set([...catalog.values()].map((def) => def.id));
  for (const name of ['samp/samp.ide', 'samp/custom.ide']) {
    for (const def of parsePedDefs(sources.getText(name) ?? '').values()) {
      if (ids.has(def.id)) continue;
      const scoped = (file: string, extension: string): string =>
        sources.names.includes(`samp/${file.toLowerCase()}.${extension}`)
          ? `samp/${file.toLowerCase()}`
          : file.toLowerCase();
      const model = scoped(def.model, 'dff');
      catalog.set(model, { ...def, model, txd: scoped(def.txd, 'txd') });
      ids.add(def.id);
    }
  }

  return catalog;
}
