import { parseIde, parseTimedObjects, parseTxdParents } from '@opensa/renderware/parsers/text/ide.parser';
import { parsePedDefs } from '@opensa/renderware/parsers/text/ped-defs.parser';

import type { SampAssetPlan, SampAssetRecord, SampProfileSource } from './samp-profile';

/** Additive namespaced catalog. SAMP.img → custom.img → SAMPCOL.img are selected by the source;
 * explicit loose files override within samp/ only. Native files are borrowed only when absent there.
 */
export function planSampAddonAssets(addon: SampProfileSource, native: SampProfileSource): SampAssetPlan {
  const names = new Set(addon.names);
  const parents = new Map<string, string>();
  const nativeParents = new Map<string, string>();
  const txdCycles = new Set<string>();
  const records: SampAssetRecord[] = [];
  for (const name of native.names.filter((file) => file.startsWith('data/') && file.endsWith('.ide')).sort())
    for (const [child, parent] of parseTxdParents(native.getText(name) ?? '')) nativeParents.set(child, parent);
  for (const name of ['samp/samp.ide', 'samp/custom.ide'])
    for (const [child, parent] of parseTxdParents(addon.getText(name) ?? '')) parents.set(child, parent);
  const nativeNames = new Set(native.names);
  const resolve = (name: string): string => {
    const bare = name.toLowerCase();
    if (names.has(`samp/${bare}`)) return `samp/${bare}`;

    return !nativeNames.has(bare) && nativeNames.has(`models/${bare}`) ? `models/${bare}` : bare;
  };
  const dependencies = (model: string, txd: string): string[] => {
    const files = new Set([resolve(`${model}.dff`)]);
    const seen = new Set<string>();
    let current: string | undefined = txd.toLowerCase();
    while (current) {
      const resolved = resolve(`${current}.txd`);
      if (seen.has(resolved)) {
        txdCycles.add(resolved);
        break;
      }
      seen.add(resolved);
      files.add(resolved);
      current = (resolved.startsWith('samp/') ? parents : nativeParents).get(current);
    }

    return [...files].sort();
  };
  for (const name of ['samp/samp.ide', 'samp/custom.ide']) {
    const text = addon.getText(name) ?? '';
    for (const def of [...parseIde(text), ...parseTimedObjects(text)])
      records.push({
        category: 'addon-object',
        files: dependencies(def.modelName, def.txdName),
        id: def.id,
        model: def.modelName.toLowerCase(),
        txd: def.txdName.toLowerCase(),
      });
    for (const def of parsePedDefs(text).values())
      records.push({
        category: 'addon-ped',
        files: [...dependencies(def.model, def.txd), 'anim/ped.ifp'].sort(),
        id: def.id,
        model: def.model.toLowerCase(),
        txd: def.txd.toLowerCase(),
      });
  }

  return {
    files: [...new Set([...addon.names, ...records.flatMap((record) => record.files)])].sort(),
    profile: 'samp-addon-v1',
    records,
    txdCycles: [...txdCycles].sort(),
  };
}
