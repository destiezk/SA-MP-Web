import { parseTxdParents } from '@opensa/renderware/parsers/text/ide.parser';

import { parseWeaponModels } from '../../packages/game/src/adapters/gta-sa-radar-assets';
import { HELD_FIREARMS } from '../../packages/game/src/weapons/held-weapon-models';
import type { SampProfileSource } from './samp-profile';

/** Kept outside accepted map/native hash buckets so firearm additions preserve existing packages. */
export function planHeldWeaponAssets(source: SampProfileSource): {
  files: string[];
  missing: string[];
  profile: 'samp-held-firearms-v1';
} {
  const definitions = parseWeaponModels(source.getText('data/default.ide') ?? '');
  const parents = new Map<string, string>();
  for (const name of source.names.filter((name) => name.endsWith('.ide')).sort()) {
    for (const [child, parent] of parseTxdParents(source.getText(name) ?? '')) parents.set(child, parent);
  }
  const files = new Set<string>();
  for (const { modelId, modelName } of HELD_FIREARMS.values()) {
    const definition = definitions.get(modelId);
    if (!definition || definition.model !== modelName)
      throw new Error(`Held firearm catalog mismatch: ${modelId}/${modelName}`);
    files.add(`${modelName}.dff`);
    const seen = new Set<string>();
    let texture: string | undefined = definition.txd;
    while (texture) {
      if (seen.has(texture)) throw new Error(`Held firearm TXD parent cycle: ${texture}`);
      seen.add(texture);
      files.add(`${texture}.txd`);
      texture = parents.get(texture);
    }
  }
  const sorted = [...files].sort();

  return {
    files: sorted,
    missing: sorted.filter((name) => !source.get(name)),
    profile: 'samp-held-firearms-v1',
  };
}
